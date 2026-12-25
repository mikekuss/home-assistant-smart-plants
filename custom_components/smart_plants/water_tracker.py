"""
Watch the rain sensors and write what they measure into the water log.

Without a source this does nothing: no listener, no timer, no file. It never
writes a plant, so rain can't change a plant's revision, its care history or
its alerts.
"""

from __future__ import annotations

import asyncio
import logging
import math
from collections.abc import Callable, Collection, Iterable
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final

from homeassistant.components.sensor import (
    ATTR_STATE_CLASS,
    SensorDeviceClass,
    SensorStateClass,
)
from homeassistant.const import (
    ATTR_DEVICE_CLASS,
    ATTR_UNIT_OF_MEASUREMENT,
    EVENT_HOMEASSISTANT_STOP,
    STATE_OFF,
    STATE_ON,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
    UnitOfPrecipitationDepth,
    UnitOfVolumetricFlux,
)
from homeassistant.core import (
    Event,
    EventStateChangedData,
    EventStateReportedData,
    State,
    callback,
    split_entity_id,
)
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import (
    async_track_state_change_event,
    async_track_state_report_event,
    async_track_time_interval,
)
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import DistanceConverter, SpeedConverter

from .care import utc_timestamp
from .const import DOMAIN
from .events import PlantDeletedEvent, PlantEvent
from .models import SensorSource
from .rain_reader import (
    RainDay,
    RainReader,
    RainStep,
    counter_signs,
    local_day,
    rain_days,
    read_history,
    split_by_day,
)
from .roles import role_definitions
from .water import WaterGap, WaterRecord, WaterSource, new_id
from .water_effect import SoilWatch
from .water_history import plant_water_history
from .water_log import WaterLog
from .water_rules import GAP_MIN, RAIN_PREVIEW_DAYS, TICK_INTERVAL, TICKS_PER_SAVE
from .water_store import StoredWaterLog, WaterLogStore, WaterSourceStore

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .manager import SmartPlantsManager

_LOGGER = logging.getLogger(__name__)

_DEPTH_UNITS: Final = frozenset(UnitOfPrecipitationDepth)
_FLUX_UNITS: Final = frozenset(UnitOfVolumetricFlux)
_NO_DATA: Final = (STATE_UNAVAILABLE, STATE_UNKNOWN, "")
# The answers to "What does this sensor show?". Nothing can be read from a
# sum over the last hour or day, so that answer is a refusal.
ROLLING_SUM: Final = "rolling_sum"
RAIN_QUESTION: Final = ("counter", "report", ROLLING_SUM)

Samples = list[tuple[datetime, float | None]]


class UnsuitableSensorError(ValueError):
    """The entity can't tell when it rains; ``reason`` says why."""

    _MESSAGES: Final = {
        "not_found": "this entity doesn't exist",
        "own_entity": "this entity belongs to Smart Plants",
        "weather_forecast": "a weather entity shows a forecast, not measured rain",
        "not_a_rain_sensor": "this entity doesn't measure rain",
        "wrong_unit": "the unit of this sensor isn't one for rain",
        ROLLING_SUM: "a sum over the last hour or day can't be turned into amounts",
        "needs_answer": "it isn't clear what this sensor shows",
        "already_set_up": "a rain sensor is already set up",
        "plant_sensor": "this entity is assigned to a plant",
    }

    def __init__(self, reason: str) -> None:
        super().__init__(self._MESSAGES[reason])
        self.reason = reason


class WaterSourceNotFoundError(LookupError):
    """No source has this id."""


class WaterRecordNotFoundError(LookupError):
    """The plant has no such record, or it can't be answered."""


@dataclass(frozen=True, slots=True)
class RainCheck:
    """What Smart Plants makes of a rain sensor before it is set up."""

    # ``None`` when only the user can say it; see ``RAIN_QUESTION``.
    reading: str | None
    # The rain of the last days, oldest first; ``None`` without a history.
    days: list[RainDay] | None
    steps: tuple[RainStep, ...] = ()


def source_value(reading: str, state: State | None) -> float | None:
    """Return a state as millimetres, millimetres per hour, or 1 for wet."""
    if state is None or state.state in _NO_DATA:
        return None
    if reading == "wet":
        return {STATE_ON: 1.0, STATE_OFF: 0.0}.get(state.state)
    return _convert(
        reading, state.state, state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
    )


