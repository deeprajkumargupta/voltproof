import { create } from 'zustand';
import type {
  ActivityEvent,
  BackendAnomalyDTO,
  BackendDeviceDTO,
  BackendGridStatusDTO,
  BackendProofDTO,
  ConnectionMode,
  ConnectionStatus,
  Device,
  DeviceCategory,
  DeviceStatus,
  EmergencyState,
  GridPoint,
  PageId,
  ProofRecord,
  ProofStatus,
  SecurityAlert,
  WSAttackBlockedPayload,
  WSCommandAckedPayload,
  WSForecastPayload,
  WSPlanCreatedPayload,
  WSProofConfirmedPayload,
  WSTickPayload,
} from '../types';

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

const CATEGORY_MAP: Record<string, DeviceCategory> = {
  ev: 'EV Charger',
  ac: 'Air Conditioner',
  inverter: 'Inverter',
  plug: 'Smart Plug',
};

function mapDeviceStatus(status: string): DeviceStatus {
  switch (status) {
    case 'active':
    case 'online':
    case 'normal':
    case 'flex_active':
    case 'quarantined':
    case 'offline':
    case 'revoked':
      return status;
    default:
      return 'active';
  }
}

export function mapBackendDevice(d: BackendDeviceDTO): Device {
  let status = mapDeviceStatus(d.status);
  const currentPowerKw = round2(d.last_reading?.kw ?? 0);
  const flexibleCapacityKw = round2(d.last_reading?.flex_capacity_kw ?? 0);
  const targetReductionKw = round2(d.target_reduction_kw ?? 0);
  const appliedReductionKw = round2(d.applied_reduction_kw ?? 0);
  const previousPowerKw =
    d.previous_kw !== undefined && d.previous_kw !== null ? round2(d.previous_kw) : null;
  const isBlocked = status === 'quarantined' || status === 'revoked';

  // Only show FLEX ACTIVE when the backend confirms the simulator acknowledged the reduction.
  if (!isBlocked && d.state === 'flex_active' && appliedReductionKw > 0) {
    status = 'flex_active';
  }

  let currentAction = 'Normal telemetry';
  if (isBlocked) {
    currentAction = status === 'revoked' ? 'Revoked' : 'Quarantined';
  } else if (status === 'flex_active') {
    currentAction = `Reduced -${appliedReductionKw.toFixed(2)} kW`;
  } else if (d.state === 'pending_dispatch') {
    currentAction = `Command sent (${targetReductionKw.toFixed(2)} kW, awaiting ack)`;
  } else if (d.state === 'refused') {
    currentAction = 'Command refused';
  }

  return {
    id: d.id,
    name: d.id,
    ownerId: d.owner_id,
    category: CATEGORY_MAP[d.type] ?? 'EV Charger',
    feeder: d.feeder_id || 'FDR-01',
    currentPowerKw,
    previousPowerKw,
    baselinePowerKw: round2(d.rated_kw ?? 0),
    flexibleCapacityKw,
    targetReductionKw,
    appliedReductionKw,
    status,
    dispatchState: d.state,
    commandStatus: d.command_status ?? null,
    currentAction,
    trustStatus: isBlocked ? 'revoked' : d.trust_score < 0.6 ? 'flagged' : 'verified',
    lastSeen: d.last_reading?.ts ?? '--',
    optIn: d.opt_in,
  };
}

function mapProofStatus(status: string): ProofStatus {
  if (status === 'confirmed') return 'verified';
  if (status === 'withheld' || status === 'rejected') return 'rejected';
  return 'pending';
}

export function mapBackendProof(p: BackendProofDTO): ProofRecord {
  return {
    proofId: p.id,
    eventId: p.event_id,
    deviceId: p.device_id,
    deviceHash: p.payload?.device_hash ?? p.readings_root ?? '--',
    baselineKwh: round2(p.baseline_kwh),
    actualKwh: round2(p.actual_kwh),
    flexDeliveredKwh: round2(p.flex_kwh),
    proofHash: p.proof_hash,
    txHash: p.tx_hash ?? 'Pending on-chain',
    creditsEarned: round2(p.credits_minted ?? 0),
    status: mapProofStatus(p.status),
    timestamp: p.created_at,
  };
}

