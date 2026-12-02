"""
HTTP endpoints for the Smart Plants photos.

Three routes for the plant photo, all under
``/api/smart_plants/plants/{plant_id}/image``:

* ``GET``    → returns the plant's current WebP bytes. With ``?v=`` set
  to the current image id (the ``photo_id`` attribute of the plant's
  Sensor stale entity), the browser may cache the response for good,
  because a new photo gets a new id. With ``?size=thumb`` (at most 320 px
  on the longer side) or ``?size=thumb2x`` (640 px) it returns a smaller
  WebP copy, made on first request and cached; any other ``size`` is
  ``invalid_format``.
* ``POST``   → validates the upload, re-encodes to WebP, and attaches
  it to the plant. ``expected_revision`` is required as a query param.
* ``DELETE`` → detaches and removes the image file. ``expected_revision``
  is required as a query param.

Every handler requires a signed-in Home Assistant user. Reading the photo
is open to every user, including read-only ones, because dashboard cards
show it to everyone who can see the plant; uploading and deleting stay
admin-only (``request['hass_user'].is_admin``). Each handler resolves the
loaded manager per request via the singleton entry lookup, returning
``integration_not_loaded`` while unloaded — matching the WebSocket API's
error codes.

Photos on care entries live under
``/api/smart_plants/plants/{plant_id}/care/{event_id}/photos``:

* ``POST …/photos?expected_revision=N`` adds the uploaded photo to the entry
  of a live plant. With ``allow_low_disk=1`` it is accepted even when the
  config disk has less free space than ``CARE_PHOTO_MIN_FREE_BYTES``; without
  it such an upload is answered with 507 ``disk_low``, ``free_bytes`` and
  ``override_allowed``. Below ``CARE_PHOTO_HARD_MIN_FREE_BYTES``
  ``override_allowed`` is false and the override is refused as well. A full
  entry, plant or integration is 400 ``photo_limit`` with ``scope``
  (``entry``, ``plant`` or ``total``) and ``max``.
* ``DELETE …/photos/{photo_id}?expected_revision=N`` removes one photo. The
  last photo of a note without text is refused with ``note_needs_text``.
* ``GET …/photos/{photo_id}?size=thumb|thumb2x|large&v=<v>`` returns the
  photo, also of a retired plant; ``v`` is the content hash from the
  ``care_photos`` metadata, which makes the response cacheable for good.

* ``POST /api/smart_plants/plants/{plant_id}/care/photos`` logs a note
  together with its first photo, in one save, so a note may consist of its
  photos alone without ever being stored empty. The body is
  ``multipart/form-data`` with the fields ``photo`` (the image file, with its
  type), ``expected_revision``, ``occurred_at`` (as for ``care/add``),
  ``text`` (optional; empty means none) and ``allow_low_disk`` (``1`` as
  above). The checks are those of the upload above, without the entry
  limit; when one fails, nothing is created. It answers 201 with the new
  note. Further photos go to ``…/care/{event_id}/photos``. A time that is
  no time or lies in the future is ``invalid_format`` with
  ``"field": "occurred_at"``.

Both POSTs take an optional ``photo_key`` query parameter, 32 lowercase hex
characters, which makes a retry safe when an answer was lost. The photo is
stored under that id. If the entry (for the note endpoint: any note of the
plant) already names a photo with that id, the upload was stored before:
nothing is decoded or stored, the revision is not checked, and the reply is
200 with that entry as it is now. An id named by another plant or entry, or
by a plant photo, is 409 ``photo_key_conflict``; a malformed key is
``invalid_format``. Two requests with one key store one photo.

With ``replay_only=1`` the note endpoint stores nothing and reads no body; it
tells a client that lost an answer whether its note was stored:

* 200 with ``{plant, event, care_photos}`` of the plant's note that holds the
  photo with ``photo_key``;
* 400 ``invalid_format`` without a ``photo_key`` or with a malformed one;
* 404 ``not_found`` when no photo has that key (nothing was stored);
* 409 ``photo_key_conflict`` when something other than a note of the plant
  holds it;
* 409 ``upload_in_progress`` while an upload with that key still runs; ask
  again in a moment.

A care photo upload whose body does not arrive within two minutes is
answered with 408 ``upload_timeout``, which also ends its key's upload.

The changes reply ``{"plant", "event", "care_photos"}``. All of them are
admin-only, like the care log; a retired plant's entries are read-only, so
POST and DELETE answer 404 for them.
"""