def _convert(reading: str, text: str, unit: str | None) -> float | None:
    try:
        value = float(text)
        if reading == "intensity":
            value = SpeedConverter.convert(
                value, unit, UnitOfVolumetricFlux.MILLIMETERS_PER_HOUR
            )
        else:
            value = DistanceConverter.convert(
                value, unit, UnitOfPrecipitationDepth.MILLIMETERS
            )
    except Exception:  # noqa: BLE001 - not a number, or a unit that isn't for rain
        return None
    return value if math.isfinite(value) and value >= 0 else None


class WaterTracker:
    """Own the sources and the log of a loaded manager."""

    def __init__(self, hass: HomeAssistant, manager: SmartPlantsManager) -> None:
        self._hass = hass
        self._manager = manager
        self._source_store = WaterSourceStore(hass)
        self._log_store = WaterLogStore(hass)
        self._sources: dict[str, WaterSource] = {}
        self._log: WaterLog | None = None
        self._soil: SoilWatch | None = None
        self._readers: dict[str, RainReader] = {}
        # source id -> the plants it reaches, kept so that rain up to a change
        # of the plants still goes to the plants from before it.
        self._reached: dict[str, frozenset[str]] = {}
        self._unsubs: list[Callable[[], None]] = []
        self._listeners: list[Callable[[], None]] = []
        self._ticks = 0
        self._running = False
        self._unsaved = False
        # Changes of the sources wait for each other, so none is lost.
        self._change_lock = asyncio.Lock()
        # Not the lock above: an answer writes a care entry, and delivering that
        # change may have to wait for a deleted plant that needs the other one.
        self._answer_lock = asyncio.Lock()
        self._unsub_stop: Callable[[], None] | None = None

    # --- Lifecycle ---------------------------------------------------------

    async def async_setup(self) -> None:
        """
        Load and start. An error here never keeps the plants from loading.

        Rain is then off until the next start, and both files stay as they are.
        """
        try:
            await self._async_load()
            self._start()
        except Exception:
            _LOGGER.exception(
                "Smart Plants could not start reading rain; the plants are not affected"
            )
            self._source_store.keep_file()
            self._log_store.keep_file()
            self._stop_watching()
            self._close_soil()
            self._running = False
            self._sources = {}
            self._readers = {}
            self._reached = {}
            self._log = WaterLog(StoredWaterLog())

    async def _async_load(self) -> None:
        self._sources = await self._source_store.async_load()
        self._log = WaterLog(await self._log_store.async_load())
        snapshot = self._manager.snapshot
        known = snapshot.plants.keys() | snapshot.archived_plants.keys()
        changed = self._log.forget_plants(self._log.plant_ids() - known)
        # A run that was going on when Home Assistant stopped ended there as
        # far as anyone knows; if it goes on, the next value continues it.
        self._log.end_running()
        if self._log.prune(dt_util.utcnow()) or changed:
            self._schedule_save()

    def _start(self) -> None:
        self._running = True
        self._unsub_stop = self._hass.bus.async_listen_once(
            EVENT_HOMEASSISTANT_STOP, self._on_stop
        )
        self._follow_renames()
        for source in self._sources.values():
            self._add_reader(source, resume=True)
        self._soil = SoilWatch(
            self._hass,
            self._manager,
            self.log,
            gaps=self._gaps_for,
            changed=self._on_log_changed,
        )
        self._soil.start(self._plants_with_rain())
        self._watch()

    def _close_soil(self) -> None:
        if self._soil is not None:
            self._soil.close()
            self._soil = None

    @callback
    def _on_stop(self, _event: Event[Any]) -> None:
        """Note how far the sensors were read; Home Assistant writes it out."""
        self._unsub_stop = None
        self._stop_watching()
        if self._sources:
            self._tick_all(dt_util.utcnow())
            self._schedule_save()

    async def async_close(self) -> None:
        """Write down that the sensors worked until now, and stop."""
        self._stop_watching()
        self._listeners.clear()
        if self._unsub_stop is not None:
            self._unsub_stop()
            self._unsub_stop = None
        if not self._running:
            return
        self._running = False
        self._tick_all(dt_util.utcnow())
        self._close_soil()
        # Also replaces a batched write, which must not come after the files
        # were removed together with the integration.
        if self._sources or self._unsaved:
            await self._log_store.async_save_now(self.log.payload())

    @property
    def log(self) -> WaterLog:
        if self._log is None:
            raise RuntimeError("the water log is not loaded")
        return self._log

    @property
    def sources(self) -> tuple[WaterSource, ...]:
        return tuple(self._sources.values())

    def has_data(self, source_id: str) -> bool:
        reader = self._readers.get(source_id)
        return reader is not None and reader.has_data

    def no_data_since(self, source_id: str) -> str | None:
        """Return the time of the last value of a sensor that has none now."""
        reader = self._readers.get(source_id)
        if reader is None or reader.has_data or reader.last is None:
            return None
        return utc_timestamp(reader.last.at)

    def is_missing(self, source: WaterSource) -> bool:
        """Whether the source's entity was removed from Home Assistant."""
        registry_id = source.entity.registry_id
        return (
            registry_id is not None
            and er.async_get(self._hass).async_get(registry_id) is None
        )

    def add_listener(self, listener: Callable[[], None]) -> Callable[[], None]:
        """Call ``listener`` when the sources or the log changed."""
        self._listeners.append(listener)

        def _remove() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return _remove

    def _notify(self) -> None:
        for listener in list(self._listeners):
            try:
                listener()
            except Exception:
                _LOGGER.exception("Smart Plants water listener raised")

    # --- Watching ----------------------------------------------------------

    def _watch(self) -> None:
        """Subscribe to the sources' entities; without sources, to nothing."""
        self._stop_watching()
        if not self._running or not self._sources:
            return
        entity_ids = {source.entity.entity_id for source in self._sources.values()}
        self._unsubs = [
            async_track_state_change_event(self._hass, entity_ids, self._on_change),
            # A sensor that repeats its value sends no change, but each repeat
            # is more rain for a sensor that reports the rain since the last.
            async_track_state_report_event(self._hass, entity_ids, self._on_report),
            async_track_time_interval(self._hass, self._on_tick, TICK_INTERVAL),
        ]

    def _stop_watching(self) -> None:
        for unsub in self._unsubs:
            unsub()
        self._unsubs = []

    def _add_reader(self, source: WaterSource, *, resume: bool) -> None:
        reader = RainReader(
            source.reading, self.log.readings.get(source.id) if resume else None
        )
        self._readers[source.id] = reader
        self._reached[source.id] = self._plants_reached(source)
        state = self._hass.states.get(source.entity.entity_id)
        if state is not None:
            self._observe(source, state, dt_util.utcnow())

    def _observe_current(self) -> None:
        for source in self._sources.values():
            state = self._hass.states.get(source.entity.entity_id)
            if state is not None:
                self._observe(source, state, dt_util.utcnow())

    @callback
    def _on_change(self, event: Event[EventStateChangedData]) -> None:
        self._on_state(event.data["entity_id"], event.data["new_state"])

    @callback
    def _on_report(self, event: Event[EventStateReportedData]) -> None:
        self._on_state(event.data["entity_id"], event.data["new_state"])

    def _on_state(self, entity_id: str, state: State | None) -> None:
        now = dt_util.utcnow() if state is None else state.last_reported
        for source in list(self._sources.values()):
            if source.entity.entity_id == entity_id:
                self._observe(source, state, now)

    def _observe(self, source: WaterSource, state: State | None, now: datetime) -> None:
        reader = self._readers[source.id]
        value = source_value(source.reading, state)
        if value is None:
            step = reader.drop_out(now)
        else:
            last, was_gap = reader.last, not reader.has_data
            step = reader.observe(now, value)
            if last is not None and was_gap:
                # A counter that goes on where it was has missed nothing: what
                # it added meanwhile is this step.
                known = (
                    source.reading == "counter"
                    and value >= last.value
                    and local_day(last.at) == local_day(now)
                )
                if not known:
                    self.log.add_gap(source.id, last.at, max(now, last.at))
                elif step is None and self._soil is not None:
                    self._soil.rain_changed(self._reached[source.id], known_dry=True)
        self._keep(source, reader, step)

    def _keep(
        self, source: WaterSource, reader: RainReader, step: RainStep | None
    ) -> None:
        before = self.log.readings.get(source.id)
        if reader.last is not None:
            self.log.readings[source.id] = reader.last
        if step is not None:
            self._add_step(source, step)
        elif before is not None and before.value == reader.last.value:  # type: ignore[union-attr]
            # Only the time moved on; that is saved with the next tick.
            return
        self._schedule_save()

    def _add_step(self, source: WaterSource, step: RainStep) -> None:
        reached = sorted(self._reached[source.id])
        for part in split_by_day(step):
            soil = self._soil
            record_id = self.log.add_rain(
                source,
                part,
                {
                    plant_id: None
                    if soil is None
                    else soil.moisture_before(plant_id, part.start, late=part.late)
                    for plant_id in reached
                },
            )
            if soil is not None and record_id is not None:
                soil.rain_changed(
                    reached,
                    began=None if part.earliest is None else (record_id, part.earliest),
                )
        self._notify()

    def _on_log_changed(self) -> None:
        self._schedule_save()
        self._notify()

    def _gaps_for(self, plant_id: str, now: datetime) -> list[WaterGap]:
        """Return the times in which nobody knows whether it rained on a plant."""
        source_ids = {
            source_id
            for source_id, reached in self._reached.items()
            if plant_id in reached and self._sources[source_id].kind == "rain"
        }
        gaps = [gap for gap in self.log.gaps if gap.source_id in source_ids]
        for source_id in source_ids:
            reader = self._readers[source_id]
            if reader.has_data:
                continue
            since = (
                self._sources[source_id].created_at
                if reader.last is None
                else reader.last.at
            )
            if now - since >= GAP_MIN:
                gaps.append(WaterGap(source_id, since, now))
        return gaps

    @callback
    def _on_tick(self, now: datetime) -> None:
        self._tick_all(now)
        self._ticks += 1
        if self._ticks % TICKS_PER_SAVE == 0:
            self.log.prune(now)
            self._schedule_save()

    def _tick_all(self, now: datetime) -> None:
        """Bring running rain and the time each sensor worked up to ``now``."""
        for source in self._sources.values():
            reader = self._readers.get(source.id)
            if reader is not None:
                self._keep(source, reader, reader.tick(now))

    def _schedule_save(self) -> None:
        self._unsaved = True
        self._log_store.async_schedule_save(self.log.payload)

    # --- Plants ------------------------------------------------------------

    def _plants_with_rain(self) -> frozenset[str]:
        return frozenset(
            plant_id
            for source_id, reached in self._reached.items()
            if self._sources[source_id].kind == "rain"
            for plant_id in reached
        )

    def _watch_soil(self) -> None:
        if self._soil is not None:
            self._soil.watch(self._plants_with_rain())

    def _plants_reached(self, source: WaterSource) -> frozenset[str]:
        return frozenset(
            plant.id
            for plant in self._manager.snapshot.plants.values()
            if source.reaches(plant)
        )

    async def async_handle_event(self, event: PlantEvent) -> None:
        """Follow a plant that was added, moved, paused, retired or deleted."""
        changed = {
            source.id: reached
            for source in self._sources.values()
            if (reached := self._plants_reached(source)) != self._reached[source.id]
        }
        if changed:
            self._tick_all(dt_util.utcnow())
            self._reached.update(changed)
        # Also without a change: the plant may have got a new controller.
        self._watch_soil()
        if isinstance(event, PlantDeletedEvent):
            await self.async_forget_plant(event.plant_id)

    async def async_forget_plant(self, plant_id: str) -> None:
        """Remove a plant that is gone for good; a retired one keeps its rain."""
        snapshot = self._manager.snapshot
        if plant_id in snapshot.plants or plant_id in snapshot.archived_plants:
            return
        if self.log.forget_plants({plant_id}):
            self._schedule_save()
        async with self._change_lock:
            kept = {
                source.id: replace(
                    source,
                    plant_ids=tuple(
                        item for item in source.plant_ids if item != plant_id
                    ),
                )
                for source in self._sources.values()
            }
            if kept != self._sources:
                await self._source_store.async_save(kept.values())
                self._sources = kept

    # --- What a plant's history shows and changes --------------------------

    def history(self, plant_id: str) -> dict[str, Any]:
        """Return a plant's rainy days and what nobody could explain."""
        return plant_water_history(
            plant_id, self.log.for_plant(plant_id), self._care_event_ids(plant_id)
        )

    def _care_event_ids(self, plant_id: str) -> frozenset[str]:
        plant = self._manager.snapshot.plants.get(plant_id)
        if plant is None:
            return frozenset()
        return frozenset(event.id for event in plant.care_events)

    def _plant_record(self, plant_id: str, record_id: str) -> WaterRecord:
        record = self.log.get(record_id)
        if record is None or plant_id not in record.plants:
            raise WaterRecordNotFoundError(record_id)
        return record

    async def async_answer(
        self, plant_id: str, record_id: str, answer: str | None
    ) -> None:
        """
        Say what a rise of the soil moisture was, or take that back.

        A watering becomes a normal care entry. Taking it back removes the
        entry again, unless someone added a note or a photo to it.
        """
        async with self._answer_lock:
            record = self._plant_record(plant_id, record_id)
            water = record.plants[plant_id]
            if record.kind == "rain" and answer not in (None, "watering"):
                raise WaterRecordNotFoundError(record_id)
            plant = self._manager.get_plant(plant_id)
            entry = next(
                (item for item in plant.care_events if item.id == water.care_event_id),
                None,
            )
            care_event_id = None if entry is None else entry.id
            if answer == "watering" and entry is None:
                when = record.end
                if record.kind == "rain" and water.moisture_after_at is not None:
                    when = water.moisture_after_at
                _, event = await self._manager.async_add_care_event(
                    plant_id,
                    expected_revision=None,
                    kind="watering",
                    occurred_at=dt_util.as_local(when).isoformat(),
                    payload={"note": None},
                )
                care_event_id = event.id
            elif answer != "watering":
                care_event_id = None
                if entry is not None and entry.note is None and not entry.photos:
                    await self._manager.async_delete_care_event(
                        plant_id, expected_revision=plant.revision, event_id=entry.id
                    )
            # The record can be gone meanwhile, for example with the plant.
            self._plant_record(plant_id, record_id)
            self.log.update_plant(
                record_id, plant_id, answer=answer, care_event_id=care_event_id
            )
        self._on_log_changed()

    def set_hidden(
        self, plant_id: str, record_ids: Collection[str], *, hidden: bool
    ) -> None:
        """Remove records from one plant's history, or bring them back."""
        for record_id in record_ids:
            self._plant_record(plant_id, record_id)
        for record_id in record_ids:
            self.log.update_plant(record_id, plant_id, hidden=hidden)
        self._on_log_changed()

    # --- Entity registry ---------------------------------------------------

    def _follow_renames(self) -> bool:
        """Use the current entity id of every registered entity."""
        registry = er.async_get(self._hass)
        renamed = False
        for source in list(self._sources.values()):
            changes: dict[str, Any] = {}
            for name in ("entity", "amount_entity"):
                entity = getattr(source, name)
                if entity is None or entity.registry_id is None:
                    continue
                entry = registry.async_get(entity.registry_id)
                if entry is not None and entry.entity_id != entity.entity_id:
                    changes[name] = SensorSource(entry.entity_id, entity.registry_id)
            if changes:
                self._sources[source.id] = replace(source, **changes)
                renamed = True
        return renamed

    async def async_handle_registry_change(self) -> None:
        """Follow a renamed entity, and tell listeners about a missing one."""
        if not self._sources:
            return
        async with self._change_lock:
            if self._follow_renames():
                self._watch()
                # The sensor may already have reported under its new name.
                self._observe_current()
                await self._source_store.async_save(self._sources.values())
        self._notify()

    # --- Setting up a rain sensor ------------------------------------------

    async def async_check_rain_sensor(
        self, entity_id: str, answer: str | None = None
    ) -> RainCheck:
        """
        Say how a sensor would be read, with the rain it saw lately.

        ``answer`` is the user's reply to ``RAIN_QUESTION``. Raises
        ``UnsuitableSensorError`` for an entity that can't be used.
        """
        state = self._rain_state(entity_id)
        now = dt_util.utcnow()
        reading: str | None
        if split_entity_id(entity_id)[0] == "binary_sensor":
            reading = "wet"
        elif (
            state.attributes.get(ATTR_DEVICE_CLASS)
            == SensorDeviceClass.PRECIPITATION_INTENSITY
        ):
            reading = "intensity"
        else:
            reading = None
        samples = await self._async_samples(entity_id, reading or "counter", state, now)
        if reading is None:
            reading = self._amount_reading(state, samples or [], answer)
        if samples is None or reading is None:
            return RainCheck(reading, None)
        steps = read_history(reading, samples, now)
        return RainCheck(reading, rain_days(steps), tuple(steps))

    def _rain_state(self, entity_id: str) -> State:
        """Return the entity's state if it is a kind of rain sensor."""
        entry = er.async_get(self._hass).async_get(entity_id)
        state = self._hass.states.get(entity_id)
        if state is None:
            raise UnsuitableSensorError("not_found")
        if entry is not None and entry.platform == DOMAIN:
            raise UnsuitableSensorError("own_entity")
        if self._is_plant_sensor(entity_id):
            # A leak sensor under a pot has the same device class as a sensor
            # that says whether it rains.
            raise UnsuitableSensorError("plant_sensor")
        domain = split_entity_id(entity_id)[0]
        device_class = state.attributes.get(ATTR_DEVICE_CLASS)
        if domain == "weather":
            raise UnsuitableSensorError("weather_forecast")
        if domain == "binary_sensor" and device_class == "moisture":
            return state
        units: frozenset[str] | None = None
        if device_class == SensorDeviceClass.PRECIPITATION:
            units = _DEPTH_UNITS
        elif device_class == SensorDeviceClass.PRECIPITATION_INTENSITY:
            units = _FLUX_UNITS
        if domain != "sensor" or units is None:
            raise UnsuitableSensorError("not_a_rain_sensor")
        if state.attributes.get(ATTR_UNIT_OF_MEASUREMENT) not in units:
            raise UnsuitableSensorError("wrong_unit")
        return state

    def _is_plant_sensor(self, entity_id: str) -> bool:
        """Return whether a plant uses the entity as one of its own sensors."""
        return any(
            source.entity_id == entity_id
            for plant in self._manager.snapshot.plants.values()
            for definition in role_definitions()
            if (config := definition.config_for(plant)) is not None
            for source in getattr(config, "sources", ())
        )

    @staticmethod
    def _amount_reading(
        state: State, samples: Samples, answer: str | None
    ) -> str | None:
        """
        Tell a counter from other amounts, or ask.

        The state class doesn't settle it: some integrations mark the rain of
        the day as a measurement, others a sum over 24 hours as a total. What
        the values did does, once it has rained.
        """
        signs = counter_signs(samples)
        if answer == ROLLING_SUM or (answer == "counter" and signs.rolling):
            raise UnsuitableSensorError(ROLLING_SUM)
        if answer is not None:
            return answer
        state_class = state.attributes.get(ATTR_STATE_CLASS)
        if state_class == SensorStateClass.TOTAL_INCREASING:
            if signs.rolling:
                raise UnsuitableSensorError(ROLLING_SUM)
            return "counter"
        return "counter" if signs.counter else None

    async def _async_samples(
        self, entity_id: str, reading: str, state: State, now: datetime
    ) -> Samples | None:
        """Return the entity's values of the last days from the recorder."""
        if "recorder" not in self._hass.config.components:
            return None
        from homeassistant.components.recorder import history  # noqa: PLC0415
        from homeassistant.helpers.recorder import get_instance  # noqa: PLC0415

        first_day = dt_util.start_of_local_day() - timedelta(days=RAIN_PREVIEW_DAYS - 1)
        start = dt_util.as_utc(first_day)
        try:
            states = await get_instance(self._hass).async_add_executor_job(
                lambda: history.state_changes_during_period(
                    self._hass, start, now, entity_id, include_start_time_state=True
                ).get(entity_id, [])
            )
        except Exception:
            _LOGGER.exception("Smart Plants could not read the rain history")
            return None
        samples = [
            (max(item.last_updated, start), source_value(reading, item))
            for item in states
        ]
        # The recorder writes with a delay, so the latest value may be missing.
        if not samples or samples[-1][0] < state.last_updated:
            samples.append((state.last_updated, source_value(reading, state)))
        return samples

    async def async_set_rain_source(
        self,
        entity_id: str,
        *,
        answer: str | None = None,
        excluded_plant_ids: Collection[str] = (),
        source_id: str | None = None,
    ) -> WaterSource:
        """
        Set up a rain sensor, or change the one with ``source_id``.

        A new sensor also gets the rain it saw during the last days, as the
        preview showed it. Another sensor for an existing source starts with
        its next value: its past would repeat what is already in the log.
        """
        async with self._change_lock:
            return await self._async_set_rain_source(
                entity_id, answer, excluded_plant_ids, source_id
            )

    async def _async_set_rain_source(
        self,
        entity_id: str,
        answer: str | None,
        excluded_plant_ids: Collection[str],
        source_id: str | None,
    ) -> WaterSource:
        old = None if source_id is None else self._require_source(source_id)
        if old is None and any(item.kind == "rain" for item in self._sources.values()):
            raise UnsuitableSensorError("already_set_up")
        same = old is not None and old.entity.entity_id == entity_id
        steps: Iterable[RainStep] = ()
        if old is not None and same and answer is None:
            reading, entity = old.reading, old.entity
        else:
            check = await self.async_check_rain_sensor(entity_id, answer)
            if check.reading is None:
                raise UnsuitableSensorError("needs_answer")
            entry = er.async_get(self._hass).async_get(entity_id)
            reading = check.reading
            entity = SensorSource(entity_id, None if entry is None else entry.id)
            steps = check.steps
        snapshot = self._manager.snapshot
        # The list the user picked from has no retired plants, so those keep
        # what was chosen for them before.
        excluded = dict.fromkeys(
            [
                *(item for item in excluded_plant_ids if item in snapshot.plants),
                *(
                    item
                    for item in (() if old is None else old.plant_ids)
                    if item in snapshot.archived_plants
                ),
            ]
        )
        now = dt_util.utcnow()
        source = WaterSource(
            id=new_id() if old is None else old.id,
            kind="rain",
            reading=reading,
            entity=entity,
            created_at=now if old is None else old.created_at,
            plant_ids=tuple(excluded),
        )
        await self._source_store.async_save(
            {**self._sources, source.id: source}.values()
        )
        self._tick_all(dt_util.utcnow())
        self._sources[source.id] = source
        if old is None:
            plants = self._manager.snapshot.plants
            self.log.add_past_rain(
                source,
                steps,
                {
                    plant_id: dt_util.parse_datetime(plants[plant_id].created_at) or now
                    for plant_id in self._plants_reached(source)
                },
            )
            if self._soil is not None:
                self._soil.rain_changed(
                    self._plants_reached(source),
                    since=now - timedelta(days=RAIN_PREVIEW_DAYS + 1),
                )
        if old is not None and same and reading == old.reading:
            self._reached[source.id] = self._plants_reached(source)
        else:
            if old is not None:
                self.log.forget_source(source.id)
            self._add_reader(source, resume=False)
        self._watch_soil()
        self._watch()
        self._schedule_save()
        self._notify()
        return source

    async def async_remove_source(self, source_id: str) -> None:
        """Stop reading a source. What it measured stays in the log."""
        async with self._change_lock:
            self._require_source(source_id)
            kept = {
                key: item for key, item in self._sources.items() if key != source_id
            }
            await self._source_store.async_save(kept.values())
            self._tick_all(dt_util.utcnow())
            self._sources = kept
        self._readers.pop(source_id, None)
        self._reached.pop(source_id, None)
        self.log.forget_source(source_id)
        self._watch_soil()
        self._watch()
        self._schedule_save()
        self._notify()

    def _require_source(self, source_id: str) -> WaterSource:
        source = self._sources.get(source_id)
        if source is None:
            raise WaterSourceNotFoundError(source_id)
        return source
