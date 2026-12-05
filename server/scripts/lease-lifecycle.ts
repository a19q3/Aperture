/**
 * Protocol-level verification of the whole lease lifecycle against a running
 * server and the real Fiber payment plane.
 *
 *   APERTURE_NETWORK=devnet npx tsx server/scripts/lease-lifecycle.ts --base http://127.0.0.1:8790
 *
 * It plays both ends of the wire protocol with Node WebSockets:
 *   - a fake agent: no camera and no WebRTC, because the server's fail-safes
 *     only watch for a grant ack, one signalling message and heartbeats;
 *   - a fake renter browser: control, capture, and lease updates.
 *
 * Every payment is a real hold invoice on the host node, paid by the renter
 * node through the relay. Nothing is mocked.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import type {
  AgentToServer,
  Capture,
  ControlCommand,
  ControlValue,
  CreateLeaseResponse,
  Device,
  DeviceManifest,
  DevicePricing,
  Lease,
  LeaseQuote,
  LedgerSummary,
  NetworkStatus,
  RenewLeaseResponse,
  RenterSession,
  RenterToServer,
  ServerToAgent,
  ServerToRenter,
  TelemetryValues,
} from '@aperture/shared';

// ── CLI ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const arg = (name: string, fallback: string): string => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? (argv[i + 1] as string) : fallback;
};
const BASE = arg('base', process.env.APERTURE_BASE ?? 'http://127.0.0.1:8790').replace(/\/$/, '');
const EVIDENCE = arg('evidence', 'demo-evidence/lease-lifecycle.json');
const WS_BASE = BASE.replace(/^http/, 'ws');

// Every lease action needs a renter token, so this run needs one too. The
// server writes the demo renter's token into its data directory at boot.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readSecret = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
};
const TOKEN = arg(
  'token',
  process.env.APERTURE_RENTER_TOKEN ??
    readSecret(arg('token-file', process.env.APERTURE_TOKEN_FILE ?? path.join(repoRoot, 'server', 'data', 'renter-token.txt'))),
);
const ADMIN_TOKEN = arg(
  'admin-token',
  process.env.APERTURE_ADMIN_TOKEN ??
    readSecret(
      arg('admin-token-file', process.env.APERTURE_ADMIN_TOKEN_FILE ?? path.join(repoRoot, 'server', 'data', 'admin-token.txt')),
    ),
);
if (!TOKEN) {
  throw new Error('a renter token is required: pass --token, or --token-file pointing at the server data directory');
}

// ── Reporting ───────────────────────────────────────────────────────────────
interface StepResult {
  step: string;
  ok: boolean;
  detail: string;
  data?: unknown;
}
const results: StepResult[] = [];
function record(step: string, ok: boolean, detail: string, data?: unknown): void {
  results.push({ step, ok, detail, data });
  console.log(`${ok ? '✓' : '✗'} ${step} — ${detail}`);
}

const ckb = (shannons: string | bigint): string => (Number(BigInt(shannons)) / 1e8).toFixed(6);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function callApi<T>(token: string | null, route: string, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  let res: Response;
  try {
    res = await fetch(`${BASE}${route}`, {
      ...init,
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (err) {
    const reason = (err as Error).name === 'AbortError' ? 'timed out after 45s' : (err as Error).message;
    throw new Error(`${init.method ?? 'GET'} ${route} → ${reason}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`${init.method ?? 'GET'} ${route} → ${res.status} ${text.slice(0, 240)}`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/** The run's own renter. */
const api = <T>(route: string, init: RequestInit = {}): Promise<T> => callApi<T>(TOKEN, route, init);
/** No token, or somebody else's: used to prove what the server refuses. */
const apiAnonymous = <T>(route: string, init: RequestInit = {}): Promise<T> => callApi<T>(null, route, init);

/** True when the socket is accepted; a refused handshake never opens. */
function socketOpens(url: string, timeoutMs = 4_000): Promise<boolean> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    const settle = (value: boolean): void => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // already gone
      }
      resolve(value);
    };
    const timer = setTimeout(() => settle(false), timeoutMs);
    ws.once('open', () => settle(true));
    ws.once('close', () => settle(false));
    ws.once('error', () => settle(false));
  });
}

