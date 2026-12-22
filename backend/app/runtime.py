import base64
import logging
import secrets
from collections import deque
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Iterator, Optional

from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from .config import Settings
from .engines import Engines
from .events.bus import EventBus
from .trust.clock import SimClock
from .trust.rate_limiter import RateLimiter
from .trust.signing import generate_keypair, public_from_seed

log = logging.getLogger("voltproof.runtime")


@dataclass
class BackendKey:
    seed: str
    public: str


def load_backend_key(settings: Settings) -> BackendKey:
    if settings.backend_signing_key:
        return BackendKey(
            seed=settings.backend_signing_key, public=public_from_seed(settings.backend_signing_key)
        )
    log.warning("BACKEND_SIGNING_KEY not set, generating an ephemeral key for this process")
    seed, public = generate_keypair()
    return BackendKey(seed=seed, public=public)


def load_salt(settings: Settings) -> str:
    if settings.device_hash_salt:
        return settings.device_hash_salt
    log.warning("DEVICE_HASH_SALT not set, generating an ephemeral salt for this process")
    return base64.b64encode(secrets.token_bytes(16)).decode("ascii")


@dataclass
class EmergencyState:
    active: bool = False
    status: str = "normal"
    event_id: Optional[str] = None
    initial_demand_kw: float = 0.0
    additional_demand_kw: float = 0.0
    clean_supply_kw: float = 0.0
    available_flex_kw: float = 0.0
    requested_reduction_kw: float = 0.0
    actual_reduction_kw: float = 0.0
    remaining_gap_kw: float = 0.0
    started_at: Optional[str] = None
    phase: str = "Grid operating within normal balance"
    trimmed_by_blast_limit: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "active": self.active,
            "status": self.status,
            "event_id": self.event_id,
            "initial_demand_kw": round(self.initial_demand_kw, 2),
            "additional_demand_kw": round(self.additional_demand_kw, 2),
            "clean_supply_kw": round(self.clean_supply_kw, 2),
            "available_flex_kw": round(self.available_flex_kw, 2),
            "requested_reduction_kw": round(self.requested_reduction_kw, 2),
            "actual_reduction_kw": round(self.actual_reduction_kw, 2),
            "remaining_gap_kw": round(self.remaining_gap_kw, 2),
            "started_at": self.started_at,
            "phase": self.phase,
            "trimmed_by_blast_limit": self.trimmed_by_blast_limit,
        }

    def reset(self) -> None:
        self.active = False
        self.status = "normal"
        self.event_id = None
        self.initial_demand_kw = 0.0
        self.additional_demand_kw = 0.0
        self.clean_supply_kw = 0.0
        self.available_flex_kw = 0.0
        self.requested_reduction_kw = 0.0
        self.actual_reduction_kw = 0.0
        self.remaining_gap_kw = 0.0
        self.started_at = None
        self.phase = "Grid operating within normal balance"
        self.trimmed_by_blast_limit = False


@dataclass
class Runtime:
    settings: Settings
    engine: Engine
    session_factory: sessionmaker[Session]
    bus: EventBus
    clock: SimClock
    limiter: RateLimiter
    engines: Engines
    backend_key: BackendKey
    device_salt: str
    scenarios: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=100))
    orchestrator: Optional[Any] = None
    emergency: EmergencyState = field(default_factory=EmergencyState)
    sim_hour_override: Optional[float] = None
    sim_reset_counter: int = 0

    @contextmanager
    def session(self) -> Iterator[Session]:
        session = self.session_factory()
        try:
            yield session
        finally:
            session.close()