export function mapBackendAnomaly(a: BackendAnomalyDTO): SecurityAlert {
  const detail: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(a.detail ?? {})) {
    if (typeof v === 'string' || typeof v === 'number') {
      detail[k] = v;
    }
  }
  return {
    id: `sec-${a.id}`,
    timestamp: a.created_at,
    scenario: a.kind,
    title: `${a.kind.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())} Blocked`,
    reason: String(a.detail?.message ?? a.detail?.code ?? a.kind),
    affectedDevices: a.device_id ? [a.device_id] : [],
    details: detail,
    blocked: true,
  };
}

interface LiveState {
  theme: 'dark' | 'light';
  toggleTheme: () => void;

  activePage: PageId;
  setActivePage: (page: PageId) => void;

  mode: ConnectionMode;
  connectionStatus: ConnectionStatus;
  setConnectionStatus: (status: ConnectionStatus) => void;
  lastTelemetryAt: number | null;
  lastError: string | null;
  setLastError: (err: string | null) => void;

  simTime: string;
  demandKw: number;
  solarKw: number;
  windKw: number;
  renewableKw: number;
  solarCapacityKw: number;
  windCapacityKw: number;
  currentGapKw: number;
  lastPredictedGapKw: number;
  flexibleCapacityKw: number;
  creditsEarned: number;
  activeEventId: string | null;
  dispatchStatus: 'Idle' | 'Forecasting' | 'Dispatching' | 'Settling';
  emergency: EmergencyState;
  simHourOverride: number | null;
  demoQuarantineReductionKw: number;

  gridSeries: GridPoint[];
  devices: Device[];
  activities: ActivityEvent[];
  securityAlerts: SecurityAlert[];
  proofs: ProofRecord[];

  hydrateSnapshot: (data: {
    devices?: BackendDeviceDTO[];
    proofs?: BackendProofDTO[];
    anomalies?: BackendAnomalyDTO[];
    creditsBalance?: number;
    gridStatus?: BackendGridStatusDTO;
  }) => void;
  handleTick: (payload: WSTickPayload & { emergency?: EmergencyState }) => void;
  handleForecast: (payload: WSForecastPayload) => void;
  handleReadingAccepted: (payload: { device_id: string; kw: number; ts: string }) => void;
  handlePlanCreated: (payload: WSPlanCreatedPayload) => void;
  handleCommandAcked: (payload: WSCommandAckedPayload) => void;
  handleEmergencyUpdated: (payload: EmergencyState) => void;
  handleEventStatus: (payload: { event_id: string; status: string }) => void;
  handleAttackBlocked: (payload: WSAttackBlockedPayload) => void;
  handleDeviceQuarantined: (payload: { device_id: string }) => void;
  handleDeviceReleased: (payload: { device_id: string }) => void;
  handleProofConfirmed: (payload: WSProofConfirmedPayload) => void;
  handleReset: () => void;
  addActivity: (event: Omit<ActivityEvent, 'id'>) => void;
  clearAlerts: () => void;
  addLocalDevice: (device: Device) => void;
}

const INITIAL_EMERGENCY: EmergencyState = {
  active: false,
  status: 'normal',
  event_id: null,
  initial_demand_kw: 0,
  additional_demand_kw: 0,
  clean_supply_kw: 0,
  available_flex_kw: 0,
  requested_reduction_kw: 0,
  actual_reduction_kw: 0,
  remaining_gap_kw: 0,
  started_at: null,
  phase: 'Grid operating within normal balance',
  trimmed_by_blast_limit: false,
};

