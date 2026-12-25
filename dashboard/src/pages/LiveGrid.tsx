import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  BatteryCharging,
  Clock,
  Cpu,
  RotateCcw,
  ShieldAlert,
  Sun,
  TrendingDown,
  Zap,
} from 'lucide-react';
import { round2, useLiveStore } from '../store/liveStore';
import { voltproofApi } from '../api/client';
import { KPICard } from '../components/dashboard/KPICard';
import { GapChart } from '../components/dashboard/GapChart';
import { RenewableBreakdown } from '../components/dashboard/RenewableBreakdown';
import { GridStatus } from '../components/dashboard/GridStatus';
import { ActivityFeed } from '../components/dashboard/ActivityFeed';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000/v1';

const SIM_TIME_PRESETS: Array<{ label: string; hour: number | null }> = [
  { label: 'Night (02:00)', hour: 2.0 },
  { label: 'Morning (07:30)', hour: 7.5 },
  { label: 'Midday (12:30)', hour: 12.5 },
  { label: 'Evening (18:00)', hour: 18.0 },
  { label: 'Auto Clock', hour: null },
];

export const LiveGrid: React.FC = () => {
  const demandKw = useLiveStore((s) => s.demandKw);
  const solarKw = useLiveStore((s) => s.solarKw);
  const windKw = useLiveStore((s) => s.windKw);
  const renewableKw = useLiveStore((s) => s.renewableKw);
  const currentGapKw = useLiveStore((s) => s.currentGapKw);
  const flexibleCapacityKw = useLiveStore((s) => s.flexibleCapacityKw);
  const devices = useLiveStore((s) => s.devices);
  const creditsEarned = useLiveStore((s) => s.creditsEarned);
  const emergency = useLiveStore((s) => s.emergency);
  const activeEventId = useLiveStore((s) => s.activeEventId);
  const simHourOverride = useLiveStore((s) => s.simHourOverride);
  const handleEmergencyUpdated = useLiveStore((s) => s.handleEmergencyUpdated);
  const handleDeviceQuarantined = useLiveStore((s) => s.handleDeviceQuarantined);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [quarantineInProgress, setQuarantineInProgress] = useState<string | null>(null);
  const [quarantineError, setQuarantineError] = useState<string | null>(null);
  const hasActiveEvent = emergency.active || Boolean(activeEventId);

  const activeDevices = devices.filter(
    (d) => d.status === 'active' || d.status === 'online' || d.status === 'flex_active'
  ).length;
  const quarantinableDevices = devices.filter(
    (d) => d.status !== 'quarantined' && d.status !== 'offline' && d.status !== 'revoked'
  );

  const formatApiError = (raw: string, status: number): string => {
    try {
      const parsed = JSON.parse(raw) as { error?: { code?: string; message?: string } };
      if (parsed.error?.code === 'EVENT_ACTIVE' || parsed.error?.code === 'EMERGENCY_ACTIVE') {
        return 'A dispatch event is already active. Click "Resolve / Reset" to clear it first.';
      }
      if (parsed.error?.message) return parsed.error.message;
    } catch {
      // fall through
    }
    return raw || `Request failed (HTTP ${status})`;
  };

  const triggerEmergency = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`${API_URL}/grid/emergency`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ additional_demand_kw: 150, duration_min: 12 }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(formatApiError(text, res.status));
      }
      const data = await res.json();
      handleEmergencyUpdated(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start emergency');
    } finally {
      setBusy(false);
    }
  };

  const resetEmergency = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`${API_URL}/grid/emergency/reset`, { method: 'POST' });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `HTTP ${res.status}`);
      }
      const data = await res.json();
      handleEmergencyUpdated(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reset emergency');
    } finally {
      setBusy(false);
    }
  };

  const setSimTime = async (hour: number | null) => {
    try {
      await fetch(`${API_URL}/grid/sim-time`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hour }),
      });
      useLiveStore.setState({ simHourOverride: hour });
    } catch {
      // Ignore transient errors
    }
  };

  const quarantineDevice = async (deviceId: string) => {
    setQuarantineInProgress(deviceId);
    setQuarantineError(null);
    try {
      await voltproofApi.quarantineDevice(deviceId);
      handleDeviceQuarantined({ device_id: deviceId });
    } catch (err) {
      setQuarantineError(err instanceof Error ? err.message : `Failed to quarantine ${deviceId}`);
    } finally {
      setQuarantineInProgress(null);
    }
  };

  const emergencyBadge = emergency.active
    ? emergency.status === 'resolved'
      ? { text: 'BALANCED', cls: 'bg-[#22C55E]/15 text-[#22C55E] border-[#22C55E]/40' }
      : { text: 'GRID STRESS DETECTED', cls: 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40' }
    : { text: 'NORMAL', cls: 'bg-[#22C55E]/15 text-[#22C55E] border-[#22C55E]/40' };

  return (
    <div className="space-y-6">
      {/* Emergency Demand Surge Control Panel */}
      <div
        className={`rounded-xl border p-5 transition-colors ${
          emergency.active
            ? 'bg-[#EF4444]/5 border-[#EF4444]/50'
            : 'bg-[#111B2B] border-[#243247]'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <AlertTriangle
                className={`w-4 h-4 ${emergency.active ? 'text-[#EF4444]' : 'text-[#F59E0B]'}`}
              />
              <h2 className="text-sm font-semibold text-[#F1F5F9]">
                Emergency Demand Surge & Dispatch Control
              </h2>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold tracking-wide border ${emergencyBadge.cls}`}
              >
                {emergencyBadge.text}
              </span>
            </div>
            <p className="text-xs text-[#94A3B8]">{emergency.phase}</p>
            {errorMsg && <p className="text-xs text-[#EF4444]">{errorMsg}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void triggerEmergency()}
              disabled={busy || hasActiveEvent}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#EF4444] hover:bg-[#DC2626] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-white transition-colors"
            >
              <Zap className="w-3.5 h-3.5" />
              Simulate Emergency
            </button>
            <button
              type="button"
              onClick={() => void resetEmergency()}
              disabled={busy || !hasActiveEvent}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#080D18] hover:bg-[#1E293B] border border-[#243247] disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-[#F1F5F9] transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Resolve / Reset
            </button>
          </div>
        </div>

        {/* Emergency Dispatch Metrics */}
        {emergency.active && (
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div className="p-2.5 rounded-lg bg-[#080D18] border border-[#243247]">
              <div className="text-[#94A3B8] text-[10px]">Initial Demand</div>
              <div className="font-mono font-semibold text-[#F1F5F9] mt-0.5">
                {round2(emergency.initial_demand_kw).toFixed(2)} kW
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#080D18] border border-[#EF4444]/30">
              <div className="text-[#94A3B8] text-[10px]">Added Surge</div>
              <div className="font-mono font-semibold text-[#EF4444] mt-0.5">
                +{round2(emergency.additional_demand_kw).toFixed(2)} kW
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#080D18] border border-[#243247]">
              <div className="text-[#94A3B8] text-[10px]">Available Flex</div>
              <div className="font-mono font-semibold text-[#38BDF8] mt-0.5">
                {round2(emergency.available_flex_kw).toFixed(2)} kW
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#080D18] border border-[#243247]">
              <div className="text-[#94A3B8] text-[10px]">Requested Reduction</div>
              <div className="font-mono font-semibold text-[#F59E0B] mt-0.5">
                -{round2(emergency.requested_reduction_kw).toFixed(2)} kW
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#080D18] border border-[#22C55E]/30">
              <div className="text-[#94A3B8] text-[10px]">Actual Reduction</div>
              <div className="font-mono font-semibold text-[#22C55E] mt-0.5">
                -{round2(emergency.actual_reduction_kw).toFixed(2)} kW
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-[#080D18] border border-[#F59E0B]/30">
              <div className="text-[#94A3B8] text-[10px]">Remaining Gap</div>
              <div className="font-mono font-semibold text-[#F59E0B] mt-0.5">
                {round2(emergency.remaining_gap_kw).toFixed(2)} kW
              </div>
            </div>
          </div>
        )}

        {/* Simulation Time-of-Day Controls for Demo */}
        <div className="mt-4 pt-3 border-t border-[#243247]/70 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] text-[#94A3B8] mr-1">
            <Clock className="w-3.5 h-3.5 text-[#38BDF8]" />
            Simulation Time:
          </span>
          {SIM_TIME_PRESETS.map((preset) => {
            const active = simHourOverride === preset.hour;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => void setSimTime(preset.hour)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                  active
                    ? 'bg-[#38BDF8]/15 text-[#38BDF8] border-[#38BDF8]/40'
                    : 'bg-[#080D18] text-[#94A3B8] border-[#243247] hover:text-[#F1F5F9]'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Manual Quarantine */}
      <div className="rounded-xl border border-[#243247] bg-[#111B2B] p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#F59E0B]" />
              <h2 className="text-sm font-semibold text-[#F1F5F9]">Manual Device Quarantine</h2>
            </div>
            <p className="mt-1 text-xs text-[#94A3B8]">
              Quarantine a device directly. Each quarantine reduces the displayed live grid gap.
            </p>
          </div>
          <span className="rounded border border-[#243247] bg-[#080D18] px-2 py-1 text-[10px] font-semibold text-[#94A3B8]">
            {quarantinableDevices.length} AVAILABLE
          </span>
        </div>

        {quarantineError && (
          <p className="mt-3 text-xs text-[#EF4444]">{quarantineError}</p>
        )}

        {quarantinableDevices.length === 0 ? (
          <p className="mt-4 text-xs text-[#94A3B8]">No devices are available to quarantine.</p>
        ) : (
          <div className="mt-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
            {quarantinableDevices.map((device) => (
              <div
                key={device.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-[#243247] bg-[#080D18] px-3 py-2.5"
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-[#F1F5F9]">{device.name}</div>
                  <div className="mt-0.5 truncate font-mono text-[10px] text-[#94A3B8]">
                    {device.id} · {device.status}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void quarantineDevice(device.id)}
                  disabled={quarantineInProgress !== null}
                  className="shrink-0 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[#EF4444] hover:bg-[#EF4444]/20 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {quarantineInProgress === device.id ? 'Quarantining...' : 'Quarantine'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        <KPICard
          label="Grid Demand"
          value={round2(demandKw).toFixed(2)}
          unit="kW"
          subtext="Feeder aggregate load"
          icon={<Activity className="w-4 h-4" />}
          accent="blue"
        />
        <KPICard
          label="Renewable Gen"
          value={round2(renewableKw).toFixed(2)}
          unit="kW"
          subtext={`Solar ${round2(solarKw).toFixed(1)} + Wind ${round2(windKw).toFixed(1)}`}
          icon={<Sun className="w-4 h-4" />}
          accent="green"
        />
        <KPICard
          label="Current Grid Gap"
          value={round2(currentGapKw).toFixed(2)}
          unit="kW"
          subtext={currentGapKw > 80 ? 'Flex dispatch required' : 'Within normal margin'}
          icon={<TrendingDown className="w-4 h-4" />}
          accent={currentGapKw > 80 ? 'amber' : 'green'}
        />
        <KPICard
          label="Flexible Capacity"
          value={round2(flexibleCapacityKw).toFixed(2)}
          unit="kW"
          subtext="Available sheddable load"
          icon={<BatteryCharging className="w-4 h-4" />}
          accent="blue"
        />
        <KPICard
          label="Active Devices"
          value={`${activeDevices}/${devices.length}`}
          subtext="Verified & online"
          icon={<Cpu className="w-4 h-4" />}
          accent="green"
        />
        <KPICard
          label="Credits Earned"
          value={round2(creditsEarned).toFixed(2)}
          unit="VPT"
          subtext="Settled on-chain"
          icon={<Award className="w-4 h-4" />}
          accent="blue"
        />
      </div>

      {/* Main Chart + Breakdown */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2">
          <GapChart />
        </div>
        <RenewableBreakdown />
      </div>

      {/* Status + Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <GridStatus />
        <div className="lg:col-span-2">
          <ActivityFeed />
        </div>
      </div>
    </div>
  );
};