from __future__ import annotations

import asyncio
import logging
import re
from http import HTTPStatus
from typing import TYPE_CHECKING, Any

from aiohttp import BodyPartReader, hdrs, web
from aiohttp.http_exceptions import HttpProcessingError
from homeassistant.config_entries import ConfigEntryState
from homeassistant.helpers.http import HomeAssistantView

from .api_errors import (
    ERR_DISK_FULL,
    ERR_STORAGE_FAILED,
    ERR_STORAGE_FULL,
    storage_error_reply,
)
from .const import (
    CARE_PHOTO_SIZES,
    DOMAIN,
    IMAGE_MAX_UPLOAD_BYTES,
    IMAGE_OUTPUT_CONTENT_TYPE,
    IMAGE_VARIANT_SIZES,
)
from .images import (
    ImageNotFoundError,
    ImageValidationError,
    get_images_dir,
    read_image_file,
)
from .manager import (
    SmartPlantsCareEventNotFoundError,
    SmartPlantsCarePhotoLimitError,
    SmartPlantsCarePhotoNotFoundError,
    SmartPlantsCareTimeError,
    SmartPlantsDiskLowError,
    SmartPlantsManager,
    SmartPlantsManagerUnavailableError,
    SmartPlantsNoteNeedsTextError,
    SmartPlantsPhotoKeyConflictError,
    SmartPlantsPlantNotFoundError,
    SmartPlantsRevisionConflictError,
    SmartPlantsUploadInProgressError,
    SmartPlantsValidationError,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .care import CareEvent
    from .models import ArchivedPlant, PlantRecord

_LOGGER = logging.getLogger(__name__)

_REGISTRATION_FLAG = f"{DOMAIN}_http_registered"

ERR_INTEGRATION_NOT_LOADED = "integration_not_loaded"
ERR_NOT_FOUND = "not_found"
ERR_REVISION_CONFLICT = "revision_conflict"
ERR_INVALID_FORMAT = "invalid_format"
ERR_UNAUTHORIZED = "unauthorized"
ERR_UNKNOWN = "unknown_error"

_UNKNOWN_ERROR_MESSAGE = "internal error"

# The response may sit in the viewer's own browser cache only ("private"):
# the request carries the user's token, and the photo must not be stored by
# a shared proxy. A URL that names the current image id never changes
# content, so it is cached for a year; any other request is never cached.
_CACHE_CURRENT_IMAGE = "private, max-age=31536000, immutable"
_CACHE_NONE = "no-store"


def _not_loaded_response() -> web.Response:
    return _error_response(
        HTTPStatus.SERVICE_UNAVAILABLE,
        ERR_INTEGRATION_NOT_LOADED,
        "Smart Plants is not loaded",
    )


def _current_manager(hass: HomeAssistant) -> SmartPlantsManager | None:
    for entry in hass.config_entries.async_entries(DOMAIN):
        if entry.state is ConfigEntryState.LOADED and entry.runtime_data is not None:
            manager: SmartPlantsManager = entry.runtime_data.manager
            if manager.available:
                return manager
    return None


def _error_response(status: HTTPStatus, code: str, message: str) -> web.Response:
    return web.json_response(
        {"error": {"code": code, "message": message}},
        status=status,
    )


# A full inventory is the server's storage limit (507), as is a full or
# read-only disk; a full queue of unfinished changes clears after a
# restart (503).
_STORAGE_ERROR_STATUS = {
    ERR_STORAGE_FULL: HTTPStatus.INSUFFICIENT_STORAGE,
    ERR_DISK_FULL: HTTPStatus.INSUFFICIENT_STORAGE,
    ERR_STORAGE_FAILED: HTTPStatus.INTERNAL_SERVER_ERROR,
}


def _storage_error_response(err: Exception, action: str) -> web.Response | None:
    """Reply to a failed photo save with its own code, else ``None``."""
    reply = storage_error_reply(err)
    if reply is None:
        return None
    code, message = reply
    if code == ERR_STORAGE_FAILED:
        # Nothing was saved and the panel only says to check the log.
        _LOGGER.error("Could not save the %s", action, exc_info=err)
    status = _STORAGE_ERROR_STATUS.get(code, HTTPStatus.SERVICE_UNAVAILABLE)
    return _error_response(status, code, message)


def _require_admin(request: web.Request) -> web.Response | None:
    user = request.get("hass_user")
    if user is None or not user.is_admin:
        return _error_response(
            HTTPStatus.UNAUTHORIZED, ERR_UNAUTHORIZED, "admin access required"
        )
    return None


_STREAM_CHUNK_SIZE = 64 * 1024


class _UploadTooLargeError(Exception):
    """The streamed request body exceeded the integration upload cap."""


async def _read_bounded_body(request: web.Request, limit: int) -> bytes:
    """
    Read the request body into memory with a hard byte cap.

    ``request.read()`` only enforces aiohttp's global ``client_max_size``,
    which HA sets much larger than our per-integration cap. Chunked
    transfers omit ``Content-Length``, so a client could stream more
    than ``IMAGE_MAX_UPLOAD_BYTES`` and only be refused once the whole
    body was in memory. Streaming lets us abort the transfer as soon as
    the running total exceeds the cap, whether ``Content-Length`` was
    set or not.
    """
    body = bytearray()
    async for chunk in request.content.iter_chunked(_STREAM_CHUNK_SIZE):
        if len(body) + len(chunk) > limit:
            raise _UploadTooLargeError
        body.extend(chunk)
    return bytes(body)


_EXPECTED_REVISION_RE = re.compile(r"^[1-9][0-9]*$")


def _parse_expected_revision(request: web.Request) -> int:
    """
    Parse and validate the ``expected_revision`` query parameter.

    Only accepts a strict decimal representation of a positive integer:
    no leading zeros, no ``+``/``-`` sign, no surrounding whitespace, no
    hex/bin/oct prefixes. ``PlantRecord.revision`` starts at 1 and is
    monotonically increasing, so zero and negative values are always a
    client bug and are rejected with ``invalid_format`` before reaching
    the manager.
    """
    return _revision_value(request.query.get("expected_revision"))


def _revision_value(raw: str | None) -> int:
    """Return a submitted ``expected_revision``, checked as described above."""
    if raw is None:
        raise SmartPlantsValidationError("expected_revision is required")
    if not _EXPECTED_REVISION_RE.fullmatch(raw):
        raise SmartPlantsValidationError(
            "expected_revision must be a positive base-10 integer"
        )
    return int(raw)


def _plant_view(manager: SmartPlantsManager, plant_id: str) -> dict[str, Any]:
    return manager.get_plant(plant_id).as_view()


class SmartPlantsImageView(HomeAssistantView):
    """GET / POST / DELETE the single image attached to a plant."""

    url = "/api/smart_plants/plants/{plant_id}/image"
    name = "api:smart_plants:plant_image"
    # ``requires_auth`` proves a signed-in HA user, which is all reading
    # the photo needs. Upload and delete enforce admin per handler.
    requires_auth = True

    async def get(  # noqa: PLR0911
        self, request: web.Request, plant_id: str
    ) -> web.Response:
        hass: HomeAssistant = request.app["hass"]
        manager = _current_manager(hass)
        if manager is None:
            return _error_response(
                HTTPStatus.SERVICE_UNAVAILABLE,
                ERR_INTEGRATION_NOT_LOADED,
                "Smart Plants is not loaded",
            )
        size = request.query.get("size")
        if size is not None and size not in IMAGE_VARIANT_SIZES:
            return _error_response(
                HTTPStatus.BAD_REQUEST,
                ERR_INVALID_FORMAT,
                f"size must be one of {', '.join(IMAGE_VARIANT_SIZES)}",
            )
        try:
            plant: PlantRecord | ArchivedPlant
            try:
                plant = manager.get_plant(plant_id)
            except SmartPlantsPlantNotFoundError:
                # A retired plant keeps its photo; reading it is all the
                # archive allows. Upload and delete stay live-plant only.
                plant = manager.get_archived(plant_id)
            if plant.image is None:
                return _error_response(
                    HTTPStatus.NOT_FOUND, ERR_NOT_FOUND, "plant has no image"
                )
            if size is None:
                data = await hass.async_add_executor_job(
                    read_image_file, get_images_dir(hass), plant.image.id
                )
                content_type = plant.image.content_type or IMAGE_OUTPUT_CONTENT_TYPE
            else:
                data = await manager.async_image_variant(plant.image.id, size)
                content_type = IMAGE_OUTPUT_CONTENT_TYPE
        except SmartPlantsPlantNotFoundError:
            return _error_response(
                HTTPStatus.NOT_FOUND, ERR_NOT_FOUND, "plant not found"
            )
        except SmartPlantsValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
        except ImageNotFoundError:
            return _error_response(
                HTTPStatus.NOT_FOUND, ERR_NOT_FOUND, "image file missing"
            )
        except Exception:
            _LOGGER.exception("Unhandled error reading plant image")
            return _error_response(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                ERR_UNKNOWN,
                _UNKNOWN_ERROR_MESSAGE,
            )
        return web.Response(
            body=data,
            content_type=content_type,
            headers={
                "Cache-Control": (
                    _CACHE_CURRENT_IMAGE
                    if request.query.get("v") == plant.image.id
                    else _CACHE_NONE
                ),
                "X-Content-Type-Options": "nosniff",
            },
        )

    async def post(  # noqa: PLR0911, PLR0912
        self, request: web.Request, plant_id: str
    ) -> web.Response:
        auth_error = _require_admin(request)
        if auth_error is not None:
            return auth_error
        hass: HomeAssistant = request.app["hass"]
        manager = _current_manager(hass)
        if manager is None:
            return _error_response(
                HTTPStatus.SERVICE_UNAVAILABLE,
                ERR_INTEGRATION_NOT_LOADED,
                "Smart Plants is not loaded",
            )

        # Reject early on obvious size lies before we buffer the whole
        # body into memory. ``Content-Length`` is advisory (chunked
        # transfers omit it) so we re-check the actual byte count below.
        declared_length = request.content_length
        if declared_length is not None and declared_length > IMAGE_MAX_UPLOAD_BYTES:
            return _error_response(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                ERR_INVALID_FORMAT,
                f"upload exceeds {IMAGE_MAX_UPLOAD_BYTES} bytes",
            )

        try:
            expected_revision = _parse_expected_revision(request)
        except SmartPlantsValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))

        content_type = request.content_type or ""
        try:
            raw = await _read_bounded_body(request, IMAGE_MAX_UPLOAD_BYTES)
        except _UploadTooLargeError:
            return _error_response(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                ERR_INVALID_FORMAT,
                f"upload exceeds {IMAGE_MAX_UPLOAD_BYTES} bytes",
            )
        except web.HTTPRequestEntityTooLarge:
            return _error_response(
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                ERR_INVALID_FORMAT,
                f"upload exceeds {IMAGE_MAX_UPLOAD_BYTES} bytes",
            )
        except Exception:
            _LOGGER.exception("Unhandled error reading image upload body")
            return _error_response(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                ERR_UNKNOWN,
                _UNKNOWN_ERROR_MESSAGE,
            )

        try:
            plant = await manager.async_upsert_image(
                plant_id,
                expected_revision=expected_revision,
                raw_bytes=raw,
                declared_content_type=content_type,
            )
        except SmartPlantsPlantNotFoundError:
            return _error_response(
                HTTPStatus.NOT_FOUND, ERR_NOT_FOUND, "plant not found"
            )
        except SmartPlantsRevisionConflictError as err:
            return _error_response(HTTPStatus.CONFLICT, ERR_REVISION_CONFLICT, str(err))
        except ImageValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
        except SmartPlantsValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
        except SmartPlantsManagerUnavailableError:
            return _not_loaded_response()
        except Exception as err:
            stored = _storage_error_response(err, "image upload")
            if stored is not None:
                return stored
            _LOGGER.exception("Unhandled error in image upload")
            return _error_response(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                ERR_UNKNOWN,
                _UNKNOWN_ERROR_MESSAGE,
            )
        return web.json_response({"plant": plant.as_view()})

    async def delete(  # noqa: PLR0911
        self, request: web.Request, plant_id: str
    ) -> web.Response:
        auth_error = _require_admin(request)
        if auth_error is not None:
            return auth_error
        hass: HomeAssistant = request.app["hass"]
        manager = _current_manager(hass)
        if manager is None:
            return _error_response(
                HTTPStatus.SERVICE_UNAVAILABLE,
                ERR_INTEGRATION_NOT_LOADED,
                "Smart Plants is not loaded",
            )
        try:
            expected_revision = _parse_expected_revision(request)
        except SmartPlantsValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
        try:
            plant = await manager.async_delete_image(
                plant_id, expected_revision=expected_revision
            )
        except SmartPlantsPlantNotFoundError:
            return _error_response(
                HTTPStatus.NOT_FOUND, ERR_NOT_FOUND, "plant not found"
            )
        except SmartPlantsRevisionConflictError as err:
            return _error_response(HTTPStatus.CONFLICT, ERR_REVISION_CONFLICT, str(err))
        except SmartPlantsValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
        except SmartPlantsManagerUnavailableError:
            return _not_loaded_response()
        except Exception as err:
            stored = _storage_error_response(err, "image removal")
            if stored is not None:
                return stored
            _LOGGER.exception("Unhandled error in image delete")
            return _error_response(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                ERR_UNKNOWN,
                _UNKNOWN_ERROR_MESSAGE,
            )
        return web.json_response({"plant": plant.as_view()})


