/**
 * Fault injection for the money state machine.
 *
 * Two layers, because they fail in different ways:
 *
 *   A. The lease state machine, driven through a scripted payment plane. This
 *      is where "an answer that never came" has to stop a lease from claiming
 *      it settled, refunded or failed — and where a reconciler has to finish
 *      the job later, including after a restart.
 *   B. The real `PaymentService`, pointed at a fake Fiber node that hangs,
 *      errors, or answers after the fact. This is where an RPC timeout has to
 *      become `unresolved` rather than a result, and where the truth is read
 *      back from `get_invoice` / `get_payment`.
 *
 * Run:  npx tsx server/scripts/fault-injection.ts [--out demo-evidence/fault-injection.json]
 * Exit code is 1 when any check fails.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The fake Fiber node must be in place before anything resolves node endpoints.
const HOST_PORT = 18991;
const RENTER_PORT = 18992;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dataDir = path.join(root, 'server', 'data', '.fault-injection');
process.env.APERTURE_NETWORK = 'testnet';
process.env.APERTURE_DATA_DIR = dataDir;
process.env.APERTURE_HOST_RPC_URL = `http://127.0.0.1:${HOST_PORT}`;
process.env.APERTURE_RENTER_RPC_URL = `http://127.0.0.1:${RENTER_PORT}`;
process.env.APERTURE_RELAY_RPC_URL = `http://127.0.0.1:${RENTER_PORT}`;
// The clock rules are driven explicitly here, so nothing may end a lease on its
// own while a scenario is running.
process.env.APERTURE_HEARTBEAT_TIMEOUT_MS = '3600000';
process.env.APERTURE_GRANT_ACK_TIMEOUT_MS = '3600000';
process.env.APERTURE_STREAM_UP_TIMEOUT_MS = '3600000';
process.env.APERTURE_PAY_WINDOW_MS = '3600000';
// Bound individual fake-node calls; absence must never authorize a new keysend.
process.env.APERTURE_PAYMENT_OP_TIMEOUT_MS = '200';

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const checks: Check[] = [];
function check(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ── Layer A: the state machine over a scripted payment plane ───────────────

type Mode =
  | 'ok'
  | 'unresolved'
  | 'definite-failure'
  | 'settled-instead'
  /** The reply was lost, and the node did create the payment. */
  | 'unknown-start'
  /** The reply was lost, and the node holds nothing. */
  | 'never-started'
  | 'refused'
  | 'inflight';

class FakePayments {
  readonly invoices = new Map<string, { preimage: string; status: 'Open' | 'Received' | 'Paid' | 'Cancelled' }>();
  readonly renterPayments = new Map<string, 'Created' | 'Inflight' | 'Success' | 'Failed'>();
  readonly hostPayments = new Map<string, 'Created' | 'Inflight' | 'Success' | 'Failed'>();
  /** Refund marker → the hash the node gave that payment. */
  readonly refundMarkers = new Map<string, string>();
  readonly counts = {
    createEscrow: 0,
    payEscrow: 0,
    settle: 0,
    cancel: 0,
    startRefund: 0,
    refundState: 0,
    findRefund: 0,
  };
  private readonly queues = new Map<string, Mode[]>();
  private nodeSeq = 0;
  payFails = false;
  /** When true the node cannot be read, so no marker may be trusted. */
  findRefundUnreadable = false;

  /** Queue the next answers for one payment hash (or for 'refund'). */
  script(key: string, ...modes: Mode[]): void {
    this.queues.set(key, [...modes]);
  }

  private next(key: string): Mode {
    const queue = this.queues.get(key);
    if (!queue || queue.length === 0) return 'ok';
    return queue.shift() as Mode;
  }

  async readiness() {
    return { ready: true, note: 'fake payment plane' };
  }

  async quoteRoute(amount: bigint) {
    return {
      hops: [
        { pubkey: 'renter', name: 'renter', amountShannons: (amount + 1000n).toString() },
        { pubkey: 'host', name: 'host', amountShannons: amount.toString() },
      ],
      feeShannons: '1000',
      totalShannons: (amount + 1000n).toString(),
    };
  }

  async createEscrow(opts: { amountShannons: bigint; blockSeconds: number; description: string }) {
    this.counts.createEscrow += 1;
    const preimage = `0x${crypto.randomBytes(32).toString('hex')}`;
    const paymentHash = `0x${crypto
      .createHash('sha256')
      .update(Buffer.from(preimage.slice(2), 'hex'))
      .digest('hex')}`;
    this.invoices.set(paymentHash, { preimage, status: 'Open' });
    return {
      paymentHash,
      preimage,
      invoiceAddress: `fibt1fake${paymentHash.slice(2, 20)}`,
      amountShannons: opts.amountShannons,
      blockSeconds: opts.blockSeconds,
      description: opts.description,
      createdAt: Date.now(),
    };
  }

  async payEscrow(invoice: { paymentHash: string }) {
    this.counts.payEscrow += 1;
    if (this.payFails) throw new Error('fake: the renter wallet could not pay');
    const record = this.invoices.get(invoice.paymentHash);
    if (record) record.status = 'Received';
    this.renterPayments.set(invoice.paymentHash, 'Success');
    return { ok: true, feeShannons: '1000' };
  }

  async settle(paymentHash: string) {
    this.counts.settle += 1;
    const mode = this.next(`settle:${paymentHash}`);
    if (mode === 'ok') {
      const record = this.invoices.get(paymentHash);
      if (record) record.status = 'Paid';
      this.renterPayments.set(paymentHash, 'Success');
      return { ok: true, feeShannons: '1000' };
    }
    if (mode === 'unresolved') return { ok: false, unresolved: true, note: 'fake: settle_invoice timed out' };
    this.renterPayments.set(paymentHash, 'Failed');
    const record = this.invoices.get(paymentHash);
    if (record) record.status = 'Cancelled';
    return { ok: false, note: 'fake: the renter payment failed, so nothing was charged' };
  }

  async cancel(paymentHash: string) {
    this.counts.cancel += 1;
    const mode = this.next(`cancel:${paymentHash}`);
    if (mode === 'ok') {
      const record = this.invoices.get(paymentHash);
      if (record) record.status = 'Cancelled';
      this.renterPayments.set(paymentHash, 'Failed');
      return { ok: true };
    }
    if (mode === 'unresolved') return { ok: false, unresolved: true, note: 'fake: cancel_invoice timed out' };
    if (mode === 'settled-instead') {
      const record = this.invoices.get(paymentHash);
      if (record) record.status = 'Paid';
      this.renterPayments.set(paymentHash, 'Success');
      return { ok: false, settled: true, note: 'fake: the invoice had already been paid' };
    }
    return { ok: false, note: 'fake: nothing was charged' };
  }

  async invoiceState(paymentHash: string) {
    return this.invoices.get(paymentHash)?.status ?? null;
  }

  async paymentState(paymentHash: string) {
    const status = this.renterPayments.get(paymentHash);
    return status ? { status, feeShannons: '1000', failedError: null } : null;
  }

