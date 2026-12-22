from datetime import datetime
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import Settings
from ..db.models import Command, Device, Event, FeederMeter
from ..engines.stubs import DISRUPTION
from ..proof.flex import Sample
from ..runtime import Runtime
from ..services.queries import latest_readings, meter_history, readings_before
from ..timeutil import as_utc, iso_z
from ..trust.signing import sign_message


def history_rows(rows: list[FeederMeter]) -> list[dict[str, Any]]:
    return [
        {
            "ts": iso_z(r.ts),
            "gap_kw": r.gap_kw,
            "demand_kw": r.demand_kw,
            "clean_supply_kw": r.clean_supply_kw,
            "solar_kw": r.clean_supply_kw,
            "wind_kw": 0.0,
            "base_load_kw": r.demand_kw,
        }
        for r in rows
    ]


def events_today(s: Session, device_id: str, sim_time: datetime) -> int:
    day = as_utc(sim_time).date()
    events = s.scalars(
        select(Event)
        .join(Command, Command.event_id == Event.id)
        .where(Command.device_id == device_id, Command.action != "restore")
    ).all()
    return len({e.id for e in events if as_utc(e.started_at).date() == day})


def eligible_devices(
    s: Session,
    settings: Settings,
    feeder_id: str,
    sim_time: datetime,
    ignore_daily_limit: bool = False,
) -> list[dict[str, Any]]:
    devices = s.scalars(
        select(Device).where(
            Device.feeder_id == feeder_id, Device.status == "active", Device.opt_in.is_(True)
        )
    ).all()
    latest = latest_readings(s, [d.id for d in devices])
    out: list[dict[str, Any]] = []
    for d in devices:
        reading = latest.get(d.id)
        if reading is None or d.trust_score < settings.min_trust or reading.flex_capacity_kw <= 0:
            continue
        if not ignore_daily_limit and events_today(s, d.id, sim_time) >= settings.max_events_per_day:
            continue
        hours = None
        if d.last_flex_at is not None:
            hours = max(0.0, (as_utc(sim_time) - as_utc(d.last_flex_at)).total_seconds() / 3600.0)
        recency = 1.0 if hours is None else 1.0 + 1.0 / (hours + 1.0)
        out.append(
            {
                "device_id": d.id,
                "type": d.type,
                "kw": reading.kw,
                "flex_capacity_kw": reading.flex_capacity_kw,
                "max_flex_kw": reading.flex_capacity_kw,
                "cost": round(DISRUPTION.get(d.type, 2.0) * recency, 6),
                "rated_kw": d.rated_kw,
                "trust_score": d.trust_score,
                "hours_since_last_flex": hours,
            }
        )
    return out


def snapshot_baselines(
    rt: Runtime,
    s: Session,
    event_id: str,
    feeder_id: str,
    device_ids: list[str],
    sim_time: datetime,
) -> dict[str, Any]:
    window = rt.settings.baseline_window
    meters = meter_history(s, feeder_id, window)
    feeder_demand = sum(m.demand_kw for m in meters) / len(meters) if meters else 0.0
    devices: dict[str, Any] = {}
    for device_id in device_ids:
        rows = readings_before(s, device_id, sim_time, window)
        if not rows:
            latest_map = latest_readings(s, [device_id])
            if device_id in latest_map:
                rows = [latest_map[device_id]]
        if not rows:
            continue
        baseline_kw = sum(r.kw for r in rows) / len(rows)
        body = {
            "event_id": event_id,
            "device_id": device_id,
            "baseline_kw": round(baseline_kw, 6),
            "samples": len(rows),
        }
        devices[device_id] = {
            "baseline_kw": body["baseline_kw"],
            "samples": len(rows),
            "low_confidence": len(rows) < 5,
            "signature": sign_message(body, rt.backend_key.seed),
        }
    return {"feeder": {"demand_kw": round(feeder_demand, 6), "samples": len(meters)}, "devices": devices}


def samples_from(rows: list[Any]) -> list[Sample]:
    return [Sample(ts=r.ts, kw=r.kw) for r in rows]


def feeder_samples(rows: list[FeederMeter]) -> list[Sample]:
    return [Sample(ts=r.ts, kw=r.demand_kw) for r in rows]


def meters_between(s: Session, feeder_id: str, start: datetime, end: datetime) -> list[FeederMeter]:
    return list(
        s.scalars(
            select(FeederMeter)
            .where(FeederMeter.feeder_id == feeder_id, FeederMeter.ts >= start, FeederMeter.ts <= end)
            .order_by(FeederMeter.ts, FeederMeter.id)
        ).all()
    )


def optional_float(value: Any) -> Optional[float]:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None
