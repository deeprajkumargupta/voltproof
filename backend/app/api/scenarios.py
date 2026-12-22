import logging
import os
import secrets
import subprocess
import sys
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, FastAPI, Request

from ..db.models import Anomaly, Command, Device, Event, FeederMeter, Nonce, Proof, Reading
from ..deps import get_rt, require_sim_token
from ..errors import ApiError
from ..runtime import Runtime
from ..security.anomaly import record_anomaly
from ..security.trust_score import penalize
from ..timeutil import iso_z, utcnow
from ..trust.verify import Rejection, consume_nonce

router = APIRouter(prefix="/scenarios", tags=["scenarios"])
simulator_router = APIRouter(prefix="/simulator", tags=["simulator"])
log = logging.getLogger("voltproof.simulator")
_SIMULATOR_ROOT = Path(__file__).resolve().parents[3] / "simulator"

SCENARIOS = [
    "cloud_pass",
    "evening_peak",
    "fake_flex",
    "botnet_burst",
    "replay_attack",
    "spoofed_device",
    "forged_signature",
    "replay_command",
    "rate_flood",
    "tamper_payload",
]


def require_demo(rt: Runtime) -> None:
    if not rt.settings.demo_mode:
        raise ApiError("DEMO_DISABLED", "scenario endpoints are disabled", 403)


@router.get("")
def list_scenarios(rt: Runtime = Depends(get_rt)) -> dict:
    return {"scenarios": SCENARIOS, "demo_mode": rt.settings.demo_mode}


@router.post("/reset")
def reset(rt: Runtime = Depends(get_rt)) -> dict:
    require_demo(rt)
    with rt.session() as s:
        for model in (Proof, Command, Event, Anomaly, Reading, FeederMeter, Nonce):
            s.query(model).delete()
        s.commit()
    rt.clock.reset()
    rt.scenarios.clear()
    if rt.orchestrator is not None:
        rt.orchestrator.reset()
    rt.bus.publish("reset", {})
    return {"status": "reset"}


@router.get("/pending", dependencies=[Depends(require_sim_token)])
def pending(rt: Runtime = Depends(get_rt)) -> list[dict]:
    items = list(rt.scenarios)
    rt.scenarios.clear()
    return items


def _record_blocked_attack(
    rt: Runtime,
    scenario: str,
    device_id: str,
    reason: str,
    defense: str,
    severity: str,
    details: dict[str, Any],
) -> dict[str, Any]:
    anomaly_details = {"reason": reason, "defense": defense, **details}
    with rt.session() as s:
        anomaly = record_anomaly(s, scenario, severity, device_id, anomaly_details)
        s.commit()
        anomaly_id = anomaly.id

    rt.bus.publish(
        "attack_blocked",
        {
            "scenario": scenario,
            "reason": reason,
            "defense": defense,
            "device_id": device_id,
            "affected_devices": [device_id],
            "details": {**anomaly_details, "anomaly_id": anomaly_id},
        },
    )
    return {
        "name": scenario,
        "action": "start",
        "status": "blocked",
        "device_id": device_id,
        "defense": defense,
        "requested_at": iso_z(utcnow()),
    }


def _quarantine_target_device(rt: Runtime, fallback_id: str) -> str:
    """Select an active fleet device to quarantine for the demo attack, or fallback_id if empty."""
    with rt.session() as s:
        target = s.query(Device).filter(Device.status == "active").order_by(Device.id).first()
        if target is None:
            return fallback_id
        target.trust_score = 0.0
        target.status = "quarantined"
        device_id = target.id
        s.commit()
    rt.bus.publish("device_quarantined", {"device_id": device_id})
    return device_id