  /**
   * The node picks the payment hash itself — a keysend cannot be pinned to one
   * — so an attempt is identified by the marker its payment carries.
   */
  async startRefund(opts: { amountShannons: bigint; marker: string }) {
    this.counts.startRefund += 1;
    const mode = this.next('refund');
    const nodeHash = `0x${(this.nodeSeq += 1).toString(16).padStart(64, '0')}`;
    if (mode === 'ok') {
      this.hostPayments.set(nodeHash, 'Success');
      this.refundMarkers.set(opts.marker, nodeHash);
      return { paymentHash: nodeHash, started: true, unknown: false };
    }
    if (mode === 'inflight') {
      this.hostPayments.set(nodeHash, 'Inflight');
      this.refundMarkers.set(opts.marker, nodeHash);
      return { paymentHash: nodeHash, started: true, unknown: true };
    }
    if (mode === 'unknown-start') {
      this.hostPayments.set(nodeHash, 'Success');
      this.refundMarkers.set(opts.marker, nodeHash);
      return { paymentHash: null, started: false, unknown: true, note: 'fake: the reply was lost' };
    }
    if (mode === 'never-started') {
      return { paymentHash: null, started: false, unknown: true, note: 'fake: the reply was lost' };
    }
    if (mode === 'refused') {
      return { paymentHash: null, started: false, unknown: false, note: 'fake: no outbound liquidity' };
    }
    this.hostPayments.set(nodeHash, 'Failed');
    this.refundMarkers.set(opts.marker, nodeHash);
    return { paymentHash: nodeHash, started: true, unknown: false, note: 'fake: the payment failed' };
  }

  async refundState(paymentHash: string) {
    this.counts.refundState += 1;
    const status = this.hostPayments.get(paymentHash);
    if (!status) return null;
    return {
      status,
      feeShannons: '0',
      failedError: status === 'Failed' ? 'fake: the refund payment failed' : null,
    };
  }

  async findRefund(marker: string) {
    this.counts.findRefund += 1;
    if (this.findRefundUnreadable) return undefined;
    const nodeHash = this.refundMarkers.get(marker);
    if (!nodeHash) return null;
    const status = this.hostPayments.get(nodeHash) ?? 'Created';
    return {
      paymentHash: nodeHash,
      state: {
        status,
        feeShannons: '0',
        failedError: status === 'Failed' ? 'fake: the refund payment failed' : null,
      },
    };
  }
}

class FakeHub {
  readonly grants: string[] = [];
  readonly revokes: string[] = [];
  readonly updates: unknown[] = [];
  readonly errors: string[] = [];
  grant(_deviceId: string, leaseId: string): void {
    this.grants.push(leaseId);
  }
  revoke(_deviceId: string, leaseId: string, reason: string): void {
    this.revokes.push(`${leaseId}:${reason}`);
  }
  leaseUpdated(lease: unknown): void {
    this.updates.push(lease);
  }
  renterError(_leaseId: string, message: string): void {
    this.errors.push(message);
  }
  agentConnected(): boolean {
    return true;
  }
}

interface World {
  config: Awaited<ReturnType<(typeof import('../src/config.js'))['loadConfig']>>;
  registry: InstanceType<Awaited<typeof import('../src/devices/registry.js')>['DeviceRegistry']>;
  manager: InstanceType<Awaited<typeof import('../src/leases/manager.js')>['LeaseManager']>;
  auth: InstanceType<Awaited<typeof import('../src/auth/tokens.js')>['RenterAuth']>;
  payments: FakePayments;
  hub: FakeHub;
  deviceId: string;
  actor: { renterId: string; displayName: string; spendCapShannons: string | null };
}

const PRICE = 1_000_000n; // 0.01 CKB per second
/** Wait past the former unsafe absence-based retry threshold. */
const REFUND_ABSENCE_WAIT_MS = 10_400;

/** The manager whose clock is running, so a finished world can be stopped. */
let activeManager: { stop(): void } | null = null;

async function openWorld(): Promise<World> {
  const db = await import('../src/db.js');
  activeManager?.stop();
  activeManager = null;
  db.closeDatabase();
  const { loadConfig } = await import('../src/config.js');
  const { DeviceRegistry } = await import('../src/devices/registry.js');
  const { LeaseManager } = await import('../src/leases/manager.js');
  const { RenterAuth } = await import('../src/auth/tokens.js');

  db.closeDatabase();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const config = loadConfig();
  db.openDatabase(config.dbPath);

  const registry = new DeviceRegistry(config);
  const registered = registry.register({
    deviceKey: 'fault-injection-device-key',
    manifest: {
      name: 'Fault injection camera',
      kind: 'camera',
      model: 'Simulated',
      place: { label: 'Test bench' },
      simulation: true,
      description: 'A simulated machine used only by the fault-injection script.',
      controls: [],
      telemetry: [],
      media: { width: 640, height: 480, fps: 15 },
      capture: { supported: true },
    } as never,
    pricing: { pricePerSecondShannons: PRICE.toString(), minBlockSeconds: 1, maxBlockSeconds: 600 },
  });
  registry.setConnected(registered.device.id, true);
  registry.touch(registered.device.id, Date.now());

  const auth = new RenterAuth(config);
  const payments = new FakePayments();
  const hub = new FakeHub();
  const manager = new LeaseManager(config, registry, payments as never, auth);
  manager.setHub(hub as never);
  manager.start();
  activeManager = manager;

  const issued = auth.issue({ renterId: 'renter-a', displayName: 'Renter A', spendCapShannons: '100000000000' });
  return {
    config,
    registry,
    manager,
    auth,
    payments,
    hub,
    deviceId: registered.device.id,
    actor: auth.verify(issued.token),
  };
}

async function closeWorld(): Promise<void> {
  const db = await import('../src/db.js');
  activeManager?.stop();
  activeManager = null;
  db.closeDatabase();
}

/** Create, pay and activate a lease, then wait until the meter has run. */
async function leaseUp(world: World, seconds: number, consumed: number) {
  const created = await world.manager.createLease({ deviceId: world.deviceId, seconds }, world.actor);
  const leaseId = created.lease.id;
  await world.manager.payLease(leaseId, world.actor);
  world.manager.onAgentGrantAck(leaseId, 'granted');
  world.manager.onAgentSignal(leaseId);
  const lease = await waitForConsumed(world, leaseId, consumed);
  return { leaseId, lease, paymentHash: created.lease.payments[0]!.paymentHash };
}

/**
 * Keep asking the reconciler until the lease reaches a state, or give up. The
 * reconciler backs off between attempts, so a fixed sleep would be a guess.
 */
async function convergeUntil(
  manager: World['manager'],
  leaseId: string,
  done: (lease: NonNullable<ReturnType<World['manager']['getLease']>>) => boolean,
  timeoutMs = 20_000,
) {
  const started = Date.now();
  for (;;) {
    await manager.reconcileNow();
    const lease = manager.getLease(leaseId);
    if (lease && done(lease)) return lease;
    if (Date.now() - started > timeoutMs) return lease;
    await sleep(400);
  }
}

async function waitForConsumed(world: World, leaseId: string, seconds: number, timeoutMs = 10_000) {
  const started = Date.now();
  for (;;) {
    const lease = world.manager.getLease(leaseId);
    if (lease && lease.consumedSeconds >= seconds) return lease;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`the meter never reached ${seconds}s (now ${lease?.consumedSeconds ?? 'unknown'})`);
    }
    await sleep(40);
  }
}