ERR_PHOTO_LIMIT = "photo_limit"
ERR_DISK_LOW = "disk_low"
ERR_NOTE_NEEDS_TEXT = "note_needs_text"
ERR_PHOTO_KEY_CONFLICT = "photo_key_conflict"
ERR_UPLOAD_IN_PROGRESS = "upload_in_progress"
_PHOTO_KEY_RE = re.compile(r"^[0-9a-f]{32}$")


def _required_photo_key(request: web.Request) -> str:
    key = _photo_key(request)
    if key is None:
        raise SmartPlantsValidationError("replay_only needs a photo_key")
    return key


def _photo_key(request: web.Request) -> str | None:
    """Return the request's ``photo_key``, checked, or ``None`` without one."""
    key = request.query.get("photo_key")
    if key is None:
        return None
    if not _PHOTO_KEY_RE.fullmatch(key):
        raise SmartPlantsValidationError("photo_key must be 32 lowercase hex digits")
    return key


# ``allow_low_disk=1`` on a retried upload accepts a disk below the floor.
_ALLOW_LOW_DISK = "allow_low_disk"


def _care_photo_reply(
    manager: SmartPlantsManager, plant: PlantRecord, event: CareEvent
) -> web.Response:
    return web.json_response(
        {
            "plant": plant.as_view(),
            "event": event.as_storage(),
            "care_photos": manager.care_photos_for((event,)),
        }
    )


