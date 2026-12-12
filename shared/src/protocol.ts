/**
 * Aperture wire protocol and domain types.
 *
 * This file is the contract between the three programs in the system:
 *   - the server  (leases, payments, signalling, control enforcement)
 *   - the agent   (runs next to the machine: phone camera, or a simulation)
 *   - the web app (explore, take control, cockpit, capture, host)
 *
 * Everything here is plain data: no Node or browser APIs, so it can be imported
 * from all three.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Devices
// ─────────────────────────────────────────────────────────────────────────────

export type DeviceKind = 'camera' | 'telescope' | 'robot' | 'microscope';

export interface DevicePlace {
  /** Human label, e.g. "Shanghai" or "Cerro Paranal, Chile". */
  label: string;
  city?: string;
  country?: string;
  lat?: number;
  lon?: number;
  /** Approximate altitude in metres, for telescopes. */
  altitudeM?: number;
}

export type ControlType = 'range' | 'toggle' | 'enum' | 'xy' | 'action';

export interface ControlOption {
  value: string;
  label: string;
}

export interface ControlSpec {
  /** Stable identifier used in control commands, e.g. "zoom". */
  id: string;
  label: string;
  type: ControlType;
  /** UI grouping, e.g. "Optics", "Exposure", "Motion". */
  group: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  /** Number of decimals to show. */
  precision?: number;
  options?: ControlOption[];
  default?: number | string | boolean;
  /** Labels for the two axes of an `xy` control. */
  axes?: [{ label: string; unit?: string }, { label: string; unit?: string }];
  /** Help text shown under the control. */
  hint?: string;
  /** Safety-critical controls are visually marked and rate-limited. */
  critical?: boolean;
  /** Controls the host has not exposed are absent from the manifest. */
  readonly?: boolean;
}

export interface TelemetrySpec {
  id: string;
  label: string;
  unit?: string;
  precision?: number;
  /** Render as a small status line rather than a numeric readout. */
  kind?: 'number' | 'text' | 'state';
}

export interface DeviceMedia {
  width: number;
  height: number;
  fps: number;
}

export interface DeviceCapture {
  supported: boolean;
  maxWidth?: number;
  maxHeight?: number;
  format?: string;
}

export interface DevicePricing {
  /** Price per second of control, in shannons (string to survive JSON). */
  pricePerSecondShannons: string;
  /** Smallest block that can be purchased. */
  minBlockSeconds: number;
  /** Largest single block. */
  maxBlockSeconds: number;
}

export interface DeviceManifest {
  name: string;
  kind: DeviceKind;
  /** Hardware or simulation model line, e.g. "iPhone 15 Pro · 24 mm". */
  model: string;
  place: DevicePlace;
  /**
   * True for software instruments. Simulated devices must be labelled as such
   * everywhere, including in the frames they produce.
   */
  simulation: boolean;
  description: string;
  controls: ControlSpec[];
  telemetry: TelemetrySpec[];
  media: DeviceMedia;
  capture: DeviceCapture;
}

export type DeviceStatus = 'offline' | 'available' | 'leased' | 'starting';

export interface Device {
  id: string;
  /** Secret the agent uses to authenticate. Never sent to renters. */
  deviceKey?: string;
  manifest: DeviceManifest;
  pricing: DevicePricing;
  status: DeviceStatus;
  /** Host-side display name of the owner. */
  hostName: string;
  /** ms epoch of the last agent heartbeat. */
  lastSeenAt: number | null;
  /** Latest preview frame, if the agent has sent one. */
  previewUpdatedAt: number | null;
  /** Populated while leased. */
  currentLeaseId: string | null;
  createdAt: number;
  /** Aggregate stats for the field log header. */
  stats: DeviceStats;
}