async function layerA(): Promise<void> {
  // ── A1: a settlement that never answered must not become a refund ────────
  {
    const world = await openWorld();
    const { leaseId, paymentHash } = await leaseUp(world, 4, 1.2);
    world.payments.script(`settle:${paymentHash}`, 'unresolved');
    const released = await world.manager.releaseLease(leaseId, world.actor);
    const open = world.manager.getLease(leaseId)!;
    check(
      'A1 a settlement that never answered is not a result',
      released.state === 'settling' && open.moneyPending && open.payments[0]!.status === 'unresolved',
      `state ${released.state}, payment ${open.payments[0]!.status}, moneyPending ${open.moneyPending}`,
    );
    check(
      'A1 no refund is owed for a block that never settled',
      open.owedShannons === '0' && open.payments.filter((p) => p.blockSeconds === 0).length === 0,
      `owed ${open.owedShannons}, refund rows ${open.payments.filter((p) => p.blockSeconds === 0).length}`,
    );
    await sleep(1_200); // the reconciler backs off before asking again
    await world.manager.reconcileNow();
    const settled = world.manager.getLease(leaseId)!;
    const refund = settled.payments.find((p) => p.blockSeconds === 0);
    check(
      'A1 the reconciler finishes the job',
      settled.state === 'settled' &&
        !settled.moneyPending &&
        settled.payments[0]!.status === 'settled' &&
        refund?.status === 'settled',
      `state ${settled.state}, settled ${settled.settledShannons}, refund ${refund?.amountShannons ?? 'none'} (${refund?.status ?? '-'})`,
    );
    await closeWorld();
  }

  // ── A2: a cancellation that never answered must not become "refunded" ───
  {
    const world = await openWorld();
    const { leaseId, paymentHash } = await leaseUp(world, 4, 0.4);
    world.payments.script(`cancel:${paymentHash}`, 'unresolved');
    const killed = await world.manager.killLease(leaseId);
    const open = world.manager.getLease(leaseId)!;
    check(
      'A2 a cancellation that never answered is not a refund',
      killed.state === 'refunding' && open.moneyPending && open.payments[0]!.status === 'unresolved',
      `state ${killed.state}, payment ${open.payments[0]!.status}`,
    );
    check(
      'A2 the machine is free even while the money is open',
      world.registry.get(world.deviceId)?.currentLeaseId === null,
      `currentLeaseId ${world.registry.get(world.deviceId)?.currentLeaseId ?? 'null'}`,
    );
    await sleep(1_200);
    await world.manager.reconcileNow();
    const refunded = world.manager.getLease(leaseId)!;
    check(
      'A2 the reconciler confirms the refund',
      refunded.state === 'refunded' && !refunded.moneyPending && refunded.payments[0]!.status === 'cancelled',
      `state ${refunded.state}, payment ${refunded.payments[0]!.status}`,
    );
    await closeWorld();
  }

  // ── A3: partial settlement ──────────────────────────────────────────────
  {
    const world = await openWorld();
    const first = await leaseUp(world, 2, 0.2);
    await world.manager.renewLease(first.leaseId, world.actor, 4);
    await waitForConsumed(world, first.leaseId, 3.2);
    const blocks = world.manager.getLease(first.leaseId)!.payments.filter((p) => p.blockSeconds > 0);
    world.payments.script(`settle:${blocks[1]!.paymentHash}`, 'unresolved');
    await world.manager.releaseLease(first.leaseId, world.actor);
    const open = world.manager.getLease(first.leaseId)!;
    const expectedRefund = PRICE * 3n; // block 1 was fully used; 3 of block 2's 4 seconds were not
    check(
      'A3 one block settled, one is open: the lease is not final',
      open.state === 'settling' && open.moneyPending && open.settledShannons === (PRICE * 2n).toString(),
      `state ${open.state}, settled ${open.settledShannons}`,
    );
    check(
      'A3 no refund is issued while a block is still unresolved',
      open.owedShannons === '0' && open.payments.filter((p) => p.blockSeconds === 0).length === 0,
      `owed ${open.owedShannons}, refund rows ${open.payments.filter((p) => p.blockSeconds === 0).length}`,
    );
    await sleep(1_200);
    await world.manager.reconcileNow();
    const done = world.manager.getLease(first.leaseId)!;
    const refunds = done.payments.filter((p) => p.blockSeconds === 0);
    const total = refunds.reduce((sum, p) => sum + BigInt(p.amountShannons), 0n);
    check(
      'A3 the late block settles and its unused seconds are refunded',
      done.state === 'settled' && total === expectedRefund && done.settledShannons === (PRICE * 6n).toString(),
      `state ${done.state}, refunds ${refunds.length} totalling ${total}, settled ${done.settledShannons}`,
    );
    await closeWorld();
  }

  // ── A4: a refund that is not confirmed is never shown as sent ───────────
  {
    const world = await openWorld();
    const { leaseId } = await leaseUp(world, 4, 1.2);
    world.payments.script('refund', 'never-started', 'refused', 'ok');
    await world.manager.releaseLease(leaseId, world.actor);
    const pending = world.manager.getLease(leaseId)!;
    const refund = pending.payments.find((p) => p.blockSeconds === 0);
    check(
      'A4 an unconfirmed refund is not a refund',
      refund?.status === 'unresolved' && pending.moneyPending && pending.owedShannons !== '0',
      `refund ${refund?.status ?? 'none'}, owed ${pending.owedShannons}, state ${pending.state}`,
    );
    await sleep(1_200);
    await world.manager.reconcileNow();
    const early = world.manager.getLease(leaseId)!;
    const earlyRows = early.payments.filter((p) => p.blockSeconds === 0);
    check(
      'A4 a refund the node has not started yet is not replaced while the call could still land',
      earlyRows.length === 1 && earlyRows[0]!.status === 'unresolved' && world.payments.counts.startRefund === 1,
      `refund rows ${earlyRows.length}, startRefund calls ${world.payments.counts.startRefund}`,
    );
    await sleep(REFUND_ABSENCE_WAIT_MS);
    await world.manager.reconcileNow();
    const gone = world.manager.getLease(leaseId)!;
    const goneRows = gone.payments.filter((p) => p.blockSeconds === 0);
    check(
      'A4 an absent timed-out refund cannot authorize a duplicate even after the former grace period',
      goneRows.length === 1 &&
        goneRows[0]!.status === 'unresolved' &&
        gone.state === 'settling' &&
        gone.moneyPending &&
        world.payments.counts.startRefund === 1,
      `refund rows ${goneRows.map((r) => r.status).join(',')}, state ${gone.state}`,
    );
    const failedHash = `0x${'ab'.repeat(32)}`;
    world.payments.refundMarkers.set(refund!.paymentHash, failedHash);
    world.payments.hostPayments.set(failedHash, 'Failed');
    await world.manager.reconcileNow();
    const refused = world.manager.getLease(leaseId)!.payments.filter((p) => p.blockSeconds === 0);
    check(
      'A4 only a definitive failed payment permits a fresh attempt',
      refused.length === 2 &&
        refused.every((r) => r.status === 'failed') &&
        refused.at(-1)?.note?.includes('liquidity') === true,
      `refund rows ${refused.map((r) => r.status).join(',')}`,
    );
    await sleep(2_500);
    await world.manager.reconcileNow();
    const done = world.manager.getLease(leaseId)!;
    const rows = done.payments.filter((p) => p.blockSeconds === 0);
    check(
      'A4 the retry uses a fresh attempt and finally confirms',
      rows.length === 3 && rows.at(-1)?.status === 'settled' && done.state === 'settled' && !done.moneyPending,
      `refund rows ${rows.map((r) => r.status).join(',')}, state ${done.state}`,
    );
    check(
      'A4 every attempt carries its own marker',
      new Set(rows.map((r) => r.paymentHash)).size === rows.length,
      `markers ${rows.map((r) => r.paymentHash.slice(0, 10)).join(' ')}`,
    );
    await closeWorld();
  }

  // ── A4b: a lost refund reply is found again by its marker ───────────────
  {
    const world = await openWorld();
    const { leaseId } = await leaseUp(world, 4, 1.2);
    world.payments.script('refund', 'unknown-start');
    await world.manager.releaseLease(leaseId, world.actor);
    const pending = world.manager.getLease(leaseId)!;
    const pendingRow = pending.payments.filter((p) => p.blockSeconds === 0).at(-1);
    check(
      'A4b a refund whose reply was lost stays open',
      pendingRow?.status === 'unresolved' && pending.moneyPending,
      `refund ${pendingRow?.status ?? 'none'}, state ${pending.state}`,
    );
    await sleep(1_200);
    await world.manager.reconcileNow();
    const found = world.manager.getLease(leaseId)!;
    const rows = found.payments.filter((p) => p.blockSeconds === 0);
    check(
      'A4b the marker finds the payment the node did create',
      rows.length === 1 && rows[0]!.status === 'settled' && found.state === 'settled' && !found.moneyPending,
      `refund rows ${rows.map((r) => r.status).join(',')}, state ${found.state}`,
    );
    check(
      'A4b a lost reply never turns into a second refund',
      world.payments.counts.startRefund === 1 && world.payments.refundMarkers.size === 1,
      `startRefund calls ${world.payments.counts.startRefund}, node payments ${world.payments.refundMarkers.size}`,
    );
    await closeWorld();
  }

  // ── A5: a cancel that lost the race owes the money back ─────────────────
  {
    const world = await openWorld();
    const { leaseId, paymentHash } = await leaseUp(world, 4, 0.4);
    world.payments.script(`cancel:${paymentHash}`, 'settled-instead');
    world.payments.script('refund', 'unknown-start', 'ok');
    await world.manager.killLease(leaseId);
    const open = world.manager.getLease(leaseId)!;
    check(
      'A5 money that reached the host anyway is owed back',
      open.payments[0]!.status === 'settled' &&
        open.owedShannons === (PRICE * 4n).toString() &&
        open.state === 'refunding',
      `payment ${open.payments[0]!.status}, owed ${open.owedShannons}, state ${open.state}`,
    );
    await sleep(1_200);
    await world.manager.reconcileNow();
    await sleep(2_500);
    await world.manager.reconcileNow();
    const done = world.manager.getLease(leaseId)!;
    const rows = done.payments.filter((p) => p.blockSeconds === 0);
    const refund = rows.at(-1);
    const refunded = rows.filter((p) => p.status === 'settled').reduce((sum, p) => sum + BigInt(p.amountShannons), 0n);
    check(
      'A5 the refund is sent and only then is the lease refunded',
      done.state === 'refunded' && refund?.status === 'settled' && refunded === PRICE * 4n,
      `state ${done.state}, refunded ${refunded} over ${rows.length} attempt(s)`,
    );
    check(
      'A5 a lost refund reply is not paid twice',
      world.payments.counts.startRefund === 1 && rows.length === 1,
      `startRefund calls ${world.payments.counts.startRefund}, refund rows ${rows.length}`,
    );
    await closeWorld();
  }

  // ── A6: duplicate requests ──────────────────────────────────────────────
  {
    const world = await openWorld();
    const key = 'same-press';
    const first = await world.manager.createLease({ deviceId: world.deviceId, seconds: 2 }, world.actor, {
      idempotencyKey: key,
    });
    const second = await world.manager.createLease({ deviceId: world.deviceId, seconds: 2 }, world.actor, {
      idempotencyKey: key,
    });
    check(
      'A6 a retried create with the same key is the same lease',
      first.lease.id === second.lease.id && world.payments.counts.createEscrow === 1,
      `${first.lease.id} vs ${second.lease.id}, invoices ${world.payments.counts.createEscrow}`,
    );

    const leaseId = first.lease.id;
    const [a, b] = await Promise.all([
      world.manager.payLease(leaseId, world.actor),
      world.manager.payLease(leaseId, world.actor),
    ]);
    check(
      'A6 two identical pay requests pay once',
      world.payments.counts.payEscrow === 1 && a.id === b.id && world.manager.getLease(leaseId)!.payments.length === 1,
      `payEscrow calls ${world.payments.counts.payEscrow}, payment rows ${world.manager.getLease(leaseId)!.payments.length}`,
    );
    await closeWorld();
  }

  {
    const world = await openWorld();
    const { leaseId } = await leaseUp(world, 4, 1.2);
    const key = 'release-once';
    const first = await world.manager.releaseLease(leaseId, world.actor, { idempotencyKey: key });
    const second = await world.manager.releaseLease(leaseId, world.actor, { idempotencyKey: key });
    const refunds = world.manager.getLease(leaseId)!.payments.filter((p) => p.blockSeconds === 0);
    check(
      'A6 a retried release neither errors nor refunds twice',
      first.id === second.id && refunds.length === 1 && world.payments.counts.startRefund === 1,
      `refund rows ${refunds.length}, startRefund calls ${world.payments.counts.startRefund}`,
    );
    await closeWorld();
  }

  // ── A7: the shared wallet's cap and lease ownership ─────────────────────
  {
    const world = await openWorld();
    const poor = world.auth.issue({ renterId: 'renter-poor', spendCapShannons: (PRICE * 1n).toString() });
    const poorActor = world.auth.verify(poor.token);
    let status = 0;
    let message = '';
    try {
      await world.manager.createLease({ deviceId: world.deviceId, seconds: 30 }, poorActor);
    } catch (err) {
      status = (err as { status?: number }).status ?? 0;
      message = (err as Error).message;
    }
    check(
      'A7 the spend cap refuses a block the renter cannot afford',
      status === 402 && world.payments.counts.createEscrow === 0,
      `status ${status} (${message}), invoices issued ${world.payments.counts.createEscrow}`,
    );

    const mine = await leaseUp(world, 2, 0.2);
    const other = world.auth.issue({ renterId: 'renter-b', spendCapShannons: '100000000000' });
    const otherActor = world.auth.verify(other.token);
    let ownerStatus = 0;
    try {
      await world.manager.releaseLease(mine.leaseId, otherActor);
    } catch (err) {
      ownerStatus = (err as { status?: number }).status ?? 0;
    }
    check('A7 another renter cannot act on a lease', ownerStatus === 403, `status ${ownerStatus}`);
    const session = world.auth.session(world.actor);
    check(
      'A7 the cap is visible to the renter',
      session.spendCapShannons === '100000000000' && BigInt(session.committedShannons) > 0n,
      `cap ${session.spendCapShannons}, committed ${session.committedShannons}`,
    );
    await closeWorld();
  }

  // ── A8: restart ─────────────────────────────────────────────────────────
  {
    const world = await openWorld();
    const stuck = await leaseUp(world, 4, 0.4);
    world.payments.script(`cancel:${stuck.paymentHash}`, 'unresolved');
    await world.manager.killLease(stuck.leaseId);

    // A second, live lease on a second machine, so the restart has both a
    // lease that was already ending and one that was still delivering.
    const db = await import('../src/db.js');
    const second = world.registry.register({
      deviceKey: 'fault-injection-device-key-2',
      manifest: world.registry.get(world.deviceId)!.manifest,
      pricing: { pricePerSecondShannons: PRICE.toString(), minBlockSeconds: 1, maxBlockSeconds: 600 },
    });
    world.registry.setConnected(second.device.id, true);
    world.registry.touch(second.device.id, Date.now());
    const liveCreated = await world.manager.createLease({ deviceId: second.device.id, seconds: 4 }, world.actor);
    await world.manager.payLease(liveCreated.lease.id, world.actor);
    world.manager.onAgentGrantAck(liveCreated.lease.id, 'granted');
    world.manager.onAgentSignal(liveCreated.lease.id);
    const preimageBefore = db.one<{ preimage: string | null }>(
      'SELECT preimage FROM payments WHERE lease_id = ?',
      liveCreated.lease.id,
    );
    world.manager.stop();

    // The process dies here. A new one opens the same database.
    const { loadConfig } = await import('../src/config.js');
    const { DeviceRegistry } = await import('../src/devices/registry.js');
    const { LeaseManager } = await import('../src/leases/manager.js');
    const { RenterAuth } = await import('../src/auth/tokens.js');
    const config = loadConfig();
    const registry = new DeviceRegistry(config);
    const auth = new RenterAuth(config);
    const payments = new FakePayments();
    // The same payment plane, as far as the nodes are concerned — including the
    // answer the old process never got.
    payments.script(`cancel:${stuck.paymentHash}`, 'unresolved');
    for (const [hash, record] of world.payments.invoices) payments.invoices.set(hash, record);
    for (const [hash, status] of world.payments.renterPayments) payments.renterPayments.set(hash, status);
    for (const [hash, status] of world.payments.hostPayments) payments.hostPayments.set(hash, status);
    for (const [marker, nodeHash] of world.payments.refundMarkers) payments.refundMarkers.set(marker, nodeHash);
    const manager = new LeaseManager(config, registry, payments as never, auth);
    const hub = new FakeHub();
    manager.setHub(hub as never);
    await manager.recoverOnBoot();
    manager.start();

    const stillOpen = manager.getLease(stuck.leaseId)!;
    const unwound = manager.getLease(liveCreated.lease.id)!;
    check(
      'A8 a lease that was already ending is not restarted',
      stillOpen.state === 'refunding' && stillOpen.payments[0]!.status === 'unresolved',
      `state ${stillOpen.state}, payment ${stillOpen.payments[0]!.status}`,
    );
    check(
      'A8 a lease that was live is unwound, not resumed',
      unwound.state === 'refunded' && unwound.payments[0]!.status === 'cancelled',
      `state ${unwound.state}, payment ${unwound.payments[0]!.status}`,
    );
    const preimageAfter = db.one<{ preimage: string | null }>(
      'SELECT preimage FROM payments WHERE lease_id = ?',
      liveCreated.lease.id,
    );
    check(
      'A8 the escrow secret survived the restart',
      Boolean(preimageBefore?.preimage) && preimageBefore?.preimage === preimageAfter?.preimage,
      `preimage ${preimageAfter?.preimage ? 'present' : 'missing'}`,
    );
    const converged = (await convergeUntil(manager, stuck.leaseId, (lease) => lease.state === 'refunded'))!;
    check(
      'A8 the reconciler finishes the lease the old process left open',
      converged.state === 'refunded' && !converged.moneyPending,
      `state ${converged.state}, moneyPending ${converged.moneyPending}`,
    );
    manager.stop();
    await closeWorld();
  }
  {
    const world = await openWorld();
    const { leaseId } = await leaseUp(world, 60, 0);
    world.payments.payFails = true;
    await world.manager
      .renewLease(leaseId, world.actor, 4, { idempotencyKey: 'failed-first', expectedPurchasedSeconds: 60 })
      .catch(() => null);
    const failed = world.manager.getLease(leaseId)!.payments.at(-1)!;
    let rejected = false;
    try {
      await world.manager.renewLease(leaseId, world.actor, 4, {
        idempotencyKey: 'failed-first',
        expectedPurchasedSeconds: 60,
      });
    } catch {
      rejected = true;
    }
    check(
      'A16 a failed renewal replay reports failure rather than success',
      rejected &&
        ['failed', 'cancelled'].includes(failed.status) &&
        world.manager.getLease(leaseId)!.purchasedSeconds === 60,
      'original time remains unchanged',
    );
    world.payments.payFails = false;
    const key = 'retry:' + failed.paymentHash;
    const retry = await world.manager.renewLease(leaseId, world.actor, 4, {
      idempotencyKey: key,
      expectedPurchasedSeconds: 60,
    });
    const replay = await world.manager.renewLease(leaseId, world.actor, 4, {
      idempotencyKey: key,
      expectedPurchasedSeconds: 60,
    });
    check(
      'A16 an explicit retry after terminal failure buys exactly one block',
      retry.lease.purchasedSeconds === 64 &&
        replay.invoiceAddress === retry.invoiceAddress &&
        world.payments.counts.createEscrow === 3,
      'new attempt succeeds; its replay never pays twice',
    );
    await closeWorld();
  }
  // Concurrent calls must reserve money and identity before the first network suspension.
  {
    const world = await openWorld();
    const { leaseId } = await leaseUp(world, 60, 0);
    const before = world.payments.counts.createEscrow;
    const quote = world.payments.quoteRoute.bind(world.payments);
    let unblock!: () => void;
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    world.payments.quoteRoute = async (amount) => {
      await gate;
      return quote(amount);
    };
    const results = Promise.allSettled([
      world.manager.renewLease(leaseId, world.actor, 4, { idempotencyKey: 'concurrent-first' }),
      world.manager.renewLease(leaseId, world.actor, 4, { idempotencyKey: 'concurrent-second' }),
    ]);
    unblock();
    const answers = await results;
    check(
      'A9 competing renewals create one invoice',
      answers.filter((r) => r.status === 'fulfilled').length === 1 && world.payments.counts.createEscrow === before + 1,
      answers.map((r) => r.status).join(', '),
    );
    const first = (
      answers.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<
        Awaited<ReturnType<typeof world.manager.renewLease>>
      >
    ).value;
    const later = await world.manager.renewLease(leaseId, world.actor, 6, { idempotencyKey: 'later-block' });
    const replay = await world.manager.renewLease(leaseId, world.actor, 4, { idempotencyKey: 'concurrent-first' });
    check(
      'A9 an old renewal key returns its own invoice and amounts',
      replay.invoiceAddress === first.invoiceAddress &&
        replay.invoiceAddress !== later.invoiceAddress &&
        replay.amountShannons === first.amountShannons &&
        replay.route.totalShannons === first.route.totalShannons,
      `original block ${replay.blockSeconds}, latest block ${later.blockSeconds}`,
    );
    let changedDuration = false;
    try {
      await world.manager.renewLease(leaseId, world.actor, 5, { idempotencyKey: 'concurrent-first' });
    } catch {
      changedDuration = true;
    }
    check('A9 an idempotency key cannot authorize a different amount', changedDuration, 'changed duration refused');
    const invoicesBeforeStale = world.payments.counts.createEscrow;
    let stale = false;
    try {
      await world.manager.renewLease(leaseId, world.actor, 4, {
        idempotencyKey: 'stale-block',
        expectedPurchasedSeconds: 60,
      });
    } catch {
      stale = true;
    }
    check(
      'A9 a stale time block cannot trigger a second renewal',
      stale && world.payments.counts.createEscrow === invoicesBeforeStale,
      'no invoice for an already extended block',
    );
    await closeWorld();
  }
  {
    const world = await openWorld();
    const { leaseId } = await leaseUp(world, 60, 0);
    const before = world.payments.counts.createEscrow;
    const results = await Promise.all([
      world.manager.renewLease(leaseId, world.actor, 4, { idempotencyKey: 'same-request' }),
      world.manager.renewLease(leaseId, world.actor, 4, { idempotencyKey: 'same-request' }),
    ]);
    check(
      'A10 simultaneous identical renewals share one payment',
      results[0].invoiceAddress === results[1].invoiceAddress && world.payments.counts.createEscrow === before + 1,
      'one invoice, two callers',
    );
    await closeWorld();
  }
  {
    const world = await openWorld();
    const original = world.registry.get(world.deviceId)!;
    const second = world.registry.register({
      deviceKey: 'second-budget-device-key',
      manifest: original.manifest,
      pricing: original.pricing,
    }).device;
    world.registry.setConnected(second.id, true);
    world.registry.touch(second.id, Date.now());
    world.actor.spendCapShannons = '30001000';
    const native = world.payments.createEscrow.bind(world.payments);
    let unblock!: () => void;
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    world.payments.createEscrow = async (options) => {
      await gate;
      return native(options);
    };
    const work = Promise.allSettled([
      world.manager.createLease({ deviceId: world.deviceId, seconds: 20 }, world.actor),
      world.manager.createLease({ deviceId: second.id, seconds: 20 }, world.actor),
    ]);
    await sleep(20);
    unblock();
    const results = await work;
    check(
      'A11 concurrent reservations include pending principal and fee',
      results.filter((r) => r.status === 'fulfilled').length === 1 &&
        world.auth.committed(world.actor.renterId) === 20001000n,
      `committed ${world.auth.committed(world.actor.renterId)} within ${world.actor.spendCapShannons}`,
    );
    const reservation = (
      results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<
        Awaited<ReturnType<typeof world.manager.createLease>>
      >
    ).value;
    await world.manager.payLease(reservation.lease.id, world.actor);
    check(
      'A11 paying a reserved invoice does not count its amount twice',
      world.manager.getLease(reservation.lease.id)?.state === 'escrowed',
      'reserved block paid within the original cap',
    );
    await closeWorld();
  }
  {
    const world = await openWorld();
    const native = world.payments.createEscrow.bind(world.payments);
    let unblock!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    world.payments.createEscrow = async (options) => {
      entered();
      await gate;
      return native(options);
    };
    const outcome = world.manager.createLease({ deviceId: world.deviceId, seconds: 20 }, world.actor).then(
      () => false,
      () => true,
    );
    await reached;
    const leaseId = world.registry.get(world.deviceId)!.currentLeaseId!;
    const ended = await world.manager.abortLease(leaseId, world.actor);
    const terminal = ended.state;
    unblock();
    await outcome;
    const lease = world.manager.getLease(leaseId)!;
    check(
      'A12 a late invoice cannot revive an aborted reservation',
      lease.state === terminal &&
        world.payments.counts.payEscrow === 0 &&
        lease.payments.every((p) => p.status === 'cancelled'),
      `state ${lease.state}, payments ${lease.payments.map((p) => p.status)}`,
    );
    check(
      'A12 a late invoice releases its spend reservation',
      world.auth.committed(world.actor.renterId) === 0n,
      'no retained spend or live invoice',
    );
    await closeWorld();
  }
  {
    const world = await openWorld();
    const { leaseId } = await leaseUp(world, 60, 0);
    const native = world.payments.createEscrow.bind(world.payments);
    let unblock!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    world.payments.createEscrow = async (options) => {
      entered();
      await gate;
      return native(options);
    };
    const before = world.payments.counts.payEscrow;
    const outcome = world.manager.renewLease(leaseId, world.actor, 4, { idempotencyKey: 'ended-renewal' }).then(
      () => false,
      () => true,
    );
    await reached;
    await world.manager.releaseLease(leaseId, world.actor);
    unblock();
    await outcome;
    const lease = world.manager.getLease(leaseId)!;
    check(
      'A13 a late renewal never pays or extends an ended session',
      world.payments.counts.payEscrow === before && lease.purchasedSeconds === 60 && lease.endedAt !== null,
      `purchased ${lease.purchasedSeconds}, ended ${lease.endedAt !== null}`,
    );
    await closeWorld();
  }
  {
    const world = await openWorld();
    const created = await world.manager.createLease({ deviceId: world.deviceId, seconds: 20 }, world.actor, {
      idempotencyKey: 'original-reservation',
    });
    const replay = await world.manager.createLease({ deviceId: world.deviceId, seconds: 20 }, world.actor, {
      idempotencyKey: 'original-reservation',
    });
    let changed = false;
    try {
      await world.manager.createLease({ deviceId: world.deviceId, seconds: 30 }, world.actor, {
        idempotencyKey: 'original-reservation',
      });
    } catch {
      changed = true;
    }
    check(
      'A14 reservation retries preserve their original request',
      replay.lease.id === created.lease.id && changed && world.payments.counts.createEscrow === 1,
      'one reservation; altered duration refused',
    );
    await closeWorld();
  }
  {
    const world = await openWorld();
    const native = world.payments.createEscrow.bind(world.payments);
    let unblock!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    world.payments.createEscrow = async (options) => {
      entered();
      await gate;
      const invoice = await native(options);
      world.payments.script(`cancel:${invoice.paymentHash}`, 'unresolved');
      return invoice;
    };
    const outcome = world.manager.createLease({ deviceId: world.deviceId, seconds: 20 }, world.actor).catch(() => null);
    await reached;
    const id = world.registry.get(world.deviceId)!.currentLeaseId!;
    await world.manager.abortLease(id, world.actor);
    unblock();
    await outcome;
    check(
      'A15 a late invoice with an unknown cancellation reopens only financial settlement',
      world.manager.getLease(id)?.state === 'refunding' && world.registry.get(world.deviceId)?.currentLeaseId === null,
      'machine remains released, cancellation remains recoverable',
    );
    world.manager.stop();
    const { LeaseManager } = await import('../src/leases/manager.js');
    const manager = new LeaseManager(world.config, world.registry, world.payments as never, world.auth);
    manager.setHub(world.hub as never);
    await manager.recoverOnBoot();
    await convergeUntil(manager, id, (lease) => lease.state === 'failed', 5_000);
    const recovered = manager.getLease(id)!;
    check(
      'A15 restart finishes cancelling the late invoice without payment',
      recovered.state === 'failed' &&
        !recovered.moneyPending &&
        recovered.payments.every((p) => p.status === 'cancelled') &&
        world.payments.counts.payEscrow === 0,
      'original abort policy preserved',
    );
    manager.stop();
    await closeWorld();
  }
}

