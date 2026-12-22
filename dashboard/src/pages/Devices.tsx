import React, { useMemo, useState } from 'react';
import { Search, Cpu, Zap, ShieldAlert, WifiOff } from 'lucide-react';
import { useLiveStore } from '../store/liveStore';
import { voltproofApi } from '../api/client';
import type { DeviceCategory, DeviceStatus } from '../types';

const STATUS_STYLES: Record<DeviceStatus, { badge: string; label: string; border: string }> = {
  active: {
    badge: 'bg-[#22C55E]/15 text-[#22C55E] border-[#22C55E]/30',
    label: 'Active',
    border: 'border-[#243247]',
  },
  online: {
    badge: 'bg-[#22C55E]/15 text-[#22C55E] border-[#22C55E]/30',
    label: 'Online',
    border: 'border-[#243247]',
  },
  normal: {
    badge: 'bg-[#22C55E]/15 text-[#22C55E] border-[#22C55E]/30',
    label: 'Normal',
    border: 'border-[#243247]',
  },
  flex_active: {
    badge: 'bg-[#38BDF8]/15 text-[#38BDF8] border-[#38BDF8]/30',
    label: 'Flex Active',
    border: 'border-[#38BDF8]/50',
  },
  quarantined: {
    badge: 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/30',
    label: 'Quarantined',
    border: 'border-[#EF4444]/50',
  },
  revoked: {
    badge: 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/30',
    label: 'Revoked',
    border: 'border-[#EF4444]/50',
  },
  offline: {
    badge: 'bg-[#94A3B8]/15 text-[#94A3B8] border-[#94A3B8]/30',
    label: 'Offline',
    border: 'border-[#243247] opacity-70',
  },
};

