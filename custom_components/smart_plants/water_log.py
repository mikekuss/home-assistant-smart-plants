"""The log of rain and irrigation in memory: showers, gaps, last readings."""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from dataclasses import replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from .rain_reader import RainStep, add_amounts, local_day
from .water import (
    LastReading,
    PlantWater,
    WaterGap,
    WaterRecord,
    WaterSource,
    new_id,
    whole_runs,
)
from .water_rules import (
    GAP_MIN,
    RAIN_RISE_POINTS,
    RECORD_MERGE_PAUSE,
    WATER_LOG_MAX_GAPS,
    WATER_LOG_MAX_RECORDS,
    WATER_LOG_RETENTION,
)

if TYPE_CHECKING:
    from .water_store import StoredWaterLog


def _while_it_goes_on(kind: str, water: PlantWater) -> PlantWater:
    """
    Forget the soil during the water: only a later value shows what it did.

    A rise during a run stays. Runs are short, and a sensor that keeps its value
    sends no other one afterwards.
    """
    before, after = water.moisture_before, water.moisture_after
    if (
        kind == "irrigation"
        and before is not None
        and after is not None
        and after - before >= RAIN_RISE_POINTS
    ):
        return water
    return replace(water, moisture_after=None, moisture_after_at=None)


class WaterLog:
    """Keep what arrived, oldest first, and answer for one plant."""

    def __init__(self, stored: StoredWaterLog) -> None:
        self._records = {
            record.id: record
            for record in sorted(stored.records, key=lambda item: item.start)
        }
        self._gaps = sorted(stored.gaps, key=lambda gap: gap.start)
        self.readings: dict[str, LastReading] = dict(stored.readings)
        # The newest record of each source, which more rain may continue.
        self._latest: dict[str, str] = {
            record.source_id: record.id
            for record in self._records.values()
            if record.source_id is not None
        }

    @property
    def records(self) -> tuple[WaterRecord, ...]:
        return tuple(self._records.values())

    @property
    def gaps(self) -> tuple[WaterGap, ...]:
        return tuple(self._gaps)

    def for_plant(self, plant_id: str) -> list[WaterRecord]:
        """Return what reached one plant and wasn't removed from its history."""
        return [
            record
            for record in self._records.values()
            if (water := record.plants.get(plant_id)) is not None and not water.hidden
        ]

    def recent(self, plant_id: str, since: datetime) -> list[WaterRecord]:
        """Return a plant's records that ended after ``since``, oldest first."""
        found: list[WaterRecord] = []
        for record in reversed(self._records.values()):
            # Records are kept in the order they came in, which is only roughly
            # the order of their times.
            if record.end < since - timedelta(days=1):
                break
            if record.end >= since and plant_id in record.plants:
                found.append(record)
        return found[::-1]

    def get(self, record_id: str) -> WaterRecord | None:
        return self._records.get(record_id)

    def put(self, record: WaterRecord) -> None:
        """Add a record, or replace the one with its id."""
        self._records[record.id] = record

    def update_plant(self, record_id: str, plant_id: str, **changes: Any) -> None:
        """Change what a record meant for one plant."""
        record = self._records[record_id]
        water = replace(record.plants[plant_id], **changes)
        self.put(replace(record, plants={**record.plants, plant_id: water}))

    def remove(self, record_id: str) -> None:
        self._records.pop(record_id, None)

    def add_step(
        self, source: WaterSource, step: RainStep, plants: Mapping[str, PlantWater]
    ) -> str | None:
        """
        Add a step within one day to the shower or run it belongs to, or start one.

        Returns the id of its record, or ``None`` when it reached no plant.

        ``plants`` are the plants it reached, with what is known from before it;
        a new record keeps that.
        """
        on_seconds: float | None = None
        if source.kind == "irrigation":
            on_seconds = (step.end - step.start).total_seconds()
        latest = self._records.get(self._latest.get(source.id, ""))
        if latest is not None and self._continues(latest, step, plants.keys()):
            self._records[latest.id] = replace(
                latest,
                end=max(latest.end, step.end),
                running=step.running,
                amount_mm=add_amounts(latest.amount_mm, step.amount_mm),
                estimated=latest.estimated or step.estimated,
                on_seconds=add_amounts(latest.on_seconds, on_seconds),
                long_run=latest.long_run or step.long_run,
                open_end=step.open_end,
                plants={
                    plant_id: _while_it_goes_on(source.kind, water)
                    for plant_id, water in latest.plants.items()
                },
            )
            self._mark_long(latest.id)
            return latest.id
        if latest is not None and latest.running:
            self._records[latest.id] = replace(latest, running=False)
        if not plants:
            return None
        record = WaterRecord(
            id=new_id(),
            kind=source.kind,
            start=step.start,
            end=step.end,
            source_id=source.id,
            source_name=source.name,
            running=step.running,
            amount_mm=add_amounts(None, step.amount_mm),
            estimated=step.estimated,
            late=step.late,
            on_seconds=on_seconds,
            long_run=step.long_run,
            open_end=step.open_end,
            plants=dict(plants),
        )
        self._records[record.id] = record
        self._latest[source.id] = record.id
        self._mark_long(record.id)
        return record.id

    def _mark_long(self, record_id: str) -> None:
        """Once a run is too long, so are its parts from before midnight."""
        record = self._records[record_id]
        if not record.long_run:
            return
        same = [
            item
            for item in self._records.values()
            if item.source_id == record.source_id
        ]
        for part in whole_runs(same)[record_id]:
            if not part.long_run:
                self._records[part.id] = replace(part, long_run=True)

    def goes_on(self, source_id: str, moment: datetime) -> bool:
        """Return whether water from a source ran right up to ``moment``."""
        latest = self._records.get(self._latest.get(source_id, ""))
        return latest is not None and moment <= latest.end

    @staticmethod
    def _continues(
        latest: WaterRecord, step: RainStep, plant_ids: Collection[str]
    ) -> bool:
        if latest.plants.keys() != set(plant_ids) or local_day(
            latest.start
        ) != local_day(step.start):
            return False
        if step.late == latest.late:
            return step.start - latest.end < RECORD_MERGE_PAUSE
        # When a late amount fell is only known roughly, when a watched shower
        # fell is known. After a short gap the late amount belongs to the
        # shower around it, whose times still hold; otherwise they stay apart.
        return step.late and step.end - latest.end < RECORD_MERGE_PAUSE

    def add_gap(self, source_id: str, start: datetime, end: datetime) -> bool:
        """Note that a source had no data; return whether it was worth noting."""
        if end - start < GAP_MIN:
            return False
        self._gaps.append(WaterGap(source_id, start, end))
        return True

    def end_running(
        self,
        source_ids: Collection[str] | None = None,
        *,
        keep: Collection[str] = (),
    ) -> None:
        """Close the running records, of the given sources or of all but some."""
        for record in list(self._records.values()):
            if (
                record.running
                and (source_ids is None or record.source_id in source_ids)
                and record.source_id not in keep
            ):
                self._records[record.id] = replace(record, running=False)

    def forget_plants(self, plant_ids: Collection[str]) -> bool:
        """Remove deleted plants; a record that reached only them goes too."""
        changed = False
        for record in list(self._records.values()):
            if record.plants.keys().isdisjoint(plant_ids):
                continue
            changed = True
            plants = {
                plant_id: water
                for plant_id, water in record.plants.items()
                if plant_id not in plant_ids
            }
            if plants:
                self._records[record.id] = replace(record, plants=plants)
            else:
                del self._records[record.id]
        return changed

    def plant_ids(self) -> set[str]:
        return {
            plant_id for record in self._records.values() for plant_id in record.plants
        }

    def forget_source(self, source_id: str) -> None:
        """Forget how a source was read. What it measured stays in the log."""
        self.end_running({source_id})
        self.readings.pop(source_id, None)
        self._latest.pop(source_id, None)
        self._gaps = [gap for gap in self._gaps if gap.source_id != source_id]

    def prune(self, now: datetime) -> bool:
        """Drop what is older than the log keeps."""
        oldest = now - WATER_LOG_RETENTION
        records = [record for record in self._records.values() if record.end >= oldest]
        records = records[-WATER_LOG_MAX_RECORDS:]
        gaps = [gap for gap in self._gaps if gap.end >= oldest][-WATER_LOG_MAX_GAPS:]
        if len(records) == len(self._records) and len(gaps) == len(self._gaps):
            return False
        self._records = {record.id: record for record in records}
        self._gaps = gaps
        return True

    def payload(self) -> dict[str, Any]:
        return {
            "records": [record.as_storage() for record in self._records.values()],
            "gaps": [gap.as_storage() for gap in self._gaps],
            "readings": {
                source_id: reading.as_storage()
                for source_id, reading in self.readings.items()
            },
        }

    def add_past_rain(
        self,
        source: WaterSource,
        steps: Iterable[RainStep],
        plants: Mapping[str, datetime],
    ) -> None:
        """Add rain from before the source was set up, for plants that existed."""
        # Another or the same sensor may have been set up before. Its rain is
        # still in the log, so only what fell after it is new.
        known_until = max(
            (record.end for record in self._records.values() if record.kind == "rain"),
            default=None,
        )
        for step in steps:
            if known_until is not None and step.start <= known_until:
                continue
            self.add_step(
                source,
                step,
                {
                    plant_id: PlantWater()
                    for plant_id, since in plants.items()
                    if since <= step.start
                },
            )
        # Runs of an irrigation may be newer, and ``recent`` stops at an old record.
        self._records = {
            record.id: record
            for record in sorted(self._records.values(), key=lambda item: item.start)
        }
