from datetime import timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import select

from ..db.models import Command, FeederMeter
from ..deps import get_rt, require_sim_token
from ..errors import ApiError
from ..orchestrator.state import eligible_devices
from ..runtime import Runtime
from ..schemas import EmergencyTrigger, MeterTick, SimTimeOverride
from ..services.queries import active_event, latest_meter
from ..timeutil import as_utc, iso_z, utcnow

router = APIRouter(tags=["grid"])

SOLAR_CAPACITY_KW = 180.0
WIND_CAPACITY_KW = 120.0


@router.post("/grid/meter", status_code=202, dependencies=[Depends(require_sim_token)])
def post_meter(body: MeterTick, rt: Runtime = Depends(get_rt)) -> dict:
    feeder_id = body.feeder_id or rt.settings.feeder_id
    if body.solar_kw is not None or body.wind_kw is not None:
        solar_kw = round(max(0.0, float(body.solar_kw or 0.0)), 4)
        wind_kw = round(max(0.0, float(body.wind_kw or 0.0)), 4)
        clean_supply_kw = round(solar_kw + wind_kw, 4)
    else:
        clean_supply_kw = round(max(0.0, float(body.clean_supply_kw)), 4)
        solar_kw = clean_supply_kw
        wind_kw = 0.0

    demand_kw = round(max(0.0, float(body.demand_kw)), 4)
    if rt.emergency.active:
        rt.emergency.clean_supply_kw = round(clean_supply_kw, 2)
        base_demand = rt.emergency.initial_demand_kw + rt.emergency.additional_demand_kw
        effective_demand = max(0.0, base_demand - rt.emergency.actual_reduction_kw)
        demand_kw = round(effective_demand, 4)
        rt.emergency.remaining_gap_kw = round(max(0.0, demand_kw - clean_supply_kw), 2)

    gap = round(max(0.0, demand_kw - clean_supply_kw), 4)
    with rt.session() as s:
        s.add(
            FeederMeter(
                feeder_id=feeder_id,
                ts=as_utc(body.ts),
                demand_kw=demand_kw,
                clean_supply_kw=clean_supply_kw,
                solar_kw=solar_kw,
                wind_kw=wind_kw,
                max_import_kw=body.max_import_kw,
                gap_kw=gap,
            )
        )
        s.commit()
    return {
        "status": "accepted",
        "feeder_id": feeder_id,
        "ts": iso_z(body.ts),
        "demand_kw": demand_kw,
        "solar_kw": solar_kw,
        "wind_kw": wind_kw,
        "clean_supply_kw": clean_supply_kw,
        "gap_kw": gap,
    }


@router.get("/grid/status")
def grid_status(rt: Runtime = Depends(get_rt)) -> dict:
    feeder_id = rt.settings.feeder_id
    with rt.session() as s:
        meter = latest_meter(s, feeder_id)
        sim_time = as_utc(meter.ts) if meter else utcnow()
        devices = eligible_devices(s, rt.settings, feeder_id, sim_time, ignore_daily_limit=True)
        available_flex_kw = round(sum(float(d["flex_capacity_kw"]) for d in devices), 2)
        active = active_event(s, feeder_id)
        if meter is None:
            return {
                "feeder_id": feeder_id,
                "ts": None,
                "demand_kw": 0.0,
                "solar_kw": 0.0,
                "wind_kw": 0.0,
                "clean_supply_kw": 0.0,
                "gap_kw": 0.0,
                "solar_capacity_kw": SOLAR_CAPACITY_KW,
                "wind_capacity_kw": WIND_CAPACITY_KW,
                "available_flex_kw": available_flex_kw,
                "active_event_id": active.id if active else None,
                "emergency": rt.emergency.to_dict(),
                "sim_hour_override": rt.sim_hour_override,
            }
        solar_kw = meter.solar_kw if (meter.solar_kw or meter.wind_kw) else meter.clean_supply_kw
        wind_kw = meter.wind_kw
        clean_supply_kw = round(solar_kw + wind_kw, 2)
        gap_kw = round(max(0.0, meter.demand_kw - clean_supply_kw), 2)
        return {
            "feeder_id": feeder_id,
            "ts": iso_z(meter.ts),
            "demand_kw": round(meter.demand_kw, 2),
            "solar_kw": round(solar_kw, 2),
            "wind_kw": round(wind_kw, 2),
            "clean_supply_kw": clean_supply_kw,
            "gap_kw": gap_kw,
            "solar_capacity_kw": SOLAR_CAPACITY_KW,
            "wind_capacity_kw": WIND_CAPACITY_KW,
            "available_flex_kw": available_flex_kw,
            "active_event_id": active.id if active else None,
            "emergency": rt.emergency.to_dict(),
            "sim_hour_override": rt.sim_hour_override,
        }


@router.get("/grid/sim-config")
def get_sim_config(rt: Runtime = Depends(get_rt)) -> dict:
    return {
        "sim_hour_override": rt.sim_hour_override,
        "sim_reset_counter": rt.sim_reset_counter,
        "solar_capacity_kw": SOLAR_CAPACITY_KW,
        "wind_capacity_kw": WIND_CAPACITY_KW,
    }


