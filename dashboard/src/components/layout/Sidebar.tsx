import React from 'react';
import {
  Activity,
  Cpu,
  Home,
  ShieldAlert,
  FileCheck2,
  ScrollText,
  ServerCog,
  Zap,
  Radio,
} from 'lucide-react';
import { useLiveStore } from '../../store/liveStore';
import type { PageId } from '../../types';

const NAV_ITEMS: { id: PageId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'live-grid', label: 'Live Grid', icon: Activity },
  { id: 'devices', label: 'Device Fleet', icon: Cpu },
  { id: 'owner', label: 'Owner Portal', icon: Home },
  { id: 'scenarios', label: 'Security & Scenarios', icon: ShieldAlert },
  { id: 'proofs', label: 'Proofs & Settlement', icon: FileCheck2 },
  { id: 'ledger', label: 'Settlement Ledger', icon: ScrollText },
  { id: 'system', label: 'System Status', icon: ServerCog },
];

export const Sidebar: React.FC = () => {
  const activePage = useLiveStore((s) => s.activePage);
  const setActivePage = useLiveStore((s) => s.setActivePage);
  const connectionStatus = useLiveStore((s) => s.connectionStatus);
  const securityAlerts = useLiveStore((s) => s.securityAlerts);

  const statusColor =
    connectionStatus === 'connected'
      ? 'bg-[#22C55E]'
      : connectionStatus === 'connecting'
        ? 'bg-[#F59E0B]'
        : 'bg-[#EF4444]';

  return (
    <aside className="w-64 shrink-0 bg-[var(--bg-sidebar)] border-r border-[var(--border-subtle)] flex flex-col justify-between min-h-screen shadow-sm">
      <div>
        {/* Brand */}
        <div className="h-16 px-5 flex items-center gap-3 border-b border-[var(--border-subtle)]">
          <div className="w-9 h-9 rounded-lg bg-[#0EA5E9]/15 border border-[#0EA5E9]/30 flex items-center justify-center text-[#0EA5E9]">
            <Zap className="w-5 h-5" />
          </div>
          <div>
            <div className="font-semibold text-[var(--text-primary)] tracking-tight leading-none">
              VoltProof
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] mt-1">
              Proof-of-Flex VPP
            </div>
          </div>
        </div>

        {/* Navigation */}
        <nav className="p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activePage === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActivePage(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-[#0EA5E9]/12 text-[#0EA5E9] border border-[#0EA5E9]/30'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] border border-transparent'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.id === 'scenarios' && securityAlerts.length > 0 && (
                  <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-[#EF4444]/20 text-[#EF4444] border border-[#EF4444]/30">
                    {securityAlerts.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Status */}
      <div className="p-4 border-t border-[var(--border-subtle)] space-y-3">
        <div className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg p-3 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--text-secondary)] flex items-center gap-1.5">
              <Radio className="w-3.5 h-3.5 text-[#0EA5E9]" />
              Telemetry Mode
            </span>
            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#22C55E]/15 text-[#22C55E]">
              LIVE BACKEND
            </span>
          </div>

          <div className="flex items-center justify-between text-xs pt-1 border-t border-[var(--border-subtle)]">
            <span className="text-[var(--text-secondary)]">Connection</span>
            <span className="flex items-center gap-1.5 text-[var(--text-primary)] capitalize">
              <span className={`w-2 h-2 rounded-full ${statusColor}`} />
              {connectionStatus}
            </span>
          </div>
        </div>

        <div className="text-[11px] text-[var(--text-secondary)] px-1 flex items-center justify-between">
          <span>Helios Sprint 2026</span>
          <span className="text-[#0EA5E9] font-medium">v1.0</span>
        </div>
      </div>
    </aside>
  );
};
