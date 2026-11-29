"""
Placeholders and sizes of the stored photos.

A ThumbHash describes a photo in a few bytes, from which a client can draw a
blurred placeholder while the photo loads. It is computed once per photo,
when it is uploaded or, for older photos, by a background pass after setup,
and kept in ``.storage/smart_plants.photo_meta`` as
``{"photos": {"<id>": {"thumbhash": "<base64>"}}}``. A photo on a care entry
also keeps the size of its stored copy, its upload time and a content hash
used as its cache key:
``{"thumbhash", "w", "h", "added_at", "v"}``.

The file is a cache: every value can be computed again from the photo files.
Loading therefore never fails setup and never raises a repair issue. A
missing, unreadable or corrupt file means no placeholders yet and is written
again; a malformed entry is dropped. A file written by a newer version of
the integration is read as far as it is understood but never written, so
running an older version for a while keeps what the newer version stored.
"""

from __future__ import annotations

import base64
import binascii
import contextlib
import logging
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final, TypeGuard

from homeassistant.helpers.storage import Store
from homeassistant.util.json import json_loads

from .const import (
    IMAGE_MAX_DIMENSION,
    PHOTO_META_STORAGE_KEY,
    PHOTO_META_STORAGE_MINOR_VERSION,
    PHOTO_META_STORAGE_VERSION,
)
from .images import _is_safe_image_id

if TYPE_CHECKING:
    from collections.abc import Container, Iterable

    from homeassistant.core import HomeAssistant

_LOGGER = logging.getLogger(__name__)

# New placeholders arrive one at a time during the background pass; batch
# their writes.
PHOTO_META_SAVE_DELAY: Final = 10

_BASE64_RE: Final = re.compile(r"^[A-Za-z0-9+/]+={0,2}$")
# An opaque ThumbHash is 5 header bytes plus up to 19 bytes of coefficients,
# 32 base64 characters. The bound leaves room for the variant with alpha.
_THUMBHASH_MAX_LENGTH: Final = 64
_THUMBHASH_MIN_BYTES: Final = 5
# ``v``: the first 16 hex characters of the SHA-256 of the stored file.
_CONTENT_HASH_RE: Final = re.compile(r"^[0-9a-f]{16}$")
_UTC_TIMESTAMP_RE: Final = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$"
)
_CARE_FIELDS: Final = frozenset({"thumbhash", "w", "h", "added_at", "v"})


def is_valid_thumbhash(value: object) -> TypeGuard[str]:
    """Return whether ``value`` looks like a base64 ThumbHash."""
    if not isinstance(value, str) or not 0 < len(value) <= _THUMBHASH_MAX_LENGTH:
        return False
    if len(value) % 4 or not _BASE64_RE.fullmatch(value):
        return False
    try:
        decoded = base64.b64decode(value, validate=True)
    except binascii.Error:
        return False
    return len(decoded) >= _THUMBHASH_MIN_BYTES


def _is_dimension(value: object) -> TypeGuard[int]:
    return (
        isinstance(value, int)
        and not isinstance(value, bool)
        and 0 < value <= IMAGE_MAX_DIMENSION
    )


@dataclass(frozen=True, slots=True)
class CarePhotoMeta:
    """What a client needs to lay out a care photo before it loads."""

    w: int
    h: int
    thumbhash: str
    added_at: str
    v: str

    def __post_init__(self) -> None:
        if not (_is_dimension(self.w) and _is_dimension(self.h)):
            raise ValueError("care photo size is malformed")
        if not is_valid_thumbhash(self.thumbhash):
            raise ValueError("care photo placeholder is malformed")
        if not isinstance(self.added_at, str) or not _UTC_TIMESTAMP_RE.fullmatch(
            self.added_at
        ):
            raise ValueError("care photo upload time is malformed")
        if not isinstance(self.v, str) or not _CONTENT_HASH_RE.fullmatch(self.v):
            raise ValueError("care photo content hash is malformed")

    def as_view(self) -> dict[str, Any]:
        return {
            "w": self.w,
            "h": self.h,
            "thumbhash": self.thumbhash,
            "added_at": self.added_at,
            "v": self.v,
        }


def _parse_entry(entry: object) -> str | CarePhotoMeta | None:
    """Return a plant photo's ThumbHash, a care photo's data, or ``None``."""
    if not isinstance(entry, dict):
        return None
    if set(entry) >= _CARE_FIELDS:
        try:
            return CarePhotoMeta(
                w=entry["w"],
                h=entry["h"],
                thumbhash=entry["thumbhash"],
                added_at=entry["added_at"],
                v=entry["v"],
            )
        except ValueError:
            return None
    thumbhash = entry.get("thumbhash")
    return thumbhash if is_valid_thumbhash(thumbhash) else None


