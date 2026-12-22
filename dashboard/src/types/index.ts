export type PageId = 'live-grid' | 'devices' | 'owner' | 'scenarios' | 'proofs' | 'ledger' | 'system';

export type ConnectionMode = 'LIVE';
export type ConnectionStatus = 'connected' | 'connecting' | 'disconnected';

export type DeviceCategory = 'EV Charger' | 'Air Conditioner' | 'Inverter' | 'Smart Plug';
export type DeviceStatus = 'active' | 'online' | 'normal' | 'flex_active' | 'quarantined' | 'offline' | 'revoked';
export type TrustStatus = 'verified' | 'flagged' | 'revoked';

export interface Device {
  id: string;
  name: string;
  ownerId: string;
  category: DeviceCategory;
  feeder: string;
  currentPowerKw: number;
  previousPowerKw: number | null;
  baselinePowerKw: number;
  flexibleCapacityKw: number;
  targetReductionKw: number;
  appliedReductionKw: number;
  status: DeviceStatus;
  dispatchState?: string;
  commandStatus?: string | null;
  currentAction: string;
  trustStatus: TrustStatus;
  lastSeen: string;
  optIn: boolean;
  localOnly?: boolean;
}

export interface EmergencyState {
  active: boolean;
  status: 'normal' | 'stressed' | 'dispatching' | 'active' | 'resolved' | string;
  event_id: string | null;
  initial_demand_kw: number;
  additional_demand_kw: number;
  clean_supply_kw: number;
  available_flex_kw: number;
  requested_reduction_kw: number;
  actual_reduction_kw: number;
  remaining_gap_kw: number;
  started_at: string | null;
  phase: string;
  trimmed_by_blast_limit?: boolean;
}

export interface BackendGridStatusDTO {
  feeder_id: string;
  ts: string | null;
  demand_kw: number;
  solar_kw: number;
  wind_kw: number;
  clean_supply_kw: number;
  gap_kw: number;
  solar_capacity_kw: number;
  wind_capacity_kw: number;
  available_flex_kw: number;
  active_event_id?: string | null;
  emergency: EmergencyState;
  sim_hour_override: number | null;
}

export interface WSCommandAckedPayload {
  command_id: string;
  event_id?: string;
  device_id: string;
  action?: string;
  accepted: boolean;
  reason?: string | null;
  target_kw?: number;
  applied_kw?: number;
  previous_kw?: number | null;
}

export interface GridPoint {
  time: string;
  demandKw: number;
  solarKw: number;
  windKw: number;
  renewableKw: number;
  gapKw: number;
  predictedGapKw: number;
  isForecast?: boolean;
}

export type ActivityType =
  | 'reading'
  | 'dip'
  | 'forecast'
  | 'dispatch'
  | 'command'
  | 'proof'
  | 'credits'
  | 'security';

export interface ActivityEvent {
  id: string;
  timestamp: string;
  type: ActivityType;
  title: string;
  detail: string;
  severity: 'info' | 'success' | 'warning' | 'critical';
}

export type AttackScenarioType = 'fake_flex' | 'botnet_burst' | 'replay_attack';

export interface SecurityAlert {
  id: string;
  timestamp: string;
  scenario: string;
  title: string;
  reason: string;
  affectedDevices: string[];
  details: Record<string, string | number>;
  blocked: boolean;
}

export type ProofStatus = 'verified' | 'pending' | 'rejected';

export interface ProofRecord {
  proofId: string;
  eventId: string;
  deviceId: string;
  deviceHash: string;
  baselineKwh: number;
  actualKwh: number;
  flexDeliveredKwh: number;
  proofHash: string;
  txHash: string;
  creditsEarned: number;
  status: ProofStatus;
  timestamp: string;
  explorerUrl?: string;
}

export interface WSEnvelope<T = unknown> {
  type: string;
  payload: T;
}

export interface WSTickPayload {
  sim_time: string;
  current_gap_kw: number;
  demand_kw?: number;
  clean_supply_kw?: number;
  solar_kw?: number;
  wind_kw?: number;
}

export interface WSForecastPayload {
  feeder_id?: string;
  made_at?: string;
  status?: string;
  points?: Array<{ horizon_min: number; predicted_gap_kw: number }>;
}

export interface WSPlanItem {
  device_id: string;
  target_kw?: number;
  reduction_kw?: number;
  action?: string;
}

export interface WSPlanCreatedPayload {
  event_id: string;
  feeder_id?: string;
  target_reduction_kw?: number;
  items: WSPlanItem[];
  trimmed_by_blast_limit?: boolean;
}

export interface WSAttackBlockedPayload {
  scenario: string;
  reason: string;
  defense?: string;
  device_id?: string;
  affected_devices?: string[];
  details?: Record<string, string | number>;
}

export interface WSProofConfirmedPayload {
  proof_id: string;
  tx_hash: string;
  credits: number;
  event_id?: string;
  device_id?: string;
  baseline_kwh?: number;
  actual_kwh?: number;
  flex_kwh?: number;
  proof_hash?: string;
}

export interface BackendDeviceDTO {
  id: string;
  owner_id: string;
  feeder_id: string;
  type: 'ev' | 'ac' | 'inverter' | 'plug' | string;
  rated_kw: number;
  opt_in: boolean;
  status: string;
  trust_score: number;
  state: string;
  last_reading: {
    ts: string;
    kw: number;
    flex_capacity_kw: number;
  } | null;
  target_reduction_kw?: number;
  applied_reduction_kw?: number;
  previous_kw?: number | null;
  command_status?: string | null;
}

export interface BackendProofDTO {
  id: string;
  event_id: string;
  device_id: string;
  baseline_kwh: number;
  actual_kwh: number;
  flex_kwh: number;
  proof_hash: string;
  readings_root: string;
  tx_hash: string | null;
  credits_minted: number;
  chain_stub: boolean;
  status: string;
  created_at: string;
  payload?: {
    device_hash?: string;
  };
}

export interface BackendAnomalyDTO {
  id: number;
  device_id: string | null;
  kind: string;
  severity: string;
  detail: Record<string, unknown>;
  created_at: string;
}