export const useLiveStore = create<LiveState>((set) => ({
  theme: typeof window !== 'undefined' && localStorage.getItem('vp_theme') === 'light' ? 'light' : 'dark',
  toggleTheme: () =>
    set((state) => {
      const next = state.theme === 'dark' ? 'light' : 'dark';
      if (typeof window !== 'undefined') localStorage.setItem('vp_theme', next);
      return { theme: next };
    }),

  activePage: 'live-grid',
  setActivePage: (page) => set({ activePage: page }),

  mode: 'LIVE',
  connectionStatus: 'connecting',
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),
  lastTelemetryAt: null,
  lastError: null,
  setLastError: (lastError) => set({ lastError }),

  simTime: '--:--:--',
  demandKw: 0,
  solarKw: 0,
  windKw: 0,
  renewableKw: 0,
  solarCapacityKw: 180,
  windCapacityKw: 120,
  currentGapKw: 0,
  lastPredictedGapKw: 0,
  flexibleCapacityKw: 0,
  creditsEarned: 0,
  activeEventId: null,
  dispatchStatus: 'Idle',
  emergency: INITIAL_EMERGENCY,
  simHourOverride: null,
  demoQuarantineReductionKw: 0,

  gridSeries: [],
  devices: [],
  activities: [],
  securityAlerts: [],
  proofs: [],

  hydrateSnapshot: ({ devices, proofs, anomalies, creditsBalance, gridStatus }) =>
    set((state) => {
      const backendDevices = devices?.map(mapBackendDevice);
      const backendIds = new Set(backendDevices?.map((device) => device.id) ?? []);
      const localDevices = state.devices.filter(
        (device) => device.localOnly && !backendIds.has(device.id)
      );
      const nextDevices = backendDevices ? [...backendDevices, ...localDevices] : state.devices;
      const nextProofs = proofs ? proofs.map(mapBackendProof) : state.proofs;
      const nextAlerts = anomalies ? anomalies.map(mapBackendAnomaly) : state.securityAlerts;

      const flexCap = nextDevices.reduce(
        (sum, d) =>
          d.status === 'active' || d.status === 'online' || d.status === 'flex_active'
            ? sum + d.flexibleCapacityKw
            : sum,
        0
      );
      const computedCredits =
        creditsBalance !== undefined
          ? round2(creditsBalance)
          : round2(
              nextProofs.reduce(
                (sum, p) => (p.status === 'verified' ? sum + p.creditsEarned : sum),
                0
              )
            );

      const gridPatch = gridStatus
        ? {
            demandKw: round2(gridStatus.demand_kw),
            solarKw: round2(gridStatus.solar_kw),
            windKw: round2(gridStatus.wind_kw),
            renewableKw: round2(gridStatus.solar_kw + gridStatus.wind_kw),
            currentGapKw: round2(Math.max(0, gridStatus.gap_kw)),
            solarCapacityKw: gridStatus.solar_capacity_kw || 180,
            windCapacityKw: gridStatus.wind_capacity_kw || 120,
            emergency: gridStatus.emergency ?? state.emergency,
            activeEventId:
              gridStatus.active_event_id !== undefined
                ? gridStatus.active_event_id
                : state.activeEventId,
            dispatchStatus: (
              gridStatus.active_event_id
                ? 'Dispatching'
                : state.dispatchStatus === 'Dispatching'
                  ? 'Idle'
                  : state.dispatchStatus
            ) as LiveState['dispatchStatus'],
            simHourOverride: gridStatus.sim_hour_override,
          }
        : {};

      return {
        devices: nextDevices,
        proofs: nextProofs,
        securityAlerts: nextAlerts,
        flexibleCapacityKw: round2(flexCap),
        creditsEarned: computedCredits,
        ...gridPatch,
      };
    }),

  handleTick: (payload) =>
    set((state) => {
      const demandKw = round2(payload.demand_kw ?? state.demandKw);
      const hasSeparateRenewables =
        payload.solar_kw !== undefined || payload.wind_kw !== undefined;
      const solarKw = round2(
        hasSeparateRenewables ? (payload.solar_kw ?? 0) : (payload.clean_supply_kw ?? state.solarKw)
      );
      const windKw = round2(hasSeparateRenewables ? (payload.wind_kw ?? 0) : 0);
      const renewableKw = round2(solarKw + windKw);
      const measuredGapKw = round2(payload.current_gap_kw ?? demandKw - renewableKw);
      const gapKw = round2(
        Math.max(0, measuredGapKw - (state.demoQuarantineReductionKw ?? 0))
      );
      const predictedGapKw = round2(state.lastPredictedGapKw);

      const nextPoint: GridPoint = {
        time: payload.sim_time,
        demandKw,
        solarKw,
        windKw,
        renewableKw,
        gapKw,
        predictedGapKw,
      };

      const nextSeries = [...state.gridSeries.slice(-23), nextPoint];
      const flexCap = state.devices.reduce(
        (sum, d) =>
          d.status === 'active' || d.status === 'online' ? sum + d.flexibleCapacityKw : sum,
        0
      );

      return {
        simTime: payload.sim_time,
        demandKw,
        solarKw,
        windKw,
        renewableKw,
        currentGapKw: gapKw,
        flexibleCapacityKw: round2(flexCap),
        gridSeries: nextSeries,
        lastTelemetryAt: Date.now(),
      };
    }),

  handleForecast: (payload) =>
    set((state) => {
      const points = payload.points ?? [];
      if (points.length === 0) {
        return {};
      }
      const predicted = round2(Number(points[0].predicted_gap_kw ?? 0));
      const updatedSeries =
        state.gridSeries.length > 0
          ? state.gridSeries.map((pt, idx) =>
              idx === state.gridSeries.length - 1 ? { ...pt, predictedGapKw: predicted } : pt
            )
          : state.gridSeries;

      return {
        lastPredictedGapKw: predicted,
        gridSeries: updatedSeries,
        dispatchStatus: state.dispatchStatus === 'Idle' ? 'Forecasting' : state.dispatchStatus,
      };
    }),

  handleReadingAccepted: (payload) =>
    set((state) => {
      const updatedDevices = state.devices.map((d) =>
        d.id === payload.device_id
          ? {
              ...d,
              currentPowerKw: round2(payload.kw),
              lastSeen: payload.ts,
            }
          : d
      );
      return { devices: updatedDevices, lastTelemetryAt: Date.now() };
    }),

  handlePlanCreated: (payload) =>
    set((state) => {
      const itemMap = new Map(payload.items.map((item) => [item.device_id, item]));
      const updatedDevices = state.devices.map((device) => {
        const plan = itemMap.get(device.id);
        if (!plan || device.status === 'quarantined' || device.status === 'offline' || device.status === 'revoked') {
          return device;
        }
        const reductionKw = round2(Number(plan.target_kw ?? plan.reduction_kw ?? 0));
        return {
          ...device,
          dispatchState: 'pending_dispatch',
          commandStatus: 'pending',
          targetReductionKw: reductionKw,
          currentAction: `Command sent (${reductionKw} kW, awaiting ack)`,
          lastSeen: state.simTime,
        };
      });

      const newActivity: ActivityEvent = {
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: state.simTime,
        type: 'dispatch',
        title: `Dispatch Plan ${payload.event_id} Created`,
        detail: `Sent reduction commands to ${payload.items.length} eligible devices (awaiting simulator ack).`,
        severity: 'info',
      };

      return {
        activeEventId: payload.event_id,
        dispatchStatus: 'Dispatching',
        devices: updatedDevices,
        activities: [newActivity, ...state.activities].slice(0, 30),
      };
    }),

  handleCommandAcked: (payload) =>
    set((state) => {
      const appliedKw = round2(Number(payload.applied_kw ?? 0));
      const isRestore = payload.action === 'restore';
      const updatedDevices = state.devices.map((d) => {
        if (d.id !== payload.device_id) return d;
        if (isRestore) {
          return {
            ...d,
            status: 'active' as const,
            dispatchState: 'idle',
            commandStatus: 'acked',
            targetReductionKw: 0,
            appliedReductionKw: 0,
            previousPowerKw: null,
            currentAction: 'Normal telemetry',
          };
        }
        if (payload.accepted && appliedKw > 0) {
          return {
            ...d,
            status: 'flex_active' as const,
            dispatchState: 'flex_active',
            commandStatus: 'acked',
            appliedReductionKw: appliedKw,
            previousPowerKw:
              payload.previous_kw !== undefined && payload.previous_kw !== null
                ? round2(payload.previous_kw)
                : d.currentPowerKw,
            currentAction: `Reduced -${appliedKw.toFixed(2)} kW`,
          };
        }
        return {
          ...d,
          dispatchState: 'refused',
          commandStatus: 'refused',
          currentAction: payload.reason || 'Command refused',
        };
      });
      return { devices: updatedDevices };
    }),

  handleEmergencyUpdated: (payload) =>
    set({ emergency: payload }),

  handleEventStatus: (payload) =>
    set((state) => {
      let dispatchStatus: LiveState['dispatchStatus'] = state.dispatchStatus;
      let activeEventId: string | null = payload.event_id || state.activeEventId;

      if (payload.status === 'active') {
        dispatchStatus = 'Dispatching';
      } else if (payload.status === 'settling') {
        dispatchStatus = 'Settling';
      } else if (payload.status === 'settled' || payload.status === 'failed') {
        dispatchStatus = 'Idle';
        activeEventId = null;
      }

      const newActivity: ActivityEvent = {
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: state.simTime,
        type: 'command',
        title: `Event ${payload.event_id}: ${payload.status}`,
        detail: `Dispatch lifecycle transitioned to ${payload.status}.`,
        severity: payload.status === 'failed' ? 'warning' : 'info',
      };

      return {
        dispatchStatus,
        activeEventId,
        activities: [newActivity, ...state.activities].slice(0, 30),
      };
    }),

  handleAttackBlocked: (payload) =>
    set((state) => {
      const affected =
        payload.affected_devices ?? (payload.device_id ? [payload.device_id] : []);
      const scenarioTitles: Record<string, string> = {
        fake_flex: 'Fake Flex Telemetry Blocked',
        botnet_burst: 'Botnet Burst Rate-Limited',
        replay_attack: 'Signed Message Replay Rejected',
        replay_reading: 'Signed Message Replay Rejected',
        forged_signature: 'Forged Signature Rejected',
        tamper_payload: 'Tampered Payload Blocked',
        rate_flood: 'Rate Flood Throttled',
        spoofed_device: 'Spoofed Device Blocked',
      };

      const alert: SecurityAlert = {
        id: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: state.simTime,
        scenario: payload.scenario,
        title: scenarioTitles[payload.scenario] ?? 'Security Anomaly Blocked',
        reason: payload.reason,
        affectedDevices: affected,
        details: { ...(payload.details ?? {}), ...(payload.defense ? { defense: payload.defense } : {}) },
        blocked: true,
      };

      const updatedDevices =
        affected.length > 0
          ? state.devices.map((d) =>
              affected.includes(d.id)
                ? {
                    ...d,
                    status: 'quarantined' as const,
                    trustStatus: 'revoked' as const,
                    currentAction: `Quarantined: ${payload.reason}`,
                    targetReductionKw: 0,
                  }
                : d
            )
          : state.devices;

      const newActivity: ActivityEvent = {
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: state.simTime,
        type: 'security',
        title: alert.title,
        detail: affected.length > 0 ? `${affected.join(', ')} — ${payload.reason}` : payload.reason,
        severity: 'critical',
      };

      const newlyQuarantined = affected.filter(
        (deviceId) =>
          state.devices.some(
            (device) => device.id === deviceId && device.status !== 'quarantined'
          )
      ).length;
      const demoQuarantineReductionKw =
        state.demoQuarantineReductionKw + newlyQuarantined * 7.5;
      const gridSeries = demoQuarantineReductionKw > state.demoQuarantineReductionKw
        ? state.gridSeries.map((point, index) =>
            index === state.gridSeries.length - 1
              ? {
                  ...point,
                  gapKw: round2(Math.max(0, point.gapKw - newlyQuarantined * 7.5)),
                }
              : point
          )
        : state.gridSeries;

      return {
        securityAlerts: [alert, ...state.securityAlerts].slice(0, 20),
        devices: updatedDevices,
        activities: [newActivity, ...state.activities].slice(0, 30),
        demoQuarantineReductionKw,
        gridSeries,
      };
    }),

  handleDeviceQuarantined: (payload) =>
    set((state) => {
      const alreadyQuarantined = state.devices.some(
        (d) => d.id === payload.device_id && d.status === 'quarantined'
      );
      const demoQuarantineReductionKw =
        state.demoQuarantineReductionKw + (alreadyQuarantined ? 0 : 7.5);
      const gridSeries =
        !alreadyQuarantined && state.gridSeries.length > 0
          ? state.gridSeries.map((point, index) =>
              index === state.gridSeries.length - 1
                ? { ...point, gapKw: round2(Math.max(0, point.gapKw - 7.5)) }
                : point
            )
          : state.gridSeries;
      return {
        devices: state.devices.map((d) =>
          d.id === payload.device_id
            ? {
                ...d,
                status: 'quarantined',
                trustStatus: 'revoked',
                currentAction: 'Quarantined by trust engine',
                targetReductionKw: 0,
              }
            : d
        ),
        demoQuarantineReductionKw,
        gridSeries,
        currentGapKw: alreadyQuarantined
          ? state.currentGapKw
          : round2(Math.max(0, state.currentGapKw - 7.5)),
      };
    }),

  handleDeviceReleased: (payload) =>
    set((state) => {
      const wasQuarantined = state.devices.some(
        (d) => d.id === payload.device_id && d.status === 'quarantined'
      );
      const demoQuarantineReductionKw = wasQuarantined
        ? Math.max(0, state.demoQuarantineReductionKw - 7.5)
        : state.demoQuarantineReductionKw;
      const gridSeries = wasQuarantined && state.gridSeries.length > 0
        ? state.gridSeries.map((point, index) =>
            index === state.gridSeries.length - 1
              ? { ...point, gapKw: round2(point.gapKw + 7.5) }
              : point
          )
        : state.gridSeries;
      return {
        devices: state.devices.map((d) =>
          d.id === payload.device_id
            ? {
                ...d,
                status: 'active',
                trustStatus: 'verified',
                currentAction: 'Released from quarantine',
              }
            : d
        ),
        demoQuarantineReductionKw,
        gridSeries,
        currentGapKw: wasQuarantined
          ? round2(state.currentGapKw + 7.5)
          : state.currentGapKw,
      };
    }),

  handleProofConfirmed: (payload) =>
    set((state) => {
      const exists = state.proofs.some((p) => p.proofId === payload.proof_id);
      const credits = round2(payload.credits);
      const newProof: ProofRecord = {
        proofId: payload.proof_id,
        eventId: payload.event_id ?? state.activeEventId ?? '--',
        deviceId: payload.device_id ?? '--',
        deviceHash: '--',
        baselineKwh: round2(payload.baseline_kwh ?? 0),
        actualKwh: round2(payload.actual_kwh ?? 0),
        flexDeliveredKwh: round2(payload.flex_kwh ?? credits),
        proofHash: payload.proof_hash ?? '--',
        txHash: payload.tx_hash,
        creditsEarned: credits,
        status: 'verified',
        timestamp: state.simTime,
      };

      const updatedProofs = exists
        ? state.proofs.map((p) =>
            p.proofId === payload.proof_id
              ? { ...p, status: 'verified' as const, txHash: payload.tx_hash, creditsEarned: credits }
              : p
          )
        : [newProof, ...state.proofs];

      const newActivity: ActivityEvent = {
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: state.simTime,
        type: 'credits',
        title: `Proof ${payload.proof_id} Confirmed On-Chain`,
        detail: `+${credits} Flex Credits settled (tx: ${payload.tx_hash.slice(0, 14)}...)`,
        severity: 'success',
      };

      return {
        proofs: updatedProofs,
        creditsEarned: round2(state.creditsEarned + credits),
        activities: [newActivity, ...state.activities].slice(0, 30),
      };
    }),

  handleReset: () =>
    set({
      simTime: '--:--:--',
      demandKw: 0,
      solarKw: 0,
      windKw: 0,
      renewableKw: 0,
      currentGapKw: 0,
      lastPredictedGapKw: 0,
      flexibleCapacityKw: 0,
      creditsEarned: 0,
      lastTelemetryAt: null,
      activeEventId: null,
      dispatchStatus: 'Idle',
      emergency: INITIAL_EMERGENCY,
      simHourOverride: null,
      demoQuarantineReductionKw: 0,
      gridSeries: [],
      activities: [],
      securityAlerts: [],
      proofs: [],
    }),

  addActivity: (event) =>
    set((state) => ({
      activities: [
        { ...event, id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` },
        ...state.activities,
      ].slice(0, 30),
    })),

  clearAlerts: () => set({ securityAlerts: [] }),
  addLocalDevice: (device) =>
    set((state) => {
      if (state.devices.some((existing) => existing.id === device.id)) return state;
      const addedDevice = { ...device, localOnly: true };
      return {
        devices: [...state.devices, addedDevice],
        flexibleCapacityKw:
          addedDevice.status === 'active' || addedDevice.status === 'online'
            ? round2(state.flexibleCapacityKw + addedDevice.flexibleCapacityKw)
            : state.flexibleCapacityKw,
      };
    }),
}));
