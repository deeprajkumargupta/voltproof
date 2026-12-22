import asyncio
import logging
import sys
import threading
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Optional

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

_REPO_ROOT = str(Path(__file__).resolve().parents[3])
if _REPO_ROOT not in sys.path:
    sys.path.insert(0, _REPO_ROOT)

from backend.forecast.predict import get_forecast
from backend.optimizer.solve import optimize_dispatch
from backend.proof.hashing import build_proof
from backend.security.anomaly import check_fake_flex
from chain_client.client import submit_proof

from ..db.models import Command, Device, Event, FeederMeter, Nonce, Proof
from ..proof.flex import integrate_kwh
from ..proof.hashing import device_hash, proof_hash, reading_leaf
from ..proof.merkle import merkle_root
from ..runtime import Runtime
from ..security.anomaly import record_anomaly
from ..security.trust_score import penalize
from ..services.commands import issue_command
from ..services.queries import active_event, latest_meter, meter_history, readings_between
from ..timeutil import as_utc, iso_z, utcnow
from .state import (
    eligible_devices,
    feeder_samples,
    history_rows,
    meters_between,
    samples_from,
    snapshot_baselines,
)

log = logging.getLogger("voltproof.orchestrator")


class Orchestrator:
    def __init__(self, rt: Runtime) -> None:
        self.rt = rt
        self.lock = threading.RLock()
        self.last_meter_id = 0
        self.last_forecast: Optional[dict[str, Any]] = None

    def reset(self) -> None:
        with self.lock:
            self.last_meter_id = 0
            self.last_forecast = None

    def tick(self) -> dict[str, Any]:
        with self.lock:
            rt = self.rt
            feeder_id = rt.settings.feeder_id
            with rt.session() as s:
                s.execute(delete(Nonce).where(Nonce.seen_at < utcnow() - timedelta(hours=1)))
                s.commit()
                meter = latest_meter(s, feeder_id)
                if meter is None or meter.id <= self.last_meter_id:
                    return {"status": "idle"}
                self.last_meter_id = meter.id
                sim_time = as_utc(meter.ts)
                solar_val = meter.solar_kw if (meter.solar_kw or meter.wind_kw) else meter.clean_supply_kw
                wind_val = meter.wind_kw
                clean_val = round(solar_val + wind_val, 2)
                gap_val = round(max(0.0, meter.demand_kw - clean_val), 2)
                tick_payload = {
                    "sim_time": iso_z(sim_time),
                    "current_gap_kw": gap_val,
                    "demand_kw": meter.demand_kw,
                    "clean_supply_kw": clean_val,
                    "solar_kw": round(solar_val, 2),
                    "wind_kw": round(wind_val, 2),
                }
                if rt.emergency.active:
                    tick_payload["emergency"] = rt.emergency.to_dict()
                rt.bus.publish("tick", tick_payload)
                history = history_rows(meter_history(s, feeder_id, 120))
                if len(history) < rt.settings.min_history:
                    forecast = {"status": "insufficient_history", "points": []}
                elif rt.engines.sources.get("forecast") == "m3" and rt.engines.forecast is get_forecast:
                    forecast = get_forecast(history)
                else:
                    forecast = rt.engines.forecast(history)
                points = list(forecast.get("points") or [])
                self.last_forecast = {
                    "feeder_id": feeder_id,
                    "made_at": iso_z(sim_time),
                    "status": forecast.get("status", "ok"),
                    "points": points,
                }
                rt.bus.publish("forecast", self.last_forecast)
                event = active_event(s, feeder_id)
                if event is not None:
                    end_time = as_utc(event.started_at) + timedelta(minutes=event.duration_min)
                    if sim_time >= end_time:
                        self.settle(s, event, sim_time)
                        return {"status": "settled", "event_id": event.id}
                    return {"status": "event_active", "event_id": event.id}
                if not points:
                    return {"status": "no_forecast"}
                peak = max(float(p["predicted_gap_kw"]) for p in points)
                if peak < rt.settings.gap_trigger_kw:
                    return {"status": "no_dip"}
                horizon = max(points, key=lambda p: float(p["predicted_gap_kw"]))["horizon_min"]
                rt.bus.publish(
                    "dip_detected",
                    {"feeder_id": feeder_id, "predicted_gap_kw": peak, "horizon_min": horizon},
                )
                created = self.start_event(s, peak, sim_time, meter)
                if created is None:
                    return {"status": "no_plan"}
                return {"status": "event_started", "event_id": created.id}

    def start_event(
        self,
        s: Session,
        target_kw: float,
        sim_time: datetime,
        meter: FeederMeter,
        duration_min: Optional[int] = None,
        ignore_daily_limit: bool = False,
    ) -> Optional[Event]:
        rt = self.rt
        feeder_id = meter.feeder_id
        devices = eligible_devices(
            s, rt.settings, feeder_id, sim_time, ignore_daily_limit=ignore_daily_limit
        )
        if not devices:
            log.info("no eligible devices for feeder %s", feeder_id)
            return None
        capacity = {d["device_id"]: float(d["flex_capacity_kw"]) for d in devices}
        if rt.engines.sources.get("optimize") == "m3" and rt.engines.optimize is optimize_dispatch:
            raw_plan = optimize_dispatch(target_kw, devices)
        else:
            raw_plan = rt.engines.optimize(target_kw, devices)
        plan: list[dict[str, Any]] = []
        for item in raw_plan:
            device_id = item.get("device_id")
            amount = float(item.get("target_kw", 0.0))
            if device_id not in capacity or amount <= 0:
                continue
            plan.append(
                {
                    "device_id": device_id,
                    "action": item.get("action", "reduce"),
                    "target_kw": round(min(amount, capacity[device_id]), 6),
                }
            )
        if not plan:
            return None
        feeder_max = meter.max_import_kw or rt.settings.feeder_max_import_kw
        capped = [
            {**c, "target_kw": min(float(c["target_kw"]), capacity[c["device_id"]])}
            for c in rt.engines.blast_cap(plan, feeder_max_kw=feeder_max)
            if c.get("device_id") in capacity
        ]
        if not capped:
            return None
        trimmed = (
            len(capped) < len(plan)
            or sum(c["target_kw"] for c in capped) < sum(c["target_kw"] for c in plan) - 1e-9
        )
        count = s.scalar(select(func.count()).select_from(Event)) or 0
        event_id = f"EVT-{as_utc(sim_time).year}-{count + 1:04d}"
        baselines = snapshot_baselines(rt, s, event_id, feeder_id, [c["device_id"] for c in capped], sim_time)
        capped = [c for c in capped if c["device_id"] in baselines["devices"]]
        if not capped:
            return None
        event = Event(
            id=event_id,
            feeder_id=feeder_id,
            started_at=as_utc(sim_time),
            duration_min=duration_min or rt.settings.event_duration_min,
            target_reduction_kw=float(target_kw),
            status="active",
            plan_json={"items": capped, "trimmed_by_blast_limit": trimmed},
            baseline_json=baselines,
        )
        s.add(event)
        s.flush()
        for item in capped:
            command = issue_command(
                s, rt, event_id, item["device_id"], item["action"], item["target_kw"], sim_time
            )
            device = s.get(Device, item["device_id"])
            if device is not None:
                device.last_flex_at = as_utc(sim_time)
            rt.bus.publish(
                "command_sent",
                {
                    "command_id": command.id,
                    "device_id": command.device_id,
                    "action": command.action,
                    "target_kw": command.target_kw,
                },
            )
        s.commit()
        rt.bus.publish(
            "plan_created",
            {
                "event_id": event_id,
                "feeder_id": feeder_id,
                "target_reduction_kw": float(target_kw),
                "items": capped,
                "trimmed_by_blast_limit": trimmed,
            },
        )
        rt.bus.publish("event_status", {"event_id": event_id, "status": "active"})
        return event

    def issue_restores(self, s: Session, event: Event, sim_time: datetime) -> None:
        devices = s.scalars(
            select(Command.device_id)
            .where(Command.event_id == event.id, Command.action != "restore")
            .distinct()
        ).all()
        for device_id in devices:
            command = issue_command(s, self.rt, event.id, device_id, "restore", 0.0, sim_time)
            self.rt.bus.publish(
                "command_sent",
                {"command_id": command.id, "device_id": device_id, "action": "restore", "target_kw": 0.0},
            )

    def cancel(self, s: Session, event: Event, sim_time: datetime) -> None:
        with self.lock:
            self.issue_restores(s, event, sim_time)
            event.status = "failed"
            event.ended_at = as_utc(sim_time)
            s.commit()
            self.rt.bus.publish("event_status", {"event_id": event.id, "status": "failed"})

    def settle(self, s: Session, event: Event, sim_time: datetime) -> None:
        rt = self.rt
        event.status = "settling"
        event.ended_at = as_utc(sim_time)
        self.issue_restores(s, event, sim_time)
        s.commit()
        rt.bus.publish("event_status", {"event_id": event.id, "status": "settling"})
        start = as_utc(event.started_at)
        end = as_utc(sim_time)
        baselines = event.baseline_json.get("devices", {})
        per_device: dict[str, dict[str, Any]] = {}
        reported_drop = 0.0
        for device_id, base in baselines.items():
            rows = readings_between(s, device_id, start, end)
            if len(rows) < 2:
                continue
            actual_kwh, hours = integrate_kwh(samples_from(rows))
            if hours <= 0:
                continue
            baseline_kw = float(base["baseline_kw"])
            mean_actual = actual_kwh / hours
            reported_drop += max(0.0, baseline_kw - mean_actual)
            per_device[device_id] = {
                "rows": rows,
                "actual_kwh": actual_kwh,
                "baseline_kwh": baseline_kw * hours,
                "hours": hours,
                "baseline_sig": base["signature"],
            }
        meters = meters_between(s, event.feeder_id, start, end)
        base_demand = float(event.baseline_json.get("feeder", {}).get("demand_kw", 0.0))
        actual_drop = 0.0
        if len(meters) >= 2:
            kwh, hours = integrate_kwh(feeder_samples(meters))
            if hours > 0:
                actual_drop = max(0.0, base_demand - kwh / hours)
        event.achieved_reduction_kw = round(actual_drop, 6)
        if rt.engines.sources.get("check_fake_flex") == "m3" and rt.engines.check_fake_flex is check_fake_flex:
            fake = reported_drop > 0 and bool(check_fake_flex(reported_drop, actual_drop))
        else:
            fake = reported_drop > 0 and bool(rt.engines.check_fake_flex(reported_drop, actual_drop))
        events_out: list[tuple[str, dict[str, Any]]] = []
        for device_id, data in per_device.items():
            if s.scalar(
                select(func.count())
                .select_from(Proof)
                .where(Proof.event_id == event.id, Proof.device_id == device_id)
            ):
                continue
            device = s.get(Device, device_id)
            if device is None:
                continue
            flex_kwh = max(0.0, data["baseline_kwh"] - data["actual_kwh"])
            over_limit = flex_kwh > device.rated_kw * data["hours"] * 1.1 + 1e-9
            if flex_kwh <= 0 and not fake:
                continue
            rows = data["rows"]
            root = merkle_root([reading_leaf(r.raw_json) for r in rows])
            m3_proof = build_proof(
                event.id,
                device_id,
                round(data["baseline_kwh"], 6),
                round(data["actual_kwh"], 6),
                iso_z(rows[0].ts),
                iso_z(rows[-1].ts),
            )
            payload = {
                "event_id": event.id,
                "device_hash": device_hash(device_id, rt.device_salt),
                "baseline_kwh": round(data["baseline_kwh"], 6),
                "actual_kwh": round(data["actual_kwh"], 6),
                "flex_kwh": round(flex_kwh, 6),
                "readings_root": root,
                "baseline_sig": data["baseline_sig"],
                "window_start": iso_z(rows[0].ts),
                "window_end": iso_z(rows[-1].ts),
            }
            proof = Proof(
                id="PRF-" + event.id + "-" + device_id,
                event_id=event.id,
                device_id=device_id,
                baseline_kwh=payload["baseline_kwh"],
                actual_kwh=payload["actual_kwh"],
                flex_kwh=payload["flex_kwh"],
                proof_hash=proof_hash(payload),
                readings_root=root,
                payload_json=payload,
                status="built",
            )
            s.add(proof)
            if fake or over_limit:
                proof.status = "withheld"
                severity = "high" if fake else "medium"
                record_anomaly(
                    s,
                    "fake_flex",
                    severity,
                    device_id,
                    {
                        "event_id": event.id,
                        "reported_drop_kw": round(reported_drop, 6),
                        "feeder_drop_kw": round(actual_drop, 6),
                        "over_physical_limit": over_limit,
                    },
                )
                penalize(s, device, severity, rt.settings)
                events_out.append(
                    ("anomaly", {"kind": "fake_flex", "severity": severity, "device_id": device_id})
                )
                continue
            flex_wh = m3_proof["flex_wh"]
            if flex_wh <= 0:
                s.delete(proof)
                continue
            events_out.append(
                ("proof_built", {"proof_id": proof.id, "event_id": event.id, "device_id": device_id})
            )
            try:
                if rt.engines.sources.get("submit_proof") == "m3" and rt.engines.submit_proof is submit_proof:
                    tx_hash = submit_proof(
                        event.id, payload["device_hash"], proof.proof_hash, flex_wh, root
                    )
                else:
                    tx_hash = rt.engines.submit_proof(
                        event.id, payload["device_hash"], proof.proof_hash, flex_wh, root
                    )
            except Exception:
                log.exception("proof submission failed for %s", proof.id)
                continue
            proof.tx_hash = str(tx_hash)
            proof.credits_minted = flex_wh / 1000.0
            proof.chain_stub = rt.engines.sources.get("submit_proof") == "stub"
            proof.status = "confirmed"
            events_out.append(
                (
                    "proof_confirmed",
                    {
                        "proof_id": proof.id,
                        "tx_hash": proof.tx_hash,
                        "credits": proof.credits_minted,
                        "stub": proof.chain_stub,
                    },
                )
            )
        event.status = "failed" if fake else "settled"
        s.commit()
        if fake:
            events_out.append(("attack_blocked", {"scenario": "fake_flex", "reason": "cross_check_failed"}))
        for kind, payload_out in events_out:
            rt.bus.publish(kind, payload_out)
        rt.bus.publish("event_status", {"event_id": event.id, "status": event.status})

    async def run_forever(self) -> None:
        while True:
            try:
                await asyncio.to_thread(self.tick)
            except Exception:
                log.exception("orchestrator tick failed")
            await asyncio.sleep(self.rt.settings.tick_seconds)
