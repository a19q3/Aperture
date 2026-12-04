/**
 * The lease state machine (docs/04-architecture.md §2).
 *
 *   requested → invoiced → escrowed → active → settling → settled
 *                                        ├──→ expired → settled
 *                                        └──→ refunding → refunded
 *   requested / invoiced → failed        (aborted, or the payment never locked)
 *
 * Two invariants drive every decision here:
 *
 *   1. **Control follows escrow.** A grant is only sent after the host node
 *      reports the hold invoice as `Received`, and control commands are only
 *      authorised while the lease is `active` and unexpired.
 *   2. **Failure is a refund.** Any path where the machine did not deliver
 *      cancels the invoice, so the HTLC unwinds and the renter is not charged.
 *
 * Every transition is written to `leases` before it is announced, so a crash
 * can never leave a renter holding a machine that nobody is paying for.
 */
import crypto from 'node:crypto';
import {
  median,
  type CreateLeaseRequest,
  type CreateLeaseResponse,
  type Lease,
  type LeasePayment,
  type LeaseState,
  type RenewLeaseResponse,
  type RouteHop,
  type RoutePreview,
} from '@aperture/shared';
import { all, one, parseJson, run, transaction, type LeaseRow, type PaymentRow } from '../db.js';
import type { Config } from '../config.js';
import type { DeviceRegistry } from '../devices/registry.js';
import { PaymentError, type EscrowInvoice, type PaymentService } from '../payments/service.js';

const TERMINAL_STATES: LeaseState[] = ['settled', 'refunded', 'failed'];
const TICK_MS = 250;
/** A renewal that is in flight when the clock runs out gets this long to land. */
const RENEWAL_GRACE_MS = 15_000;
/** Back-off after a failed automatic renewal, so a broken wallet is not hammered. */
const AUTO_RENEW_BACKOFF_MS = 10_000;

export class LeaseError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'LeaseError';
  }
}

/** What the lease manager needs from the realtime hub. */
export interface LeaseHubPort {
  grant(deviceId: string, leaseId: string, expiresAt: number, renterId: string): void;
  revoke(deviceId: string, leaseId: string, reason: string): void;
  leaseUpdated(lease: Lease): void;
  renterError(leaseId: string, message: string, fatal?: boolean): void;
  agentConnected(deviceId: string): boolean;
}

export interface ControlAuthorization {
  ok: boolean;
  reason?: string;
  lease?: Lease;
}

export interface CaptureContext {
  deviceId: string;
  paymentHash: string | null;
  author: string;
}

interface Runtime {
  lease: Lease;
  /** paymentHash → hold-invoice preimage. Never leaves this process. */
  preimages: Map<string, string>;
  /** paymentHashes of pro-rata refund rows (keysends), which buy no time. */
  refundHashes: Set<string>;
  grantedAt: number | null;
  grantAcked: boolean;
  streamUp: boolean;
  safeStateAcked: boolean;
  lastHeartbeatAt: number;
  payDeadline: number | null;
  grantDeadline: number | null;
  streamDeadline: number | null;
  renewing: boolean;
  renewStartedAt: number | null;
  /** A terminal transition is running; nothing else may touch this lease. */
  ending: boolean;
  latencies: number[];
  lastPersistedConsumed: number;
  lastPersistedLatencyAt: number;
  autoRenewFailedAt: number | null;
}