async function until<T>(
  fn: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const started = Date.now();
  let last: T | undefined;
  for (;;) {
    last = await fn();
    if (done(last)) return last;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}: ${JSON.stringify(last).slice(0, 300)}`);
    }
    await sleep(250);
  }
}

const leaseState = async (id: string): Promise<Lease> => (await api<{ lease: Lease }>(`/api/leases/${id}`)).lease;
const waitForState = (id: string, states: Lease['state'][], timeoutMs = 30_000): Promise<Lease> =>
  until(() => leaseState(id), (l) => states.includes(l.state), timeoutMs, `lease ${id} to reach ${states.join('/')}`);

// ── A real JPEG for previews and captures ───────────────────────────────────
function makeJpeg(width: number, height: number): Buffer {
  try {
    return execFileSync(
      'ffmpeg',
      [
        '-v', 'error',
        '-f', 'lavfi',
        '-i', `color=c=0x1c1c1e:s=${width}x${height}:d=1`,
        '-frames:v', '1',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-q:v', '4',
        '-',
      ],
      { maxBuffer: 4 * 1024 * 1024 },
    );
  } catch {
    // 1×1 grey JPEG, enough for the server's byte checks.
    return Buffer.from(
      '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
      'base64',
    );
  }
}

// ── Fake agent ──────────────────────────────────────────────────────────────
class FakeAgent {
  ws!: WebSocket;
  deviceId: string | null = null;
  pricing: DevicePricing | null = null;
  state: TelemetryValues = { zoom: 1, torch: false };
  leaseId: string | null = null;
  grants: string[] = [];
  revokes: Array<{ leaseId: string; reason: string }> = [];
  controls: ControlCommand[] = [];
  private heartbeat: NodeJS.Timeout | null = null;
  private telemetry: NodeJS.Timeout | null = null;

  constructor(
    private readonly deviceKey: string,
    private readonly manifest: DeviceManifest,
    private readonly jpeg: Buffer,
  ) {}

  send(message: AgentToServer): void {
    this.ws.send(JSON.stringify(message));
  }

  async connect(): Promise<void> {
    this.ws = new WebSocket(`${WS_BASE}/ws/agent?deviceKey=${encodeURIComponent(this.deviceKey)}`);
    const welcomed = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no agent.welcome within 10s')), 10_000);
      this.ws.on('message', (raw) => {
        const message = JSON.parse(raw.toString()) as ServerToAgent;
        if (message.type === 'agent.welcome') {
          this.deviceId = message.deviceId;
          this.pricing = message.pricing;
          clearTimeout(timer);
          resolve();
        }
      });
      this.ws.on('error', reject);
    });
    this.ws.on('message', (raw) => this.onMessage(JSON.parse(raw.toString()) as ServerToAgent));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({
      type: 'agent.hello',
      deviceKey: this.deviceKey,
      manifest: this.manifest,
      agentInfo: { userAgent: 'aperture-lease-lifecycle', platform: process.platform, automated: true },
    });
    await welcomed;
    // The server only counts a machine as available once it has heartbeated, so
    // send one immediately rather than waiting for the first interval tick.
    this.send({ type: 'agent.heartbeat', ts: Date.now() });

    this.heartbeat = setInterval(() => {
      if (this.ws.readyState === WebSocket.OPEN) this.send({ type: 'agent.heartbeat', ts: Date.now() });
    }, 800);
    this.telemetry = setInterval(() => {
      if (this.leaseId && this.ws.readyState === WebSocket.OPEN) {
        this.send({ type: 'agent.telemetry', leaseId: this.leaseId, values: { ...this.state }, agentTs: Date.now() });
      }
    }, 700);
  }

  private onMessage(message: ServerToAgent): void {
    switch (message.type) {
      case 'agent.ping':
        this.send({ type: 'agent.pong', ts: message.ts });
        return;
      case 'agent.lease.grant':
        this.leaseId = message.leaseId;
        this.grants.push(message.leaseId);
        this.send({ type: 'agent.lease.ack', leaseId: message.leaseId, phase: 'granted' });
        // The server treats the first signalling message as "the stream is up".
        this.send({
          type: 'agent.signal',
          leaseId: message.leaseId,
          signal: { kind: 'offer', sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=aperture-verification\r\nt=0 0\r\n' },
        });
        return;
      case 'agent.lease.revoke':
        this.revokes.push({ leaseId: message.leaseId, reason: message.reason });
        this.send({ type: 'agent.lease.ack', leaseId: message.leaseId, phase: 'revoked' });
        this.send({ type: 'agent.lease.ack', leaseId: message.leaseId, phase: 'safestate' });
        if (this.leaseId === message.leaseId) this.leaseId = null;
        return;
      case 'agent.control': {
        const { command } = message;
        this.controls.push(command);
        this.state[command.controlId] = command.value as ControlValue;
        this.send({
          type: 'agent.telemetry',
          leaseId: message.leaseId,
          values: { ...this.state, _seq: command.seq, _clientTs: command.clientTs },
          agentTs: Date.now(),
        });
        return;
      }
      case 'agent.capture':
        this.send({
          type: 'agent.capture.result',
          captureId: message.captureId,
          ok: true,
          jpegBase64: this.jpeg.toString('base64'),
          width: this.manifest.media.width,
          height: this.manifest.media.height,
        });
        return;
      default:
        return;
    }
  }

  sendPreview(): void {
    this.send({ type: 'agent.preview', jpegBase64: this.jpeg.toString('base64'), ts: Date.now() });
  }

  /** Simulate the machine dying: the socket drops and heartbeats stop. */
  kill(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.telemetry) clearInterval(this.telemetry);
    this.heartbeat = null;
    this.telemetry = null;
    this.leaseId = null;
    this.ws.close();
  }
}

// ── Fake renter ─────────────────────────────────────────────────────────────
class FakeRenter {
  ws!: WebSocket;
  lease: Lease | null = null;
  device: Device | null = null;
  telemetry: TelemetryValues = {};
  errors: string[] = [];
  private seq = 0;
  private readonly inbox: ServerToRenter[] = [];
  private readonly waiters: Array<{
    pred: (m: ServerToRenter) => boolean;
    resolve: (m: ServerToRenter) => void;
    timer: NodeJS.Timeout;
  }> = [];

  constructor(private readonly leaseId: string) {}

  async connect(): Promise<void> {
    this.ws = new WebSocket(
      `${WS_BASE}/ws/renter?leaseId=${encodeURIComponent(this.leaseId)}&token=${encodeURIComponent(TOKEN)}`,
    );
    this.ws.on('message', (raw) => this.onMessage(JSON.parse(raw.toString()) as ServerToRenter));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ type: 'renter.hello', leaseId: this.leaseId });
    await this.waitFor((m) => m.type === 'renter.welcome', 8_000, 'renter.welcome');
  }

  private send(message: RenterToServer): void {
    this.ws.send(JSON.stringify(message));
  }

  private onMessage(message: ServerToRenter): void {
    if (message.type === 'renter.welcome') {
      this.lease = message.lease;
      this.device = message.device;
    } else if (message.type === 'renter.lease') {
      this.lease = message.lease;
    } else if (message.type === 'renter.telemetry') {
      this.telemetry = message.values;
    } else if (message.type === 'renter.error') {
      this.errors.push(message.message);
    }
    for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
      const waiter = this.waiters[i]!;
      if (waiter.pred(message)) {
        clearTimeout(waiter.timer);
        this.waiters.splice(i, 1);
        waiter.resolve(message);
      }
    }
    this.inbox.push(message);
  }

  waitFor<T extends ServerToRenter>(
    pred: (m: ServerToRenter) => m is T,
    timeoutMs: number,
    label: string,
  ): Promise<T>;
  waitFor(pred: (m: ServerToRenter) => boolean, timeoutMs: number, label: string): Promise<ServerToRenter>;
  waitFor(pred: (m: ServerToRenter) => boolean, timeoutMs: number, label: string): Promise<ServerToRenter> {
    const already = this.inbox.find(pred);
    if (already) return Promise.resolve(already);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${label} within ${timeoutMs}ms`)), timeoutMs);
      this.waiters.push({ pred, resolve, timer });
    });
  }

  /** Send one control command and return the true end-to-end round trip in ms. */
  async control(controlId: string, value: ControlValue): Promise<number> {
    const clientTs = Date.now();
    this.seq += 1;
    this.send({
      type: 'renter.control',
      leaseId: this.leaseId,
      command: { controlId, value, seq: this.seq, clientTs },
    });
    await this.waitFor(
      (m) => m.type === 'renter.control.ack' && m.clientTs === clientTs,
      5_000,
      `control ack for ${controlId}`,
    );
    return Date.now() - clientTs;
  }

  async capture(caption: string): Promise<Capture> {
    this.send({ type: 'renter.capture', leaseId: this.leaseId, caption });
    const saved = await this.waitFor(
      (m): m is Extract<ServerToRenter, { type: 'renter.capture.saved' }> => m.type === 'renter.capture.saved',
      15_000,
      'renter.capture.saved',
    );
    return saved.capture;
  }

  close(): void {
    this.ws.close();
  }
}