export const Devices: React.FC = () => {
  const devices = useLiveStore((s) => s.devices);
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | DeviceCategory>('ALL');
  const [search, setSearch] = useState('');
  const [releaseInProgress, setReleaseInProgress] = useState<string | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);

  const handleRelease = async (deviceId: string) => {
    setReleaseInProgress(deviceId);
    setReleaseError(null);
    try {
      await voltproofApi.releaseDevice(deviceId);
      useLiveStore.getState().handleDeviceReleased({ device_id: deviceId });
    } catch (error) {
      setReleaseError(error instanceof Error ? error.message : 'Failed to release device');
    } finally {
      setReleaseInProgress(null);
    }
  };

  const filtered = useMemo(() => {
    return devices.filter((d) => {
      const matchesCat = categoryFilter === 'ALL' || d.category === categoryFilter;
      const q = search.trim().toLowerCase();
      const matchesSearch =
        !q ||
        d.id.toLowerCase().includes(q) ||
        d.name.toLowerCase().includes(q) ||
        d.feeder.toLowerCase().includes(q);
      return matchesCat && matchesSearch;
    });
  }, [devices, categoryFilter, search]);

  const counts = useMemo(() => {
    return {
      total: devices.length,
      active: devices.filter(
        (d) => d.status === 'active' || d.status === 'online' || d.status === 'flex_active'
      ).length,
      flex: devices.filter((d) => d.status === 'flex_active').length,
      quarantined: devices.filter((d) => d.status === 'quarantined').length,
      offline: devices.filter((d) => d.status === 'offline' || d.status === 'revoked').length,
    };
  }, [devices]);

  return (
    <div className="space-y-6">
      {/* Summary & Filters */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-[#111B2B] border border-[#243247] rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-2">
          {(['ALL', 'EV Charger', 'Air Conditioner', 'Inverter'] as const).map((cat) => (
            <button
              key={cat}
              onClick={() => setCategoryFilter(cat)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border ${
                categoryFilter === cat
                  ? 'bg-[#38BDF8]/15 text-[#38BDF8] border-[#38BDF8]/40'
                  : 'bg-[#080D18] text-[#94A3B8] border-[#243247] hover:text-[#F1F5F9]'
              }`}
            >
              {cat === 'ALL' ? `All Devices (${counts.total})` : cat}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden sm:flex items-center gap-3 text-xs text-[#94A3B8]">
            <span className="text-[#22C55E]">{counts.active}/{counts.total} Active</span>
            <span className="text-[#38BDF8]">{counts.flex} Flex Active</span>
            <span className="text-[#EF4444]">{counts.quarantined} Quarantined</span>
            <span>{counts.offline} Offline</span>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID or feeder..."
              className="pl-9 pr-3 py-1.5 rounded-lg bg-[#080D18] border border-[#243247] text-xs text-[#F1F5F9] placeholder-[#94A3B8] focus:outline-none focus:border-[#38BDF8]"
            />
          </div>
        </div>
      </div>

      {/* Device Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {filtered.map((device) => {
          const st = STATUS_STYLES[device.status];
          return (
            <div
              key={device.id}
              className={`bg-[#111B2B] border rounded-xl p-4 transition-all duration-300 ${st.border}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-xs font-semibold text-[#F1F5F9]">{device.id}</div>
                  <div className="text-[11px] text-[#94A3B8]">{device.category} • {device.feeder}</div>
                </div>
                <span className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${st.badge}`}>
                  {st.label}
                </span>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
                <div className="p-2 rounded bg-[#080D18] border border-[#243247]">
                  <div className="text-[10px] text-[#94A3B8]">Current Power</div>
                  <div className="font-mono font-semibold text-[#F1F5F9] mt-0.5">
                    {device.currentPowerKw} kW
                  </div>
                </div>
                <div className="p-2 rounded bg-[#080D18] border border-[#243247]">
                  <div className="text-[10px] text-[#94A3B8]">Flex Capacity</div>
                  <div className="font-mono font-semibold text-[#38BDF8] mt-0.5">
                    {device.flexibleCapacityKw} kW
                  </div>
                </div>
              </div>

              {device.status === 'flex_active' && device.appliedReductionKw > 0 && (
                <div className="mt-2 px-2.5 py-1.5 rounded bg-[#38BDF8]/10 border border-[#38BDF8]/25 text-[11px] text-[#38BDF8] space-y-0.5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1">
                      <Zap className="w-3 h-3" /> Actual Reduction
                    </span>
                    <span className="font-mono font-semibold">-{device.appliedReductionKw.toFixed(2)} kW</span>
                  </div>
                  {device.previousPowerKw !== null && (
                    <div className="flex items-center justify-between text-[10px] text-[#94A3B8]">
                      <span>Before: {device.previousPowerKw.toFixed(2)} kW</span>
                      <span>Now: {device.currentPowerKw.toFixed(2)} kW</span>
                    </div>
                  )}
                </div>
              )}

              <div className="mt-3 pt-2.5 border-t border-[#243247] flex items-center justify-between text-[11px]">
                <span className="text-[#94A3B8] truncate pr-2">{device.currentAction}</span>
                <span className="shrink-0 flex items-center gap-1">
                  {device.trustStatus === 'verified' ? (
                    <Cpu className="w-3.5 h-3.5 text-[#22C55E]" />
                  ) : device.trustStatus === 'revoked' ? (
                    <ShieldAlert className="w-3.5 h-3.5 text-[#EF4444]" />
                  ) : (
                    <WifiOff className="w-3.5 h-3.5 text-[#94A3B8]" />
                  )}
                </span>
              </div>
              {device.status === 'quarantined' && (
                <button
                  type="button"
                  disabled={releaseInProgress === device.id}
                  onClick={() => void handleRelease(device.id)}
                  className="mt-3 w-full rounded-lg border border-[#22C55E]/40 bg-[#22C55E]/10 px-3 py-1.5 text-xs font-medium text-[#22C55E] hover:bg-[#22C55E]/20 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {releaseInProgress === device.id ? 'Releasing...' : 'Release from quarantine'}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {releaseError && (
        <div className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#F87171]">
          {releaseError}
        </div>
      )}
    </div>
  );
};