// ── Layer B: the real payment service against a fake Fiber node ───────────

interface FakePaymentRecord {
  status: string;
  failedError?: string;
  customRecords?: Record<string, string>;
}

interface NodeControl {
  hang: Set<string>;
  rpcErrors: Map<string, { code: number; message: string }>;
  invoices: Map<string, string>;
  renterPayments: Map<string, FakePaymentRecord>;
  hostPayments: Map<string, FakePaymentRecord>;
  keysends: string[];
  /** Methods that create their record and then drop the reply. */
  loseReply: Set<string>;
}

function fakeNode(role: 'host' | 'renter', control: NodeControl): http.Server {
  const pubkey = role === 'host' ? '0xhost' : '0xrenter';
  return http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as { id: number; method: string; params: unknown[] };
      const method = body.method;
      if (control.hang.has(method)) return; // never answers: the timeout is the test
      const scripted = control.rpcErrors.get(method);
      if (scripted) {
        const text = JSON.stringify({ jsonrpc: '2.0', id: body.id, error: scripted });
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
        res.end(text);
        return;
      }
      const params = (body.params?.[0] ?? {}) as Record<string, string>;
      const send = (payload: unknown): void => {
        const text = JSON.stringify(payload);
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
        res.end(text);
      };
      const reply = (result: unknown): void => send({ jsonrpc: '2.0', id: body.id, result });
      const fail = (message: string): void => send({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message } });

      switch (method) {
        case 'node_info':
          reply({
            version: '0.10.1',
            commit_hash: '0x00',
            pubkey,
            features: [],
            node_name: role,
            addresses: [],
            chain_hash: '0x00',
            open_channel_auto_accept_min_ckb_funding_amount: '0x0',
            auto_accept_channel_ckb_funding_amount: '0x0',
            default_funding_lock_script: {
              code_hash: `0x${'00'.repeat(32)}`,
              hash_type: 'type',
              args: `0x${'00'.repeat(20)}`,
            },
            tlc_expiry_delta: '0x0',
            tlc_min_value: '0x0',
            tlc_fee_proportional_millionths: '0x0',
            channel_count: '0x0',
            pending_channel_count: '0x0',
            peers_count: '0x0',
            synced_to_graph: true,
          });
          return;
        case 'new_invoice': {
          const hash = params['payment_hash'] as string;
          control.invoices.set(hash, 'Open');
          reply({
            invoice_address: `fibt1fake${hash.slice(2, 12)}`,
            invoice: {
              currency: 'Fibt',
              amount: params['amount'] ?? null,
              data: { timestamp: '0x0', payment_hash: hash, attrs: [] },
            },
            status: 'Open',
          });
          return;
        }
        case 'get_invoice': {
          const hash = params['payment_hash'] as string;
          const status = control.invoices.get(hash);
          if (!status) return fail('Invoice not found');
          reply({
            invoice_address: `fibt1fake${hash.slice(2, 12)}`,
            invoice: { currency: 'Fibt', amount: null, data: { timestamp: '0x0', payment_hash: hash, attrs: [] } },
            status,
          });
          return;
        }
        case 'settle_invoice': {
          const hash = params['payment_hash'] as string;
          control.invoices.set(hash, 'Paid');
          control.renterPayments.set(hash, { status: 'Success' });
          reply(null);
          return;
        }
        case 'cancel_invoice': {
          const hash = params['payment_hash'] as string;
          control.invoices.set(hash, 'Cancelled');
          control.renterPayments.set(hash, { status: 'Failed', failedError: 'cancelled' });
          reply({
            invoice_address: `fibt1fake${hash.slice(2, 12)}`,
            invoice: { currency: 'Fibt', amount: null, data: { timestamp: '0x0', payment_hash: hash, attrs: [] } },
            status: 'Cancelled',
          });
          return;
        }
        case 'send_payment': {
          // FNN refuses a keysend that carries a payment hash and ignores a
          // payment_preimage: the node always picks its own hash. A fake that
          // accepted a pinned hash would hide exactly the bug this guards.
          if (params['keysend'] && params['payment_hash']) {
            return fail(
              'InvalidParameter: Failed to validate payment request: "keysend payment should not have payment_hash"',
            );
          }
          const customRecords = (params['custom_records'] as Record<string, string> | undefined) ?? undefined;
          // FNN validates the keys the way the real node does: a u16 in hex,
          // with no redundant leading zeros. A fake that skipped this would
          // have hidden the out-of-range key that broke every real refund.
          for (const key of Object.keys(customRecords ?? {})) {
            const digits = key.replace(/^0x/i, '').toLowerCase();
            const value = Number.parseInt(digits, 16);
            if (!Number.isInteger(value) || value < 0 || value > 65_535 || digits !== value.toString(16)) {
              return fail(
                'InvalidParameter: Failed to validate payment request: "custom_records key should in range 0 ~ 65535"',
              );
            }
          }
          const nodeHash = `0x${crypto.randomBytes(32).toString('hex')}`;
          if (role === 'host') {
            control.keysends.push(nodeHash);
            control.hostPayments.set(nodeHash, { status: 'Success', ...(customRecords ? { customRecords } : {}) });
          }
          if (control.loseReply.has(method)) {
            // The payment exists; the answer never comes back.
            req.socket.destroy();
            return;
          }
          reply({
            payment_hash: nodeHash,
            payment_preimage: null,
            status: 'Success',
            created_at: '0x0',
            last_updated_at: '0x0',
            fee: '0x0',
            custom_records: customRecords ?? null,
          });
          return;
        }
        case 'get_payment': {
          const hash = params['payment_hash'] as string;
          const record = role === 'host' ? control.hostPayments.get(hash) : control.renterPayments.get(hash);
          if (!record) return fail(`InvalidParameter: Payment session not found: Hash256(${hash})`);
          reply({
            payment_hash: hash,
            status: record.status,
            created_at: '0x0',
            last_updated_at: '0x0',
            fee: '0x0',
            failed_error: record.failedError ?? null,
            custom_records: record.customRecords ?? null,
          });
          return;
        }
        case 'list_payments': {
          const payments =
            role === 'host'
              ? [...control.hostPayments.entries()].map(([hash, record]) => ({
                  payment_hash: hash,
                  status: record.status,
                  created_at: '0x0',
                  last_updated_at: '0x0',
                  fee: '0x0',
                  failed_error: record.failedError ?? null,
                  custom_records: record.customRecords ?? null,
                }))
              : [];
          const start = Number(BigInt(String(params['after'] ?? '0x0')));
          const limit = Number(BigInt(String(params['limit'] ?? '0x64')));
          const page = payments.slice(start, start + limit);
          reply({ payments: page, last_cursor: page.length ? '0x' + (start + page.length).toString(16) : null });
          return;
        }
        default:
          fail(`no such method ${method}`);
      }
    });
  });
}