// ── The run ─────────────────────────────────────────────────────────────────
const manifest: DeviceManifest = {
  name: 'Verification camera',
  kind: 'camera',
  model: 'Node fake agent · 320×240',
  place: { label: 'Localhost', city: 'Localhost', country: 'Test' },
  simulation: true,
  description:
    'A protocol-level stand-in used by server/scripts/lease-lifecycle.ts to verify the server without a browser.',
  controls: [
    { id: 'zoom', label: 'Zoom', type: 'range', group: 'Optics', unit: '×', min: 1, max: 8, step: 0.1, precision: 1, default: 1 },
    { id: 'torch', label: 'Torch', type: 'toggle', group: 'Light', default: false },
  ],
  telemetry: [
    { id: 'zoom', label: 'Zoom', unit: '×', precision: 1, kind: 'number' },
    { id: 'torch', label: 'Torch', kind: 'state' },
  ],
  media: { width: 320, height: 240, fps: 15 },
  capture: { supported: true, maxWidth: 320, maxHeight: 240, format: 'image/jpeg' },
};

const PRICE_PER_SECOND = 1_000_000n; // 0.01 CKB/s
const jpeg = makeJpeg(320, 240);
/** Every agent this run opens, so a failure can close them all and exit. */
const agents: FakeAgent[] = [];

