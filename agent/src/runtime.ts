/**
 * The agent runtime: everything between a machine and the marketplace.
 *
 * An adapter knows how to produce frames and what controls exist. The runtime
 * knows how to be a good host:
 *   - register and keep the listing alive with heartbeats;
 *   - publish media over WebRTC the moment a lease is granted;
 *   - apply control commands and echo them back so the cockpit can measure the
 *     true round trip;
 *   - answer captures, and return the machine to a safe state whenever control
 *     ends — including when the network, the server or the lease goes away.
 */
import type {
  AgentToServer,
  ControlCommand,
  DeviceManifest,
  DevicePricing,
  LedgerSummary,
  ServerToAgent,
  TelemetryValues,
} from '@aperture/shared';
import {
  createAdapter,
  isProbeable,
  isStreamSwitching,
  type AdapterId,
  type DeviceAdapter,
} from './adapters/index.js';
import { blobDimensions, blobToBase64 } from './lib/blob.js';
import { websocketUrl } from './lib/boot.js';
import { hostPricing, type HostConfig } from './lib/host-config.js';
import { getLedger, killLease, patchDevice } from './lib/api.js';
import { STORAGE_KEYS, maskDeviceKey, randomDeviceKey, type StorageHandle } from './lib/storage.js';

export type AgentPhase = 'idle' | 'starting' | 'online' | 'leased' | 'offline' | 'error';

export interface AgentLease {
  id: string;
  expiresAt: number;
  renterId: string;
}

export interface AgentSnapshot {
  phase: AgentPhase;
  /** The last thing worth telling the host: an error, or a note. */
  message: string | null;
  deviceId: string | null;
  deviceKeyMasked: string | null;
  /** False when the device key will not survive a reload. */
  persistent: boolean;
  serverBase: string;
  manifest: DeviceManifest | null;
  probeNotes: string[];
  lease: AgentLease | null;
  streamUp: boolean;
  connected: boolean;
  earningsShannons: string | null;
  telemetry: TelemetryValues;
}

export interface RuntimeOptions {
  preview?: HTMLVideoElement | null;
  adapterId: AdapterId;
  serverBase: string;
  /** Reuse a key so a restart keeps the same listing. */
  deviceKey: string | null;
  iceServers: RTCIceServer[];
  storage: StorageHandle;
  host: HostConfig;
  onChange: (snapshot: AgentSnapshot) => void;
}

const HEARTBEAT_MS = 1_000;
const PREVIEW_MS = 2_000;
const EARNINGS_MS = 10_000;
/** Heartbeats missed before the machine is treated as cut off from the server. */
const DEAD_MAN_MISSES = 3;

function effectiveManifest(manifest: DeviceManifest, host: HostConfig): DeviceManifest {
  const exposed = host.exposedControls;
  return {
    ...manifest,
    name: host.name.trim() || manifest.name,
    place: { ...manifest.place, label: host.place.trim() || manifest.place.label },
    capture: manifest.kind === 'camera' && exposed && !exposed.includes('capture')
      ? { ...manifest.capture, supported: false }
      : manifest.capture,
    controls: exposed ? manifest.controls.filter((control) => exposed.includes(control.id)) : manifest.controls,
  };
}

export class AgentRuntime {
  private snapshot: AgentSnapshot;
  private adapter: DeviceAdapter | null = null;
  private stream: MediaStream | null = null;
  private manifest: DeviceManifest | null = null;
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private videoSender: RTCRtpSender | null = null;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private remoteDescriptionSet = false;
  private unsubscribeStream: (() => void) | null = null;
  private deviceKey: string;
  private pricing: DevicePricing | null = null;
  private lease: AgentLease | null = null;
  private timers: Array<ReturnType<typeof setInterval>> = [];
  private missedHeartbeats = 0;
  private confirmedAt = 0;
  private connecting = false;
  private retired = false;
  private previewBusy = false;
  private stopped = true;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private host: HostConfig;