export class LeaseManager {
  private readonly runtimes = new Map<string, Runtime>();
  private hub: LeaseHubPort | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: Config,
    private readonly registry: DeviceRegistry,
    private readonly payments: PaymentService,
  ) {}

  setHub(hub: LeaseHubPort): void {
    this.hub = hub;
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Nothing is live after a restart: no agent socket, no grant, no stream. So
   * any lease that was mid-flight is unwound — invoices cancelled, devices
   * freed — rather than resumed on faith.
   */
  async recoverOnBoot(): Promise<void> {
    run('UPDATE devices SET current_lease_id = NULL');
    const rows = all<LeaseRow>(
      `SELECT * FROM leases WHERE state NOT IN ('settled', 'refunded', 'failed') ORDER BY created_at`,
    );
    for (const row of rows) {
      const rt = this.loadRuntime(row.id);
      if (!rt) continue;
      if (rt.lease.state === 'requested' || rt.lease.state === 'invoiced') {
        await this.abortInternal(rt, 'the server restarted before the invoice was paid');
      } else {
        await this.failSafeInternal(rt, 'the server restarted while the lease was live');
      }
    }
  }

  // ── Reads ────────────────────────────────────────────────────────────────

  getLease(leaseId: string): Lease | null {
    return this.runtimes.get(leaseId)?.lease ?? this.loadLease(leaseId);
  }

  mustGetLease(leaseId: string): Lease {
    const lease = this.getLease(leaseId);
    if (!lease) throw new LeaseError(404, 'unknown lease', `no lease with id ${leaseId}`);
    return lease;
  }

  /** The block a capture belongs to: the newest escrowed lease payment. */
  captureContext(leaseId: string): CaptureContext | null {
    const lease = this.getLease(leaseId);
    if (!lease) return null;
    const current = [...lease.payments]
      .reverse()
      .find((p) => p.status === 'escrowed' && !this.isRefund(leaseId, p.paymentHash));
    return {
      deviceId: lease.deviceId,
      paymentHash: current?.paymentHash ?? null,
      author: this.config.renterName,
    };
  }

  /** Control is authorised only for an active, unexpired, acknowledged lease. */
  authorizeControl(leaseId: string): ControlAuthorization {
    const rt = this.runtimes.get(leaseId);
    if (!rt) return { ok: false, reason: 'unknown lease' };
    const lease = rt.lease;
    if (lease.state !== 'active') return { ok: false, reason: `lease is ${lease.state}` };
    if (lease.expiresAt !== null && Date.now() >= lease.expiresAt) {
      return { ok: false, reason: 'the lease has expired' };
    }
    if (!rt.grantAcked) return { ok: false, reason: 'the machine has not acknowledged the grant' };
    return { ok: true, lease };
  }

  // ── Renter actions ───────────────────────────────────────────────────────

  async createLease(request: CreateLeaseRequest, renterId: string): Promise<CreateLeaseResponse> {
    const device = this.registry.get(request.deviceId);
    if (!device) throw new LeaseError(404, 'unknown device', `no device with id ${request.deviceId}`);
    if (device.status === 'leased') {
      throw new LeaseError(409, 'device is leased', `lease ${device.currentLeaseId ?? '?'} holds it`);
    }
    if (device.status !== 'available') {
      throw new LeaseError(409, `device is ${device.status}`, 'the agent must be connected and heartbeating');
    }

    const pricing = device.pricing;
    const seconds = Math.floor(request.seconds);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new LeaseError(400, 'seconds must be a positive integer');
    }
    if (seconds < pricing.minBlockSeconds) {
      throw new LeaseError(400, `the smallest block is ${pricing.minBlockSeconds} s`);
    }
    if (seconds > pricing.maxBlockSeconds) {
      throw new LeaseError(400, `the largest block is ${pricing.maxBlockSeconds} s`);
    }

    const readiness = await this.payments.readiness();
    if (!readiness.ready) throw new LeaseError(503, 'the payment plane is not ready', readiness.note);

    const pricePerSecond = BigInt(pricing.pricePerSecondShannons);
    const amount = pricePerSecond * BigInt(seconds);
    const route = await this.payments.quoteRoute(amount);

    const id = `lease_${crypto.randomBytes(8).toString('hex')}`;
    const now = Date.now();
    const lease: Lease = {
      id,
      deviceId: device.id,
      renterId,
      state: 'requested',
      pricePerSecondShannons: pricing.pricePerSecondShannons,
      purchasedSeconds: 0,
      consumedSeconds: 0,
      totalShannons: '0',
      settledShannons: '0',
      payments: [],
      createdAt: now,
      startedAt: null,
      expiresAt: null,
      endedAt: null,
      endReason: null,
      route,
      autoRenew: Boolean(request.autoRenew),
      autoRenewBudgetShannons: request.autoRenewBudgetShannons ?? null,
      medianLatencyMs: null,
    };

    const rt: Runtime = {
      lease,
      preimages: new Map(),
      refundHashes: new Set(),
      grantedAt: null,
      grantAcked: false,
      streamUp: false,
      safeStateAcked: false,
      lastHeartbeatAt: now,
      payDeadline: null,
      grantDeadline: null,
      streamDeadline: null,
      renewing: false,
      renewStartedAt: null,
      ending: false,
      latencies: [],
      lastPersistedConsumed: 0,
      lastPersistedLatencyAt: 0,
      autoRenewFailedAt: null,
    };

    // Exclusivity starts when the renter commits, not when the money lands:
    // two renters must never hold invoices for the same machine. Readiness and
    // the route quote were awaited above, so the check at the top of this method
    // is stale by now: re-read the machine inside the transaction, where no
    // other request can interleave, and refuse if someone else has taken it.
    transaction(() => {
      const fresh = this.registry.get(device.id);
      if (!fresh) throw new LeaseError(404, 'unknown device', `no device with id ${device.id}`);
      if (fresh.currentLeaseId) {
        throw new LeaseError(409, 'device is leased', `lease ${fresh.currentLeaseId} holds it`);
      }
      if (fresh.status !== 'available') {
        throw new LeaseError(409, `device is ${fresh.status}`, 'the agent must be connected and heartbeating');
      }
      this.insertLease(lease);
      this.registry.setCurrentLease(device.id, id);
    });
    this.runtimes.set(id, rt);

    let escrow: EscrowInvoice;
    try {
      escrow = await this.payments.createEscrow({
        amountShannons: amount,
        blockSeconds: seconds,
        description: `Aperture ${id} · ${device.manifest.name} · ${seconds}s`,
      });
    } catch (err) {
      await this.abortInternal(rt, 'the host node could not issue a hold invoice');
      throw err;
    }

    const payment: LeasePayment = {
      paymentHash: escrow.paymentHash,
      invoiceAddress: escrow.invoiceAddress,
      amountShannons: amount.toString(),
      blockSeconds: seconds,
      status: 'pending',
      feeShannons: route.feeShannons,
      route: route.hops,
      createdAt: now,
    };
    rt.preimages.set(escrow.paymentHash, escrow.preimage);
    lease.payments.push(payment);
    lease.state = 'invoiced';
    rt.payDeadline = now + this.config.payWindowMs;
    transaction(() => {
      this.persist(rt);
      this.persistPayment(id, payment, 'lease', escrow.preimage);
    });
    this.notify(rt);

    return {
      lease,
      invoiceAddress: escrow.invoiceAddress,
      amountShannons: amount.toString(),
      blockSeconds: seconds,
      route,
    };
  }

  /**
   * Instruct the renter wallet to pay. Resolves when the escrow has locked;
   * the grant and activation then continue in the background, because the
   * machine — not the HTTP call — decides when control actually starts.
   */
  async payLease(leaseId: string): Promise<Lease> {
    const rt = this.mustRuntime(leaseId);
    if (rt.ending) throw new LeaseError(409, 'the lease is ending');
    const state = rt.lease.state;
    if (state === 'escrowed' || state === 'active') return rt.lease;
    if (state !== 'invoiced') {
      throw new LeaseError(409, `the lease is ${state}`, 'only an invoiced lease can be paid');
    }
    const payment = rt.lease.payments.find((p) => p.status === 'pending');
    if (!payment) throw new LeaseError(409, 'this lease has no unpaid invoice');

    const readiness = await this.payments.readiness();
    if (!readiness.ready) throw new LeaseError(503, 'the payment plane is not ready', readiness.note);

    rt.payDeadline = null;
    const escrow = this.escrowFor(rt, payment);
    try {
      const outcome = await this.payments.payEscrow(escrow);
      payment.status = 'escrowed';
      payment.feeShannons = outcome.feeShannons ?? payment.feeShannons;
      rt.lease.purchasedSeconds += payment.blockSeconds;
      rt.lease.totalShannons = addShannons(rt.lease.totalShannons, payment.amountShannons);
      rt.lease.state = 'escrowed';
      transaction(() => {
        this.persist(rt);
        this.persistPayment(leaseId, payment, 'lease');
      });
      this.notify(rt);
    } catch (err) {
      // The HTLC never locked, so nothing is owed. Close the invoice anyway:
      // a payment may still be in flight from the renter node.
      await this.payments.cancel(payment.paymentHash).catch(() => undefined);
      payment.status = 'cancelled';
      payment.note = errorText(err);
      payment.resolvedAt = Date.now();
      transaction(() => {
        this.persistPayment(leaseId, payment, 'lease');
      });
      await this.abortInternal(rt, `the payment did not lock: ${errorText(err)}`);
      throw err instanceof PaymentError
        ? err
        : new LeaseError(402, 'the payment could not be made', errorText(err));
    }

    if (!this.hub?.agentConnected(rt.lease.deviceId)) {
      await this.failSafeInternal(rt, 'the agent disconnected before the machine was granted');
      throw new LeaseError(409, 'the agent is not connected', 'the escrow was refunded');
    }

    const now = Date.now();
    rt.grantedAt = now;
    rt.lastHeartbeatAt = now;
    rt.grantDeadline = now + this.config.grantAckTimeoutMs;
    rt.streamDeadline = now + this.config.streamUpTimeoutMs;
    // The grant advertises an expiry that is a grace window longer than the
    // real one: the agent must not park the machine before the server's own
    // clock says the block is over, and the server is the authority.
    this.hub.grant(
      rt.lease.deviceId,
      leaseId,
      now + rt.lease.purchasedSeconds * 1000 + this.config.grantAckTimeoutMs,
      rt.lease.renterId,
    );
    return rt.lease;
  }

  /**
   * Change the renewal settings of a lease that is already running, so the
   * cockpit's "keep me in control" switch is not a one-way door decided at
   * the moment of payment. The budget caps the total the lease may ever
   * spend, in shannons; null means "no cap beyond the device's own limits".
   */
  async setAutoRenew(leaseId: string, autoRenew: boolean, budgetShannons: string | null): Promise<Lease> {
    const rt = this.mustRuntime(leaseId);
    if (rt.ending) throw new LeaseError(409, 'the lease is ending');
    if (TERMINAL_STATES.includes(rt.lease.state)) {
      throw new LeaseError(409, `the lease is ${rt.lease.state}`, 'only a live lease can change its renewal');
    }
    if (budgetShannons !== null && !/^\d+$/.test(budgetShannons)) {
      throw new LeaseError(400, 'the budget must be a whole number of shannons');
    }
    if (autoRenew && budgetShannons !== null && BigInt(budgetShannons) < BigInt(rt.lease.totalShannons)) {
      throw new LeaseError(
        400,
        'the budget is already spent',
        `the lease has paid ${rt.lease.totalShannons} shannons`,
      );
    }
    rt.lease.autoRenew = autoRenew;
    rt.lease.autoRenewBudgetShannons = budgetShannons;
    rt.autoRenewFailedAt = null;
    this.persist(rt);
    this.notify(rt);
    return rt.lease;
  }

  async abortLease(leaseId: string): Promise<Lease> {
    const rt = this.mustRuntime(leaseId);
    if (rt.ending) throw new LeaseError(409, 'the lease is ending');
    const state = rt.lease.state;
    if (state !== 'requested' && state !== 'invoiced') {
      throw new LeaseError(409, `the lease is ${state}`, 'only an unpaid lease can be aborted');
    }
    await this.abortInternal(rt, 'aborted by the renter');
    return rt.lease;
  }

  async renewLease(leaseId: string, seconds?: number, opts: { auto?: boolean } = {}): Promise<RenewLeaseResponse> {
    const rt = this.mustRuntime(leaseId);
    if (rt.ending) throw new LeaseError(409, 'the lease is ending');
    if (rt.lease.state !== 'active') {
      throw new LeaseError(409, `the lease is ${rt.lease.state}`, 'only an active lease can be renewed');
    }
    if (rt.renewing) throw new LeaseError(409, 'a renewal is already in flight');

    const device = this.registry.get(rt.lease.deviceId);
    if (!device) throw new LeaseError(404, 'unknown device');
    const pricing = device.pricing;
    const lastBlock =
      [...rt.lease.payments].reverse().find((p) => !this.isRefund(leaseId, p.paymentHash))?.blockSeconds ??
      pricing.minBlockSeconds;
    const blockSeconds = seconds === undefined ? lastBlock : Math.floor(seconds);
    if (!Number.isFinite(blockSeconds) || blockSeconds <= 0) {
      throw new LeaseError(400, 'seconds must be a positive integer');
    }
    if (blockSeconds < pricing.minBlockSeconds || blockSeconds > pricing.maxBlockSeconds) {
      throw new LeaseError(
        400,
        `a block must be between ${pricing.minBlockSeconds} and ${pricing.maxBlockSeconds} seconds`,
      );
    }

    const pricePerSecond = BigInt(rt.lease.pricePerSecondShannons);
    const amount = pricePerSecond * BigInt(blockSeconds);
    if (opts.auto && rt.lease.autoRenewBudgetShannons !== null) {
      const projected = addShannons(rt.lease.totalShannons, amount.toString());
      if (BigInt(projected) > BigInt(rt.lease.autoRenewBudgetShannons)) {
        throw new LeaseError(402, 'the automatic renewal budget is exhausted');
      }
    }

    const readiness = await this.payments.readiness();
    if (!readiness.ready) throw new LeaseError(503, 'the payment plane is not ready', readiness.note);
    const route = await this.payments.quoteRoute(amount);

    rt.renewing = true;
    rt.renewStartedAt = Date.now();
    let attempt: LeasePayment | null = null;
    try {
      const escrow = await this.payments.createEscrow({
        amountShannons: amount,
        blockSeconds,
        description: `Aperture ${leaseId} renewal · ${device.manifest.name} · ${blockSeconds}s`,
      });
      const payment: LeasePayment = {
        paymentHash: escrow.paymentHash,
        invoiceAddress: escrow.invoiceAddress,
        amountShannons: amount.toString(),
        blockSeconds,
        status: 'pending',
        feeShannons: route.feeShannons,
        route: route.hops,
        createdAt: Date.now(),
      };
      attempt = payment;
      rt.preimages.set(escrow.paymentHash, escrow.preimage);
      rt.lease.payments.push(payment);
      this.persistPayment(leaseId, payment, 'lease', escrow.preimage);
      this.notify(rt);

      const outcome = await this.payments.payEscrow(escrow);
      payment.status = 'escrowed';
      payment.feeShannons = outcome.feeShannons ?? payment.feeShannons;
      rt.lease.purchasedSeconds += blockSeconds;
      rt.lease.totalShannons = addShannons(rt.lease.totalShannons, payment.amountShannons);
      const base = Math.max(rt.lease.expiresAt ?? Date.now(), Date.now());
      rt.lease.expiresAt = base + blockSeconds * 1000;
      rt.lease.route = route;
      transaction(() => {
        this.persist(rt);
        this.persistPayment(leaseId, payment, 'lease');
      });
      this.notify(rt);
      return {
        lease: rt.lease,
        invoiceAddress: escrow.invoiceAddress,
        amountShannons: amount.toString(),
        blockSeconds,
        route,
      };
    } catch (err) {
      // The lease is untouched: the renter keeps the time they already hold.
      if (attempt) {
        await this.payments.cancel(attempt.paymentHash).catch(() => undefined);
        attempt.status = 'failed';
        attempt.note = errorText(err);
        attempt.resolvedAt = Date.now();
        this.persistPayment(leaseId, attempt, 'lease');
        this.notify(rt);
      }
      throw err instanceof PaymentError
        ? err
        : new LeaseError(402, 'the renewal could not be paid', errorText(err));
    } finally {
      rt.renewing = false;
      rt.renewStartedAt = null;
    }
  }

  async releaseLease(leaseId: string): Promise<Lease> {
    const rt = this.mustRuntime(leaseId);
    if (rt.ending) throw new LeaseError(409, 'the lease is ending');
    if (rt.lease.state !== 'active') {
      throw new LeaseError(409, `the lease is ${rt.lease.state}`, 'only an active lease can be released');
    }
    rt.ending = true;
    this.freezeMeter(rt);

    rt.lease.state = 'settling';
    rt.lease.endReason = 'released by the renter';
    this.persist(rt);
    this.notify(rt);
    this.hub?.revoke(rt.lease.deviceId, leaseId, 'released');

    await this.settleConsumed(rt, { refund: true });

    rt.lease.state = 'settled';
    rt.lease.endedAt = Date.now();
    this.freeDevice(rt);
    this.persist(rt);
    this.notify(rt);
    return rt.lease;
  }

  /** Host kill switch: end the lease and hand the renter their money back. */
  async killLease(leaseId: string): Promise<Lease> {
    const rt = this.mustRuntime(leaseId);
    if (rt.ending || TERMINAL_STATES.includes(rt.lease.state)) {
      throw new LeaseError(409, `the lease is ${rt.lease.state}`);
    }
    await this.failSafeInternal(rt, 'the host pressed the kill switch');
    return rt.lease;
  }

  // ── Agent events ────────────────────────────────────────────────────────

  onAgentHeartbeat(deviceId: string): void {
    const rt = this.runtimeForDevice(deviceId);
    if (rt) rt.lastHeartbeatAt = Date.now();
  }

  onAgentGrantAck(leaseId: string, phase: 'granted' | 'revoked' | 'safestate'): void {
    const rt = this.runtimes.get(leaseId);
    if (!rt) return;
    if (phase === 'granted') {
      rt.grantAcked = true;
      rt.grantDeadline = null;
      if (rt.lease.state === 'escrowed' && !rt.ending) this.activate(rt);
    } else if (phase === 'safestate') {
      rt.safeStateAcked = true;
    }
  }

  /**
   * The agent has started negotiating media. This is the only observable proxy
   * for "the stream is up" in the wire protocol, so it is what the 10-second
   * fail-safe watches.
   */
  onAgentSignal(leaseId: string): void {
    const rt = this.runtimes.get(leaseId);
    if (!rt) return;
    rt.streamUp = true;
    rt.streamDeadline = null;
  }

  onAgentError(deviceId: string, message: string): void {
    const rt = this.runtimeForDevice(deviceId);
    if (rt) void this.failSafeInternal(rt, `the agent reported an error: ${message}`);
  }

  onAgentDisconnected(deviceId: string, reason: string): void {
    const rt = this.runtimeForDevice(deviceId);
    if (rt) void this.failSafeInternal(rt, reason);
  }

  // ── Telemetry ────────────────────────────────────────────────────────────

  recordLatency(leaseId: string, ms: number): void {
    const rt = this.runtimes.get(leaseId);
    if (!rt || !Number.isFinite(ms) || ms < 0) return;
    rt.latencies.push(ms);
    if (rt.latencies.length > 200) rt.latencies.shift();
    rt.lease.medianLatencyMs = median(rt.latencies);
    if (Date.now() - rt.lastPersistedLatencyAt > 1_000) {
      rt.lastPersistedLatencyAt = Date.now();
      this.persist(rt);
    }
  }

  // ── Internals: transitions ───────────────────────────────────────────────

  private activate(rt: Runtime): void {
    const now = Date.now();
    rt.lease.state = 'active';
    rt.lease.startedAt = now;
    rt.lease.expiresAt = now + rt.lease.purchasedSeconds * 1000;
    this.persist(rt);
    this.notify(rt);
  }

  private async expire(rt: Runtime): Promise<void> {
    if (rt.ending || TERMINAL_STATES.includes(rt.lease.state)) return;
    rt.ending = true;
    this.freezeMeter(rt);

    // `expired` is persisted on its own so the transition is visible, then the
    // block that was being consumed settles: the machine was delivering.
    rt.lease.state = 'expired';
    rt.lease.endReason = 'the purchased time ran out';
    this.persist(rt);
    this.notify(rt);
    this.hub?.revoke(rt.lease.deviceId, rt.lease.id, 'expired');

    await this.settleConsumed(rt, { refund: false });

    rt.lease.state = 'settled';
    rt.lease.endedAt = Date.now();
    this.freeDevice(rt);
    this.persist(rt);
    this.notify(rt);
  }

  private async failSafeInternal(rt: Runtime, reason: string): Promise<void> {
    if (rt.ending || TERMINAL_STATES.includes(rt.lease.state)) return;
    rt.ending = true;
    this.freezeMeter(rt);

    rt.lease.state = 'refunding';
    rt.lease.endReason = reason;
    this.persist(rt);
    this.notify(rt);
    this.hub?.revoke(rt.lease.deviceId, rt.lease.id, reason);

    for (const payment of rt.lease.payments) {
      if (payment.status !== 'escrowed' && payment.status !== 'pending') continue;
      const outcome = await this.payments.cancel(payment.paymentHash).catch((err: unknown) => ({
        ok: false,
        note: errorText(err),
      }));
      payment.status = outcome.ok ? 'cancelled' : 'failed';
      payment.note = outcome.note ?? reason;
      payment.resolvedAt = Date.now();
      this.persistPayment(rt.lease.id, payment, this.isRefund(rt.lease.id, payment.paymentHash) ? 'refund' : 'lease');
    }

    rt.lease.state = 'refunded';
    rt.lease.endedAt = Date.now();
    this.freeDevice(rt);
    this.persist(rt);
    this.notify(rt);
  }

  private async abortInternal(rt: Runtime, reason: string): Promise<void> {
    if (rt.ending || TERMINAL_STATES.includes(rt.lease.state)) return;
    rt.ending = true;
    rt.payDeadline = null;
    for (const payment of rt.lease.payments) {
      if (payment.status !== 'pending') continue;
      const outcome = await this.payments.cancel(payment.paymentHash).catch((err: unknown) => ({
        ok: false,
        note: errorText(err),
      }));
      payment.status = outcome.ok ? 'cancelled' : 'failed';
      payment.note = outcome.note ?? reason;
      payment.resolvedAt = Date.now();
      this.persistPayment(rt.lease.id, payment, 'lease');
    }
    rt.lease.state = 'failed';
    rt.lease.endReason = reason;
    rt.lease.endedAt = Date.now();
    this.freeDevice(rt);
    this.persist(rt);
    this.notify(rt);
  }

  /**
   * Settle the blocks the renter actually used, cancel the ones they never
   * reached, and (on an early release) keysend the unused seconds back.
   */
  private async settleConsumed(rt: Runtime, opts: { refund: boolean }): Promise<void> {
    const lease = rt.lease;
    const consumed = Math.floor(lease.consumedSeconds);
    let offset = 0;
    let unusedSeconds = 0;
    let settled = 0n;

    for (const payment of lease.payments) {
      if (this.isRefund(lease.id, payment.paymentHash)) continue;
      const withinBlock = Math.min(Math.max(consumed - offset, 0), payment.blockSeconds);
      offset += payment.blockSeconds;
      if (payment.status !== 'escrowed') continue;

      if (withinBlock <= 0) {
        const cancelled = await this.payments.cancel(payment.paymentHash).catch((err: unknown) => ({
          ok: false,
          note: errorText(err),
        }));
        payment.status = cancelled.ok ? 'cancelled' : 'failed';
        payment.note = cancelled.note ?? 'the block was never reached';
        payment.resolvedAt = Date.now();
        this.persistPayment(lease.id, payment, 'lease');
        continue;
      }

      const preimage = rt.preimages.get(payment.paymentHash);
      if (!preimage) {
        payment.status = 'failed';
        payment.note = 'the preimage is missing, so the invoice cannot be settled';
        payment.resolvedAt = Date.now();
        this.persistPayment(lease.id, payment, 'lease');
        continue;
      }

      const outcome = await this.payments.settle(payment.paymentHash, preimage);
      payment.status = outcome.ok ? 'settled' : 'failed';
      payment.note = outcome.note;
      payment.feeShannons = outcome.feeShannons ?? payment.feeShannons;
      payment.resolvedAt = Date.now();
      if (outcome.ok) settled += BigInt(payment.amountShannons);
      unusedSeconds += payment.blockSeconds - withinBlock;
      this.persistPayment(lease.id, payment, 'lease');
    }

    lease.settledShannons = settled.toString();

    if (opts.refund && unusedSeconds > 0) {
      const amount = BigInt(lease.pricePerSecondShannons) * BigInt(unusedSeconds);
      const outcome = await this.payments.refundUnused(amount);
      const refund: LeasePayment = {
        paymentHash: outcome.paymentHash ?? `refund_${crypto.randomBytes(8).toString('hex')}`,
        invoiceAddress: '',
        amountShannons: amount.toString(),
        blockSeconds: 0,
        status: outcome.sent ? 'settled' : 'failed',
        ...(outcome.feeShannons ? { feeShannons: outcome.feeShannons } : {}),
        createdAt: Date.now(),
        resolvedAt: Date.now(),
        note: outcome.sent
          ? `pro-rata refund for ${unusedSeconds} unused second${unusedSeconds === 1 ? '' : 's'}`
          : `refund credited, not sent (${unusedSeconds} unused seconds): ${outcome.note ?? 'no outbound liquidity'}`,
      };
      rt.refundHashes.add(refund.paymentHash);
      lease.payments.push(refund);
      this.persistPayment(lease.id, refund, 'refund');
      if (!outcome.sent) {
        lease.endReason = `${lease.endReason ?? 'released'}; ${amount.toString()} shannons credited to the renter`;
      }
    }
  }

  private freeDevice(rt: Runtime): void {
    // Only this lease may release the machine: an older lease's late cleanup
    // must never clear the reservation of the lease that replaced it.
    this.registry.releaseLease(rt.lease.deviceId, rt.lease.id);
    rt.payDeadline = null;
    rt.grantDeadline = null;
    rt.streamDeadline = null;
  }

  // ── Internals: the clock ─────────────────────────────────────────────────

  private tick(): void {
    const now = Date.now();
    for (const rt of this.runtimes.values()) {
      if (rt.ending) continue;
      const lease = rt.lease;

      if (lease.state === 'invoiced' || lease.state === 'requested') {
        if (rt.payDeadline !== null && now > rt.payDeadline) {
          void this.abortInternal(rt, 'the invoice was not paid in time');
        }
        continue;
      }

      if (lease.state !== 'escrowed' && lease.state !== 'active') continue;

      if (rt.grantDeadline !== null && now > rt.grantDeadline) {
        void this.failSafeInternal(rt, 'the agent did not acknowledge the grant');
        continue;
      }
      if (rt.streamDeadline !== null && now > rt.streamDeadline) {
        void this.failSafeInternal(rt, 'the live stream never came up');
        continue;
      }
      if (rt.grantedAt !== null && now - rt.lastHeartbeatAt > this.config.heartbeatTimeoutMs) {
        void this.failSafeInternal(rt, 'the agent stopped sending heartbeats');
        continue;
      }

      if (lease.state !== 'active') continue;

      this.meter(rt, now);

      if (lease.expiresAt !== null && now >= lease.expiresAt) {
        // A renewal that is already in flight gets a moment to land, so the
        // cockpit does not drop at the exact instant the next block is bought.
        if (rt.renewing && rt.renewStartedAt !== null && now - rt.renewStartedAt < RENEWAL_GRACE_MS) {
          continue;
        }
        void this.expire(rt);
        continue;
      }

      if (lease.autoRenew && !rt.renewing && lease.expiresAt !== null) {
        const remaining = lease.expiresAt - now;
        if (remaining <= this.config.autoRenewLeadSeconds * 1000) {
          const backedOff =
            rt.autoRenewFailedAt !== null && now - rt.autoRenewFailedAt < AUTO_RENEW_BACKOFF_MS;
          if (!backedOff) {
            void this.renewLease(lease.id, undefined, { auto: true }).catch((err: unknown) => {
              rt.autoRenewFailedAt = Date.now();
              this.hub?.renterError(lease.id, `automatic renewal failed: ${errorText(err)}`);
            });
          }
        }
      }
    }
  }

  private meter(rt: Runtime, now: number): void {
    const lease = rt.lease;
    if (lease.startedAt === null) return;
    const elapsed = (now - lease.startedAt) / 1000;
    const consumed = Math.min(lease.purchasedSeconds, elapsed);
    if (consumed > lease.consumedSeconds) lease.consumedSeconds = consumed;
    const whole = Math.floor(lease.consumedSeconds);
    if (whole !== rt.lastPersistedConsumed) {
      rt.lastPersistedConsumed = whole;
      this.persist(rt);
    }
  }

  /** Stop the meter at the moment a lease ends. */
  private freezeMeter(rt: Runtime): void {
    this.meter(rt, Date.now());
    rt.lastPersistedConsumed = Math.floor(rt.lease.consumedSeconds);
  }

  // ── Internals: persistence ───────────────────────────────────────────────

  private insertLease(lease: Lease): void {
    run(
      `INSERT INTO leases (
         id, device_id, renter_id, state, price_per_second_shannons, purchased_seconds, consumed_seconds,
         total_shannons, settled_shannons, created_at, started_at, expires_at, ended_at, end_reason,
         route_json, auto_renew, auto_renew_budget_shannons, median_latency_ms
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      lease.id,
      lease.deviceId,
      lease.renterId,
      lease.state,
      lease.pricePerSecondShannons,
      lease.purchasedSeconds,
      lease.consumedSeconds,
      lease.totalShannons,
      lease.settledShannons,
      lease.createdAt,
      lease.startedAt,
      lease.expiresAt,
      lease.endedAt,
      lease.endReason,
      lease.route ? JSON.stringify(lease.route) : null,
      lease.autoRenew ? 1 : 0,
      lease.autoRenewBudgetShannons,
      lease.medianLatencyMs,
    );
  }

  private persist(rt: Runtime): void {
    const lease = rt.lease;
    run(
      `UPDATE leases SET
         state = ?, purchased_seconds = ?, consumed_seconds = ?, total_shannons = ?, settled_shannons = ?,
         started_at = ?, expires_at = ?, ended_at = ?, end_reason = ?, route_json = ?, auto_renew = ?,
         auto_renew_budget_shannons = ?, median_latency_ms = ?
       WHERE id = ?`,
      lease.state,
      lease.purchasedSeconds,
      lease.consumedSeconds,
      lease.totalShannons,
      lease.settledShannons,
      lease.startedAt,
      lease.expiresAt,
      lease.endedAt,
      lease.endReason,
      lease.route ? JSON.stringify(lease.route) : null,
      lease.autoRenew ? 1 : 0,
      lease.autoRenewBudgetShannons,
      lease.medianLatencyMs,
      lease.id,
    );
  }

  private persistPayment(
    leaseId: string,
    payment: LeasePayment,
    kind: 'lease' | 'refund',
    preimage?: string,
  ): void {
    run(
      `INSERT INTO payments (
         payment_hash, lease_id, kind, invoice_address, amount_shannons, block_seconds, status,
         fee_shannons, route_json, created_at, resolved_at, note, preimage
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(payment_hash) DO UPDATE SET
         status = excluded.status,
         fee_shannons = excluded.fee_shannons,
         resolved_at = excluded.resolved_at,
         note = excluded.note`,
      payment.paymentHash,
      leaseId,
      kind,
      payment.invoiceAddress,
      payment.amountShannons,
      payment.blockSeconds,
      payment.status,
      payment.feeShannons ?? null,
      payment.route ? JSON.stringify(payment.route) : null,
      payment.createdAt,
      payment.resolvedAt ?? null,
      payment.note ?? null,
      preimage ?? null,
    );
  }

  private loadLease(leaseId: string): Lease | null {
    const row = one<LeaseRow>('SELECT * FROM leases WHERE id = ?', leaseId);
    if (!row) return null;
    return this.toLease(row, all<PaymentRow>('SELECT * FROM payments WHERE lease_id = ? ORDER BY created_at', leaseId));
  }

  private loadRuntime(leaseId: string): Runtime | null {
    const row = one<LeaseRow>('SELECT * FROM leases WHERE id = ?', leaseId);
    if (!row) return null;
    const payments = all<PaymentRow>('SELECT * FROM payments WHERE lease_id = ? ORDER BY created_at', leaseId);
    const lease = this.toLease(row, payments);
    const rt: Runtime = {
      lease,
      preimages: new Map(payments.filter((p) => p.preimage).map((p) => [p.payment_hash, p.preimage as string])),
      refundHashes: new Set(payments.filter((p) => p.kind === 'refund').map((p) => p.payment_hash)),
      grantedAt: lease.startedAt,
      grantAcked: lease.startedAt !== null,
      streamUp: lease.startedAt !== null,
      safeStateAcked: false,
      lastHeartbeatAt: Date.now(),
      payDeadline: null,
      grantDeadline: null,
      streamDeadline: null,
      renewing: false,
      renewStartedAt: null,
      ending: false,
      latencies: [],
      lastPersistedConsumed: Math.floor(lease.consumedSeconds),
      lastPersistedLatencyAt: 0,
      autoRenewFailedAt: null,
    };
    this.runtimes.set(leaseId, rt);
    return rt;
  }

  private toLease(row: LeaseRow, payments: PaymentRow[]): Lease {
    return {
      id: row.id,
      deviceId: row.device_id,
      renterId: row.renter_id,
      state: row.state as LeaseState,
      pricePerSecondShannons: row.price_per_second_shannons,
      purchasedSeconds: row.purchased_seconds,
      consumedSeconds: row.consumed_seconds,
      totalShannons: row.total_shannons,
      settledShannons: row.settled_shannons,
      payments: payments.map(toLeasePayment),
      createdAt: row.created_at,
      startedAt: row.started_at,
      expiresAt: row.expires_at,
      endedAt: row.ended_at,
      endReason: row.end_reason,
      route: parseJson<RoutePreview | null>(row.route_json, null),
      autoRenew: row.auto_renew === 1,
      autoRenewBudgetShannons: row.auto_renew_budget_shannons,
      medianLatencyMs: row.median_latency_ms,
    };
  }

  private mustRuntime(leaseId: string): Runtime {
    const rt = this.runtimes.get(leaseId) ?? this.loadRuntime(leaseId);
    if (!rt) throw new LeaseError(404, 'unknown lease', `no lease with id ${leaseId}`);
    return rt;
  }

  private runtimeForDevice(deviceId: string): Runtime | null {
    const device = this.registry.get(deviceId);
    const leaseId = device?.currentLeaseId;
    if (!leaseId) return null;
    return this.runtimes.get(leaseId) ?? null;
  }

  private escrowFor(rt: Runtime, payment: LeasePayment): EscrowInvoice {
    const preimage = rt.preimages.get(payment.paymentHash);
    if (!preimage) throw new LeaseError(409, 'the escrow secret is missing for this invoice');
    return {
      paymentHash: payment.paymentHash,
      preimage,
      invoiceAddress: payment.invoiceAddress,
      amountShannons: BigInt(payment.amountShannons),
      blockSeconds: payment.blockSeconds,
      description: `Aperture ${rt.lease.id}`,
      createdAt: payment.createdAt,
    };
  }

  private isRefund(leaseId: string, paymentHash: string): boolean {
    const rt = this.runtimes.get(leaseId);
    return rt ? rt.refundHashes.has(paymentHash) : false;
  }

  private notify(rt: Runtime): void {
    this.hub?.leaseUpdated(rt.lease);
  }
}

function toLeasePayment(row: PaymentRow): LeasePayment {
  return {
    paymentHash: row.payment_hash,
    invoiceAddress: row.invoice_address,
    amountShannons: row.amount_shannons,
    blockSeconds: row.block_seconds,
    status: row.status as LeasePayment['status'],
    ...(row.fee_shannons ? { feeShannons: row.fee_shannons } : {}),
    ...(row.route_json ? { route: parseJson<RouteHop[]>(row.route_json, []) } : {}),
    createdAt: row.created_at,
    ...(row.resolved_at ? { resolvedAt: row.resolved_at } : {}),
    ...(row.note ? { note: row.note } : {}),
  };
}

function addShannons(a: string, b: string): string {
  return (BigInt(a || '0') + BigInt(b || '0')).toString();
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