async function createAndPay(deviceId: string, seconds: number): Promise<{ lease: Lease; created: CreateLeaseResponse }> {
  const created = await api<CreateLeaseResponse>('/api/leases', {
    method: 'POST',
    body: JSON.stringify({ deviceId, seconds }),
  });
  await api<{ lease: Lease }>(`/api/leases/${created.lease.id}/pay`, { method: 'POST' });
  const lease = await waitForState(created.lease.id, ['active'], 20_000);
  return { lease, created };
}

async function main(): Promise<void> {
  console.log(`Aperture lease lifecycle — ${BASE}`);
  console.log('');

  // 0. Preflight
  const health = await api<{ ok: boolean; network: string; currency: string }>('/api/health');
  const network = await api<NetworkStatus>('/api/network');
  record(
    'payment plane ready',
    health.ok && network.ready,
    `${network.profile} (${network.currency}), ${network.nodes.length} nodes, ${network.channels.length} channels — ${network.note}`,
    { profile: network.profile, nodes: network.nodes.map((n) => n.id), channels: network.channels.length },
  );
  if (!network.ready) throw new Error('payment plane is not ready');

  // 1. Agent registers and heartbeats
  const deviceKey = `verify-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const agent = new FakeAgent(deviceKey, manifest, jpeg);
  agents.push(agent);
  await agent.connect();
  const deviceId = agent.deviceId as string;
  await api<{ device: Device }>(`/api/devices/${deviceId}`, {
    method: 'PATCH',
    headers: { 'x-device-key': deviceKey },
    body: JSON.stringify({
      pricing: {
        pricePerSecondShannons: PRICE_PER_SECOND.toString(),
        minBlockSeconds: 5,
        maxBlockSeconds: 120,
      },
    }),
  });
  agent.sendPreview();
  const ready = await until(
    () => api<{ devices: Device[] }>('/api/devices'),
    (list) => list.devices.some((d) => d.id === deviceId && d.status === 'available'),
    8_000,
    'the device to become available',
  );
  const device = ready.devices.find((d) => d.id === deviceId);
  const preview = await fetch(`${BASE}/api/devices/${deviceId}/preview.jpg`);
  const previewBytes = (await preview.arrayBuffer()).byteLength;
  record(
    'agent registers and heartbeats',
    Boolean(device) && device?.status === 'available' && preview.status === 200 && previewBytes > 0,
    `device ${deviceId} is ${device?.status}, preview ${preview.status} (${previewBytes} bytes)`,
    { deviceId, status: device?.status, previewBytes },
  );

  // 2. Quote
  const quote = await api<LeaseQuote>(`/api/quote?deviceId=${deviceId}&seconds=30`);
  const expected = (PRICE_PER_SECOND * 30n).toString();
  record(
    'quote shows price, route and fee',
    quote.amountShannons === expected && (quote.route?.hops.length ?? 0) >= 2,
    `30 s = ${ckb(quote.amountShannons)} CKB, route ${quote.route?.hops.map((h) => h.name).join(' → ')}, fee ${ckb(
      quote.route?.feeShannons ?? '0',
    )} CKB`,
    { quote },
  );

  // 3. Lease is invoiced, and control is impossible before payment
  const created = await api<CreateLeaseResponse>('/api/leases', {
    method: 'POST',
    body: JSON.stringify({ deviceId, seconds: 30 }),
  });
  const leaseId = created.lease.id;
  record(
    'lease created with a hold invoice',
    created.lease.state === 'invoiced' && created.invoiceAddress.length > 20,
    `lease ${leaseId} is ${created.lease.state}, invoice ${created.invoiceAddress.slice(0, 22)}…, block ${created.blockSeconds} s`,
    { leaseId, invoice: created.invoiceAddress, amountShannons: created.amountShannons },
  );

  const early = new FakeRenter(leaseId);
  await early.connect();
  let earlyAck = false;
  try {
    await early.control('zoom', 2);
    earlyAck = true;
  } catch {
    earlyAck = false;
  }
  early.close();
  record(
    'control is refused before payment',
    !earlyAck && agent.grants.length === 0,
    `state ${(await leaseState(leaseId)).state}, no grant sent, no control ack`,
  );

  // 4. Exclusivity
  let conflict = 0;
  try {
    await api('/api/leases', { method: 'POST', body: JSON.stringify({ deviceId, seconds: 30 }) });
  } catch (err) {
    conflict = (err as { status?: number }).status ?? 0;
  }
  record('a leased device cannot be leased again', conflict === 409, `second request answered ${conflict}`);

  // 5. Pay → escrow → activation
  const paid = await api<{ lease: Lease }>(`/api/leases/${leaseId}/pay`, { method: 'POST' });
  const active = await waitForState(leaseId, ['active'], 20_000);
  const grantMs = Date.now() - (paid.lease.payments[0]?.createdAt ?? Date.now());
  record(
    'payment-confirmed activation',
    active.state === 'active' && agent.grants.includes(leaseId) && active.startedAt !== null,
    `escrow locked (${paid.lease.state} → ${active.state}), agent granted, ${Math.max(0, grantMs)} ms from invoice to control`,
    { startedAt: active.startedAt, expiresAt: active.expiresAt, payments: active.payments },
  );

  // 6. Control with a measured round trip
  const renter = new FakeRenter(leaseId);
  await renter.connect();
  const rtt = await renter.control('zoom', 2.5);
  await sleep(300);
  const zoomSeen = renter.telemetry.zoom ?? agent.state.zoom;
  record(
    'control round trip is measured end to end',
    rtt < 2_000 && Number(zoomSeen) === 2.5,
    `zoom 1 → 2.5 in ${rtt} ms (renter clock), machine reports ${String(zoomSeen)}`,
    { rttMs: rtt, telemetry: renter.telemetry },
  );

  // 7. Capture
  const capture = await renter.capture('verification plate');
  const image = await fetch(`${BASE}/api/captures/${capture.id}/image.jpg`);
  const imageBytes = (await image.arrayBuffer()).byteLength;
  const plates = await api<{ captures: Capture[] }>(`/api/captures?leaseId=${leaseId}`);
  record(
    'capture is stored and served',
    image.status === 200 && imageBytes > 0 && plates.captures.some((c) => c.id === capture.id),
    `plate ${capture.plate} ${capture.width}×${capture.height}, ${imageBytes} bytes, caption “${capture.caption}”`,
    { capture, imageBytes },
  );

  // 8. Renewal keeps the lease alive
  const before = await leaseState(leaseId);
  const renewed = await api<RenewLeaseResponse>(`/api/leases/${leaseId}/renew`, {
    method: 'POST',
    body: JSON.stringify({ seconds: 30 }),
  });
  const afterRenew = await waitForState(leaseId, ['active'], 10_000);
  const gained = (afterRenew.expiresAt ?? 0) - (before.expiresAt ?? 0);
  record(
    'renewal extends the lease without dropping control',
    afterRenew.state === 'active' && gained > 20_000 && afterRenew.payments.length >= 2,
    `expiry +${Math.round(gained / 1000)} s, ${afterRenew.payments.length} payments, state stayed ${afterRenew.state}`,
    { renewed: renewed.lease.id, expiresAt: afterRenew.expiresAt },
  );

  // 9. Release → settle + pro-rata refund
  // The meter counts whole seconds and never rounds up, so a lease released
  // inside its first second is free. Hold the machine for a moment first, or
  // this check would assert a charge the product deliberately does not make.
  await until(() => leaseState(leaseId), (l) => l.consumedSeconds >= 1.5, 10_000, 'a whole second on the meter');
  await api<{ lease: Lease }>(`/api/leases/${leaseId}/release`, { method: 'POST' });
  // A refund is a real keysend on the network, and an unresolved attempt is
  // only replaced after the absence grace, so the terminal waits are generous.
  const settled = await waitForState(leaseId, ['settled'], 90_000);
  const refund = settled.payments.find((p) => /refund/i.test(p.note ?? ''));
  record(
    'release settles the escrow and refunds unused time',
    settled.state === 'settled' && settled.settledShannons !== '0' && Boolean(refund),
    `held ${settled.consumedSeconds.toFixed(2)} s → settled ${ckb(settled.settledShannons)} CKB of ${ckb(
      settled.totalShannons,
    )} CKB purchased; ${refund ? `refund ${ckb(refund.amountShannons)} CKB (${refund.note})` : 'no refund row'}`,
    { payments: settled.payments, consumedSeconds: settled.consumedSeconds, purchasedSeconds: settled.purchasedSeconds },
  );
  renter.close();

  // 9b. The other side of the same rule, and the boundary that used to be
  // untested: whatever the clock does, the host is paid for whole seconds only.
  const quick = await createAndPay(deviceId, 30);
  await api<{ lease: Lease }>(`/api/leases/${quick.lease.id}/release`, { method: 'POST' });
  const quickSettled = await waitForState(quick.lease.id, ['settled'], 90_000);
  const wholeSeconds = Math.floor(quickSettled.consumedSeconds);
  const quickRefund = quickSettled.payments.find((p) => /refund/i.test(p.note ?? ''));
  const unusedSeconds = Math.max(0, 30 - wholeSeconds);
  const expectedRefund = PRICE_PER_SECOND * BigInt(unusedSeconds);
  const ruleHolds =
    wholeSeconds === 0
      ? quickSettled.settledShannons === '0' && !quickRefund
      : quickSettled.settledShannons === (PRICE_PER_SECOND * 30n).toString() &&
        (expectedRefund === 0n ? !quickRefund : quickRefund?.amountShannons === expectedRefund.toString());
  record(
    'the meter bills whole seconds and never rounds up',
    ruleHolds,
    `released after ${quickSettled.consumedSeconds.toFixed(2)} s → ${wholeSeconds} whole second(s) billed, settled ${ckb(
      quickSettled.settledShannons,
    )} CKB${quickRefund ? `, refunded ${ckb(quickRefund.amountShannons)} CKB` : ', nothing to refund'}`,
    {
      leaseId: quickSettled.id,
      consumedSeconds: quickSettled.consumedSeconds,
      settledShannons: quickSettled.settledShannons,
      payments: quickSettled.payments,
    },
  );

  // 10. Fail-safe: the machine dies
  const second = await createAndPay(deviceId, 30);
  agent.kill();
  const refunded = await waitForState(second.lease.id, ['refunded'], 90_000);
  record(
    'fail-safe: a dead machine refunds the renter',
    refunded.state === 'refunded' && refunded.payments.every((p) => p.status === 'cancelled'),
    `lease ${refunded.id} → ${refunded.state} (${refunded.endReason}); payments ${refunded.payments
      .map((p) => p.status)
      .join(', ')}`,
    { leaseId: refunded.id, endReason: refunded.endReason, payments: refunded.payments },
  );

  // 11. Fail-safe: the host pulls the plug
  const reconnected = new FakeAgent(deviceKey, manifest, jpeg);
  agents.push(reconnected);
  await reconnected.connect();
  const third = await createAndPay(deviceId, 30);
  const killed = await api<{ lease: Lease }>(`/api/leases/${third.lease.id}/kill`, {
    method: 'POST',
    headers: { 'x-device-key': deviceKey },
  });
  const killedFinal = await waitForState(third.lease.id, ['refunded'], 90_000);
  record(
    'fail-safe: the host kill switch refunds the renter',
    killedFinal.state === 'refunded' && killed.lease.state !== 'active',
    `lease ${killedFinal.id} → ${killedFinal.state} (${killedFinal.endReason})`,
    { leaseId: killedFinal.id, endReason: killedFinal.endReason },
  );

  // 12. Expiry
  const fourth = await createAndPay(deviceId, 6);
  const expired = await waitForState(fourth.lease.id, ['expired', 'settled'], 90_000);
  const expiredFinal = await waitForState(fourth.lease.id, ['settled'], 90_000);
  record(
    'expiry revokes control and settles the delivered block',
    expiredFinal.state === 'settled' &&
      BigInt(expiredFinal.settledShannons) > 0n &&
      reconnected.revokes.some((r) => r.leaseId === fourth.lease.id),
    `lease ${expiredFinal.id} → ${expired.state} → ${expiredFinal.state}, ${ckb(expiredFinal.settledShannons)} CKB for ${expiredFinal.consumedSeconds.toFixed(
      0,
    )} s (${expiredFinal.endReason}); agent told to stop: ${
      reconnected.revokes.find((r) => r.leaseId === fourth.lease.id)?.reason ?? 'n/a'
    }`,
    {
      leaseId: expiredFinal.id,
      state: expiredFinal.state,
      endReason: expiredFinal.endReason,
      settledShannons: expiredFinal.settledShannons,
    },
  );

  // 12b. Authentication, ownership and the shared wallet's limit
  const me = await api<{ renter: RenterSession }>('/api/me');
  record(
    'the token names the renter and its spending limit',
    me.renter.renterId.length > 0 && me.renter.spendCapShannons !== undefined && BigInt(me.renter.committedShannons) > 0n,
    `renter ${me.renter.renterId}, limit ${ckb(me.renter.spendCapShannons ?? '0')} CKB, committed ${ckb(
      me.renter.committedShannons,
    )} CKB`,
    { renter: me.renter },
  );

  let anonymousStatus = 0;
  try {
    await apiAnonymous('/api/leases', { method: 'POST', body: JSON.stringify({ deviceId, seconds: 30 }) });
  } catch (err) {
    anonymousStatus = (err as { status?: number }).status ?? 0;
  }
  const socketWithoutToken = await socketOpens(`${WS_BASE}/ws/renter?leaseId=${encodeURIComponent(expiredFinal.id)}`);
  record(
    'a lease needs a renter token, over HTTP and over the socket',
    anonymousStatus === 401 && socketWithoutToken === false,
    `POST /api/leases without a token → ${anonymousStatus}; renter socket without a token accepted: ${socketWithoutToken}`,
  );

  if (!ADMIN_TOKEN) {
    record('a second renter cannot touch this lease', false, 'no admin token: pass --admin-token or --admin-token-file');
  } else {
    const minted = await apiAnonymous<{ token: string; renterId: string; spendCapShannons: string | null }>(
      '/api/admin/tokens',
      {
        method: 'POST',
        headers: { 'x-admin-token': ADMIN_TOKEN },
        body: JSON.stringify({ renterId: 'lifecycle-other', displayName: 'Other renter', spendCapShannons: '1000000' }),
      },
    );
    const other = (route: string, init: RequestInit = {}): Promise<unknown> =>
      callApi(minted.token, route, init);

    let readStatus = 0;
    try {
      await other(`/api/leases/${expiredFinal.id}`);
    } catch (err) {
      readStatus = (err as { status?: number }).status ?? 0;
    }
    let releaseStatus = 0;
    try {
      await other(`/api/leases/${expiredFinal.id}/release`, { method: 'POST' });
    } catch (err) {
      releaseStatus = (err as { status?: number }).status ?? 0;
    }
    const socketAsOther = await socketOpens(
      `${WS_BASE}/ws/renter?leaseId=${encodeURIComponent(expiredFinal.id)}&token=${encodeURIComponent(minted.token)}`,
    );
    record(
      'a second renter cannot read, release or attach to this lease',
      readStatus === 403 && releaseStatus === 403 && socketAsOther === false,
      `GET → ${readStatus}, release → ${releaseStatus}, socket accepted: ${socketAsOther}`,
    );

    let capStatus = 0;
    let capMessage = '';
    try {
      await other('/api/leases', { method: 'POST', body: JSON.stringify({ deviceId, seconds: 30 }) });
    } catch (err) {
      capStatus = (err as { status?: number }).status ?? 0;
      capMessage = (err as Error).message;
    }
    record(
      'the spending limit refuses a block the renter cannot afford',
      capStatus === 402,
      `30 s at ${ckb(PRICE_PER_SECOND)} CKB/s against a ${ckb(minted.spendCapShannons ?? '0')} CKB limit → ${capStatus}`,
      { status: capStatus, message: capMessage },
    );

    // The ledger is scoped to whoever reads it: this renter's own figures, the
    // other renter's own figures, and the operator's view of everything.
    const mineLedger = await api<LedgerSummary>('/api/ledger');
    const otherLedger = (await other('/api/ledger')) as LedgerSummary;
    const adminLedger = await apiAnonymous<LedgerSummary>('/api/ledger', {
      headers: { 'x-admin-token': ADMIN_TOKEN },
    });
    const mineIds = new Set(mineLedger.recent.map((entry) => entry.leaseId));
    record(
      'a second renter’s ledger holds none of this run’s leases',
      otherLedger.scope === 'renter' &&
        otherLedger.recent.every((entry) => !mineIds.has(entry.leaseId)) &&
        otherLedger.leases < mineLedger.leases,
      `scope ${otherLedger.scope}: ${otherLedger.leases} lease(s) of their own against this run's ${mineLedger.leases}`,
      { otherLedger },
    );
    record(
      'the admin token reads the whole marketplace',
      adminLedger.scope === 'host' &&
        adminLedger.leases >= mineLedger.leases &&
        BigInt(adminLedger.hostEarnedShannons) >= BigInt(mineLedger.hostEarnedShannons),
      `scope ${adminLedger.scope}: ${adminLedger.leases} lease(s), ${ckb(adminLedger.hostEarnedShannons)} CKB settled`,
      { adminLedger },
    );
  }

  // 13. Ledger
  const ledger = await api<LedgerSummary>('/api/ledger');
  record(
    'ledger totals the settlement',
    BigInt(ledger.hostEarnedShannons) > 0n && ledger.leases >= 5,
    `host earned ${ckb(ledger.hostEarnedShannons)} CKB, renter spent ${ckb(
      ledger.renterSpentShannons,
    )} CKB, routing fees ${ckb(ledger.routingFeesShannons)} CKB over ${ledger.leases} leases and ${ledger.seconds} s`,
    { ledger },
  );

  // 13b. The ledger refuses a stranger, and a device key sees only its own machine
  let anonymousLedger = 0;
  try {
    await apiAnonymous('/api/ledger');
  } catch (err) {
    anonymousLedger = (err as { status?: number }).status ?? 0;
  }
  const deviceLedger = await callApi<LedgerSummary>(null, '/api/ledger', {
    headers: { 'x-device-key': deviceKey },
  });
  record(
    'the ledger refuses an anonymous caller and a device key sees only its own machine',
    anonymousLedger === 401 &&
      deviceLedger.scope === 'device' &&
      deviceLedger.devices.every((entry) => entry.deviceId === deviceId) &&
      deviceLedger.leases >= 1,
    `anonymous → ${anonymousLedger}; device key → scope ${deviceLedger.scope}, ${deviceLedger.devices.length} machine(s), ${deviceLedger.leases} lease(s), ${ckb(deviceLedger.hostEarnedShannons)} CKB`,
    { anonymousStatus: anonymousLedger, deviceLedger },
  );

  reconnected.kill();

  const failed = results.filter((r) => !r.ok);
  console.log('');
  console.log(`${results.length - failed.length}/${results.length} checks passed`);
  fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
  fs.writeFileSync(
    EVIDENCE,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        base: BASE,
        profile: network.profile,
        currency: network.currency,
        passed: results.length - failed.length,
        total: results.length,
        results,
      },
      null,
      2,
    ),
  );
  console.log(`evidence → ${EVIDENCE}`);
  for (const a of agents) a.kill();
  // Timers and sockets would otherwise keep the process alive after a failure.
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('');
  console.error(`✗ ${(err as Error).message}`);
  for (const a of agents) a.kill();
  process.exit(1);
});