def _care_photo_error(err: Exception, action: str) -> web.Response | None:  # noqa: PLR0911
    """Reply to the errors care photo uploads and removals share, else ``None``."""
    if isinstance(
        err,
        (
            SmartPlantsPlantNotFoundError,
            SmartPlantsCareEventNotFoundError,
            SmartPlantsCarePhotoNotFoundError,
        ),
    ):
        return _error_response(HTTPStatus.NOT_FOUND, ERR_NOT_FOUND, "photo not found")
    if isinstance(err, SmartPlantsRevisionConflictError):
        return _error_response(HTTPStatus.CONFLICT, ERR_REVISION_CONFLICT, str(err))
    if isinstance(err, SmartPlantsCarePhotoLimitError):
        return web.json_response(
            {
                "error": {
                    "code": ERR_PHOTO_LIMIT,
                    "message": "care photo limit reached",
                    "scope": err.scope,
                    "max": err.maximum,
                }
            },
            status=HTTPStatus.BAD_REQUEST,
        )
    if isinstance(err, SmartPlantsNoteNeedsTextError):
        return _error_response(
            HTTPStatus.BAD_REQUEST,
            ERR_NOTE_NEEDS_TEXT,
            "add a text or delete the note",
        )
    if isinstance(err, SmartPlantsDiskLowError):
        return web.json_response(
            {
                "error": {
                    "code": ERR_DISK_LOW,
                    "message": "little free space on the disk",
                    "free_bytes": err.free_bytes,
                    "override_allowed": err.override_allowed,
                }
            },
            status=HTTPStatus.INSUFFICIENT_STORAGE,
        )
    if isinstance(err, SmartPlantsUploadInProgressError):
        return _error_response(
            HTTPStatus.CONFLICT, ERR_UPLOAD_IN_PROGRESS, "the upload is still running"
        )
    if isinstance(err, SmartPlantsPhotoKeyConflictError):
        return _error_response(
            HTTPStatus.CONFLICT, ERR_PHOTO_KEY_CONFLICT, "the photo key is in use"
        )
    if isinstance(err, SmartPlantsCareTimeError):
        return web.json_response(
            {
                "error": {
                    "code": ERR_INVALID_FORMAT,
                    "message": str(err),
                    "field": "occurred_at",
                }
            },
            status=HTTPStatus.BAD_REQUEST,
        )
    if isinstance(err, (ImageValidationError, SmartPlantsValidationError)):
        return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
    if isinstance(err, SmartPlantsManagerUnavailableError):
        return _not_loaded_response()
    stored = _storage_error_response(err, action)
    if stored is not None:
        return stored
    return None


