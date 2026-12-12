/**
 * The realtime hub: `/ws/agent` and `/ws/renter`.
 *
 * Control and telemetry travel through the server (not a P2P data channel)
 * because this is the only place that can answer "is this command allowed
 * right now?". Every control command is therefore checked here against the
 * lease — active, unexpired, acknowledged by the machine, matching the
 * device's manifest — and dropped with an error otherwise.
 *
 * Signalling is relayed only between the two ends of the same lease; media
 * never passes through the server.
 */
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import type {
  Capture,
  ControlCommand,
  Device,
  DevicePricing,
  Lease,
  LeaseState,
  ServerToAgent,
  ServerToRenter,
  SignalPayload,
  TelemetryValues,
} from '@aperture/shared';
import type { Config } from '../config.js';
import type { DeviceRegistry } from '../devices/registry.js';
import { findControl, validateControlValue } from '../devices/manifest.js';
import type { CaptureStore } from '../captures/store.js';
import type { CaptureContext, LeaseHubPort, LeaseManager } from '../leases/manager.js';
import type { LeaseActor, RenterAuth } from '../auth/tokens.js';
import { jpegSize } from '../lib/jpeg.js';
import { parseAgentMessage, parseRenterMessage } from './messages.js';

/**
 * Reserved telemetry keys an agent uses to echo the command it just applied.
 * The wire protocol has no dedicated per-command ack, so the echo travels in
 * `agent.telemetry.values`; the server strips these before forwarding.
 */
export const ECHO_SEQ_KEY = '_seq';
export const ECHO_TS_KEY = '_clientTs';

const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
const MAX_CAPTURE_BYTES = 16 * 1024 * 1024;
const MAX_OUTSTANDING_COMMANDS = 50;
/** Telemetry that is not tagged with an echo can only be credited this soon after a command. */
const FALLBACK_ACK_WINDOW_MS = 2_000;
const COMMAND_TTL_MS = 10_000;
/** Safety-critical controls are rate limited per lease and control. */
const CRITICAL_MIN_INTERVAL_MS = 200;
const HELLO_TIMEOUT_MS = 10_000;
const SOCKET_PING_MS = 15_000;
const SOCKET_PONG_TIMEOUT_MS = 45_000;
const TERMINAL_STATES: LeaseState[] = ['settled', 'refunded', 'failed'];

export class CaptureError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'CaptureError';
  }
}

interface AgentSession {
  ws: WebSocket;
  deviceKey: string;
  deviceId: string | null;
  helloDone: boolean;
  closed: boolean;
  lastPongAt: number;
  helloTimer: NodeJS.Timeout | null;
}

interface RenterSession {
  ws: WebSocket;
  leaseId: string;
  /** The renter behind the token this socket was opened with. */
  actor: LeaseActor;
  closed: boolean;
  lastPongAt: number;
}

interface OutstandingCommand {
  seq: number;
  clientTs: number;
  receivedAt: number;
}

interface PendingCapture {
  leaseId: string;
  deviceId: string;
  caption: string;
  context: CaptureContext;
  telemetry: TelemetryValues;
  resolve: (capture: Capture) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface HubDeps {
  server: { on(event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown };
  config: Config;
  registry: DeviceRegistry;
  manager: LeaseManager;
  captures: CaptureStore;
  auth: RenterAuth;
}

export class RealtimeHub implements LeaseHubPort {
  private readonly wss: WebSocketServer;
  /** deviceId → the agent socket that currently owns it. */
  private readonly agents = new Map<string, AgentSession>();
  private readonly agentKeys = new Map<string, AgentSession>();
  private readonly renters = new Map<string, Set<RenterSession>>();
  private readonly outstanding = new Map<string, OutstandingCommand[]>();
  private readonly lastSeq = new Map<string, number>();
  private readonly lastAckedSeq = new Map<string, number>();
  private readonly criticalAt = new Map<string, number>();
  /** The agent's offer, kept so a renter that attaches late still gets it. */
  private readonly offers = new Map<string, SignalPayload>();
  /**
   * The candidates the agent gathered before a renter was listening. They are
   * gathered within milliseconds of the offer, so a renter that attaches a
   * second later would otherwise have an offer and no address to send to.
   */
  private readonly agentCandidates = new Map<string, SignalPayload[]>();
  private readonly telemetry = new Map<string, TelemetryValues>();
  private readonly pendingCaptures = new Map<string, PendingCapture>();
  private readonly liveness: NodeJS.Timeout;

  constructor(private readonly deps: HubDeps) {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 24 * 1024 * 1024 });
    deps.server.on('upgrade', (req, socket, head) => this.onUpgrade(req, socket, head));
    this.liveness = setInterval(() => this.pingSockets(), SOCKET_PING_MS);
    this.liveness.unref();
  }