_FILE_OK: Final = "ok"
_FILE_CORRUPT: Final = "corrupt"
_FILE_UNREADABLE: Final = "unreadable"


def _check_file(path: str) -> str:
    """
    Return whether the file is missing or parses, is corrupt, or unreadable.

    Blocking. The file is parsed with Home Assistant's own JSON loader, so
    whatever that loader would reject (such as ``NaN`` or a lone surrogate)
    counts as corrupt. A corrupt file is deleted, so the loader never sees
    it and the caller rebuilds the cache. A file that cannot be read at all
    (a disk or permission error) is left as it is.
    """
    try:
        raw = Path(path).read_bytes()
    except FileNotFoundError:
        return _FILE_OK
    except OSError:
        return _FILE_UNREADABLE
    try:
        json_loads(raw)
    except ValueError:
        with contextlib.suppress(OSError):
            Path(path).unlink()
        return _FILE_CORRUPT
    return _FILE_OK


class _PhotoMetaHAStore(Store[dict[str, Any]]):
    """
    The store that keeps the photo cache, refusing to downgrade newer files.

    Home Assistant writes a file of a newer minor version back as the older
    version right after loading it, and refuses a newer major version, after
    which the next save would overwrite it. A cache must never destroy what
    a newer version of the integration stored, so a newer file is loaded as
    far as it is understood and every save is skipped from then on.
    """

    def __init__(self, hass: HomeAssistant) -> None:
        super().__init__(
            hass,
            PHOTO_META_STORAGE_VERSION,
            PHOTO_META_STORAGE_KEY,
            atomic_writes=True,
            minor_version=PHOTO_META_STORAGE_MINOR_VERSION,
            # Let every major version reach the migration below.
            max_readable_version=sys.maxsize,
        )
        # Set when the file must stay as it is on disk: it was written by a
        # newer version, or it could not be read.
        self.keep_file = False

    async def _async_migrate_func(
        self, old_major_version: int, old_minor_version: int, old_data: Any
    ) -> Any:
        if (old_major_version, old_minor_version) > (
            PHOTO_META_STORAGE_VERSION,
            PHOTO_META_STORAGE_MINOR_VERSION,
        ):
            self.keep_file = True
        # Version 1 kept only ``thumbhash`` per photo, which version 2 reads
        # unchanged, so older data needs no conversion.
        return old_data

    async def async_save(self, data: dict[str, Any]) -> None:
        if self.keep_file:
            return
        await super().async_save(data)

    def async_delay_save(self, data_func: Any, delay: float = 0) -> None:
        if self.keep_file:
            return
        super().async_delay_save(data_func, delay)


