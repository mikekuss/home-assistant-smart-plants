"""
Find out whether a rise of the soil moisture came from rain or a watering.

``explain`` holds the rules. ``SoilWatch`` applies them to the plants rain
reaches: it takes over the sudden rises the watering detector sees there, so a
shower is never logged as a watering, and says how long "Too wet" waits.
Plants no rain reaches never get here.
"""

from __future__ import annotations

import logging
from collections import deque
from collections.abc import Callable, Collection, Iterable
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import callback
from homeassistant.helpers.event import async_track_point_in_time
from homeassistant.util import dt as dt_util

from .rain_reader import add_amounts, local_day
from .water import (
    REASON_AFTER_RAIN,
    REASON_LIGHT_RAIN,
    REASON_NO_DATA,
    REASON_WAITING,
    PlantWater,
    WaterGap,
    WaterRecord,
    new_id,
)
from .water_rules import (
    RAIN_EFFECT_AFTER,
    RAIN_EFFECT_BEFORE,
    RAIN_MIN_MM,
    RAIN_RISE_POINTS,
    RAIN_UNCLEAR_AFTER,
    RISE_WAIT,
    TOO_WET_REST,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .manager import SmartPlantsManager
    from .models import PlantRecord
    from .water_log import WaterLog
    from .watering_detector import Rise

_LOGGER = logging.getLogger(__name__)

# A little longer than the wait itself, so "Too wet" can't turn on in the
# moment in which the rise is judged.
_WAIT_REST: Final = RISE_WAIT + timedelta(minutes=1)
# The soil's values are kept this long, to know the one from before the rain.
_SAMPLES_KEPT: Final = timedelta(hours=2)
# No rule looks further back than this from now.
_RECENT: Final = timedelta(days=2)


@dataclass(frozen=True, slots=True)
class Cause:
    """What a rise came from; ``record`` is the rain, ``reason`` the doubt."""

    kind: str  # "rain", "unclear" or "none"
    record: WaterRecord | None = None
    reason: str | None = None


def enough_rain(records: Iterable[WaterRecord]) -> bool:
    """Return whether the rain wets the soil; without an amount it may."""
    total: float | None = None
    for record in records:
        if record.amount_mm is None:
            return True
        total = add_amounts(total, record.amount_mm)
    return total is not None and total >= RAIN_MIN_MM


def explain(
    records: Iterable[WaterRecord],
    gaps: Iterable[WaterGap],
    low_at: datetime,
    at: datetime,
    *,
    began: tuple[str, datetime] | None = None,
) -> Cause:
    """
    Say what raised the soil moisture between ``low_at`` and ``at``.

    A sensor that reports rarely leaves a long time in which the water came,
    and all of it counts. ``began`` is the id of a record and the earliest time
    its rain can have begun, when that is before its start.
    """

    def start(record: WaterRecord) -> datetime:
        if began is not None and record.id == began[0]:
            return min(began[1], record.start)
        return record.start

    rain = [record for record in records if record.kind == "rain"]
    showers = [
        record
        for record in rain
        if start(record) - RAIN_EFFECT_BEFORE <= at
        and low_at <= record.end + RAIN_EFFECT_AFTER
    ]
    if showers:
        if not enough_rain(showers):
            return Cause("unclear", reason=REASON_LIGHT_RAIN)
        begun = [record for record in showers if record.start <= at]
        return Cause("rain", max(begun or showers, key=lambda item: item.start))
    if any(gap.start <= at and low_at <= gap.end for gap in gaps):
        return Cause("unclear", reason=REASON_NO_DATA)
    if enough_rain(
        record
        for record in rain
        if record.start <= at and low_at <= record.end + RAIN_UNCLEAR_AFTER
    ):
        return Cause("unclear", reason=REASON_AFTER_RAIN)
    return Cause("none")


class _Soil:
    """The latest values of one plant, and since when its soil is too wet."""

    def __init__(self) -> None:
        self._samples: deque[tuple[datetime, float]] = deque()
        self._soaked = False
        self._soaked_from: datetime | None = None
        self._soaked_to: datetime | None = None

    def add(self, now: datetime, value: float, maximum: float) -> None:
        if self._soaked:
            # The value before held until now.
            self._soaked_to = now
        self._soaked = value > maximum
        if self._soaked:
            if self._soaked_to is None or now - self._soaked_to >= TOO_WET_REST:
                self._soaked_from = now
            self._soaked_to = now
        if not self._samples or self._samples[-1][1] != value:
            self._samples.append((now, value))
        while len(self._samples) > 1 and now - self._samples[1][0] > _SAMPLES_KEPT:
            self._samples.popleft()

    @property
    def soaked(self) -> bool:
        return self._soaked

    def lowest(self, start: datetime, end: datetime) -> float | None:
        """Return the lowest value between two times, or the oldest known one."""
        values: list[float] = []
        for at, value in self._samples:
            if at <= start:
                values = [value]
            elif at <= end or not values:
                values.append(value)
        return min(values, default=None)

    def rest_limit(self, now: datetime) -> datetime | None:
        """Return the latest end of a rest, for soil that is or was too wet."""
        if (
            self._soaked_from is None
            or self._soaked_to is None
            or now - self._soaked_to >= TOO_WET_REST
        ):
            return None
        return self._soaked_from + TOO_WET_REST


class SoilWatch:
    """Compare the soil of the plants rain reaches with the rain."""

    def __init__(
        self,
        hass: HomeAssistant,
        manager: SmartPlantsManager,
        log: WaterLog,
        *,
        gaps: Callable[[str, datetime], list[WaterGap]],
        changed: Callable[[], None],
    ) -> None:
        self._hass = hass
        self._manager = manager
        self._log = log
        self._gaps = gaps
        self._changed = changed
        # plant id -> the controller that asks this watch.
        self._watched: dict[str, Any] = {}
        self._soils: dict[str, _Soil] = {}
        self._timers: dict[str, Callable[[], None]] = {}

    # --- Lifecycle ---------------------------------------------------------

    def start(self, plant_ids: Collection[str]) -> None:
        """Watch the plants, and judge the rises a restart interrupted."""
        for record in self._log.records:
            if record.reason != REASON_WAITING:
                continue
            if record.plants.keys().isdisjoint(plant_ids):
                self._log.remove(record.id)
            else:
                self._judge_later(record.id, dt_util.utcnow() + RISE_WAIT)
        self.watch(plant_ids, forget_alert=True)

    def watch(self, plant_ids: Collection[str], *, forget_alert: bool = False) -> None:
        """Watch exactly these plants from now on."""
        for plant_id in [*self._watched]:
            controller = self._manager.get_moisture_controller(plant_id)
            if plant_id not in plant_ids or controller is not self._watched[plant_id]:
                self._watched.pop(plant_id).set_water_watch(None)
                self._soils.pop(plant_id, None)
                self._drop_waiting(plant_id)
        for plant_id in plant_ids:
            if plant_id in self._watched:
                continue
            controller = self._manager.get_moisture_controller(plant_id)
            if controller is not None:
                self._watched[plant_id] = controller
                controller.set_water_watch(self, forget_alert=forget_alert)

    def close(self) -> None:
        """Stop; a rise that isn't judged yet stays in the log for later."""
        for unsub in self._timers.values():
            unsub()
        self._timers.clear()
        for controller in self._watched.values():
            controller.set_water_watch(None)
        self._watched.clear()
        self._soils.clear()

    def _drop_waiting(self, plant_id: str) -> None:
        for record in self._log.recent(plant_id, dt_util.utcnow() - _RECENT):
            if record.reason == REASON_WAITING:
                self._remove(record.id)

    def _remove(self, record_id: str) -> None:
        unsub = self._timers.pop(record_id, None)
        if unsub is not None:
            unsub()
        self._log.remove(record_id)

    # --- What the controllers tell and ask ---------------------------------

    def moisture_before(
        self, plant_id: str, moment: datetime, *, late: bool
    ) -> float | None:
        """
        Return the soil moisture from before rain that began at ``moment``.

        Rain is often reported after the soil already got wet. For a late
        amount the value now says nothing about the time before it.
        """
        soil = self._soils.get(plant_id)
        if soil is None or late:
            return None
        return soil.lowest(moment - RAIN_EFFECT_BEFORE, moment)

    def soil(
        self, plant_id: str, now: datetime, value: float, measured_at: datetime | None
    ) -> datetime | None:
        """Take a value; return until when it is no reason for Too wet."""
        maximum = self._maximum(plant_id)
        soil = self._soils.setdefault(plant_id, _Soil())
        soil.add(now, value, maximum)
        if measured_at is not None:
            self._measure(plant_id, now, value, measured_at)
        ends: list[datetime] = []
        for record in self._log.recent(plant_id, now - _RECENT):
            water = record.plants[plant_id]
            if water.quiet_until is not None:
                ends.append(water.quiet_until)
            elif self._may_rest(plant_id, water) and enough_rain(
                [record] if record.kind == "rain" else []
            ):
                # It rains or did just now; the rise may still come.
                ends.append(record.end + RAIN_EFFECT_AFTER)
        if not ends:
            return None
        end = max(ends)
        if (limit := soil.rest_limit(now)) is not None:
            end = min(end, limit)
        return end if end > now else None

    def _measure(
        self, plant_id: str, now: datetime, value: float, measured_at: datetime
    ) -> None:
        """Note on the rain of the last hours what it did to the soil."""
        records = self._log.recent(plant_id, measured_at - _RECENT)
        rain = explain(records, (), measured_at, measured_at).record
        if rain is None:
            return
        water = rain.plants[plant_id]
        before = water.moisture_before
        changes: dict[str, Any] = {}
        if measured_at > rain.end and (
            water.moisture_after is None or value > water.moisture_after
        ):
            changes = {"moisture_after": value, "moisture_after_at": measured_at}
        if (
            before is not None
            and value - before >= RAIN_RISE_POINTS
            and water.quiet_until is None
            and self._may_rest(plant_id, water)
        ):
            changes["quiet_until"] = now + TOO_WET_REST
        # Around a watering the soil doesn't show what the rain did.
        if changes and not self._watered_since(
            plant_id, rain.start - RAIN_EFFECT_AFTER
        ):
            self._log.update_plant(rain.id, plant_id, **changes)
            self._changed()

    def hold_rise(self, plant_id: str, rise: Rise) -> None:
        """Give a sudden rise to the rain, or wait whether rain is reported."""
        records = self._log.recent(plant_id, rise.low_at - _RECENT)
        cause = explain(records, self._gaps(plant_id, rise.at), rise.low_at, rise.at)
        water = PlantWater(
            moisture_before=rise.low,
            moisture_after=rise.value,
            moisture_after_at=rise.at,
        )
        if cause.record is not None:
            self._give_to_rain(plant_id, cause.record.id, water)
        elif not any(record.reason == REASON_WAITING for record in records):
            record = WaterRecord(
                id=new_id(),
                kind="unclear",
                start=rise.low_at,
                end=rise.at,
                reason=REASON_WAITING,
                plants={
                    plant_id: replace(
                        water,
                        quiet_until=(
                            rise.at + _WAIT_REST
                            if self._may_rest(plant_id, water)
                            else None
                        ),
                    )
                },
            )
            self._log.put(record)
            self._judge_later(record.id, rise.at + RISE_WAIT)
        self._changed()

    def _maximum(self, plant_id: str) -> float:
        controller = self._watched.get(plant_id)
        return 100.0 if controller is None else float(controller.config.moisture_max)

    def _may_rest(self, plant_id: str, water: PlantWater) -> bool:
        """Soil that was too wet before the water is no reason to wait."""
        before = water.moisture_before
        return before is None or before <= self._maximum(plant_id)

    def _plant(self, plant_id: str) -> PlantRecord | None:
        return self._manager.snapshot.plants.get(plant_id)

    def _watered_since(self, plant_id: str, start: datetime) -> bool:
        plant = self._plant(plant_id)
        return plant is not None and any(
            event.kind == "watering"
            and (occurred := dt_util.parse_datetime(event.occurred_at)) is not None
            and occurred >= start
            for event in plant.care_events
        )

    # --- Judging a rise ----------------------------------------------------

    def _judge_later(self, record_id: str, when: datetime) -> None:
        @callback
        def _judge(_now: datetime) -> None:
            self._timers.pop(record_id, None)
            record = self._log.get(record_id)
            if record is None:
                return
            for plant_id in record.plants:
                self._judge(plant_id, record, waited=True)
                self._refresh(plant_id)
            self._changed()

        self._timers[record_id] = async_track_point_in_time(self._hass, _judge, when)

    def _judge(
        self,
        plant_id: str,
        record: WaterRecord,
        *,
        began: tuple[str, datetime] | None = None,
        waited: bool = False,
        known_dry: bool = False,
    ) -> None:
        """
        Decide what an unclear record was; rain and waterings remove it.

        ``waited``: the wait for rain is over. ``known_dry``: a sensor that had
        no data came back, and it didn't rain meanwhile.
        """
        water = record.plants[plant_id]
        records = self._log.recent(plant_id, record.start - _RECENT)
        gaps = self._gaps(plant_id, dt_util.utcnow())
        cause = explain(records, gaps, record.start, record.end, began=began)
        if cause.record is not None:
            self._remove(record.id)
            self._give_to_rain(plant_id, cause.record.id, water)
            return
        if record.reason == REASON_WAITING:
            if not waited:
                return
        elif record.reason != REASON_NO_DATA or not known_dry or cause.reason:
            return
        controller = self._watched.get(plant_id)
        if controller is None or not controller.detects_waterings:
            # Without watering detection a rise is only looked at for the rain.
            self._remove(record.id)
        elif cause.reason is None:
            controller.count_as_watering(record.end)
            self._remove(record.id)
        else:
            self._ask(plant_id, record, cause.reason)

    def _ask(self, plant_id: str, record: WaterRecord, reason: str) -> None:
        """Keep a rise nobody can explain; one question a day is enough."""
        water = record.plants[plant_id]
        if self._may_rest(plant_id, water):
            water = replace(water, quiet_until=record.end + TOO_WET_REST)
        for other in self._log.recent(plant_id, record.end - _RECENT):
            known = other.plants[plant_id]
            if (
                other.id != record.id
                and is_open_question(other, known)
                and local_day(other.end) == local_day(record.end)
            ):
                self._remove(other.id)
                record = replace(record, start=other.start)
                water = replace(water, moisture_before=known.moisture_before)
        self._log.put(replace(record, reason=reason, plants={plant_id: water}))

    def _give_to_rain(self, plant_id: str, rain_id: str, rise: PlantWater) -> None:
        """Note on a rain record that it raised the soil moisture."""
        rain = self._log.get(rain_id)
        if rain is None or rise.moisture_after_at is None:
            return
        at = rise.moisture_after_at
        water = rain.plants[plant_id]
        lows = [
            value
            for value in (water.moisture_before, rise.moisture_before)
            if value is not None
        ]
        water = replace(water, moisture_before=min(lows, default=None))
        if at > rain.end:
            highs = [
                value
                for value in (water.moisture_after, rise.moisture_after)
                if value is not None
            ]
            water = replace(
                water, moisture_after=max(highs, default=None), moisture_after_at=at
            )
        if water.quiet_until is None and self._may_rest(plant_id, water):
            water = replace(water, quiet_until=at + TOO_WET_REST)
        self._log.put(replace(rain, plants={**rain.plants, plant_id: water}))

    def _refresh(self, plant_id: str) -> None:
        controller = self._watched.get(plant_id)
        if controller is not None:
            controller.refresh()

    # --- When the rain is known better -------------------------------------

    def rain_changed(
        self,
        plant_ids: Collection[str],
        *,
        began: tuple[str, datetime] | None = None,
        since: datetime | None = None,
        known_dry: bool = False,
    ) -> None:
        """Look again at what was written down before this rain was known."""
        now = dt_util.utcnow()
        since = now - _RECENT if since is None else since
        for plant_id in plant_ids:
            for record in self._log.recent(plant_id, since):
                water = record.plants[plant_id]
                if record.reason == REASON_WAITING or is_open_question(record, water):
                    self._judge(plant_id, record, began=began, known_dry=known_dry)
            self._replace_waterings(plant_id, since, began)
            soil = self._soils.get(plant_id)
            if soil is not None and soil.soaked:
                self._refresh(plant_id)

    def _replace_waterings(
        self, plant_id: str, since: datetime, began: tuple[str, datetime] | None
    ) -> None:
        """
        Take back detected waterings that were the rain's.

        A note or a photo shows that someone knows about the watering, so such
        an entry stays.
        """
        plant = self._plant(plant_id)
        if plant is None:
            return
        found: list[str] = []
        records: list[WaterRecord] | None = None
        for event in plant.care_events:
            if not is_untouched_detection(event):
                continue
            when = dt_util.parse_datetime(event.occurred_at)
            if when is None or when < since:
                continue
            if records is None:
                records = self._log.recent(plant_id, since - _RECENT)
            rain = explain(records, (), when, when, began=began).record
            if rain is None:
                continue
            found.append(event.id)
            self._give_to_rain(
                plant_id, rain.id, PlantWater(moisture_after_at=dt_util.as_utc(when))
            )
        if found:
            self._manager.take_back_detected_waterings(plant_id, found)


def is_open_question(record: WaterRecord, water: PlantWater) -> bool:
    """Return whether the user can still say what a rise was."""
    return (
        record.kind == "unclear"
        and record.reason != REASON_WAITING
        and water.answer is None
        and not water.hidden
    )


def is_untouched_detection(event: Any) -> bool:
    """Return whether Smart Plants alone wrote this watering."""
    return (
        event.kind == "watering"
        and event.provenance == "sensor"
        and event.note is None
        and not event.photos
    )