  constructor(private readonly options: RuntimeOptions) {
    this.host = options.host;
    const stored = options.storage.store.get(STORAGE_KEYS.deviceKey);
    this.deviceKey = options.deviceKey ?? stored ?? randomDeviceKey();
    options.storage.store.set(STORAGE_KEYS.deviceKey, this.deviceKey);
    this.snapshot = {
      phase: 'idle',
      message: null,
      deviceId: options.storage.store.get(STORAGE_KEYS.deviceId),
      deviceKeyMasked: maskDeviceKey(this.deviceKey),
      persistent: options.storage.persistent,
      serverBase: options.serverBase,
      manifest: null,
      probeNotes: [],
      lease: null,
      streamUp: false,
      connected: false,
      earningsShannons: null,
      telemetry: {},
    };
  }

  /** The live media, so the host can see what they are publishing. */
  localStream(): MediaStream | null {
    return this.stream;
  }

  /** The listing as the server has it, including host edits. */
  currentManifest(): DeviceManifest | null {
    return this.manifest;
  }

  /** Every control the machine reports, before the host's own filter. */
  machineManifest(): DeviceManifest | null {
    return this.adapter?.manifest() ?? null;
  }

  private patch(partial: Partial<AgentSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...partial };
    this.options.onChange(this.snapshot);
  }

  private send(message: AgentToServer): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  /** Open local media without creating a listing, publishing a preview or connecting. */
  async prepare(): Promise<void> {
    if (this.adapter || this.retired) return;
    this.stopped = false;
    this.patch({ phase: 'starting', message: null });
    const adapter = createAdapter(this.options.adapterId, this.options.preview);
    this.adapter = adapter;
    if (isProbeable(adapter)) {
      await adapter.prepare();
      if (this.stopped) { await adapter.stop(); return; }
      this.patch({ probeNotes: adapter.probeNotes() });
    }
    this.stream = await adapter.start();
    if (this.stopped) { await adapter.stop(); this.stream = null; return; }
    this.manifest = effectiveManifest(adapter.manifest(), this.host);
    this.patch({ manifest: this.manifest, telemetry: adapter.telemetry() });

    if (isStreamSwitching(adapter)) {
      this.unsubscribeStream = adapter.onStreamChange((stream) => {
        this.stream = stream;
        this.patch({ telemetry: adapter.telemetry() });
        const track = stream.getVideoTracks()[0];
        if (this.videoSender && track) void this.videoSender.replaceTrack(track);
      });
    }
  }

  async start(): Promise<void> {
    if (this.connecting || this.retired || this.ws) return;
    this.connecting = true;
    if (!this.adapter) await this.prepare();
    if (this.stopped) return;
    await this.connect();
    if (this.stopped) return;
    this.timers.push(setInterval(() => this.tick(), HEARTBEAT_MS));
    this.timers.push(setInterval(() => void this.sendPreview(), PREVIEW_MS));
    if (!this.options.preview) {
      this.timers.push(setInterval(() => void this.pollEarnings(), EARNINGS_MS));
      void this.pollEarnings();
    }
    void this.sendPreview();
  }

  /** Take the machine offline and release the camera. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.retired = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.unsubscribeStream?.();
    this.unsubscribeStream = null;
    this.closePeerConnection();
    try {
      this.ws?.close(1000, 'host stopped the agent');
    } catch {
      /* already closed */
    }
    this.ws = null;
    this.stream = null;
    try {
      if (this.options.preview) await this.adapter?.stop();
      else {
        try { await this.adapter?.safeState(); } finally { await this.adapter?.stop(); }
      }
    } catch {
      /* the machine is already quiet */
    }
    this.lease = null;
    this.patch({ phase: 'idle', connected: false, lease: null, streamUp: false });
  }

  /** The host's kill switch: end the lease now and refund the renter. */
  async kill(): Promise<void> {
    const lease = this.lease;
    if (!lease) return;
    await killLease(this.options.serverBase, lease.id, this.deviceKey);
  }

  /** Apply host edits (name, place, price, exposed controls) to the live listing. */
  async setHost(host: HostConfig): Promise<void> {
    this.host = host;
    if (!this.adapter) return;
    this.manifest = effectiveManifest(this.adapter.manifest(), host);
    this.patch({ manifest: this.manifest });
    if (this.snapshot.connected) await this.syncHost();
  }

  // ── Connection ────────────────────────────────────────────────────────────

  private connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const url = websocketUrl(
        this.options.serverBase,
        `/ws/agent?deviceKey=${encodeURIComponent(this.deviceKey)}`,
      );
      const ws = new WebSocket(url);
      this.ws = ws;
      const timeout = setTimeout(() => {
        if (this.ws === ws && !this.stopped) {
          fail('The host did not respond. Check your connection.');
          ws.close();
        }
      },8000);
      let settled = false;
      const fail = (reason: string): void => {
        if (settled) return;
        clearTimeout(timeout);
        settled = true;
        reject(new Error(reason));
      };

      ws.onopen = () => {
        if (this.stopped || this.ws !== ws) { ws.close(); return; }
        if (!this.manifest) return fail('the machine has no manifest');
        this.send({
          type: 'agent.hello',
          deviceKey: this.deviceKey,
          manifest: this.manifest,
          pricing: this.options.preview ? hostPricing(this.host, this.pricing) : undefined,
          agentInfo: {
            userAgent: navigator.userAgent,
            platform: navigator.platform,
            automated: navigator.webdriver === true,
            notes: this.host.notes.trim() || undefined,
          },
        });
      };
      ws.onmessage = (event) => {
        if (this.ws !== ws || this.stopped) return;
        let message: ServerToAgent;
        try {
          message = JSON.parse(String(event.data)) as ServerToAgent;
        } catch {
          return;
        }
        if (message.type === 'agent.heartbeat.ack') {
          this.confirmedAt = Date.now();
          return;
        }
        if (message.type === 'agent.welcome') {
          clearTimeout(timeout);
          this.confirmedAt = Date.now();
          this.options.storage.store.set(STORAGE_KEYS.deviceId, message.deviceId);
          this.pricing = message.pricing;
          this.reconnectAttempt = 0;
          // The server only counts a machine as available once it has heartbeated,
          // so do not wait for the first interval tick.
          this.send({ type: 'agent.heartbeat', ts: Date.now(), telemetry: this.adapter?.telemetry() ?? {} });
          this.patch({
            phase: this.lease ? 'leased' : 'online',
            connected: true,
            deviceId: message.deviceId,
            message: null,
          });
          if (!this.options.preview) void this.syncHost();
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }
        void this.onMessage(message);
      };
      ws.onerror = () => fail('the server refused the agent connection');
      ws.onclose = (event) => {
        fail(event.reason || 'the agent connection closed');
        if (this.ws !== ws || this.stopped) return;
        this.ws = null;
        this.disconnected(event.code === 4003);
      };
    });
  }

  private disconnected(replaced = false): void {
    this.closePeerConnection();
    this.lease = null;
    void this.adapter?.safeState().catch(() => {});
    this.patch({
      phase: replaced ? 'error' : 'offline',
      connected: false, streamUp: false, lease: null,
      message: replaced ? 'This camera was opened in another window.' : 'Waiting for the host connection.',
    });
    if (!replaced) this.scheduleReconnect();
  }

  /** A captive portal or network handover may leave a half-open socket. */
  networkLost(): void {
    if (!this.ws || this.stopped || !this.snapshot.connected) return;
    const socket = this.ws;
    this.ws = null;
    socket.close();
    this.disconnected();
  }

  reconnectNow(): void {
    if (!this.reconnectTimer || this.stopped) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.scheduleReconnect(0);
  }

  private scheduleReconnect(delay = Math.min(10_000, 1000 * 2 ** this.reconnectAttempt)): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped || this.ws) return;
      this.connect().catch(() => {
        if (this.snapshot.phase === 'offline') this.scheduleReconnect();
      });
    }, delay);
  }

  // ── Server messages ───────────────────────────────────────────────────────

  private async onMessage(message: ServerToAgent): Promise<void> {
    switch (message.type) {
      case 'agent.ping':
        this.send({ type: 'agent.pong', ts: message.ts });
        return;
      case 'agent.lease.grant':
        await this.onGrant(message.leaseId, message.expiresAt, message.renterId);
        return;
      case 'agent.lease.revoke':
        await this.onRevoke(message.leaseId, message.reason);
        return;
      case 'agent.control':
        await this.onControl(message.leaseId, message.command);
        return;
      case 'agent.signal':
        await this.onSignal(message.signal);
        return;
      case 'agent.capture':
        await this.onCapture(message.captureId);
        return;
      case 'agent.pricing':
        this.pricing = message.pricing;
        return;
      case 'agent.config':
        if (this.manifest) {
          this.manifest = { ...this.manifest, ...message.manifestPatch };
          this.patch({ manifest: this.manifest });
        }
        return;
      default:
        return;
    }
  }

  private async onGrant(leaseId: string, expiresAt: number, renterId: string): Promise<void> {
    this.lease = { id: leaseId, expiresAt, renterId };
    this.patch({ phase: 'leased', lease: this.lease, message: null });
    // Acknowledge first: the server's five-second grant window starts now, and
    // the renter is waiting on this.
    this.send({ type: 'agent.lease.ack', leaseId, phase: 'granted' });
    try {
      await this.openPeerConnection(leaseId);
    } catch (err) {
      this.send({ type: 'agent.error', message: `the stream could not start: ${(err as Error).message}` });
    }
  }

  private async onRevoke(leaseId: string, reason: string): Promise<void> {
    this.closePeerConnection();
    try {
      await this.adapter?.safeState();
    } catch {
      /* the machine is already safe */
    }
    this.send({ type: 'agent.lease.ack', leaseId, phase: 'revoked' });
    this.send({ type: 'agent.lease.ack', leaseId, phase: 'safestate' });
    if (this.lease?.id === leaseId) this.lease = null;
    this.patch({
      phase: this.snapshot.connected ? 'online' : 'offline',
      lease: null,
      streamUp: false,
      message: reason,
    });
  }

  private async onControl(leaseId: string, command: ControlCommand): Promise<void> {
    if (!this.adapter || this.lease?.id !== leaseId) return;
    if (!this.manifest?.controls.some(control => control.id === command.controlId)) return;
    try {
      const changed = await this.adapter.apply(command);
      const values: TelemetryValues = {
        ...this.adapter.telemetry(),
        ...(changed ?? {}),
        // The echo the server matches to measure the round trip.
        _seq: command.seq,
        _clientTs: command.clientTs,
      };
      this.send({ type: 'agent.telemetry', leaseId, values, agentTs: Date.now() });
      this.patch({ telemetry: this.adapter.telemetry() });
    } catch (err) {
      this.send({ type: 'agent.error', message: `${command.controlId}: ${(err as Error).message}` });
    }
  }

  private async onCapture(captureId: string): Promise<void> {
    if (!this.adapter) return;
    try {
      if (!this.lease || !this.manifest?.capture.supported) throw new Error('Capture is not enabled.');
      const blob = await this.adapter.capture();
      const [jpegBase64, size] = await Promise.all([blobToBase64(blob), blobDimensions(blob)]);
      this.send({
        type: 'agent.capture.result',
        captureId,
        ok: true,
        jpegBase64,
        width: size?.width,
        height: size?.height,
      });
    } catch (err) {
      this.send({ type: 'agent.capture.result', captureId, ok: false, error: (err as Error).message });
    }
  }

  // ── WebRTC ────────────────────────────────────────────────────────────────

  private async openPeerConnection(leaseId: string): Promise<void> {
    this.closePeerConnection();
    const stream = this.stream;
    if (!stream) throw new Error('the machine is producing no media');

    const pc = new RTCPeerConnection({ iceServers: this.options.iceServers });
    this.pc = pc;
    this.remoteDescriptionSet = false;
    this.pendingCandidates = [];
    for (const track of stream.getTracks()) {
      const sender = pc.addTrack(track, stream);
      if (track.kind === 'video') this.videoSender = sender;
    }
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.send({
          type: 'agent.signal',
          leaseId,
          signal: { kind: 'candidate', candidate: event.candidate.toJSON() },
        });
      }
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const state = pc.connectionState;
      if (state === 'connected') this.patch({ streamUp: true });
      if (state === 'failed') {
        this.patch({ streamUp: false });
        this.send({ type: 'agent.error', message: 'the peer connection failed' });
      }
      if (state === 'disconnected' || state === 'closed') this.patch({ streamUp: false });
    };

    const offer = await pc.createOffer();
    if (this.pc !== pc) return;
    await pc.setLocalDescription(offer);
    if (this.pc !== pc) return;
    this.send({ type: 'agent.signal', leaseId, signal: { kind: 'offer', sdp: offer.sdp ?? '' } });
  }

  private async onSignal(
    signal: Extract<ServerToAgent, { type: 'agent.signal' }>['signal'],
  ): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    try {
      if (signal.kind === 'answer') {
        await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
        this.remoteDescriptionSet = true;
        for (const candidate of this.pendingCandidates) await pc.addIceCandidate(candidate);
        this.pendingCandidates = [];
      } else if (signal.kind === 'candidate') {
        if (this.remoteDescriptionSet) await pc.addIceCandidate(signal.candidate);
        else this.pendingCandidates.push(signal.candidate);
      }
    } catch (err) {
      this.send({ type: 'agent.error', message: `signalling failed: ${(err as Error).message}` });
    }
  }

  private closePeerConnection(): void {
    this.videoSender = null;
    this.pendingCandidates = [];
    this.remoteDescriptionSet = false;
    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      try {
        this.pc.close();
      } catch {
        /* already closed */
      }
    }
    this.pc = null;
  }

  // ── Periodic work ─────────────────────────────────────────────────────────

  private tick(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.missedHeartbeats += 1;
      if (this.missedHeartbeats >= DEAD_MAN_MISSES) void this.deadMan();
      return;
    }
    if (!this.snapshot.connected) return;
    if (this.options.adapterId === 'phone' && Date.now() - this.confirmedAt > 4500) {
      this.networkLost();
      return;
    }
    this.missedHeartbeats = 0;
    const telemetry = this.adapter?.telemetry() ?? {};
    this.send({ type: 'agent.heartbeat', ts: Date.now(), telemetry });
    this.patch({ telemetry });

    // Belt and braces: never keep a machine live past the lease the server granted.
    if (this.lease && Date.now() > this.lease.expiresAt) void this.deadMan();
  }

  private async deadMan(): Promise<void> {
    if (!this.lease && this.snapshot.phase !== 'leased') return;
    this.closePeerConnection();
    try {
      await this.adapter?.safeState();
    } catch {
      /* nothing more we can do */
    }
    this.patch({ streamUp: false, message: 'control was cut off; the machine is in its safe state' });
  }

  private async sendPreview(): Promise<void> {
    if (!this.adapter || !this.snapshot.connected || this.lease || this.previewBusy) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.previewBusy = true;
    try {
      const blob = await this.adapter.preview();
      const jpegBase64 = await blobToBase64(blob);
      if (!this.stopped && this.snapshot.connected && !this.lease) this.send({ type: 'agent.preview', jpegBase64, ts: Date.now() });
    } catch {
      /* a preview is a nicety, never a heartbeat */
    } finally {
      this.previewBusy = false;
    }
  }

  private async pollEarnings(): Promise<void> {
    try {
      const ledger: LedgerSummary = await getLedger(this.options.serverBase, this.deviceKey);
      const mine = ledger.devices.find((entry) => entry.deviceId === this.snapshot.deviceId);
      if (mine) this.patch({ earningsShannons: mine.earnedShannons });
    } catch {
      /* the ledger is not worth an error banner */
    }
  }

  private async syncHost(): Promise<void> {
    const deviceId = this.snapshot.deviceId;
    if (!deviceId || !this.manifest) return;
    try {
      await patchDevice(this.options.serverBase, deviceId, this.deviceKey, {
        manifest: this.manifest,
        pricing: hostPricing(this.host, this.pricing),
      });
    } catch (err) {
      this.patch({ message: `the listing could not be saved: ${(err as Error).message}` });
    }
  }
}
