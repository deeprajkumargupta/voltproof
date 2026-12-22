import { useEffect } from 'react';
import { useLiveStore } from '../store/liveStore';
import type {
  BackendAnomalyDTO,
  BackendDeviceDTO,
  BackendGridStatusDTO,
  BackendProofDTO,
  EmergencyState,
  WSAttackBlockedPayload,
  WSCommandAckedPayload,
  WSEnvelope,
  WSForecastPayload,
  WSPlanCreatedPayload,
  WSProofConfirmedPayload,
  WSTickPayload,
} from '../types';

const WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:8000/v1/ws';
const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000/v1';

async function fetchLiveSnapshot(): Promise<void> {
  try {
    const [devicesRes, proofsRes, anomaliesRes, creditsRes, gridRes] = await Promise.all([
      fetch(`${API_URL}/devices`),
      fetch(`${API_URL}/proofs`),
      fetch(`${API_URL}/security/anomalies`),
      fetch(`${API_URL}/credits/OWN-001`),
      fetch(`${API_URL}/grid/status`),
    ]);

    const devices = devicesRes.ok ? ((await devicesRes.json()) as BackendDeviceDTO[]) : undefined;
    const proofs = proofsRes.ok ? ((await proofsRes.json()) as BackendProofDTO[]) : undefined;
    const anomalies = anomaliesRes.ok
      ? ((await anomaliesRes.json()) as BackendAnomalyDTO[])
      : undefined;
    const creditsBody = creditsRes.ok
      ? ((await creditsRes.json()) as { balance?: number })
      : undefined;
    const gridStatus = gridRes.ok ? ((await gridRes.json()) as BackendGridStatusDTO) : undefined;

    useLiveStore.getState().hydrateSnapshot({
      devices,
      proofs,
      anomalies,
      creditsBalance: creditsBody?.balance,
      gridStatus,
    });
  } catch {
    // Backend may still be booting; next tick/reconnect will sync
  }
}

export function useWebSocket() {
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      useLiveStore.getState().setConnectionStatus('connecting');

      try {
        ws = new WebSocket(WS_URL);

        ws.onopen = () => {
          if (unmounted) return;
          useLiveStore.getState().setConnectionStatus('connected');
          useLiveStore.getState().setLastError(null);
          void fetchLiveSnapshot();
        };

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data) as WSEnvelope;
            const s = useLiveStore.getState();
            switch (msg.type) {
              case 'tick':
                s.handleTick(msg.payload as WSTickPayload);
                void fetchLiveSnapshot();
                break;
              case 'forecast':
                s.handleForecast(msg.payload as WSForecastPayload);
                break;
              case 'dip_detected': {
                const dip = msg.payload as { predicted_gap_kw?: number; horizon_min?: number };
                s.addActivity({
                  timestamp: s.simTime,
                  type: 'dip',
                  title: 'Supply Dip Forecasted',
                  detail: `Predicted gap ${Number(dip.predicted_gap_kw ?? 0).toFixed(2)} kW in ${dip.horizon_min ?? 15} min`,
                  severity: 'warning',
                });
                break;
              }
              case 'reading_accepted':
                s.handleReadingAccepted(
                  msg.payload as { device_id: string; kw: number; ts: string }
                );
                break;
              case 'plan_created':
                s.handlePlanCreated(msg.payload as WSPlanCreatedPayload);
                break;
              case 'command_acked':
                s.handleCommandAcked(msg.payload as WSCommandAckedPayload);
                void fetchLiveSnapshot();
                break;
              case 'emergency_updated':
                s.handleEmergencyUpdated(msg.payload as EmergencyState);
                break;
              case 'event_status':
                s.handleEventStatus(msg.payload as { event_id: string; status: string });
                break;
              case 'attack_blocked':
                s.handleAttackBlocked(msg.payload as WSAttackBlockedPayload);
                break;
              case 'anomaly': {
                const anom = msg.payload as { kind?: string; device_id?: string; severity?: string };
                s.handleAttackBlocked({
                  scenario: anom.kind ?? 'anomaly',
                  reason: `Severity: ${anom.severity ?? 'high'}`,
                  device_id: anom.device_id,
                });
                break;
              }
              case 'device_quarantined':
                s.handleDeviceQuarantined(msg.payload as { device_id: string });
                break;
              case 'device_released':
                s.handleDeviceReleased(msg.payload as { device_id: string });
                break;
              case 'proof_built':
                void fetchLiveSnapshot();
                break;
              case 'proof_confirmed':
                s.handleProofConfirmed(msg.payload as WSProofConfirmedPayload);
                void fetchLiveSnapshot();
                break;
              case 'reset':
                s.handleReset();
                void fetchLiveSnapshot();
                break;
              default:
                break;
            }
          } catch {
            // Ignore malformed frames
          }
        };

        ws.onerror = () => {
          if (unmounted) return;
          useLiveStore.getState().setLastError('WebSocket connection error');
        };

        ws.onclose = () => {
          if (unmounted) return;
          useLiveStore.getState().setConnectionStatus('disconnected');
          reconnectTimer = window.setTimeout(connect, 3000);
        };
      } catch (err) {
        useLiveStore.getState().setConnectionStatus('disconnected');
        useLiveStore.getState().setLastError(err instanceof Error ? err.message : 'WS failed');
        reconnectTimer = window.setTimeout(connect, 3000);
      }
    };

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, []);
}
