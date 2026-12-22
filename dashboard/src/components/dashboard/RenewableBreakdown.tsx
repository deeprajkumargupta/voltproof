import React from 'react';
import { Sun, Wind, Leaf } from 'lucide-react';
import { round2, useLiveStore } from '../../store/liveStore';

export const RenewableBreakdown: React.FC = () => {
  const solarKw = useLiveStore((s) => s.solarKw);
  const windKw = useLiveStore((s) => s.windKw);
  const renewableKw = useLiveStore((s) => s.renewableKw);
  const solarCapacityKw = useLiveStore((s) => s.solarCapacityKw) || 180;
  const windCapacityKw = useLiveStore((s) => s.windCapacityKw) || 120;
  const demandKw = useLiveStore((s) => s.demandKw);

  const solarPct = Math.min(100, Math.round((solarKw / solarCapacityKw) * 100));
  const windPct = Math.min(100, Math.round((windKw / windCapacityKw) * 100));
  const coveragePct = demandKw > 0 ? Math.min(100, Math.round((renewableKw / demandKw) * 100)) : 0;

  return (
    <div className="bg-[#111B2B] border border-[#243247] rounded-xl p-5 flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-semibold text-[#F1F5F9]">Renewable Energy Mix</h2>
          <span className="text-xs font-medium text-[#22C55E] flex items-center gap-1">
            <Leaf className="w-3.5 h-3.5" />
            {coveragePct}% of Demand
          </span>
        </div>

        <div className="space-y-4">
          {/* Solar */}
          <div>
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="flex items-center gap-2 text-[#F1F5F9]">
                <Sun className="w-4 h-4 text-[#F59E0B]" />
                Solar PV
              </span>
              <span className="font-mono text-[#F1F5F9]">
                {round2(solarKw).toFixed(2)} kW <span className="text-[#94A3B8]">({solarPct}%)</span>
              </span>
            </div>
            <div className="h-2 rounded-full bg-[#080D18] overflow-hidden">
              <div
                className="h-full bg-[#F59E0B] rounded-full transition-all duration-500"
                style={{ width: `${solarPct}%` }}
              />
            </div>
          </div>

          {/* Wind */}
          <div>
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="flex items-center gap-2 text-[#F1F5F9]">
                <Wind className="w-4 h-4 text-[#38BDF8]" />
                Wind Turbines
              </span>
              <span className="font-mono text-[#F1F5F9]">
                {round2(windKw).toFixed(2)} kW <span className="text-[#94A3B8]">({windPct}%)</span>
              </span>
            </div>
            <div className="h-2 rounded-full bg-[#080D18] overflow-hidden">
              <div
                className="h-full bg-[#38BDF8] rounded-full transition-all duration-500"
                style={{ width: `${windPct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="mt-5 pt-4 border-t border-[#243247] flex items-center justify-between">
        <span className="text-xs text-[#94A3B8]">Total Clean Generation</span>
        <span className="text-lg font-bold text-[#22C55E] font-mono">{round2(renewableKw).toFixed(2)} kW</span>
      </div>
    </div>
  );
};