def _unknown_error() -> web.Response:
    return _error_response(
        HTTPStatus.INTERNAL_SERVER_ERROR, ERR_UNKNOWN, _UNKNOWN_ERROR_MESSAGE
    )


# A care photo upload whose body doesn't arrive within this many seconds is
# answered and ends, so a dead connection doesn't hold its photo key.
_BODY_READ_TIMEOUT = 120
ERR_UPLOAD_TIMEOUT = "upload_timeout"


def _body_timeout() -> web.Response:
    return _error_response(
        HTTPStatus.REQUEST_TIMEOUT, ERR_UPLOAD_TIMEOUT, "the upload did not arrive"
    )


def _upload_too_large() -> web.Response:
    return _error_response(
        HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
        ERR_INVALID_FORMAT,
        f"upload exceeds {IMAGE_MAX_UPLOAD_BYTES} bytes",
    )


class SmartPlantsCarePhotosView(HomeAssistantView):
    """POST a photo to a care entry of a live plant."""

    url = "/api/smart_plants/plants/{plant_id}/care/{event_id}/photos"
    name = "api:smart_plants:care_photos"
    requires_auth = True

    async def post(
        self, request: web.Request, plant_id: str, event_id: str
    ) -> web.Response:
        auth_error = _require_admin(request)
        if auth_error is not None:
            return auth_error
        hass: HomeAssistant = request.app["hass"]
        manager = _current_manager(hass)
        if manager is None:
            return _not_loaded_response()
        declared_length = request.content_length
        if declared_length is not None and declared_length > IMAGE_MAX_UPLOAD_BYTES:
            return _upload_too_large()
        try:
            expected_revision = _parse_expected_revision(request)
            photo_key = _photo_key(request)
        except SmartPlantsValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
        with manager.photo_key_in_flight(photo_key):
            return await self._store(
                request,
                manager,
                plant_id,
                event_id,
                expected_revision=expected_revision,
                photo_key=photo_key,
            )

    async def _store(  # noqa: PLR0913
        self,
        request: web.Request,
        manager: SmartPlantsManager,
        plant_id: str,
        event_id: str,
        *,
        expected_revision: int,
        photo_key: str | None,
    ) -> web.Response:
        allow_low_disk = request.query.get(_ALLOW_LOW_DISK) == "1"
        content_type = request.content_type or ""
        try:
            async with asyncio.timeout(_BODY_READ_TIMEOUT):
                raw = await _read_bounded_body(request, IMAGE_MAX_UPLOAD_BYTES)
        except TimeoutError:
            return _body_timeout()
        except _UploadTooLargeError, web.HTTPRequestEntityTooLarge:
            return _upload_too_large()
        except Exception:
            _LOGGER.exception("Unhandled error reading care photo upload body")
            return _unknown_error()
        try:
            plant, event = await manager.async_add_care_photo(
                plant_id,
                event_id=event_id,
                expected_revision=expected_revision,
                raw_bytes=raw,
                declared_content_type=content_type,
                allow_low_disk=allow_low_disk,
                photo_key=photo_key,
            )
        except Exception as err:
            reply = _care_photo_error(err, "care photo upload")
            if reply is not None:
                return reply
            _LOGGER.exception("Unhandled error in care photo upload")
            return _unknown_error()
        return _care_photo_reply(manager, plant, event)


