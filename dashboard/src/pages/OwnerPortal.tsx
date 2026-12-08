import { useState } from 'react';
import { BatteryCharging, Home, Plus, PlugZap, Sun, Thermometer, Wallet, Wind } from 'lucide-react';
import { ConnectDeviceModal } from '../components/ConnectDeviceModal';
import { round2, useLiveStore } from '../store/liveStore';
import type { Device, DeviceCategory } from '../types';

const OWNER_ID = 'OWN-001';

const CATEGORY_ICONS: Record<DeviceCategory, typeof BatteryCharging> = {
  'EV Charger': BatteryCharging,
  'Air Conditioner': Thermometer,
  Inverter: Sun,
  'Smart Plug': PlugZap,
};

function statusColor(status: Device['status']): string {
  if (status === 'quarantined' || status === 'revoked') return 'text-[#F87171]';
  if (status === 'offline') return 'text-[#94A3B8]';
  if (status === 'flex_active' || status === 'online' || status === 'active') return 'text-[#34D399]';
  return 'text-[#CBD5E1]';
}

export function OwnerPortal() {
  const devices = useLiveStore((state) => state.devices);
  const creditsEarned = useLiveStore((state) => state.creditsEarned);
  const addLocalDevice = useLiveStore((state) => state.addLocalDevice);
  const [isConnectModalOpen, setIsConnectModalOpen] = useState(false);
  const ownerDevices = devices.filter((device) => device.ownerId === OWNER_ID);

  const connectDevice = (device: Device) => {
    addLocalDevice(device);
    setIsConnectModalOpen(false);
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-col justify-between gap-5 rounded-2xl border border-[#243247] bg-[#111B2B] p-6 sm:flex-row sm:items-center">
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#38BDF8]/30 bg-[#0EA5E9]/10 text-[#38BDF8]">
            <Home className="h-7 w-7" />
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#38BDF8]">Consumer / Owner Portal</p>
            <h2 className="mt-1 text-2xl font-bold text-white">Alice&apos;s Home</h2>
            <p className="mt-1 text-xs text-[#94A3B8]">Owner ID: <span className="font-mono text-[#CBD5E1]">{OWNER_ID}</span></p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setIsConnectModalOpen(true)}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#38BDF8]/40 bg-[#0EA5E9] px-5 py-3 text-sm font-semibold text-white shadow-[0_0_24px_rgba(14,165,233,0.22)] transition hover:border-[#7DD3FC] hover:bg-[#0284C7] hover:shadow-[0_0_30px_rgba(14,165,233,0.35)]"
        >
          <Plus className="h-4 w-4" />
          Connect New Device
        </button>
      </section>

      <section className="flex flex-col justify-between gap-5 rounded-2xl border border-[#0EA5E9]/25 bg-gradient-to-r from-[#0EA5E9]/10 to-[#111B2B] p-6 sm:flex-row sm:items-center">
        <div className="flex items-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#0EA5E9]/15 text-[#38BDF8]">
            <Wallet className="h-6 w-6" />
          </div>
          <div>
            <p className="text-sm text-[#CBD5E1]">Total Credits Earned</p>
            <p className="mt-1 font-mono text-3xl font-bold text-white">
              {round2(creditsEarned).toFixed(2)} <span className="text-sm font-semibold text-[#38BDF8]">VPT</span>
            </p>
          </div>
        </div>
        <p className="text-xs text-[#94A3B8]">Credits update as confirmed proofs arrive.</p>
      </section>

      <section className="space-y-4">
        <div className="flex items-end justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-white">My VPP Devices</h3>
            <p className="mt-1 text-xs text-[#94A3B8]">Live fleet status and participation controls.</p>
          </div>
          <span className="text-xs text-[#64748B]">{ownerDevices.length} connected</span>
        </div>

        {ownerDevices.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#334155] bg-[#0D1422] px-6 py-12 text-center">
            <Wind className="mx-auto h-8 w-8 text-[#38BDF8]" />
            <p className="mt-3 text-sm font-medium text-[#E2E8F0]">Your home fleet is ready to grow</p>
            <p className="mt-1 text-xs text-[#94A3B8]">Connect a device to see it here and join the VPP demo.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {ownerDevices.map((device) => {
              const Icon = CATEGORY_ICONS[device.category];
              return (
                <article key={device.id} className="rounded-xl border border-[#243247] bg-[#111B2B] p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#243247] bg-[#080D18] text-[#38BDF8]">
                        <Icon className="h-5 w-5" />
                      </div>
                      <div>
                        <h4 className="font-mono text-sm font-semibold text-[#F1F5F9]">{device.id}</h4>
                        <p className="mt-0.5 text-xs text-[#94A3B8]">{device.category}</p>
                      </div>
                    </div>
                    <span className={`flex items-center gap-1.5 text-[11px] font-medium ${statusColor(device.status)}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${device.status === 'offline' ? 'bg-[#64748B]' : 'bg-current'}`} />
                      {device.localOnly ? 'Demo connected' : device.currentAction}
                    </span>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <div className="rounded-lg border border-[#243247] bg-[#080D18] p-3">
                      <p className="text-[10px] text-[#64748B]">Current Power</p>
                      <p className="mt-1 font-mono text-sm font-semibold text-white">{device.currentPowerKw.toFixed(2)} kW</p>
                    </div>
                    <div className="rounded-lg border border-[#243247] bg-[#080D18] p-3">
                      <p className="text-[10px] text-[#64748B]">Flex Capacity</p>
                      <p className="mt-1 font-mono text-sm font-semibold text-[#38BDF8]">{device.flexibleCapacityKw.toFixed(2)} kW</p>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-[#243247] pt-3 text-xs">
                    <span className="text-[#94A3B8]">Opt-In to VPP</span>
                    <span className={`rounded-full px-2.5 py-1 font-medium ${device.optIn ? 'bg-[#34D399]/10 text-[#34D399]' : 'bg-[#475569]/20 text-[#94A3B8]'}`}>
                      {device.optIn ? 'Enabled' : 'Paused'}
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {isConnectModalOpen && (
        <ConnectDeviceModal
          existingDeviceIds={devices.map((device) => device.id)}
          onClose={() => setIsConnectModalOpen(false)}
          onConnected={connectDevice}
        />
      )}
    </div>
  );
}