async function layerB(): Promise<void> {
  const control: NodeControl = {
    hang: new Set(),
    rpcErrors: new Map(),
    invoices: new Map(),
    renterPayments: new Map(),
    hostPayments: new Map(),
    keysends: [],
    loseReply: new Set(),
  };
  const host = fakeNode('host', control);
  const renter = fakeNode('renter', control);
  await new Promise<void>((resolve) => host.listen(HOST_PORT, '127.0.0.1', () => resolve()));
  await new Promise<void>((resolve) => renter.listen(RENTER_PORT, '127.0.0.1', () => resolve()));

  const { PaymentService } = await import('../src/payments/service.js');
  const { SelfHostedRenterWallet } = await import('../src/payments/wallet.js');
  const payments = new PaymentService(new SelfHostedRenterWallet('renter-a', 'Renter A'), { opTimeoutMs: 700 });
  const hash = `0x${crypto.randomBytes(32).toString('hex')}`;
  const preimage = `0x${crypto.randomBytes(32).toString('hex')}`;

  // B1: settle_invoice never answers.
  control.invoices.set(hash, 'Received');
  control.renterPayments.set(hash, { status: 'Inflight' });
  control.hang.add('settle_invoice');
  const startedAt = Date.now();
  const timedOut = await payments.settle(hash, preimage);
  const elapsed = Date.now() - startedAt;
  control.hang.delete('settle_invoice');
  check(
    'B1 a settle that times out is unresolved, not a failure',
    timedOut.ok === false && timedOut.unresolved === true && elapsed < 5_000,
    `unresolved ${timedOut.unresolved}, note "${timedOut.note}", ${elapsed}ms`,
  );

  // B2: the call failed, but the nodes say the money moved.
  control.invoices.set(hash, 'Paid');
  control.renterPayments.set(hash, { status: 'Success' });
  control.rpcErrors.set('settle_invoice', { code: -32000, message: 'connection reset' });
  const actuallySettled = await payments.settle(hash, preimage);
  control.rpcErrors.delete('settle_invoice');
  check(
    'B2 a lost settle reply is read back from the nodes',
    actuallySettled.ok === true,
    `ok ${actuallySettled.ok}, note "${actuallySettled.note ?? ''}"`,
  );

  // B3: a cancel that lost the race.
  control.rpcErrors.set('cancel_invoice', { code: -32000, message: 'too late' });
  const lostRace = await payments.cancel(hash);
  control.rpcErrors.delete('cancel_invoice');
  check(
    "B3 a cancel that lost the race reports the money as the host's",
    lostRace.ok === false && lostRace.settled === true,
    `ok ${lostRace.ok}, settled ${lostRace.settled}, note "${lostRace.note ?? ''}"`,
  );

  // B4: cancel_invoice never answers and nothing is settled.
  control.invoices.set(hash, 'Received');
  control.renterPayments.set(hash, { status: 'Inflight' });
  control.hang.add('cancel_invoice');
  const cancelTimedOut = await payments.cancel(hash);
  control.hang.delete('cancel_invoice');
  check(
    'B4 a cancel that times out is unresolved',
    cancelTimedOut.ok === false && cancelTimedOut.unresolved === true,
    `unresolved ${cancelTimedOut.unresolved}, note "${cancelTimedOut.note}"`,
  );

  // B5–B11: refunds. The node picks the hash; the marker is what can find it.
  const marker = `0x${crypto.randomBytes(32).toString('hex')}`;
  control.hang.add('send_payment');
  const unknownStart = await payments.startRefund({ amountShannons: 1_000_000n, marker });
  control.hang.delete('send_payment');
  check(
    'B5 a refund whose start timed out may or may not exist',
    unknownStart.started === false && unknownStart.unknown === true && unknownStart.paymentHash === null,
    `started ${unknownStart.started}, unknown ${unknownStart.unknown}, hash ${String(unknownStart.paymentHash)}`,
  );

  const refusedMarker = `0x${crypto.randomBytes(32).toString('hex')}`;
  control.rpcErrors.set('send_payment', { code: -32000, message: 'no route to target' });
  const refused = await payments.startRefund({ amountShannons: 1_000_000n, marker: refusedMarker });
  control.rpcErrors.delete('send_payment');
  check(
    'B6 an internal refund RPC error cannot prove no payment started',
    refused.started === false && refused.unknown === true,
    `started ${refused.started}, unknown ${refused.unknown}, note "${refused.note ?? ''}"`,
  );

  const lostMarker = `0x${crypto.randomBytes(32).toString('hex')}`;
  control.loseReply.add('send_payment');
  const lost = await payments.startRefund({ amountShannons: 1_000_000n, marker: lostMarker });
  control.loseReply.delete('send_payment');
  const nodeHash = control.keysends.at(-1) ?? '';
  check(
    'B7 a refund whose reply was lost is found again by its marker',
    lost.started === true && lost.paymentHash === nodeHash && control.keysends.length === 1,
    `started ${lost.started}, keysends ${control.keysends.length}, hash ${lost.paymentHash === nodeHash ? "the node's own" : String(lost.paymentHash)}`,
  );

  const found = await payments.findRefund(lostMarker);
  const absent = await payments.findRefund(`0x${crypto.randomBytes(32).toString('hex')}`);
  check(
    'B8 the marker identifies the payment, and an unknown marker is "none"',
    found?.paymentHash === nodeHash && absent === null,
    `found ${found?.paymentHash === nodeHash ? "the node's hash" : JSON.stringify(found)}, absent ${String(absent)}`,
  );

  const records = control.hostPayments.get(nodeHash)?.customRecords ?? {};
  check(
    'B9 the refund travels as a custom record, never a pinned hash',
    Object.keys(records).length === 1 && Object.values(records)[0] === lostMarker,
    `records ${JSON.stringify(records)}`,
  );

  // B10: refundState tells "no such payment" apart from "could not read".
  const missing = await payments.refundState(`0x${crypto.randomBytes(32).toString('hex')}`);
  control.hang.add('get_payment');
  const unreadable = await payments.refundState(nodeHash);
  control.hang.delete('get_payment');
  check(
    'B10 "no such payment" and "could not read" are different answers',
    missing === null && unreadable === undefined,
    `missing ${JSON.stringify(missing)}, unreadable ${String(unreadable)}`,
  );

  // B11: a node that cannot be read is not a refund that does not exist.
  control.hang.add('list_payments');
  const unreadableList = await payments.findRefund(lostMarker);
  control.hang.delete('list_payments');
  check(
    'B11 a node that cannot be read is not "no such refund"',
    unreadableList === undefined,
    `findRefund ${String(unreadableList)}`,
  );

  control.rpcErrors.set('get_payment', {
    code: -32000,
    message: `InvalidParameter: Payment session not found: Hash256(0x${'ee'.repeat(32)})`,
  });
  check(
    'B12 a missing record for another hash is not proof of absence',
    (await payments.refundState(nodeHash)) === undefined,
    'unrelated error kept unknown',
  );
  control.rpcErrors.set('get_payment', { code: -32000, message: 'Storage temporarily unavailable' });
  check(
    'B12 an internal node error is not proof of absence',
    (await payments.refundState(nodeHash)) === undefined,
    'internal error kept unknown',
  );
  control.rpcErrors.delete('get_payment');
  for (let i = 0; i < 130; i++)
    control.hostPayments.set('0x' + (i + 1000).toString(16).padStart(64, '0'), { status: 'Success' });
  const olderMarker = '0x' + crypto.randomBytes(32).toString('hex');
  control.loseReply.add('send_payment');
  const recovered = await payments.startRefund({ amountShannons: 1_000_000n, marker: olderMarker });
  control.loseReply.delete('send_payment');
  check(
    'B13 a lost refund reply is recovered beyond the first history page',
    recovered.paymentHash === control.keysends.at(-1) && recovered.started,
    'full paginated history searched',
  );

  // A signed refund may change hashes only when its first dispatch is known
  // to have failed validation before FNN created any payment session.
  const db = await import('../src/db.js');
  db.openDatabase(path.join(dataDir, 'wallet-refunds.db'));
  const external = payments.forActor({
    renterId: 'browser-fixture',
    displayName: 'Browser fixture',
    spendCapShannons: null,
    wallet: { mode: 'browser', network: 'testnet', nodePubkey: '02' + '11'.repeat(32) },
  });
  const makeRefund = (byte: string, state: string) => {
    const hash = '0x' + byte.repeat(32);
    db.run(
      'INSERT INTO wallet_refund_invoices (marker,lease_id,renter_id,invoice,invoice_hash,amount_shannons,created_at,dispatch_state) VALUES (?,?,?,?,?,?,?,?)',
      hash,
      'lease-fixture',
      'browser-fixture',
      'fibt1fixture',
      hash,
      '1000000',
      Date.now(),
      state,
    );
    return hash;
  };
  const expiredMessage = 'InvalidParameter: Failed to validate payment request: "invoice is expired"';
  const idleHash = makeRefund('12', 'idle');
  control.rpcErrors.set('send_payment', { code: -32000, message: expiredMessage });
  check(
    'B14 a first expired invoice fails without ever authorizing a payment',
    (await external.refundState(idleHash))?.status === 'Failed',
    'first dispatch validation failed',
  );
  const uncertainHash = makeRefund('13', 'unknown');
  check(
    'B14 expiry cannot erase an earlier unknown dispatch',
    (await external.refundState(uncertainHash))?.status === 'Created',
    'same hash remains pending',
  );
  control.rpcErrors.set('send_payment', { code: -32000, message: 'Storage temporarily unavailable' });
  const internalHash = makeRefund('14', 'idle');
  await external.refundState(internalHash);
  check(
    'B14 dispatch uncertainty is persisted before an internal failure',
    db.one<{ dispatch_state: string }>(
      'SELECT dispatch_state FROM wallet_refund_invoices WHERE invoice_hash=?',
      internalHash,
    )?.dispatch_state === 'unknown',
    'replacement hash forbidden after lost reply or crash',
  );
  control.rpcErrors.delete('send_payment');
  db.closeDatabase();

  host.close();
  renter.close();
}

async function main(): Promise<void> {
  const outIndex = process.argv.indexOf('--out');
  const out = outIndex >= 0 ? process.argv[outIndex + 1] : path.join(root, 'demo-evidence', 'fault-injection.json');

  await layerA();
  await layerB();

  const failed = checks.filter((c) => !c.ok);
  const evidence = {
    generatedAt: new Date().toISOString(),
    passed: checks.length - failed.length,
    failed: failed.length,
    checks,
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`\n${evidence.passed}/${checks.length} checks passed → ${path.relative(root, out)}`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