class SmartPlantsCarePhotoView(HomeAssistantView):
    """GET or DELETE one photo of a care entry."""

    url = "/api/smart_plants/plants/{plant_id}/care/{event_id}/photos/{photo_id}"
    name = "api:smart_plants:care_photo"
    # Care photos are part of the care log, which only admins see; the
    # check is in each handler so reading can open up later on its own.
    requires_auth = True

    async def get(  # noqa: PLR0911
        self, request: web.Request, plant_id: str, event_id: str, photo_id: str
    ) -> web.Response:
        auth_error = _require_admin(request)
        if auth_error is not None:
            return auth_error
        hass: HomeAssistant = request.app["hass"]
        manager = _current_manager(hass)
        if manager is None:
            return _not_loaded_response()
        size = request.query.get("size", "large")
        if size not in CARE_PHOTO_SIZES:
            return _error_response(
                HTTPStatus.BAD_REQUEST,
                ERR_INVALID_FORMAT,
                f"size must be one of {', '.join(sorted(CARE_PHOTO_SIZES))}",
            )
        try:
            data = await manager.async_care_photo(plant_id, event_id, photo_id, size)
        except (
            SmartPlantsPlantNotFoundError,
            SmartPlantsCareEventNotFoundError,
            SmartPlantsCarePhotoNotFoundError,
            ImageNotFoundError,
        ):
            return _error_response(
                HTTPStatus.NOT_FOUND, ERR_NOT_FOUND, "photo not found"
            )
        except SmartPlantsValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
        except Exception:
            _LOGGER.exception("Unhandled error reading a care photo")
            return _unknown_error()
        version = manager.care_photo_version(photo_id)
        return web.Response(
            body=data,
            content_type=IMAGE_OUTPUT_CONTENT_TYPE,
            headers={
                # Only a URL naming the current content hash may be kept:
                # without it the client cannot tell a changed photo apart.
                "Cache-Control": (
                    _CACHE_CURRENT_IMAGE
                    if version is not None and request.query.get("v") == version
                    else _CACHE_NONE
                ),
                "X-Content-Type-Options": "nosniff",
            },
        )

    async def delete(
        self, request: web.Request, plant_id: str, event_id: str, photo_id: str
    ) -> web.Response:
        auth_error = _require_admin(request)
        if auth_error is not None:
            return auth_error
        hass: HomeAssistant = request.app["hass"]
        manager = _current_manager(hass)
        if manager is None:
            return _not_loaded_response()
        try:
            expected_revision = _parse_expected_revision(request)
        except SmartPlantsValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
        try:
            plant, event = await manager.async_delete_care_photo(
                plant_id,
                event_id=event_id,
                photo_id=photo_id,
                expected_revision=expected_revision,
            )
        except Exception as err:
            reply = _care_photo_error(err, "care photo removal")
            if reply is not None:
                return reply
            _LOGGER.exception("Unhandled error in care photo removal")
            return _unknown_error()
        return _care_photo_reply(manager, plant, event)


