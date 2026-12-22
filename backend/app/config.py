from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_env: str = "development"
    database_url: str = "sqlite:///./voltproof.db"
    tick_seconds: float = 5.0
    feeder_id: str = "FDR-01"
    feeder_max_import_kw: float = 700.0
    gap_trigger_kw: float = 80.0
    min_trust: float = 0.6
    quarantine_trust: float = 0.3
    blast_cap_pct: float = 20.0
    max_clock_skew_s: int = 30
    clock_mode: str = "sim"
    command_ttl_s: int = 300
    flex_tolerance_pct: float = 15.0
    max_events_per_day: int = 3
    rate_limit_per_device_per_min: int = 30
    event_duration_min: int = 12
    baseline_window: int = 10
    min_history: int = 5
    cors_origins: str = "http://localhost:5173,http://localhost:5174"
    demo_mode: bool = True
    allow_stub_engines: bool = True
    orchestrator_enabled: bool = True
    backend_signing_key: str = ""
    device_hash_salt: str = ""
    enrollment_token: str = ""
    sim_token: str = ""
    chain_rpc_url: str = "http://127.0.0.1:8545"
    registry_address: str = ""
    credit_address: str = ""
    deploy_on_start: bool = False

    @model_validator(mode="after")
    def check_production(self) -> "Settings":
        if self.app_env == "production":
            missing = [
                name
                for name in ("backend_signing_key", "device_hash_salt", "enrollment_token", "sim_token")
                if not getattr(self, name)
            ]
            if missing:
                raise ValueError("production requires: " + ", ".join(missing))
            if self.allow_stub_engines:
                raise ValueError("production requires ALLOW_STUB_ENGINES=false")
        if self.clock_mode not in ("sim", "wall"):
            raise ValueError("CLOCK_MODE must be sim or wall")
        return self

    @property
    def cors_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]