@router.post("/grid/sim-time")
def set_sim_time(body: SimTimeOverride, rt: Runtime = Depends(get_rt)) -> dict:
    rt.sim_hour_override = body.hour
    rt.bus.publish("sim_time_updated", {"sim_hour_override": body.hour})
    return {"status": "ok", "sim_hour_override": rt.sim_hour_override}


@router.post("/grid/emergency", status_code=201)
def trigger_emergency(body: EmergencyTrigger, rt: Runtime = Depends(get_rt)) -> dict:
    feeder_id = rt.settings.feeder_id
    orchestrator = rt.orchestrator
    if orchestrator is None:
        raise ApiError("ORCHESTRATOR_OFF", "orchestrator is not running", 503)

    if rt.emergency.active:
        raise ApiError("EMERGENCY_ACTIVE", "an emergency simulation is already active", 409)

    with orchestrator.lock, rt.session() as s:
        if active_event(s, feeder_id) is not None:
            raise ApiError("EVENT_ACTIVE", "a dispatch event is already active on this feeder", 409)

        meter = latest_meter(s, feeder_id)
        if meter is None:
            raise ApiError("NO_METER_DATA", "no feeder meter data yet; start the simulator first", 409)

        sim_time = as_utc(meter.ts) + timedelta(seconds=1)
        initial_demand = round(float(meter.demand_kw), 2)
        additional_demand = round(float(body.additional_demand_kw), 2)
        surged_demand = round(initial_demand + additional_demand, 2)
        solar_kw = meter.solar_kw if (meter.solar_kw or meter.wind_kw) else meter.clean_supply_kw
        wind_kw = meter.wind_kw
        clean_supply_kw = round(solar_kw + wind_kw, 2)
        gap_kw = round(max(0.0, surged_demand - clean_supply_kw), 2)

        devices = eligible_devices(s, rt.settings, feeder_id, sim_time, ignore_daily_limit=True)
        available_flex_kw = round(sum(float(d["flex_capacity_kw"]) for d in devices), 2)

        surged_meter = FeederMeter(
            feeder_id=feeder_id,
            ts=sim_time,
            demand_kw=surged_demand,
            clean_supply_kw=clean_supply_kw,
            solar_kw=solar_kw,
            wind_kw=wind_kw,
            max_import_kw=meter.max_import_kw or rt.settings.feeder_max_import_kw,
            gap_kw=gap_kw,
        )
        s.add(surged_meter)
        s.commit()

        rt.emergency.active = True
        rt.emergency.status = "stressed"
        rt.emergency.initial_demand_kw = initial_demand
        rt.emergency.additional_demand_kw = additional_demand
        rt.emergency.clean_supply_kw = clean_supply_kw
        rt.emergency.available_flex_kw = available_flex_kw
        rt.emergency.requested_reduction_kw = 0.0
        rt.emergency.actual_reduction_kw = 0.0
        rt.emergency.remaining_gap_kw = gap_kw
        rt.emergency.started_at = iso_z(sim_time)
        rt.emergency.phase = "GRID STRESS DETECTED — selecting eligible flexible devices"
        rt.emergency.trimmed_by_blast_limit = False

        event = orchestrator.start_event(
            s, gap_kw, sim_time, surged_meter, body.duration_min, ignore_daily_limit=True
        )
        if event is None:
            rt.emergency.status = "active"
            rt.emergency.phase = "GRID STRESS DETECTED — no eligible flexible devices available"
        else:
            rt.emergency.event_id = event.id
            cmds = s.scalars(
                select(Command).where(Command.event_id == event.id, Command.action != "restore")
            ).all()
            rt.emergency.requested_reduction_kw = round(sum(float(c.target_kw) for c in cmds), 2)
            rt.emergency.trimmed_by_blast_limit = bool(
                event.plan_json.get("trimmed_by_blast_limit", False)
            )
            rt.emergency.status = "dispatching"
            rt.emergency.phase = (
                f"Dispatch commands sent to {len(cmds)} devices — awaiting simulator acknowledgement"
            )

        snapshot = rt.emergency.to_dict()

    rt.bus.publish(
        "tick",
        {
            "sim_time": iso_z(sim_time),
            "demand_kw": surged_demand,
            "solar_kw": round(solar_kw, 2),
            "wind_kw": round(wind_kw, 2),
            "clean_supply_kw": clean_supply_kw,
            "current_gap_kw": gap_kw,
            "emergency": snapshot,
        },
    )
    rt.bus.publish("emergency_updated", snapshot)
    return snapshot


@router.post("/grid/emergency/reset")
def reset_emergency(rt: Runtime = Depends(get_rt)) -> dict:
    from ..db.models import Event

    feeder_id = rt.settings.feeder_id
    orchestrator = rt.orchestrator
    with rt.session() as s:
        active_events = s.scalars(
            select(Event).where(Event.feeder_id == feeder_id, Event.status == "active")
        ).all()
        meter = latest_meter(s, feeder_id)
        for event in active_events:
            if orchestrator is not None:
                sim_time = as_utc(meter.ts) + timedelta(seconds=1) if meter else as_utc(event.started_at)
                orchestrator.cancel(s, event, sim_time)
            else:
                event.status = "failed"
                s.commit()
    rt.emergency.reset()
    snapshot = rt.emergency.to_dict()
    rt.bus.publish("emergency_updated", snapshot)
    return snapshot