# Form fields of a photo note besides the photo, and the most bytes each may
# have: a note text is at most 1000 characters of up to 4 bytes.
_NOTE_FIELD_BYTES = {
    "expected_revision": 32,
    "occurred_at": 64,
    "text": 4096,
    "allow_low_disk": 8,
}
_NOTE_PHOTO_FIELD = "photo"
# The form's boundaries and field headers on top of the photo itself.
_NOTE_FORM_OVERHEAD = 16 * 1024


class _PhotoNoteForm:
    """The fields of a photo note upload."""

    def __init__(self) -> None:
        self.fields: dict[str, str] = {}
        self.photo: bytes | None = None
        self.photo_type = ""


async def _read_part(part: Any, limit: int) -> bytes:
    """Read one form part with a hard byte cap."""
    body = bytearray()
    while chunk := await part.read_chunk(_STREAM_CHUNK_SIZE):
        if len(body) + len(chunk) > limit:
            raise _UploadTooLargeError
        body.extend(chunk)
    return bytes(body)


async def _read_photo_note_form(request: web.Request) -> _PhotoNoteForm:
    """
    Read the multipart form of a photo note, refusing unknown fields.

    A form aiohttp can't parse (no boundary, broken part headers, a body
    that ends early) is the client's error, like any other malformed field.
    """
    if request.content_type != "multipart/form-data":
        raise SmartPlantsValidationError("the body must be multipart/form-data")
    try:
        return await _parse_photo_note_form(request)
    except SmartPlantsValidationError, _UploadTooLargeError:
        raise
    except web.HTTPRequestEntityTooLarge:
        raise
    except (
        ValueError,
        AssertionError,
        RuntimeError,
        LookupError,
        HttpProcessingError,
    ) as err:
        raise SmartPlantsValidationError("the form could not be read") from err


async def _parse_photo_note_form(request: web.Request) -> _PhotoNoteForm:
    form = _PhotoNoteForm()
    reader = await request.multipart()
    while (part := await reader.next()) is not None:
        if not isinstance(part, BodyPartReader):
            raise SmartPlantsValidationError("nested forms are not supported")
        name = part.name
        if name == _NOTE_PHOTO_FIELD and form.photo is None:
            form.photo_type = part.headers.get(hdrs.CONTENT_TYPE, "")
            form.photo = await _read_part(part, IMAGE_MAX_UPLOAD_BYTES)
        elif name in _NOTE_FIELD_BYTES and name not in form.fields:
            raw = await _read_part(part, _NOTE_FIELD_BYTES[name])
            try:
                form.fields[name] = raw.decode("utf-8")
            except UnicodeDecodeError as err:
                raise SmartPlantsValidationError(f"{name} is not text") from err
        else:
            raise SmartPlantsValidationError("the form has an unexpected field")
    if form.photo is None:
        raise SmartPlantsValidationError("the photo is missing")
    return form


