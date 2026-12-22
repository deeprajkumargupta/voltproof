"""VoltProof fleet simulator sending Ed25519-signed telemetry readings.

Includes:
- Unified deterministic simulation clock (polled/synced with backend reset & time override).
- Time-dependent Solar PV daylight curve (0 kW at night, smooth peak at midday).
- Independent Wind Turbine weather/wind-speed model (active day or night, smooth variation).
- Proper dispatch command lifecycle: receive -> validate against min operating power -> apply -> ack.
"""

from __future__ import annotations

import math
import os
import random
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import requests
from dotenv import load_dotenv

try:
    from sim.edge_agent import EdgeAgent
except ImportError:
    try:
        from .edge_agent import EdgeAgent
    except ImportError:
        from edge_agent import EdgeAgent

_REPO_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(_REPO_ROOT / "backend" / ".env")
load_dotenv(_REPO_ROOT / ".env")

BASE_URL = os.getenv("BACKEND_URL", "http://127.0.0.1:8000/v1")
READINGS_URL = f"{BASE_URL}/readings"
REGISTER_URL = f"{BASE_URL}/devices/register"
METER_URL = f"{BASE_URL}/grid/meter"
SIM_CONFIG_URL = f"{BASE_URL}/grid/sim-config"
COMMANDS_URL = f"{BASE_URL}/commands/pending"
TICK_SECONDS = 2

ENROLLMENT_TOKEN = os.getenv("ENROLLMENT_TOKEN", "change-me-enroll-token")
SIM_TOKEN = os.getenv("SIM_TOKEN", "change-me-sim-token")
KEY_DIR = _REPO_ROOT / "sim_keys"

SOLAR_CAPACITY_KW = 180.0
WIND_CAPACITY_KW = 120.0
BASE_FEEDER_LOAD_KW = 220.0

# Simulation clock starts at 09:30 UTC so solar is ramping up and wind is active.
SIM_START_TIME = datetime(2026, 6, 21, 9, 30, 0, tzinfo=timezone.utc)
SIM_MINUTES_PER_TICK = 15


@dataclass(frozen=True)
class DeviceProfile:
    device_id: str
    device_type: str
    base_kw: float
    flex_capacity_kw: float
    min_kw: float
    fluctuation_kw: float
    initial_state: dict[str, Any]


FLEET_PROFILES: list[DeviceProfile] = [
    DeviceProfile("EV-001", "ev", 7.2, 3.5, 2.0, 0.5, {"soc": 0.65}),
    DeviceProfile("EV-002", "ev", 6.8, 3.2, 2.0, 0.5, {"soc": 0.54}),
    DeviceProfile("EV-003", "ev", 7.4, 3.6, 2.0, 0.5, {"soc": 0.72}),
    DeviceProfile("EV-004", "ev", 7.0, 3.4, 2.0, 0.5, {"soc": 0.48}),
    DeviceProfile("EV-005", "ev", 6.6, 3.0, 2.0, 0.5, {"soc": 0.81}),
    DeviceProfile("EV-006", "ev", 7.1, 3.5, 2.0, 0.5, {"soc": 0.60}),
    DeviceProfile("AC-001", "ac", 2.0, 1.0, 0.6, 0.3, {"temp_c": 23.5}),
    DeviceProfile("AC-002", "ac", 1.8, 0.9, 0.6, 0.3, {"temp_c": 24.0}),
    DeviceProfile("AC-003", "ac", 2.3, 1.2, 0.7, 0.3, {"temp_c": 22.8}),
    DeviceProfile("AC-004", "ac", 1.9, 1.0, 0.6, 0.3, {"temp_c": 23.2}),
]


def simulate_solar_kw(hour_of_day: float, tick: int) -> float:
    """Smooth daylight solar PV generation curve (kW). Zero at night, peak at midday."""
    sunrise = 5.5
    sunset = 18.5
    if hour_of_day <= sunrise or hour_of_day >= sunset:
        return 0.0
    daylight_fraction = (hour_of_day - sunrise) / (sunset - sunrise)
    clear_sky_ratio = math.sin(math.pi * daylight_fraction)
    # Gentle smooth cloud modulation between 82% and 100%
    cloud_factor = 0.91 + 0.09 * math.sin(tick * 0.35 + 0.4)
    output = SOLAR_CAPACITY_KW * clear_sky_ratio * cloud_factor
    return round(max(0.0, min(SOLAR_CAPACITY_KW, output)), 2)


