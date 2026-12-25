from typing import Optional

from fastapi import APIRouter, Depends
from sqlalchemy import func, select

from ..db.models import Anomaly, Device
from ..deps import get_rt
from ..errors import ApiError
from ..runtime import Runtime
from ..services.serializers import anomaly_dict, device_dict

router = APIRouter(prefix="/security", tags=["security"])


@router.get("/anomalies")
def anomalies(
    kind: Optional[str] = None,
    device_id: Optional[str] = None,
    severity: Optional[str] = None,
    limit: int = 200,
    rt: Runtime = Depends(get_rt),
) -> list[dict]:
    limit = max(1, min(limit, 1000))
    with rt.session() as s:
        stmt = select(Anomaly).order_by(Anomaly.id.desc()).limit(limit)
        if kind:
            stmt = stmt.where(Anomaly.kind == kind)
        if device_id:
            stmt = stmt.where(Anomaly.device_id == device_id)
        if severity:
            stmt = stmt.where(Anomaly.severity == severity)
        return [anomaly_dict(a) for a in s.scalars(stmt).all()]


@router.get("/summary")
def summary(rt: Runtime = Depends(get_rt)) -> dict:
    with rt.session() as s:
        counts = {
            kind: n for kind, n in s.execute(select(Anomaly.kind, func.count()).group_by(Anomaly.kind)).all()
        }
        quarantined = [d.id for d in s.scalars(select(Device).where(Device.status == "quarantined")).all()]
        return {
            "counts_by_kind": counts,
            "blocked_total": sum(counts.values()),
            "quarantined_devices": quarantined,
        }


@router.post("/quarantine/{device_id}")
def quarantine(device_id: str, rt: Runtime = Depends(get_rt)) -> dict:
    with rt.session() as s:
        device = s.get(Device, device_id)
        if device is None:
            raise ApiError("NOT_FOUND", "device not found", 404)
        if device.status in {"quarantined", "revoked", "offline"}:
            raise ApiError("NOT_QUARANTINABLE", "device cannot be quarantined", 409)

        device.status = "quarantined"
        device.trust_score = min(device.trust_score, rt.settings.quarantine_trust)
        s.commit()
        rt.bus.publish("device_quarantined", {"device_id": device_id})
        return device_dict(device)


@router.post("/quarantine/{device_id}/release")
def release(device_id: str, rt: Runtime = Depends(get_rt)) -> dict:
    with rt.session() as s:
        device = s.get(Device, device_id)
        if device is None:
            raise ApiError("NOT_FOUND", "device not found", 404)
        if device.status != "quarantined":
            raise ApiError("NOT_QUARANTINED", "device is not quarantined", 409)
        device.status = "active"
        release_trust = max(
            rt.settings.min_trust,
            rt.settings.quarantine_trust + 0.1,
        )
        device.trust_score = min(1.0, max(device.trust_score, release_trust))
        s.commit()
        rt.bus.publish("device_released", {"device_id": device_id})
        return device_dict(device)