def _required_field(form: _PhotoNoteForm, name: str) -> str:
    value = form.fields.get(name)
    if value is None:
        raise SmartPlantsValidationError(f"{name} is required")
    return value


class SmartPlantsCarePhotoNoteView(HomeAssistantView):
    """POST a new note of a live plant together with its first photo."""

    url = "/api/smart_plants/plants/{plant_id}/care/photos"
    name = "api:smart_plants:care_photo_note"
    requires_auth = True

    async def post(self, request: web.Request, plant_id: str) -> web.Response:
        auth_error = _require_admin(request)
        if auth_error is not None:
            return auth_error
        hass: HomeAssistant = request.app["hass"]
        manager = _current_manager(hass)
        if manager is None:
            return _not_loaded_response()
        if request.query.get("replay_only") == "1":
            return await self._replay(manager, request, plant_id)
        declared_length = request.content_length
        if (
            declared_length is not None
            and declared_length > IMAGE_MAX_UPLOAD_BYTES + _NOTE_FORM_OVERHEAD
        ):
            return _upload_too_large()
        try:
            photo_key = _photo_key(request)
        except SmartPlantsValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
        # From before the body is read, a lookup for the key waits for this.
        with manager.photo_key_in_flight(photo_key):
            return await self._store(request, manager, plant_id, photo_key)

    async def _store(  # noqa: PLR0911
        self,
        request: web.Request,
        manager: SmartPlantsManager,
        plant_id: str,
        photo_key: str | None,
    ) -> web.Response:
        try:
            async with asyncio.timeout(_BODY_READ_TIMEOUT):
                form = await _read_photo_note_form(request)
            expected_revision = _revision_value(form.fields.get("expected_revision"))
            occurred_at = _required_field(form, "occurred_at")
        except TimeoutError:
            return _body_timeout()
        except _UploadTooLargeError, web.HTTPRequestEntityTooLarge:
            return _upload_too_large()
        except SmartPlantsValidationError as err:
            return _error_response(HTTPStatus.BAD_REQUEST, ERR_INVALID_FORMAT, str(err))
        except Exception:
            _LOGGER.exception("Unhandled error reading a photo note upload")
            return _unknown_error()
        # Text around the note is trimmed, and blank text means none.
        text = form.fields.get("text", "").strip() or None
        try:
            plant, event, created = await manager.async_add_photo_note(
                plant_id,
                expected_revision=expected_revision,
                occurred_at=occurred_at,
                text=text,
                raw_bytes=form.photo or b"",
                declared_content_type=form.photo_type,
                allow_low_disk=form.fields.get(_ALLOW_LOW_DISK) == "1",
                photo_key=photo_key,
            )
        except Exception as err:
            reply = _care_photo_error(err, "photo note upload")
            if reply is not None:
                return reply
            _LOGGER.exception("Unhandled error in photo note upload")
            return _unknown_error()
        response = _care_photo_reply(manager, plant, event)
        # A retry of a note stored before is answered with that note.
        if created:
            response.set_status(HTTPStatus.CREATED)
        return response

    async def _replay(
        self, manager: SmartPlantsManager, request: web.Request, plant_id: str
    ) -> web.Response:
        """Answer whether a note holds the photo with the key; never store."""
        try:
            plant, event = manager.photo_note_for_key(
                plant_id, _required_photo_key(request)
            )
        except Exception as err:
            reply = _care_photo_error(err, "photo note lookup")
            if reply is not None:
                return reply
            _LOGGER.exception("Unhandled error in photo note lookup")
            return _unknown_error()
        return _care_photo_reply(manager, plant, event)


def async_register(hass: HomeAssistant) -> None:
    """Register the photo HTTP views exactly once per process."""
    if hass.data.get(_REGISTRATION_FLAG):
        return
    hass.http.register_view(SmartPlantsImageView())
    hass.http.register_view(SmartPlantsCarePhotosView())
    hass.http.register_view(SmartPlantsCarePhotoNoteView())
    hass.http.register_view(SmartPlantsCarePhotoView())
    hass.data[_REGISTRATION_FLAG] = True