  listenForPhones(server: HubDeps['server']): void {
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'https://localhost');
      if (url.pathname !== '/ws/agent') { socket.destroy(); return; }
      this.acceptAgent(req, socket, head, url);
    });
  }

  close(): void {
    clearInterval(this.liveness);
    for (const session of this.agents.values()) session.ws.close(1001, 'server shutting down');
    for (const set of this.renters.values()) for (const session of set) session.ws.close(1001, 'server shutting down');
    this.wss.close();
  }

  // ── LeaseHubPort ─────────────────────────────────────────────────────────

  grant(deviceId: string, leaseId: string, expiresAt: number, renterId: string): void {
    const session = this.agents.get(deviceId);
    if (!session) return;
    this.sendAgent(session, { type: 'agent.lease.grant', leaseId, expiresAt, renterId });
  }

  revoke(deviceId: string, leaseId: string, reason: string): void {
    const session = this.agents.get(deviceId);
    if (!session) return;
    this.sendAgent(session, { type: 'agent.lease.revoke', leaseId, reason });
  }

  leaseUpdated(lease: Lease): void {
    for (const session of this.renters.get(lease.id) ?? []) {
      this.sendRenter(session, { type: 'renter.lease', lease });
    }
    if (TERMINAL_STATES.includes(lease.state)) this.releaseLeaseState(lease.id);
  }

  renterError(leaseId: string, message: string, fatal?: boolean): void {
    for (const session of this.renters.get(leaseId) ?? []) {
      this.sendRenter(session, { type: 'renter.error', message, ...(fatal === undefined ? {} : { fatal }) });
    }
  }

  agentConnected(deviceId: string): boolean {
    return this.agents.has(deviceId);
  }

  /** Push a host's pricing / manifest change to the agent that is attached. */
  pushDeviceConfig(deviceId: string, manifestPatch: Partial<Device['manifest']>, pricing?: DevicePricing): void {
    const session = this.agents.get(deviceId);
    if (!session) return;
    if (Object.keys(manifestPatch).length > 0) {
      this.sendAgent(session, { type: 'agent.config', manifestPatch });
    }
    if (pricing) this.sendAgent(session, { type: 'agent.pricing', pricing });
  }

  // ── Captures ─────────────────────────────────────────────────────────────

  /** Ask the machine for a still and resolve once the plate is on disk. */
  async requestCapture(leaseId: string, caption: string): Promise<Capture> {
    const auth = this.deps.manager.authorizeControl(leaseId);
    if (!auth.ok || !auth.lease) {
      throw new CaptureError(409, 'capture refused', auth.reason ?? 'the lease does not allow it');
    }
    const lease = auth.lease;
    const device = this.deps.registry.get(lease.deviceId);
    if (!device) throw new CaptureError(404, 'unknown device');
    if (!device.manifest.capture.supported) {
      throw new CaptureError(409, 'this machine does not support captures');
    }
    const agent = this.agents.get(device.id);
    if (!agent || device.currentLeaseId !== leaseId) {
      throw new CaptureError(409, 'the machine is not holding this lease');
    }
    const context = this.deps.manager.captureContext(leaseId);
    if (!context) throw new CaptureError(409, 'the lease is no longer available');

    const captureId = `req_${crypto.randomBytes(8).toString('hex')}`;
    const telemetry = this.telemetry.get(leaseId) ?? {};

    return new Promise<Capture>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCaptures.delete(captureId);
        reject(new CaptureError(504, 'the machine did not answer the capture request'));
      }, this.deps.config.captureTimeoutMs);
      this.pendingCaptures.set(captureId, {
        leaseId,
        deviceId: device.id,
        caption,
        context,
        telemetry,
        resolve,
        reject,
        timer,
      });
      this.sendAgent(agent, { type: 'agent.capture', leaseId, captureId, caption });
    });
  }

  // ── Upgrade ──────────────────────────────────────────────────────────────

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/ws/agent') {
      this.acceptAgent(req, socket, head, url);
      return;
    }
    if (url.pathname === '/ws/renter') {
      this.acceptRenter(req, socket, head, url);
      return;
    }
    socket.destroy();
  }

  private acceptAgent(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL): void {
    const deviceKey = url.searchParams.get('deviceKey')?.trim();
    if (!deviceKey) {
      refuse(socket, 4001, 'deviceKey is required');
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const session: AgentSession = {
        ws,
        deviceKey,
        deviceId: null,
        helloDone: false,
        closed: false,
        lastPongAt: Date.now(),
        helloTimer: setTimeout(() => {
          if (!session.helloDone) ws.close(4002, 'no agent.hello received');
        }, HELLO_TIMEOUT_MS),
      };
      // Wait for the validated manifest and pricing before attaching. An
      // unconfirmed reconnect must never expose an old set of permissions.
      ws.on('message', (data) => this.onAgentMessage(session, data));
      ws.on('pong', () => {
        session.lastPongAt = Date.now();
      });
      ws.on('close', () => this.onAgentClose(session));
      ws.on('error', () => this.onAgentClose(session));
    });
  }

  private acceptRenter(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL): void {
    const leaseId = url.searchParams.get('leaseId')?.trim();
    if (!leaseId) {
      refuse(socket, 4001, 'leaseId is required');
      return;
    }
    // A browser cannot set headers on a WebSocket handshake, so the token
    // travels in the query string; a native client may use the header instead.
    const rawToken =
      url.searchParams.get('token')?.trim() ?? bearerFrom(req.headers.authorization) ?? null;
    let actor: LeaseActor;
    try {
      actor = this.deps.auth.verify(rawToken);
    } catch {
      refuse(socket, 4001, 'a renter token is required');
      return;
    }
    // Ownership is decided before the handshake completes: a renter who does
    // not own this lease never gets a socket at all, rather than one that is
    // opened and then closed. The WebSocket client sees a failed handshake,
    // exactly as it does for a missing token.
    const lease = this.deps.manager.getLease(leaseId);
    if (!lease) {
      refuse(socket, 4004, 'unknown lease');
      return;
    }
    if (lease.renterId !== actor.renterId) {
      refuse(socket, 4003, 'not your lease');
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const session: RenterSession = { ws, leaseId, actor, closed: false, lastPongAt: Date.now() };
      const set = this.renters.get(leaseId) ?? new Set<RenterSession>();
      set.add(session);
      this.renters.set(leaseId, set);

      ws.on('message', (data) => this.onRenterMessage(session, data));
      ws.on('pong', () => {
        session.lastPongAt = Date.now();
      });
      ws.on('close', () => this.onRenterClose(session));
      ws.on('error', () => this.onRenterClose(session));

      this.sendWelcome(session, lease);
      const offer = this.offers.get(leaseId);
      if (offer) this.sendRenter(session, { type: 'renter.signal', leaseId, signal: offer });
      for (const candidate of this.agentCandidates.get(leaseId) ?? []) {
        this.sendRenter(session, { type: 'renter.signal', leaseId, signal: candidate });
      }
    });
  }

  // ── Agent side ───────────────────────────────────────────────────────────

  private attachAgent(session: AgentSession, deviceId: string): void {
    const previous = this.agents.get(deviceId);
    if (previous && previous !== session) {
      // One socket per machine: a reconnecting agent replaces its old socket.
      this.deps.manager.onAgentDisconnected(deviceId, 'a new connection replaced the agent');
      previous.closed = true;
      previous.ws.close(4003, 'replaced by a newer connection');
    }
    session.deviceId = deviceId;
    this.agents.set(deviceId, session);
    this.agentKeys.set(session.deviceKey, session);
    this.deps.registry.setConnected(deviceId, true);
  }

  private onAgentMessage(session: AgentSession, data: RawData): void {
    if (session.closed) return;
    const raw = decodeJson(data);
    if (raw === undefined) {
      console.warn(`[hub] agent ${session.deviceId ?? session.deviceKey} sent malformed JSON`);
      return;
    }
    const parsed = parseAgentMessage(raw);
    if (!parsed.ok) {
      console.warn(`[hub] agent ${session.deviceId ?? session.deviceKey} sent an invalid message: ${parsed.detail}`);
      return;
    }
    const message = parsed.message;

    switch (message.type) {
      case 'agent.hello':
        this.onAgentHello(session, message.deviceKey, message.manifest, message.pricing);
        return;
      case 'agent.heartbeat': {
        const deviceId = session.deviceId;
        if (!deviceId) return;
        this.deps.registry.touch(deviceId, Date.now());
        this.deps.manager.onAgentHeartbeat(deviceId);
        this.sendAgent(session, { type: 'agent.heartbeat.ack', ts: message.ts });
        const leaseId = this.currentLease(deviceId);
        if (leaseId && message.telemetry) {
          this.forwardTelemetry(leaseId, message.telemetry, message.ts, false);
        }
        return;
      }
      case 'agent.preview': {
        const deviceId = session.deviceId;
        if (!deviceId) return;
        const jpeg = Buffer.from(message.jpegBase64, 'base64');
        if (this.currentLease(deviceId)) return;
        if (jpeg.length === 0 || jpeg.length > MAX_PREVIEW_BYTES) return;
        this.deps.registry.setPreview(deviceId, jpeg, Date.now());
        return;
      }
      case 'agent.telemetry': {
        const leaseId = this.currentLease(session.deviceId);
        if (!leaseId || leaseId !== message.leaseId) return;
        this.forwardTelemetry(leaseId, message.values, message.agentTs, true);
        return;
      }
      case 'agent.signal': {
        const leaseId = this.currentLease(session.deviceId);
        if (!leaseId || leaseId !== message.leaseId) return;
        this.deps.manager.onAgentSignal(leaseId);
        if (message.signal.kind === 'offer') {
          this.offers.set(leaseId, message.signal);
          this.agentCandidates.set(leaseId, []);
        }
        if (message.signal.kind === 'candidate') {
          const stored = this.agentCandidates.get(leaseId) ?? [];
          if (!this.agentCandidates.has(leaseId)) this.agentCandidates.set(leaseId, stored);
          stored.push(message.signal);
          // A handful is all a late renter needs; do not grow without bound.
          if (stored.length > 32) stored.shift();
        }
        for (const renter of this.renters.get(leaseId) ?? []) {
          this.sendRenter(renter, { type: 'renter.signal', leaseId, signal: message.signal });
        }
        return;
      }
      case 'agent.lease.ack': {
        const deviceId = session.deviceId;
        if (!deviceId) return;
        const lease = this.deps.manager.getLease(message.leaseId);
        if (!lease || lease.deviceId !== deviceId) return;
        this.deps.manager.onAgentGrantAck(message.leaseId, message.phase);
        return;
      }
      case 'agent.capture.result':
        this.onCaptureResult(message);
        return;
      case 'agent.pong':
        session.lastPongAt = Date.now();
        return;
      case 'agent.error': {
        const deviceId = session.deviceId;
        if (!deviceId) return;
        const leaseId = this.currentLease(deviceId);
        if (leaseId) this.renterError(leaseId, `the machine reported an error: ${message.message}`);
        this.deps.manager.onAgentError(deviceId, message.message);
        return;
      }
    }
  }

  private onAgentHello(
    session: AgentSession,
    deviceKey: string,
    manifest: Device['manifest'],
    pricing?: Device['pricing'],
  ): void {
    if (deviceKey !== session.deviceKey) {
      session.ws.close(4003, 'deviceKey does not match the connection');
      return;
    }
    const existing = this.deps.registry.getByKey(session.deviceKey);
    const device = existing
      ? this.deps.registry.update(existing.id, { manifest, pricing })
      : this.deps.registry.register({ deviceKey: session.deviceKey, manifest, pricing }).device;

    this.attachAgent(session, device.id);
    session.helloDone = true;
    if (session.helloTimer) clearTimeout(session.helloTimer);
    this.sendAgent(session, {
      type: 'agent.welcome',
      deviceId: device.id,
      deviceKey: session.deviceKey,
      serverTs: Date.now(),
      pricing: device.pricing,
    });
  }

  private onAgentClose(session: AgentSession): void {
    if (session.closed) return;
    session.closed = true;
    if (session.helloTimer) clearTimeout(session.helloTimer);
    const deviceId = session.deviceId;
    if (deviceId && this.agents.get(deviceId) === session) {
      this.agents.delete(deviceId);
      this.deps.registry.setConnected(deviceId, false);
      // A dead agent must never leave a lease running: end it now rather than
      // waiting for the 3-second heartbeat rule.
      this.deps.manager.onAgentDisconnected(deviceId, 'the agent disconnected');
    }
    if (this.agentKeys.get(session.deviceKey) === session) this.agentKeys.delete(session.deviceKey);
  }

  private onCaptureResult(message: {
    captureId: string;
    ok: boolean;
    jpegBase64?: string;
    width?: number;
    height?: number;
    error?: string;
  }): void {
    const pending = this.pendingCaptures.get(message.captureId);
    if (!pending) return;
    this.pendingCaptures.delete(message.captureId);
    clearTimeout(pending.timer);

    if (!message.ok || !message.jpegBase64) {
      pending.reject(new CaptureError(502, 'the machine could not capture', message.error));
      return;
    }
    const jpeg = Buffer.from(message.jpegBase64, 'base64');
    if (jpeg.length === 0 || jpeg.length > MAX_CAPTURE_BYTES) {
      pending.reject(new CaptureError(502, 'the machine returned an unusable plate'));
      return;
    }
    const size = jpegSize(jpeg);
    try {
      const capture = this.deps.captures.save({
        deviceId: pending.deviceId,
        leaseId: pending.leaseId,
        caption: pending.caption,
        jpeg,
        width: message.width ?? size?.width ?? 0,
        height: message.height ?? size?.height ?? 0,
        telemetry: pending.telemetry,
        paymentHash: pending.context.paymentHash,
        author: pending.context.author,
      });
      for (const renter of this.renters.get(pending.leaseId) ?? []) {
        this.sendRenter(renter, { type: 'renter.capture.saved', capture });
      }
      pending.resolve(capture);
    } catch (err) {
      pending.reject(new CaptureError(502, 'the plate could not be stored', errorText(err)));
    }
  }

  // ── Renter side ──────────────────────────────────────────────────────────

  private onRenterMessage(session: RenterSession, data: RawData): void {
    const raw = decodeJson(data);
    if (raw === undefined) {
      this.sendRenter(session, { type: 'renter.error', message: 'malformed message' });
      return;
    }
    const parsed = parseRenterMessage(raw);
    if (!parsed.ok) {
      this.sendRenter(session, { type: 'renter.error', message: `invalid message: ${parsed.detail}` });
      return;
    }
    const message = parsed.message;
    if (message.type !== 'renter.ping' && message.leaseId !== session.leaseId) {
      this.sendRenter(session, { type: 'renter.error', message: 'that lease is not yours' });
      return;
    }

    switch (message.type) {
      case 'renter.hello': {
        const lease = this.deps.manager.getLease(session.leaseId);
        if (lease) this.sendWelcome(session, lease);
        return;
      }
      case 'renter.ping':
        this.sendRenter(session, { type: 'renter.pong', ts: message.ts, serverTs: Date.now() });
        return;
      case 'renter.signal':
        this.relayToAgent(session.leaseId, message.signal);
        return;
      case 'renter.control':
        this.handleControl(session, message.command);
        return;
      case 'renter.capture':
        void this.requestCapture(session.leaseId, message.caption).catch((err: unknown) => {
          this.sendRenter(session, { type: 'renter.error', message: errorText(err) });
        });
        return;
      case 'renter.release':
        void this.deps.manager.releaseLease(session.leaseId, session.actor).catch((err: unknown) => {
          this.sendRenter(session, { type: 'renter.error', message: errorText(err) });
        });
        return;
    }
  }

  private onRenterClose(session: RenterSession): void {
    if (session.closed) return;
    session.closed = true;
    const set = this.renters.get(session.leaseId);
    if (!set) return;
    set.delete(session);
    if (set.size === 0) this.renters.delete(session.leaseId);
  }

  private sendWelcome(session: RenterSession, lease: Lease): void {
    const device = this.deps.registry.get(lease.deviceId);
    if (!device) return;
    this.sendRenter(session, {
      type: 'renter.welcome',
      leaseId: lease.id,
      lease,
      device: this.deps.registry.toPublic(device),
      serverTs: Date.now(),
    });
  }

  private relayToAgent(leaseId: string, signal: SignalPayload): void {
    const lease = this.deps.manager.getLease(leaseId);
    if (!lease) return;
    const device = this.deps.registry.get(lease.deviceId);
    // Only the two ends of this lease may talk to each other.
    if (!device || device.currentLeaseId !== leaseId) return;
    const agent = this.agents.get(device.id);
    if (!agent) {
      this.renterError(leaseId, 'the machine is not connected');
      return;
    }
    this.sendAgent(agent, { type: 'agent.signal', leaseId, signal });
  }

  private handleControl(session: RenterSession, command: ControlCommand): void {
    const leaseId = session.leaseId;
    const auth = this.deps.manager.authorizeControl(leaseId);
    if (!auth.ok || !auth.lease) {
      this.sendRenter(session, {
        type: 'renter.error',
        message: `control dropped: ${auth.reason ?? 'the lease is not active'}`,
      });
      return;
    }
    const device = this.deps.registry.get(auth.lease.deviceId);
    const agent = device ? this.agents.get(device.id) : undefined;
    if (!device || !agent || device.currentLeaseId !== leaseId) {
      this.sendRenter(session, { type: 'renter.error', message: 'control dropped: the machine is not holding this lease' });
      return;
    }

    const spec = findControl(device.manifest, command.controlId);
    if (!spec) {
      this.sendRenter(session, { type: 'renter.error', message: `unknown control "${command.controlId}"` });
      return;
    }
    const invalid = validateControlValue(spec, command.value);
    if (invalid) {
      this.sendRenter(session, { type: 'renter.error', message: invalid });
      return;
    }
    if (spec.critical && !this.allowCritical(leaseId, spec.id)) {
      this.sendRenter(session, { type: 'renter.error', message: `control "${spec.id}" is rate limited` });
      return;
    }

    // Sequence numbers keep ordering and make acks unambiguous. A client that
    // does not number its commands still works: the server numbers them.
    const last = this.lastSeq.get(leaseId) ?? 0;
    let seq = command.seq;
    if (!Number.isFinite(seq) || seq <= 0) seq = last + 1;
    else if (seq <= last) {
      this.sendRenter(session, {
        type: 'renter.error',
        message: `control dropped: command ${seq} is out of order (last was ${last})`,
      });
      return;
    }
    this.lastSeq.set(leaseId, seq);

    const forwarded: ControlCommand = {
      controlId: command.controlId,
      value: command.value,
      seq,
      clientTs: Number.isFinite(command.clientTs) ? command.clientTs : Date.now(),
    };
    const receivedAt = Date.now();
    this.sendAgent(agent, { type: 'agent.control', leaseId, command: forwarded });

    const queue = this.outstanding.get(leaseId) ?? [];
    queue.push({ seq, clientTs: forwarded.clientTs, receivedAt });
    while (queue.length > MAX_OUTSTANDING_COMMANDS) queue.shift();
    this.outstanding.set(leaseId, queue);
  }

  private allowCritical(leaseId: string, controlId: string): boolean {
    const key = `${leaseId}:${controlId}`;
    const now = Date.now();
    const last = this.criticalAt.get(key) ?? 0;
    if (now - last < CRITICAL_MIN_INTERVAL_MS) return false;
    this.criticalAt.set(key, now);
    return true;
  }

  // ── Telemetry + latency ──────────────────────────────────────────────────

  private forwardTelemetry(
    leaseId: string,
    values: TelemetryValues,
    agentTs: number,
    canAck: boolean,
  ): void {
    const cleaned = stripReserved(values);
    this.telemetry.set(leaseId, cleaned);
    for (const session of this.renters.get(leaseId) ?? []) {
      this.sendRenter(session, { type: 'renter.telemetry', leaseId, values: cleaned, agentTs });
    }
    if (canAck) this.matchControlEcho(leaseId, values, agentTs);
  }

  /**
   * Match an agent's telemetry against a command that is still waiting for an
   * answer, and turn it into a control ack plus a round-trip measurement.
   *
   * The measurement is taken with the server's own clock, from the moment the
   * renter's command arrived to the moment the machine's answer came back. The
   * renter's `clientTs` is echoed unchanged so the cockpit can show the true
   * end-to-end number on its own clock.
   */
  private matchControlEcho(leaseId: string, values: TelemetryValues, agentTs: number): void {
    const queue = this.outstanding.get(leaseId);
    if (!queue || queue.length === 0) return;
    const now = Date.now();
    // Forget commands nobody ever answered.
    while (queue.length > 0 && now - queue[0]!.receivedAt > COMMAND_TTL_MS) queue.shift();
    if (queue.length === 0) return;

    const echoSeq = values[ECHO_SEQ_KEY];
    const echoTs = values[ECHO_TS_KEY];
    let index = -1;
    if (typeof echoSeq === 'number') {
      index = queue.findIndex((entry) => entry.seq === echoSeq);
    } else if (typeof echoTs === 'number') {
      index = queue.findIndex((entry) => entry.clientTs === echoTs);
    } else {
      // Untagged telemetry: credit the oldest recent command. A stale periodic
      // telemetry tick must not be mistaken for an answer, hence the window.
      index = queue.findIndex((entry) => now - entry.receivedAt <= FALLBACK_ACK_WINDOW_MS);
    }
    if (index < 0) return;

    const [entry] = queue.splice(index, 1);
    if (!entry) return;
    const lastAcked = this.lastAckedSeq.get(leaseId) ?? -1;
    if (entry.seq <= lastAcked) return;
    this.lastAckedSeq.set(leaseId, entry.seq);

    this.deps.manager.recordLatency(leaseId, now - entry.receivedAt);
    for (const session of this.renters.get(leaseId) ?? []) {
      this.sendRenter(session, {
        type: 'renter.control.ack',
        leaseId,
        seq: entry.seq,
        clientTs: entry.clientTs,
        agentTs,
      });
    }
  }

  // ── Housekeeping ─────────────────────────────────────────────────────────

  private releaseLeaseState(leaseId: string): void {
    for (const [captureId, pending] of this.pendingCaptures) {
      if (pending.leaseId !== leaseId) continue;
      this.pendingCaptures.delete(captureId);
      clearTimeout(pending.timer);
      pending.reject(new CaptureError(409, 'the lease ended before the plate arrived'));
    }
    this.outstanding.delete(leaseId);
    this.lastSeq.delete(leaseId);
    this.lastAckedSeq.delete(leaseId);
    this.offers.delete(leaseId);
    this.agentCandidates.delete(leaseId);
    this.telemetry.delete(leaseId);
  }

  private pingSockets(): void {
    const now = Date.now();
    for (const session of this.agents.values()) {
      if (now - session.lastPongAt > SOCKET_PONG_TIMEOUT_MS) {
        session.ws.terminate();
        continue;
      }
      if (session.ws.readyState === WebSocket.OPEN) session.ws.ping();
    }
    for (const set of this.renters.values()) {
      for (const session of set) {
        if (now - session.lastPongAt > SOCKET_PONG_TIMEOUT_MS) {
          session.ws.terminate();
          continue;
        }
        if (session.ws.readyState === WebSocket.OPEN) session.ws.ping();
      }
    }
  }

  private currentLease(deviceId: string | null): string | null {
    if (!deviceId) return null;
    return this.deps.registry.get(deviceId)?.currentLeaseId ?? null;
  }

  private sendAgent(session: AgentSession, message: ServerToAgent): void {
    if (session.ws.readyState !== WebSocket.OPEN) return;
    session.ws.send(JSON.stringify(message));
  }

  private sendRenter(session: RenterSession, message: ServerToRenter): void {
    if (session.ws.readyState !== WebSocket.OPEN) return;
    session.ws.send(JSON.stringify(message));
  }
}

function stripReserved(values: TelemetryValues): TelemetryValues {
  const out: TelemetryValues = {};
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith('_')) continue;
    out[key] = value;
  }
  return out;
}

function decodeJson(data: RawData): unknown {
  const text = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : null;
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function bearerFrom(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1]!.trim() : null;
}

function refuse(socket: Duplex, code: number, reason: string): void {
  socket.write(`HTTP/1.1 ${code} ${reason}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
