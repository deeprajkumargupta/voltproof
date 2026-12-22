from datetime import datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

DeviceType = Literal["ev", "inverter", "ac", "plug"]


class SignedReading(BaseModel):
    model_config = ConfigDict(extra="ignore")

    device_id: str = Field(min_length=1, max_length=64)
    ts: datetime
    kw: float = Field(allow_inf_nan=False)
    flex_capacity_kw: float = Field(allow_inf_nan=False)
    state: dict[str, Any] = Field(default_factory=dict)
    nonce: str = Field(min_length=1, max_length=128)
    key_version: int
    signature: str = Field(min_length=1, max_length=256)


class SignedAck(BaseModel):
    model_config = ConfigDict(extra="ignore")

    command_id: str = Field(min_length=1, max_length=64)
    device_id: str = Field(min_length=1, max_length=64)
    accepted: bool
    reason: Optional[str] = Field(default=None, max_length=256)
    applied_kw: Optional[float] = Field(default=None, allow_inf_nan=False)
    ts: datetime
    nonce: str = Field(min_length=1, max_length=128)
    signature: str = Field(min_length=1, max_length=256)


class DeviceRegister(BaseModel):
    model_config = ConfigDict(extra="ignore")

    device_id: str = Field(min_length=1, max_length=64)
    type: DeviceType
    owner_id: str = Field(min_length=1, max_length=64)
    feeder_id: Optional[str] = Field(default=None, max_length=64)
    rated_kw: float = Field(gt=0, allow_inf_nan=False)
    public_key: str = Field(min_length=1, max_length=128)
    key_version: int = 1
    opt_in: bool = True
    comfort_floor: dict[str, Any] = Field(default_factory=dict)
    enrollment_token: str = Field(min_length=1, max_length=256)


class MeterTick(BaseModel):
    model_config = ConfigDict(extra="ignore")

    feeder_id: Optional[str] = Field(default=None, max_length=64)
    ts: datetime
    demand_kw: float = Field(allow_inf_nan=False)
    clean_supply_kw: float = Field(allow_inf_nan=False)
    solar_kw: Optional[float] = Field(default=None, ge=0.0, allow_inf_nan=False)
    wind_kw: Optional[float] = Field(default=None, ge=0.0, allow_inf_nan=False)
    max_import_kw: Optional[float] = Field(default=None, allow_inf_nan=False)


class EmergencyTrigger(BaseModel):
    model_config = ConfigDict(extra="ignore")

    additional_demand_kw: float = Field(default=150.0, gt=0.0, le=500.0, allow_inf_nan=False)
    duration_min: int = Field(default=12, gt=0, le=240)


class SimTimeOverride(BaseModel):
    model_config = ConfigDict(extra="ignore")

    hour: Optional[float] = Field(default=None, ge=0.0, lt=24.0, allow_inf_nan=False)


class ManualEvent(BaseModel):
    model_config = ConfigDict(extra="ignore")

    feeder_id: Optional[str] = None
    target_reduction_kw: float = Field(gt=0, allow_inf_nan=False)
    duration_min: Optional[int] = Field(default=None, gt=0, le=240)


class RevokeBody(BaseModel):
    reason: Optional[str] = Field(default=None, max_length=256)