class PhotoMetaStore:
    """Keep the placeholder of each stored photo, keyed by photo id."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass
        self._store = _PhotoMetaHAStore(hass)
        self._photos: dict[str, str | CarePhotoMeta] = {}
        self._dirty = False
        self._closed = False

    def __len__(self) -> int:
        return len(self._photos)

    @property
    def read_only(self) -> bool:
        """Whether changes stay in memory because the file must be kept."""
        return self._store.keep_file

    async def async_load(self) -> None:
        """
        Load the cache; never fail and never raise a repair issue.

        Home Assistant's loader treats a file it cannot parse as damaged user
        data: it moves the file aside and raises a critical repair issue.
        The cache is rebuilt instead, so a corrupt file is removed before the
        loader runs.
        """
        self._photos = {}
        self._store.keep_file = False
        try:
            state = await self._hass.async_add_executor_job(
                _check_file, self._store.path
            )
        except Exception:  # noqa: BLE001 - any failure falls back to empty
            state = _FILE_UNREADABLE
        if state == _FILE_UNREADABLE:
            # The file may be fine, for example one a newer version wrote, and
            # only this read failed. Work without it and leave it alone.
            self._store.keep_file = True
            _LOGGER.warning(
                "Smart Plants could not read its photo placeholders; they are "
                "computed again for this session and not saved"
            )
            return
        if state == _FILE_CORRUPT:
            self._rebuild("could not be read")
            return
        try:
            stored = await self._store.async_load()
        except Exception:  # noqa: BLE001 - any failure falls back to empty
            self._rebuild("could not be read")
            return
        if self._store.keep_file:
            _LOGGER.warning(
                "Smart Plants photo placeholders were saved by a newer version; "
                "they are used but not saved until that version runs again"
            )
        if stored is None:
            return
        photos = stored.get("photos") if isinstance(stored, dict) else None
        if not isinstance(photos, dict):
            self._rebuild("are malformed")
            return
        dropped = 0
        for photo_id, entry in photos.items():
            parsed = _parse_entry(entry)
            if isinstance(photo_id, str) and _is_safe_image_id(photo_id) and parsed:
                self._photos[photo_id] = parsed
            else:
                dropped += 1
        if dropped:
            _LOGGER.warning(
                "Smart Plants dropped %d malformed photo placeholder entries", dropped
            )
            self._schedule_save()

    def _rebuild(self, problem: str) -> None:
        _LOGGER.warning(
            "Smart Plants photo placeholders %s; they are computed again", problem
        )
        # Replace the bad file now rather than after the next upload.
        self._schedule_save()

    def get(self, image_id: str) -> str | None:
        """Return the ThumbHash of a plant photo or care photo."""
        entry = self._photos.get(image_id)
        if isinstance(entry, CarePhotoMeta):
            return entry.thumbhash
        return entry

    def get_care(self, photo_id: str) -> CarePhotoMeta | None:
        entry = self._photos.get(photo_id)
        return entry if isinstance(entry, CarePhotoMeta) else None

    def for_images(self, image_ids: Iterable[str]) -> dict[str, dict[str, str]]:
        """Return ``{image_id: {"thumbhash": ...}}`` for the known ids."""
        result: dict[str, dict[str, str]] = {}
        for image_id in image_ids:
            thumbhash = self.get(image_id)
            if thumbhash is not None:
                result[image_id] = {"thumbhash": thumbhash}
        return result

    def for_care_photos(self, photo_ids: Iterable[str]) -> dict[str, dict[str, Any]]:
        """Return ``{photo_id: {w, h, thumbhash, added_at, v}}`` for known ids."""
        result: dict[str, dict[str, Any]] = {}
        for photo_id in photo_ids:
            entry = self.get_care(photo_id)
            if entry is not None:
                result[photo_id] = entry.as_view()
        return result

    def set(self, image_id: str, thumbhash: str) -> None:
        if not _is_safe_image_id(image_id) or not is_valid_thumbhash(thumbhash):
            raise ValueError("photo placeholder is malformed")
        if self._photos.get(image_id) == thumbhash:
            return
        self._photos[image_id] = thumbhash
        self._schedule_save()

    def set_care(self, photo_id: str, meta: CarePhotoMeta) -> None:
        if not _is_safe_image_id(photo_id):
            raise ValueError("photo id is malformed")
        if self._photos.get(photo_id) == meta:
            return
        self._photos[photo_id] = meta
        self._schedule_save()

    def discard(self, image_id: str) -> None:
        if self._photos.pop(image_id, None) is not None:
            self._schedule_save()

    def prune(self, keep: Container[str]) -> int:
        """Drop the entries of every id not in ``keep``; return how many."""
        gone = [image_id for image_id in self._photos if image_id not in keep]
        for image_id in gone:
            del self._photos[image_id]
        if gone:
            self._schedule_save()
        return len(gone)

    def _schedule_save(self) -> None:
        if self._closed or self._store.keep_file:
            return
        self._dirty = True
        self._store.async_delay_save(self._payload, PHOTO_META_SAVE_DELAY)

    async def async_flush(self) -> None:
        """Write pending changes now instead of after the save delay."""
        if not self._dirty or self._closed or self._store.keep_file:
            return
        try:
            await self._store.async_save(self._payload())
        except BaseException:
            # A failed or cancelled write may not have reached the disk;
            # the close on unload tries again.
            self._dirty = True
            raise

    async def async_close(self) -> None:
        """Write pending changes and accept no further ones."""
        try:
            await self.async_flush()
        finally:
            self._closed = True

    async def async_remove(self) -> None:
        """Delete the file; used when the integration is removed."""
        self._closed = True
        self._dirty = False
        self._photos = {}
        await self._store.async_remove()

    def _payload(self) -> dict[str, Any]:
        self._dirty = False
        return {
            "photos": {
                photo_id: (
                    entry.as_view()
                    if isinstance(entry, CarePhotoMeta)
                    else {"thumbhash": entry}
                )
                for photo_id, entry in sorted(self._photos.items())
            }
        }
