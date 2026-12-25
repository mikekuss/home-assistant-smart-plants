"""A plant's rain as its care history shows it: one entry per local day."""

from __future__ import annotations

from collections.abc import Collection, Iterable
from datetime import date
from typing import Any

from .care import utc_timestamp
from .rain_reader import add_amounts, local_day
from .water import REASON_WAITING, PlantWater, WaterRecord
from .water_rules import RAIN_MIN_MM, RAIN_RISE_POINTS


def current_answer(water: PlantWater, care_event_ids: Collection[str]) -> str | None:
    """
    Return the user's answer for a rise.

    Deleting the watering it created takes the answer back as well.
    """
    if water.answer == "watering" and water.care_event_id not in care_event_ids:
        return None
    return water.answer


def plant_water_history(
    plant_id: str, records: Iterable[WaterRecord], care_event_ids: Collection[str]
) -> dict[str, Any]:
    """
    Return the rainy days and the open questions of one plant, newest first.

    Less than ``RAIN_MIN_MM`` on a day is not listed.
    """
    days: dict[date, list[WaterRecord]] = {}
    unclear: list[dict[str, Any]] = []
    for record in sorted(records, key=lambda item: item.start):
        water = record.plants[plant_id]
        if record.kind == "rain":
            days.setdefault(local_day(record.start), []).append(record)
        elif record.kind == "unclear" and record.reason != REASON_WAITING:
            answer = current_answer(water, care_event_ids)
            if answer == "rain":
                days.setdefault(local_day(record.end), []).append(record)
            elif answer is None:
                unclear.append(
                    {
                        "id": record.id,
                        "at": utc_timestamp(record.end),
                        "date": local_day(record.end).isoformat(),
                        "reason": record.reason,
                        "moisture_before": water.moisture_before,
                        "moisture_after": water.moisture_after,
                    }
                )
    rain = [
        entry
        for day in sorted(days, reverse=True)
        if (entry := _day(day, plant_id, days[day], care_event_ids)) is not None
    ]
    return {"rain": rain, "unclear": unclear[::-1]}


def last_rain(records: Iterable[WaterRecord]) -> dict[str, Any] | None:
    """
    Return the last day with rain, or ``None``.

    Rain from a sensor used before counts too; it is still in the histories.
    """
    seen = [
        record for record in records if record.kind == "rain" and record.amount_mm != 0
    ]
    if not seen:
        return None
    day = max(local_day(record.start) for record in seen)
    amount: float | None = None
    # Plants that were moved while it rained split a shower into records with
    # different plants; each record is rain of its own.
    for record in seen:
        if local_day(record.start) == day:
            amount = add_amounts(amount, record.amount_mm)
    return {"date": day.isoformat(), "amount_mm": amount}


def _day(
    day: date,
    plant_id: str,
    records: list[WaterRecord],
    care_event_ids: Collection[str],
) -> dict[str, Any] | None:
    amount: float | None = None
    for record in records:
        amount = add_amounts(amount, record.amount_mm)
    # Rain without an amount is listed; the sensor or the user says it rained.
    known = all(record.amount_mm is not None for record in records)
    if known and (amount is None or amount < RAIN_MIN_MM):
        return None
    before = after = None
    rise_id: str | None = None
    for record in records:
        water = record.plants[plant_id]
        if current_answer(water, care_event_ids) == "watering":
            continue
        # From before the first shower to after the last one that has a value.
        if water.moisture_after is not None:
            after = water.moisture_after
            low = water.moisture_before
            if low is None or after - low >= RAIN_RISE_POINTS:
                rise_id = record.id
        if before is None:
            before = water.moisture_before
    return {
        "date": day.isoformat(),
        "amount_mm": amount,
        "estimated": any(record.estimated for record in records),
        "late": any(record.late for record in records),
        "running": any(record.running for record in records),
        "moisture_before": before,
        "moisture_after": after,
        "rise_id": rise_id,
        "record_ids": [record.id for record in records],
    }