def simulate_wind_kw(tick: int) -> float:
    """Independent wind-turbine power model (kW) driven by simulated wind speed (m/s).

    Active during both day and night with smooth weather variation and realistic cut-in/rated caps.
    """
    # Base wind speed oscillates smoothly between ~5.0 m/s and ~11.2 m/s (with occasional dips).
    wind_speed_ms = (
        8.2
        + 2.1 * math.sin(tick * 0.22 + 1.1)
        + 0.9 * math.cos(tick * 0.47)
    )
    wind_speed_ms = max(0.0, wind_speed_ms)
    cut_in = 3.0
    rated = 12.0
    cut_out = 25.0
    if wind_speed_ms < cut_in or wind_speed_ms >= cut_out:
        return 0.0
    if wind_speed_ms >= rated:
        return WIND_CAPACITY_KW
    # Smooth power curve from cut-in to rated speed
    normalized = (wind_speed_ms - cut_in) / (rated - cut_in)
    output = WIND_CAPACITY_KW * (normalized ** 1.4)
    return round(max(0.0, min(WIND_CAPACITY_KW, output)), 2)


def create_fleet() -> list[tuple[EdgeAgent, DeviceProfile]]:
    """Instantiate the 10-device fleet with persisted Ed25519 keys."""
    fleet: list[tuple[EdgeAgent, DeviceProfile]] = []
    for profile in FLEET_PROFILES:
        agent = EdgeAgent(
            device_id=profile.device_id,
            device_type=profile.device_type,
            base_kw=profile.base_kw,
            flex_capacity_kw=profile.flex_capacity_kw,
            key_dir=KEY_DIR,
        )
        fleet.append((agent, profile))
    return fleet


def register_fleet(fleet: list[tuple[EdgeAgent, DeviceProfile]]) -> set[str]:
    """Register every fleet device with the backend before streaming readings."""
    registered: set[str] = set()
    for agent, profile in fleet:
        body = {
            "device_id": agent.device_id,
            "type": profile.device_type,
            "owner_id": "OWN-001",
            "rated_kw": round(profile.base_kw + profile.fluctuation_kw + 1.0, 1),
            "public_key": agent.public_key,
            "key_version": agent.key_version,
            "opt_in": True,
            "comfort_floor": {"min_kw": profile.min_kw},
            "enrollment_token": ENROLLMENT_TOKEN,
        }
        try:
            resp = requests.post(REGISTER_URL, json=body, timeout=5)
            if 200 <= resp.status_code < 300:
                registered.add(agent.device_id)
            else:
                print(
                    f"[REG ERROR] {agent.device_id} "
                    f"(HTTP {resp.status_code}): {resp.text}"
                )
        except requests.exceptions.RequestException:
            return registered
    return registered


