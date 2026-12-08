import { useState } from 'react';
import { Sidebar } from './components/layout/Sidebar';
import { Topbar } from './components/layout/Topbar';
import { useLiveStore } from './store/liveStore';
import { useWebSocket } from './ws/useWebSocket';
import { LiveGrid } from './pages/LiveGrid';
import { Devices } from './pages/Devices';
import { OwnerPortal } from './pages/OwnerPortal';
import { Scenarios } from './pages/Scenarios';
import { Proofs } from './pages/Proofs';
import { SettlementLedger } from './pages/SettlementLedger';
import { SystemStatus } from './pages/SystemStatus';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000/v1';

function DemoOverlay() {
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const connectionStatus = useLiveStore((s) => s.connectionStatus);

  if (connectionStatus === 'connected') return null;

  const startDemo = async () => {
    setStarting(true);
    setMessage('Waiting for the backend to become ready…');
    try {
      let backendReady = false;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        try {
          const response = await fetch(`${API_URL}/health/live`);
          if (response.ok) {
            backendReady = true;
            break;
          }
        } catch {
          // The launcher may still be starting the backend.
        }
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
      }
      if (!backendReady) {
        throw new Error('Backend is still unavailable. Start the stack with demo.ps1 and try again.');
      }

      const response = await fetch(`${API_URL}/simulator/start`, { method: 'POST' });
      if (!response.ok) {
        throw new Error(`Simulator start failed (HTTP ${response.status}): ${await response.text()}`);
      }
      setMessage('Simulator started. The Cloud Pass will run automatically as telemetry arrives.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to start the demo.');
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#070B13]/95 p-6 backdrop-blur-sm">
      <div className="w-full max-w-xl rounded-2xl border border-[#243247] bg-[#111B2B] p-8 text-center shadow-2xl">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-[#38BDF8]/15 text-[#38BDF8]">
          <span className="text-2xl font-bold">VP</span>
        </div>
        <p className="text-xs font-semibold uppercase tracking-[0.25em] text-[#38BDF8]">
          VoltProof live demo
        </p>
        <h1 className="mt-3 text-3xl font-bold text-[#F1F5F9]">Start the Cloud Pass</h1>
        <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[#94A3B8]">
          The backend is not connected. Start the simulator from here; incoming telemetry will
          drive forecasting, dispatch, proof generation, and settlement.
        </p>
        <button
          type="button"
          onClick={() => void startDemo()}
          disabled={starting}
          className="mt-7 w-full rounded-xl bg-[#0EA5E9] px-6 py-4 text-base font-bold tracking-wide text-white transition-colors hover:bg-[#0284C7] disabled:cursor-wait disabled:opacity-60"
        >
          {starting ? 'STARTING DEMO…' : 'START DEMO'}
        </button>
        {message && (
          <p role="status" className="mt-4 text-sm text-[#CBD5E1]">
            {message}
          </p>
        )}
      </div>
    </div>
  );
}

export function App() {
  useWebSocket();
  const activePage = useLiveStore((s) => s.activePage);
  const theme = useLiveStore((s) => s.theme);

  return (
    <div className={`${theme} min-h-screen bg-[var(--bg-main)] text-[var(--text-primary)] flex transition-colors duration-200`}>
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0 bg-[var(--bg-main)]">
        <Topbar />
        <main className="flex-1 p-6 overflow-y-auto">
          {activePage === 'live-grid' && <LiveGrid />}
          {activePage === 'devices' && <Devices />}
          {activePage === 'owner' && <OwnerPortal />}
          {activePage === 'scenarios' && <Scenarios />}
          {activePage === 'proofs' && <Proofs />}
          {activePage === 'ledger' && <SettlementLedger />}
          {activePage === 'system' && <SystemStatus />}
        </main>
      </div>
      <DemoOverlay />
    </div>
  );
}

export default App;