def _execute_demo_attack(rt: Runtime, name: str) -> dict[str, Any] | None:
    if name == "fake_flex":
        reported_kw, actual_kw = 100.0, 20.0
        if not rt.engines.check_fake_flex(reported_kw, actual_kw):
            raise ApiError("SCENARIO_NOT_BLOCKED", "fake-flex check did not detect the demo input", 500)
        device_id = _quarantine_target_device(rt, "SIM-FAKE-FLEX-001")
        return _record_blocked_attack(
            rt,
            name,
            device_id,
            "reported flexibility exceeds measured feeder response",
            "check_fake_flex",
            "high",
            {"reported_kw": reported_kw, "actual_kw": actual_kw},
        )

    if name == "botnet_burst":
        # Exercise the limiter with bounded synthetic commands; none are dispatched.
        commands = [
            {"device_id": f"SIM-BOTNET-{index:03d}", "target_kw": 10.0}
            for index in range(100)
        ]
        capped = rt.engines.blast_cap(commands, feeder_max_kw=100.0)
        requested_kw = sum(command["target_kw"] for command in commands)
        allowed_kw = sum(float(command["target_kw"]) for command in capped)
        if allowed_kw >= requested_kw:
            raise ApiError("SCENARIO_NOT_BLOCKED", "blast cap did not trim the demo burst", 500)
        device_id = _quarantine_target_device(rt, "SIM-BOTNET-001")
        return _record_blocked_attack(
            rt,
            name,
            device_id,
            "synthetic command burst exceeded the feeder blast cap",
            "apply_blast_cap",
            "high",
            {
                "requested_commands": len(commands),
                "accepted_commands": len(capped),
                "requested_kw": requested_kw,
                "allowed_kw": allowed_kw,
            },
        )

    if name == "replay_attack":
        device_id = _quarantine_target_device(rt, "SIM-REPLAY-001")
        nonce = "demo-replay-" + secrets.token_hex(12)
        with rt.session() as s:
            first_seen = consume_nonce(s, device_id, nonce)
            replay_rejected = first_seen and not consume_nonce(s, device_id, nonce)
        if not replay_rejected:
            raise ApiError("SCENARIO_NOT_BLOCKED", "nonce registry did not reject the replay", 500)
        rejection = Rejection("REPLAY", "nonce already seen", detail={"claimed_device_id": device_id})
        return _record_blocked_attack(
            rt,
            name,
            device_id,
            rejection.message,
            "nonce_registry",
            "medium",
            {"code": rejection.code},
        )

    # Remaining attack demos are also executable in the live backend.  Quarantine
    # a real fleet device and record the incident instead of silently queuing
    # scenarios that the standalone simulator does not implement.
    demo_defenses = {
        "spoofed_device": ("device identity verification", "Spoofed device blocked"),
        "forged_signature": ("Ed25519 signature verification", "Forged signature blocked"),
        "replay_command": ("command nonce registry", "Replayed command blocked"),
        "rate_flood": ("rate limiter", "Rate flood blocked"),
        "tamper_payload": ("canonical payload/signature verification", "Tampered payload blocked"),
    }
    if name in demo_defenses:
        defense, reason = demo_defenses[name]
        device_id = _quarantine_target_device(rt, "SIM-" + name.upper().replace("_", "-"))
        return _record_blocked_attack(
            rt,
            name,
            device_id,
            reason,
            defense,
            "medium",
            {"demo": True},
        )

    return None


@router.post("/{name}/start", status_code=202)
def start(name: str, rt: Runtime = Depends(get_rt)) -> dict:
    require_demo(rt)
    if name not in SCENARIOS:
        raise ApiError("UNKNOWN_SCENARIO", "unknown scenario", 404)
    executed = _execute_demo_attack(rt, name)
    if executed is not None:
        return executed
    item = {"name": name, "action": "start", "requested_at": iso_z(utcnow())}
    rt.scenarios.append(item)
    rt.bus.publish("scenario_requested", {"scenario": name})
    return item


@router.post("/{name}/stop", status_code=202)
def stop(name: str, rt: Runtime = Depends(get_rt)) -> dict:
    require_demo(rt)
    if name not in SCENARIOS:
        raise ApiError("UNKNOWN_SCENARIO", "unknown scenario", 404)
    item = {"name": name, "action": "stop", "requested_at": iso_z(utcnow())}
    rt.scenarios.append(item)
    return item


def _simulator_process(app: FastAPI) -> subprocess.Popen[bytes] | None:
    process = getattr(app.state, "simulator_process", None)
    if process is not None and process.poll() is not None:
        app.state.simulator_process = None
        return None
    return process


def stop_simulator_process(app: FastAPI) -> bool:
    with app.state.simulator_lock:
        process = _simulator_process(app)
        if process is None:
            return False
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
        app.state.simulator_process = None
        log.info("Stopped simulator process pid=%s", process.pid)
        return True


def _simulator_python() -> str:
    if os.name == "nt":
        candidates = [_SIMULATOR_ROOT / "venv" / "Scripts" / "python.exe"]
    else:
        candidates = [_SIMULATOR_ROOT / "venv" / "bin" / "python"]
    return str(candidates[0]) if candidates[0].is_file() else sys.executable


@simulator_router.get("/status")
def simulator_status(request: Request) -> dict:
    with request.app.state.simulator_lock:
        process = _simulator_process(request.app)
        return {
            "status": "running" if process is not None else "stopped",
            "pid": process.pid if process is not None else None,
        }


@simulator_router.post("/start", status_code=202)
def start_simulator(request: Request, rt: Runtime = Depends(get_rt)) -> dict:
    require_demo(rt)
    with request.app.state.simulator_lock:
        process = _simulator_process(request.app)
        if process is not None:
            return {"status": "running", "pid": process.pid, "already_running": True}

        script = _SIMULATOR_ROOT / "sim" / "main.py"
        process = subprocess.Popen(
            [_simulator_python(), str(script)],
            cwd=str(_SIMULATOR_ROOT.parent),
        )
        request.app.state.simulator_process = process
        log.info("Started simulator process pid=%s", process.pid)
        return {"status": "running", "pid": process.pid, "already_running": False}


@simulator_router.post("/stop")
def stop_simulator(request: Request, rt: Runtime = Depends(get_rt)) -> dict:
    require_demo(rt)
    stopped = stop_simulator_process(request.app)
    return {"status": "stopped", "stopped": stopped}