def run_simulator() -> None:
    """Register fleet, emit signed readings + feeder ticks, and ack dispatch commands."""
    fleet = create_fleet()
    profile_map = {agent.device_id: profile for agent, profile in fleet}
    print(f"VoltProof simulator started with {len(fleet)} devices. Target: {READINGS_URL}")

    registered: set[str] = set()
    active_reductions: dict[str, float] = {agent.device_id: 0.0 for agent, _ in fleet}
    last_reset_counter: int | None = None
    tick = 0

    while True:
        if len(registered) < len(fleet):
            registered = register_fleet(fleet)
            if len(registered) < len(fleet):
                print("Backend offline or registration incomplete, retrying...")
                time.sleep(TICK_SECONDS)
                continue
            print(f"[REGISTERED] {len(registered)}/{len(fleet)} devices enrolled.")

        # Poll backend simulation config (reset counter + optional time-of-day override).
        sim_hour_override: float | None = None
        try:
            cfg_resp = requests.get(SIM_CONFIG_URL, timeout=5)
            if cfg_resp.status_code == 200:
                cfg = cfg_resp.json()
                reset_counter = int(cfg.get("sim_reset_counter", 0))
                if last_reset_counter is not None and reset_counter != last_reset_counter:
                    print("[SIM RESET] Resetting local clock and active reductions.")
                    tick = 0
                    active_reductions = {agent.device_id: 0.0 for agent, _ in fleet}
                last_reset_counter = reset_counter
                raw_override = cfg.get("sim_hour_override")
                if raw_override is not None:
                    sim_hour_override = float(raw_override)
        except requests.exceptions.RequestException:
            pass

        sim_dt = SIM_START_TIME + timedelta(minutes=tick * SIM_MINUTES_PER_TICK)
        if sim_hour_override is not None:
            whole_hour = int(sim_hour_override) % 24
            minute = int((sim_hour_override - int(sim_hour_override)) * 60)
            sim_dt = sim_dt.replace(hour=whole_hour, minute=minute, second=0, microsecond=0)
        hour_of_day = sim_dt.hour + sim_dt.minute / 60.0

        backend_offline = False
        fleet_total_kw = 0.0

        for agent, profile in fleet:
            delta = random.uniform(-profile.fluctuation_kw, profile.fluctuation_kw)
            nominal_kw = max(profile.min_kw, profile.base_kw + delta)
            reduction = active_reductions.get(agent.device_id, 0.0)
            kw = round(max(profile.min_kw, nominal_kw - reduction), 2)
            available_flex = max(0.0, kw - profile.min_kw)
            flex_kw = round(min(profile.flex_capacity_kw, available_flex), 2)
            fleet_total_kw += kw

            payload = agent.build_and_sign_reading(
                kw=kw,
                flex_capacity_kw=flex_kw,
                state=profile.initial_state,
            )

            try:
                response = requests.post(READINGS_URL, json=payload, timeout=5)
                if 200 <= response.status_code < 300:
                    print(f"[SENT] Reading for {agent.device_id}: {kw:.2f} kW (red={reduction:.2f} kW)")
                else:
                    print(
                        f"[REJECTED] Reading for {agent.device_id} "
                        f"(HTTP {response.status_code}): {response.text}"
                    )
            except requests.exceptions.RequestException:
                print("Backend offline, retrying...")
                backend_offline = True
                break

        if not backend_offline:
            ts = sim_dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{sim_dt.microsecond // 1000:03d}Z"
            solar_kw = simulate_solar_kw(hour_of_day, tick)
            wind_kw = simulate_wind_kw(tick)
            clean_supply_kw = round(solar_kw + wind_kw, 2)
            demand_kw = round(BASE_FEEDER_LOAD_KW + fleet_total_kw, 2)
            try:
                requests.post(
                    METER_URL,
                    json={
                        "ts": ts,
                        "demand_kw": demand_kw,
                        "solar_kw": solar_kw,
                        "wind_kw": wind_kw,
                        "clean_supply_kw": clean_supply_kw,
                        "max_import_kw": 700.0,
                    },
                    headers={"X-Sim-Token": SIM_TOKEN},
                    timeout=5,
                )
                print(
                    f"[METER] {sim_dt.strftime('%H:%M')} | Demand={demand_kw:.1f} kW | "
                    f"Solar={solar_kw:.1f} kW | Wind={wind_kw:.1f} kW | "
                    f"Clean={clean_supply_kw:.1f} kW | Gap={max(0.0, demand_kw - clean_supply_kw):.1f} kW"
                )
            except requests.exceptions.RequestException:
                pass

            # Poll, validate, apply, and acknowledge any pending dispatch commands
            for agent, _ in fleet:
                profile = profile_map[agent.device_id]
                try:
                    cmd_resp = requests.get(
                        COMMANDS_URL,
                        params={"device_id": agent.device_id},
                        timeout=5,
                    )
                    if cmd_resp.status_code == 200:
                        for cmd in cmd_resp.json():
                            action = cmd.get("action")
                            requested_kw = max(0.0, float(cmd.get("target_kw", 0.0)))
                            if action == "restore":
                                applied_kw = 0.0
                                active_reductions[agent.device_id] = 0.0
                            else:
                                max_reducible = max(0.0, profile.base_kw - profile.min_kw)
                                applied_kw = round(
                                    min(requested_kw, profile.flex_capacity_kw, max_reducible), 2
                                )
                                active_reductions[agent.device_id] = applied_kw
                            ack_payload = agent.build_and_sign_ack(
                                command_id=cmd["command_id"],
                                accepted=True,
                                applied_kw=applied_kw,
                            )
                            requests.post(
                                f"{BASE_URL}/commands/{cmd['command_id']}/ack",
                                json=ack_payload,
                                timeout=5,
                            )
                            print(
                                f"[CMD ACK] {agent.device_id}: {action} "
                                f"requested={requested_kw:.2f} kW applied={applied_kw:.2f} kW"
                            )
                except requests.exceptions.RequestException:
                    break

        tick += 1
        time.sleep(TICK_SECONDS)


if __name__ == "__main__":
    try:
        run_simulator()
    except KeyboardInterrupt:
        print("\nSimulator stopped.")