export interface DeviceStats {
  leases: number;
  seconds: number;
  earnedShannons: string;
  captures: number;
  /** Median control round-trip in ms, measured by the server. */
  medianLatencyMs: number | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Control + telemetry
// ─────────────────────────────────────────────────────────────────────────────

export type ControlValue = number | string | boolean | { x: number; y: number } | null;

export interface ControlCommand {
  controlId: string;
  value: ControlValue;
  /** Monotonic per-lease sequence number, used for ordering and acks. */
  seq: number;
  /** Sender clock in ms, echoed back so the cockpit can show true round-trip. */
  clientTs: number;
}

export type TelemetryValues = Record<string, ControlValue>;

// ─────────────────────────────────────────────────────────────────────────────
// Leases and payments
// ─────────────────────────────────────────────────────────────────────────────

export type LeaseState =
  | 'requested' // renter asked for control
  | 'invoiced' // hold invoice issued, waiting for the renter's HTLC
  | 'escrowed' // funds locked; the machine may now be granted
  | 'active' // control granted, live video flowing
  | 'settling' // lease finished normally, revealing the preimage
  | 'settled'
  | 'refunding' // machine failed / host pulled the plug: cancelling the invoice
  | 'refunded'
  | 'expired' // ran out of purchased time
  | 'failed';

export type PaymentStatus =
  | 'pending' // invoice issued, no HTLC known to be locked
  | 'escrowed' // funds locked in the hold invoice
  | 'settled' // preimage revealed: the host has the money
  | 'cancelled' // invoice cancelled or expired: nothing was charged
  | 'failed' // definitively failed, nothing was charged
  /**
   * An operation was attempted and its outcome is not yet known — an RPC timed
   * out, an answer never arrived, or the process died mid-call. This is never a
   * final state: the reconciler resolves it against the Fiber nodes, and no UI
   * may present it as success, as a refund, or as "nothing was charged".
   */
  | 'unresolved';

export interface RouteHop {
  pubkey: string;
  /** Friendly node name, e.g. "renter", "relay", "host". */
  name: string;
  /** Amount this hop forwards, in shannons. */
  amountShannons: string;
  channelOutpoint?: string;
}

export interface WalletIdentity {
  mode: 'guest' | 'browser';
  nodePubkey?: string;
  network?: 'testnet' | 'devnet';
}

export interface RoutePreview {
  feeIsCap?: boolean;
  hops: RouteHop[];
  /** Total routing fee for the payment, in shannons. */
  feeShannons: string;
  /** What the renter pays in total (lease amount + fee). */
  totalShannons: string;
}

export interface LeasePayment {
  paymentHash: string;
  invoiceAddress: string;
  amountShannons: string;
  /** Seconds of control this payment buys. */
  blockSeconds: number;
  status: PaymentStatus;
  feeShannons?: string;
  route?: RouteHop[];
  createdAt: number;
  resolvedAt?: number;
  /** Populated when a payment fails or is cancelled. */
  note?: string;
}

export interface Lease {
  wallet?: WalletIdentity;
  id: string;
  deviceId: string;
  /** Renter identity. The demo uses a single self-hosted renter wallet. */
  renterId: string;
  state: LeaseState;
  pricePerSecondShannons: string;
  /** Total seconds purchased across all blocks. */
  purchasedSeconds: number;
  /** Seconds actually consumed. */
  consumedSeconds: number;
  /** Sum of all payments, in shannons. */
  totalShannons: string;
  /** Sum of settled payments, in shannons. */
  settledShannons: string;
  payments: LeasePayment[];
  /**
   * True while any payment or refund on this lease has an outcome that is not
   * yet known, or while the host still owes the renter money it has not
   * confirmed sending. A lease with `moneyPending` is never final: the API and
   * the UI must say so rather than show a settled or refunded total.
   */
  moneyPending: boolean;
  /** Shannons the host owes the renter and has not yet confirmed sending. */
  owedShannons: string;
  /** ms epoch */
  createdAt: number;
  /** ms epoch, set when control was granted */
  startedAt: number | null;
  /** ms epoch, current hard expiry of control */
  expiresAt: number | null;
  endedAt: number | null;
  endReason: string | null;
  /** Latest route preview for the next block. */
  route: RoutePreview | null;
  /** True while the renter has asked for automatic renewal. */
  autoRenew: boolean;
  /** Cap for automatic renewal, in shannons. */
  autoRenewBudgetShannons: string | null;
  /** Median control round-trip observed during this lease, in ms. */
  medianLatencyMs: number | null;
}

/** What the server knows about the renter behind a token. */
export interface RenterSession {
  wallet?: WalletIdentity;
  renterId: string;
  displayName: string;
  /** Cap on what this renter may commit from the shared wallet, in shannons. */
  spendCapShannons: string | null;
  /** Already locked or spent, net of confirmed refunds, in shannons. */
  committedShannons: string;
  /** Still available under the cap; null when the renter is uncapped. */
  remainingShannons: string | null;
}

export interface LeaseQuote {
  deviceId: string;
  seconds: number;
  pricePerSecondShannons: string;
  amountShannons: string;
  route: RoutePreview | null;
  /** Amount that is refunded if the machine fails to deliver. */
  escrowNote: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Captures
// ─────────────────────────────────────────────────────────────────────────────

export interface Capture {
  id: string;
  deviceId: string;
  leaseId: string;
  /** Plate number within the device's field log, starting at 1. */
  plate: number;
  caption: string;
  /** ms epoch */
  capturedAt: number;
  width: number;
  height: number;
  bytes: number;
  /** Instrument state at the moment of capture. */
  telemetry: TelemetryValues;
  /** Signed amount of the lease block this capture belongs to. */
  paymentHash: string | null;
  /** Renter display name. */
  author: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Network / payment plane
// ─────────────────────────────────────────────────────────────────────────────

export interface NetworkNode {
  id: string;
  name: string;
  role: string;
  pubkey: string;
  ckbAddress: string;
  peers: number;
  channels: number;
  /** On-chain balance in shannons. */
  onChainShannons: string;
}

export interface NetworkChannel {
  channelId: string;
  nodeA: string;
  nodeB: string;
  state: string;
  /** Balance on each side, in shannons. */
  aShannons: string;
  bShannons: string;
  capacityShannons: string;
}

export interface NetworkStatus {
  profile: 'testnet' | 'devnet';
  currency: 'Fibb' | 'Fibt' | 'Fibd';
  chain: string;
  ckbRpcUrl: string;
  nodes: NetworkNode[];
  channels: NetworkChannel[];
  /** True when every channel is ready and a payment can be routed. */
  ready: boolean;
  /** Human-readable reason when `ready` is false. */
  note: string;
}

export interface LedgerSummary {
  /**
   * Whose money this is: `host` is the whole marketplace (admin token), `renter`
   * only the caller's own leases, `device` only one machine's (its device key).
   */
  scope: 'host' | 'renter' | 'device';
  /** Total settled to hosts, in shannons. */
  hostEarnedShannons: string;
  /** Total spent by renters, in shannons. */
  renterSpentShannons: string;
  /** Routing fees earned by the Aperture relay, in shannons. */
  routingFeesShannons: string;
  /** Money that is locked or unresolved and therefore not yet anyone's, in shannons. */
  pendingShannons: string;
  leases: number;
  seconds: number;
  captures: number;
  /** Per-device earnings, most recent first. */
  devices: Array<{
    deviceId: string;
    name: string;
    earnedShannons: string;
    leases: number;
    seconds: number;
    lastLeaseAt: number | null;
  }>;
  /** Recent lease settlements. */
  recent: Array<{
    leaseId: string;
    deviceName: string;
    state: LeaseState;
    amountShannons: string;
    seconds: number;
    at: number;
    paymentHash: string | null;
  }>;
}

// ─────────────────────────────────────────────────────────────────────────────
// WebSocket protocol
// ─────────────────────────────────────────────────────────────────────────────

/** Messages the agent sends to the server. */
export type AgentToServer =
  | { type: 'agent.hello'; deviceKey: string; manifest: DeviceManifest; pricing?: DevicePricing; agentInfo: AgentInfo }
  | { type: 'agent.heartbeat'; ts: number; telemetry?: TelemetryValues }
  | { type: 'agent.preview'; jpegBase64: string; ts: number }
  | { type: 'agent.telemetry'; leaseId: string; values: TelemetryValues; agentTs: number }
  | { type: 'agent.signal'; leaseId: string; signal: SignalPayload }
  | { type: 'agent.lease.ack'; leaseId: string; phase: 'granted' | 'revoked' | 'safestate' }
  | { type: 'agent.capture.result'; captureId: string; ok: boolean; jpegBase64?: string; width?: number; height?: number; error?: string }
  | { type: 'agent.pong'; ts: number }
  | { type: 'agent.error'; message: string };

/** Messages the server sends to the agent. */
export type ServerToAgent =
  | { type: 'agent.welcome'; deviceId: string; deviceKey: string; serverTs: number; pricing: DevicePricing }
  | { type: 'agent.ping'; ts: number }
  | { type: 'agent.heartbeat.ack'; ts: number }
  | { type: 'agent.lease.grant'; leaseId: string; expiresAt: number; renterId: string }
  | { type: 'agent.lease.revoke'; leaseId: string; reason: string }
  | { type: 'agent.control'; leaseId: string; command: ControlCommand }
  | { type: 'agent.signal'; leaseId: string; signal: SignalPayload }
  | { type: 'agent.capture'; leaseId: string; captureId: string; caption: string }
  | { type: 'agent.pricing'; pricing: DevicePricing }
  | { type: 'agent.config'; manifestPatch: Partial<DeviceManifest> };

/** Messages the renter's browser sends to the server. */
export type RenterToServer =
  | { type: 'renter.hello'; leaseId: string }
  | { type: 'renter.signal'; leaseId: string; signal: SignalPayload }
  | { type: 'renter.control'; leaseId: string; command: ControlCommand }
  | { type: 'renter.ping'; ts: number }
  | { type: 'renter.capture'; leaseId: string; caption: string }
  | { type: 'renter.release'; leaseId: string };

/** Messages the server sends to the renter's browser. */
export type ServerToRenter =
  | { type: 'renter.welcome'; leaseId: string; lease: Lease; device: Device; serverTs: number }
  | { type: 'renter.lease'; lease: Lease }
  | { type: 'renter.signal'; leaseId: string; signal: SignalPayload }
  | { type: 'renter.telemetry'; leaseId: string; values: TelemetryValues; agentTs: number }
  | { type: 'renter.control.ack'; leaseId: string; seq: number; clientTs: number; agentTs: number }
  | { type: 'renter.capture.saved'; capture: Capture }
  | { type: 'renter.pong'; ts: number; serverTs: number }
  | { type: 'renter.error'; message: string; fatal?: boolean };

export type SignalPayload =
  | { kind: 'offer'; sdp: string }
  | { kind: 'answer'; sdp: string }
  | { kind: 'candidate'; candidate: RTCIceCandidateInit };

export interface AgentInfo {
  userAgent: string;
  platform: string;
  /** True when the agent runs in a headless or automated browser. */
  automated?: boolean;
  /** Free-form notes the host adds in the agent UI. */
  notes?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// REST payloads
// ─────────────────────────────────────────────────────────────────────────────

export interface CreateLeaseRequest {
  deviceId: string;
  seconds: number;
  autoRenew?: boolean;
  autoRenewBudgetShannons?: string;
}

export interface CreateLeaseResponse {
  lease: Lease;
  /** The invoice the renter's wallet must pay to lock the funds. */
  invoiceAddress: string;
  /** Amount to pay, in shannons. */
  amountShannons: string;
  /** Seconds of control this payment buys. */
  blockSeconds: number;
  route: RoutePreview | null;
}

export interface RenewLeaseResponse {
  lease: Lease;
  invoiceAddress: string;
  amountShannons: string;
  blockSeconds: number;
  route: RoutePreview | null;
}

export interface ApiError {
  error: string;
  detail?: string;
}

/** Pair links only expose public photographic information, never lease credentials. */
export interface PairPlate {
  id: string;
  plate: number;
  deviceId: string;
  instrument: string;
  simulation: boolean;
  subject: string;
  capturedAt: number;
  caption: string;
  telemetry: TelemetryValues;
  byline: string;
}
export interface PhotoPair {
  revision: number;
  id: string;
  status: 'open' | 'proposed' | 'published';
  role: 'creator' | 'contributor' | 'viewer';
  first: PairPlate;
  second: PairPlate | null;
}
