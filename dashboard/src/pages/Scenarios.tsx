import React, { useCallback, useEffect, useState } from 'react';
import { ShieldAlert, Zap, RotateCcw, AlertOctagon, Trash2 } from 'lucide-react';
import { useLiveStore } from '../store/liveStore';
import type { AttackScenarioType } from '../types';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000/v1';

export const Scenarios: React.FC = () => {
  const securityAlerts = useLiveStore((s) => s.securityAlerts);
  const clearAlerts = useLiveStore((s) => s.clearAlerts);
  const addActivity = useLiveStore((s) => s.addActivity);
  const simTime = useLiveStore((s) => s.simTime);
  const devices = useLiveStore((s) => s.devices);
  const connectionStatus = useLiveStore((s) => s.connectionStatus);
  const lastTelemetryAt = useLiveStore((s) => s.lastTelemetryAt);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [simulatorStatus, setSimulatorStatus] = useState<'running' | 'stopped' | 'unknown'>('unknown');
  const [simulatorBusy, setSimulatorBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const telemetryIsFresh =
    lastTelemetryAt !== null && now - lastTelemetryAt <= 15000;
  const externallyRunning =
    devices.length > 0 && connectionStatus === 'connected' && telemetryIsFresh;
  const isRunning = externallyRunning || simulatorStatus === 'running';

  const refreshSimulatorStatus = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/simulator/status`);
      if (!res.ok) throw new Error(`Backend returned HTTP ${res.status}`);
      const body = (await res.json()) as { status: 'running' | 'stopped' };
      setSimulatorStatus(body.status);
    } catch (err) {
      setSimulatorStatus('unknown');
      setStatusMessage(err instanceof Error ? err.message : 'Unable to read simulator status');
    }
  }, []);

  useEffect(() => {
    void refreshSimulatorStatus();
    const timer = window.setInterval(() => void refreshSimulatorStatus(), 5000);
    return () => window.clearInterval(timer);
  }, [refreshSimulatorStatus]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const toggleSimulator = async () => {
    if (externallyRunning) return;
    setSimulatorBusy(true);
    try {
      const action = simulatorStatus === 'running' ? 'stop' : 'start';
      const res = await fetch(`${API_URL}/simulator/${action}`, { method: 'POST' });
      if (!res.ok) {
        throw new Error(`Simulator ${action} failed (HTTP ${res.status}): ${await res.text()}`);
      }
      const body = (await res.json()) as { status: 'running' | 'stopped' };
      setSimulatorStatus(body.status);
      setStatusMessage(`Simulator ${action === 'start' ? 'started' : 'stopped'}.`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Simulator control request failed');
    } finally {
      setSimulatorBusy(false);
    }
  };

  const runScenario = async (scenario: AttackScenarioType) => {
    try {
      const res = await fetch(`${API_URL}/scenarios/${scenario}/start`, { method: 'POST' });
      if (!res.ok) {
        const text = await res.text();
        setStatusMessage(`Backend returned HTTP ${res.status}: ${text}`);
        return;
      }
      const result = (await res.json()) as { status?: string; defense?: string };
      setStatusMessage(
        result.status === 'blocked'
          ? `Scenario "${scenario}" detected and blocked${result.defense ? ` by ${result.defense}` : ''}.`
          : `Scenario "${scenario}" queued on live backend.`
      );
      addActivity({
        timestamp: simTime,
        type: 'security',
        title: `Scenario Triggered: ${scenario}`,
        detail: 'Queued via POST /v1/scenarios/' + scenario + '/start',
        severity: 'warning',
      });
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : 'Failed to reach backend scenario endpoint'
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#111B2B] border border-[#243247] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-[#F1F5F9]">Simulator Control</h2>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Status: <span className={isRunning ? 'text-[#22C55E]' : 'text-[#F59E0B]'}>
              {externallyRunning
                ? 'Running (External)'
                : simulatorStatus === 'unknown'
                  ? 'Unknown'
                  : simulatorStatus === 'running'
                    ? 'Running'
                    : 'Stopped'}
            </span>
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isRunning}
          aria-label="Simulator Status"
          onClick={() => void toggleSimulator()}
          disabled={simulatorBusy || externallyRunning}
          className={`inline-flex items-center gap-3 rounded-full border px-5 py-3 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            isRunning
              ? 'border-[#22C55E]/50 bg-[#22C55E]/15 text-[#22C55E]'
              : 'border-[#64748B]/50 bg-[#64748B]/10 text-[#CBD5E1]'
          }`}
        >
          <span className={`h-3 w-3 rounded-full ${isRunning ? 'bg-[#22C55E]' : 'bg-[#64748B]'}`} />
          {simulatorBusy
            ? 'Updating…'
            : externallyRunning
              ? 'Simulator Status: Running (External)'
              : `Simulator Status: ${simulatorStatus === 'running' ? 'Running' : 'Stopped'}`}
        </button>
      </div>

      {/* Mode Notice */}
      <div className="bg-[#111B2B] border border-[#243247] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[#F1F5F9]">
            Interactive Zero-Trust Attack Simulator
          </h2>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Connected to LIVE BACKEND — triggers /v1/scenarios/*/start and streams security alerts from /v1/ws.
          </p>
          {statusMessage && <p className="text-xs text-[#38BDF8] mt-1">{statusMessage}</p>}
        </div>
        {securityAlerts.length > 0 && (
          <button
            onClick={clearAlerts}
            className="px-3 py-1.5 rounded-lg bg-[#080D18] border border-[#243247] text-xs text-[#94A3B8] hover:text-[#F1F5F9] flex items-center gap-1.5 self-start"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Alerts
          </button>
        )}
      </div>

      {/* 3 Scenario Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-[#111B2B] border border-[#243247] rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="w-10 h-10 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/30 flex items-center justify-center text-[#EF4444] mb-4">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-[#F1F5F9]">A. Fake Flex Attack</h3>
            <p className="text-xs text-[#94A3B8] mt-2 leading-relaxed">
              A malicious device reports flexibility that it did not actually deliver.
              Feeder-level cross-check detects the discrepancy and blocks the invalid proof.
            </p>
          </div>
          <button
            onClick={() => void runScenario('fake_flex')}
            className="mt-5 w-full py-2 px-3 rounded-lg bg-[#EF4444]/15 hover:bg-[#EF4444]/25 border border-[#EF4444]/40 text-xs font-semibold text-[#EF4444] transition-colors"
          >
            Simulate Fake Flex
          </button>
        </div>

        <div className="bg-[#111B2B] border border-[#243247] rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="w-10 h-10 rounded-lg bg-[#F59E0B]/15 border border-[#F59E0B]/30 flex items-center justify-center text-[#F59E0B] mb-4">
              <Zap className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-[#F1F5F9]">B. Botnet Burst Attack</h3>
            <p className="text-xs text-[#94A3B8] mt-2 leading-relaxed">
              Multiple compromised devices attempt to switch simultaneously, threatening feeder
              stability. Blast-radius protection rate-limits and blocks excess commands.
            </p>
          </div>
          <button
            onClick={() => void runScenario('botnet_burst')}
            className="mt-5 w-full py-2 px-3 rounded-lg bg-[#F59E0B]/15 hover:bg-[#F59E0B]/25 border border-[#F59E0B]/40 text-xs font-semibold text-[#F59E0B] transition-colors"
          >
            Simulate Botnet Burst
          </button>
        </div>

        <div className="bg-[#111B2B] border border-[#243247] rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="w-10 h-10 rounded-lg bg-[#38BDF8]/15 border border-[#38BDF8]/30 flex items-center justify-center text-[#38BDF8] mb-4">
              <RotateCcw className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-[#F1F5F9]">C. Replay Attack</h3>
            <p className="text-xs text-[#94A3B8] mt-2 leading-relaxed">
              An attacker reuses a previously captured signed telemetry reading. Nonce registry
              validation detects the stale nonce and rejects the replayed message.
            </p>
          </div>
          <button
            onClick={() => void runScenario('replay_attack')}
            className="mt-5 w-full py-2 px-3 rounded-lg bg-[#38BDF8]/15 hover:bg-[#38BDF8]/25 border border-[#38BDF8]/40 text-xs font-semibold text-[#38BDF8] transition-colors"
          >
            Simulate Replay Attack
          </button>
        </div>
      </div>

      {/* Security Alerts Log */}
      <div className="bg-[#111B2B] border border-[#243247] rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-[#F1F5F9]">Security Incident & Block Log</h3>
          <span className="text-xs text-[#94A3B8]">{securityAlerts.length} blocked</span>
        </div>

        {securityAlerts.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#94A3B8] border border-dashed border-[#243247] rounded-lg">
            No security incidents recorded yet.
          </div>
        ) : (
          <div className="space-y-3">
            {securityAlerts.map((alert) => (
              <div
                key={alert.id}
                className="p-4 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/40 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[#EF4444] font-semibold text-sm">
                    <AlertOctagon className="w-4 h-4 shrink-0" />
                    <span>{alert.title}</span>
                  </div>
                  <span className="font-mono text-xs text-[#94A3B8]">{alert.timestamp}</span>
                </div>

                <p className="text-xs text-[#F1F5F9]">{alert.reason}</p>

                {alert.affectedDevices.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-[11px] text-[#94A3B8]">Affected:</span>
                    {alert.affectedDevices.map((dev) => (
                      <span
                        key={dev}
                        className="px-2 py-0.5 rounded bg-[#080D18] border border-[#EF4444]/30 font-mono text-[11px] text-[#EF4444]"
                      >
                        {dev}
                      </span>
                    ))}
                  </div>
                )}

                {Object.keys(alert.details).length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
                    {Object.entries(alert.details).map(([k, v]) => (
                      <div key={k} className="p-2 rounded bg-[#080D18]/80 border border-[#243247] text-[11px]">
                        <div className="text-[#94A3B8] capitalize">{k.replace(/([A-Z])/g, ' $1')}</div>
                        <div className="font-mono text-[#F1F5F9] mt-0.5">{String(v)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
