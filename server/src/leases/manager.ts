/**
 * The lease state machine (docs/04-architecture.md §2).
 *
 *   requested → invoiced → escrowed → active → settling → settled
 *                                        ├──→ expired → settled
 *                                        └──→ refunding → refunded
 *   requested / invoiced → failed        (aborted, or the payment never locked)
 *
 * Three invariants drive every decision here:
 *
 *   1. **Control follows escrow.** A grant is only sent after the host node
 *      reports the hold invoice as `Received`, and control commands are only
 *      authorised while the lease is `active` and unexpired.
 *   2. **Failure is a refund.** Any path where the machine did not deliver
 *      cancels the invoice, and any shannon that reached the host anyway is
 *      keysent back — the renter ends up owing nothing.
 *   3. **No clean ending while money is open.** A lease only reaches
 *      `settled`, `refunded` or `failed` once every payment row has an
 *      outcome the Fiber nodes confirm and every refund the host owes has been
 *      confirmed sent. Anything else stays in `settling` / `refunding` with
 *      `moneyPending` set, and the reconciler keeps asking.
 *
 * Every transition is written to `leases` before it is announced, and a payment
 * row records what the machine was *trying* to do before it acts, so a crash
 * can never leave a renter holding a machine nobody is paying for, nor a
 * payment nobody is chasing.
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
import { all, one, parseJson, run, transaction, type IdempotencyRow, type LeaseRow, type PaymentRow } from '../db.js';
import type { Config } from '../config.js';
import type { DeviceRegistry } from '../devices/registry.js';
import type { LeaseActor } from '../auth/tokens.js';
import {
  PaymentError,
  type EscrowInvoice,
  type PaymentOutcome,
  type PaymentPort,
  type PaymentState,
} from '../payments/service.js';

const TERMINAL_STATES: LeaseState[] = ['settled', 'refunded', 'failed'];
/** States in which a lease has stopped delivering and is only settling money. */
const ENDING_STATES: LeaseState[] = ['settling', 'refunding', 'expired'];
const TICK_MS = 250;
/** How often the reconciler asks the nodes about money that is still open. */
const RECONCILE_MS = 5_000;
/** A renewal that is in flight when the clock runs out gets this long to land. */
const RENEWAL_GRACE_MS = 15_000;
/** Back-off after a failed automatic renewal, so a broken wallet is not hammered. */
const AUTO_RENEW_BACKOFF_MS = 10_000;
/** How long one convergence pass waits for a refund to confirm. */
const REFUND_WAIT_MS = 30_000;
/**
 * Extra time, on top of the payment operation timeout, before "the node holds
 * no payment with this marker" may be read as "the refund never started".
 */

/**
 * How a lease intends to resolve its money once it stops delivering.
 *
 *   settle        the machine delivered the whole block; settle what was used
 *   settle-refund settle what was used, keysend the unused seconds back
 *   refund-all    the machine failed: cancel everything, refund anything that
 *                 reached the host anyway
 *   abort         nothing was ever granted: cancel the invoices
 */
export type EndPolicy = 'settle' | 'settle-refund' | 'refund-all' | 'abort';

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

/** What the lease manager needs from the wallet's spending limits. */
export interface SpendGuard {
  /** Refuse a payment that would take the renter past their cap. */
  assertWithinCap(
    actor: LeaseActor,
    amountShannons: bigint,
    feeShannons?: bigint,
    excludePaymentHash?: string | null,
  ): void;
  /** The actor for a lease acting on its own; null when its token is gone. */
  actorFor(renterId: string): LeaseActor | null;
  /** Display name for a renter, for capture authorship. */
  displayName(renterId: string): string | null;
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

export interface LeaseActionOptions {
  /** Retrying a request with the same key must not pay, renew or release twice. */
  idempotencyKey?: string | null;
}

/** Everything about a payment row that never leaves the process. */
interface PaymentMeta {
  kind: 'lease' | 'refund';
  intent: 'settle' | 'cancel' | 'refund' | null;
  /** True once this block's seconds were added to the lease's purchased time. */
  granted: boolean;
  attempts: number;
  lastAttemptAt: number | null;
  preimage: string | null;
  /**
   * For a refund: the hash the host node gave the payment. The row's own hash
   * is the marker the payment carries, because a keysend cannot be pinned to a
   * hash of ours — so this is null until the node's answer, or a lookup,
   * reveals it.
   */
  nodeHash?: string | null;
}

interface Runtime {
  lease: Lease;
  /** paymentHash → hold-invoice preimage. Never leaves this process. */
  preimages: Map<string, string>;
  meta: Map<string, PaymentMeta>;
  policy: EndPolicy | null;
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
  renewKey: string | null;
  renewPromise: Promise<RenewLeaseResponse> | null;
  /** A payment is in flight; a duplicate request joins it instead of paying twice. */
  paying: Promise<Lease> | null;
  /** A terminal transition is running; nothing else may touch this lease. */
  ending: boolean;
  latencies: number[];
  lastPersistedConsumed: number;
  lastPersistedLatencyAt: number;
  autoRenewFailedAt: number | null;
}

/** Thrown inside a transaction when an idempotency key has already been used. */
class ReplayError extends Error {
  constructor(readonly leaseId: string) {
    super('idempotent replay');
    this.name = 'ReplayError';
  }
}

export class LeaseManager {
  private readonly runtimes = new Map<string, Runtime>();
  private readonly converging = new Map<string, Promise<void>>();
  private hub: LeaseHubPort | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lastReconcileAt = 0;
  private reconcileRun: Promise<void> | null = null;

  constructor(
    private readonly config: Config,
    private readonly registry: DeviceRegistry,
    private readonly payments: PaymentPort,
    private readonly guard: SpendGuard | null = null,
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
   * freed — rather than resumed on faith. A lease that was already ending is
   * not restarted: it simply carries on converging, which is what the previous
   * process would have done.
   */
  async recoverOnBoot(): Promise<void> {
    run('DELETE FROM spend_reservations');
    run(`UPDATE leases SET state=CASE WHEN end_policy IN ('settle','settle-refund') THEN 'settling' ELSE 'refunding' END
      WHERE state IN ('settled','refunded','failed') AND EXISTS
      (SELECT 1 FROM payments p WHERE p.lease_id=leases.id AND p.status IN ('pending','escrowed','unresolved'))`);
    run('UPDATE devices SET current_lease_id = NULL');
    const rows = all<LeaseRow>(
      `SELECT * FROM leases WHERE state NOT IN ('settled', 'refunded', 'failed') ORDER BY created_at`,
    );
    for (const row of rows) {
      const rt = this.loadRuntime(row.id);
      if (!rt) continue;
      if (ENDING_STATES.includes(rt.lease.state)) {
        rt.ending = true;
        rt.policy = rt.policy ?? (rt.lease.state === 'refunding' ? 'refund-all' : 'settle');
        this.releaseDevice(rt);
        await this.converge(rt);
        continue;
      }
      if (rt.lease.state === 'requested' || rt.lease.state === 'invoiced') {
        await this.abortInternal(rt, 'the server restarted before the invoice was paid');
      } else {
        await this.failSafeInternal(rt, 'the server restarted while the lease was live');
      }
    }
  }

  /**
   * Ask the nodes about every open payment right now, instead of waiting for
   * the next pass. Used by tests and by an operator who wants to see whether a
   * stuck lease has moved. A pass that is already running is awaited first, so
   * this always observes the state *after* it.
   */
  async reconcileNow(): Promise<void> {
    if (this.reconcileRun) await this.reconcileRun.catch(() => undefined);
    await this.reconcile();
  }

  // ── Reads ────────────────────────────────────────────────────────────────

  getLease(leaseId: string): Lease | null {
    const live = this.runtimes.get(leaseId);
    if (live) return live.lease;
    const row = one<LeaseRow>('SELECT * FROM leases WHERE id = ?', leaseId);
    if (!row) return null;
    const hydrated = this.hydrate(row);
    this.decorate(hydrated.lease, hydrated.meta, hydrated.policy);
    return hydrated.lease;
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
      author: this.guard?.displayName(lease.renterId) ?? this.config.renterName,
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

  renewalPayment(leaseId: string, actor: LeaseActor, key: string): LeasePayment | null {
    const rt = this.mustRuntime(leaseId);
    this.assertOwner(rt, actor);
    const row = one<{ payment_hash: string | null }>(
      "SELECT payment_hash FROM idempotency_keys WHERE renter_id=? AND scope='renew' AND key=? AND lease_id=?",
      actor.renterId,
      key,
      leaseId,
    );
    return rt.lease.payments.find((payment) => payment.paymentHash === row?.payment_hash) ?? null;
  }

  async createLease(
    request: CreateLeaseRequest,
    actor: LeaseActor,
    opts: LeaseActionOptions = {},
  ): Promise<CreateLeaseResponse> {
    const paymentPort = this.paymentContext(actor);
    const key = opts.idempotencyKey ?? null;
    const fingerprint = JSON.stringify({
      deviceId: request.deviceId,
      seconds: request.seconds,
      autoRenew: Boolean(request.autoRenew),
      budget: request.autoRenewBudgetShannons ?? null,
    });
    const validateReplay = () => {
      if (!key) return;
      const recorded = one<{ request_json: string | null }>(
        "SELECT request_json FROM idempotency_keys WHERE renter_id=? AND scope='create' AND key=?",
        actor.renterId,
        key,
      );
      if (recorded?.request_json && recorded.request_json !== fingerprint)
        throw new LeaseError(409, 'This reservation key was used for a different request.');
    };
    validateReplay();
    const replayed = this.recallIdempotency(actor, 'create', key);
    if (replayed) {
      const existing = this.getLease(replayed);
      if (existing) return describeCreated(existing);
    }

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

    const readiness = await paymentPort.readiness();
    if (!readiness.ready) throw new LeaseError(503, 'the payment plane is not ready', readiness.note);

    const pricePerSecond = BigInt(pricing.pricePerSecondShannons);
    const amount = pricePerSecond * BigInt(seconds);
    const route = await paymentPort.quoteRoute(amount);
    if (
      actor.wallet?.mode === 'browser' &&
      (!request.autoRenewBudgetShannons || BigInt(request.autoRenewBudgetShannons) < BigInt(route.totalShannons))
    ) {
      throw new LeaseError(402, 'Set a session budget that covers this block and its routing fee limit.');
    }
    // The shared wallet is capped: refuse before an invoice exists, so a renter
    // can never be asked to pay for a block they are not allowed to buy.
    this.guard?.assertWithinCap(actor, amount, BigInt(route.feeShannons ?? '0'));

    const id = `lease_${crypto.randomBytes(8).toString('hex')}`;
    const now = Date.now();
    const lease: Lease = {
      id,
      deviceId: device.id,
      renterId: actor.renterId,
      wallet: actor.wallet ?? { mode: 'guest' },
      state: 'requested',
      pricePerSecondShannons: pricing.pricePerSecondShannons,
      purchasedSeconds: 0,
      consumedSeconds: 0,
      totalShannons: '0',
      settledShannons: '0',
      payments: [],
      moneyPending: false,
      owedShannons: '0',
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
      meta: new Map(),
      policy: null,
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
      renewKey: null,
      renewPromise: null,
      paying: null,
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
    // The idempotency key is claimed in the same transaction, so two identical
    // retries cannot both create a lease.
    try {
      transaction(() => {
        if (key) {
          validateReplay();
          const existing = this.recallIdempotency(actor, 'create', key);
          if (existing) throw new ReplayError(existing);
        }
        const fresh = this.registry.get(device.id);
        if (!fresh) throw new LeaseError(404, 'unknown device', `no device with id ${device.id}`);
        if (fresh.currentLeaseId) {
          throw new LeaseError(409, 'device is leased', `lease ${fresh.currentLeaseId} holds it`);
        }
        if (fresh.status !== 'available') {
          throw new LeaseError(409, `device is ${fresh.status}`, 'the agent must be connected and heartbeating');
        }
        this.guard?.assertWithinCap(actor, amount, BigInt(route.feeShannons ?? '0'));
        run(
          'INSERT INTO spend_reservations (id, renter_id, amount_shannons) VALUES (?, ?, ?)',
          id + ':initial',
          actor.renterId,
          (amount + BigInt(route.feeShannons ?? '0')).toString(),
        );
        this.insertLease(lease);
        this.registry.setCurrentLease(device.id, id);
        this.rememberIdempotency(actor, 'create', key, id);
        if (key)
          run(
            "UPDATE idempotency_keys SET request_json=? WHERE renter_id=? AND scope='create' AND key=? AND lease_id=?",
            fingerprint,
            actor.renterId,
            key,
            id,
          );
      });
    } catch (err) {
      if (err instanceof ReplayError) {
        const existing = this.getLease(err.leaseId);
        if (existing) return describeCreated(existing);
      }
      throw err;
    }
    this.runtimes.set(id, rt);

    let escrow: EscrowInvoice;
    try {
      escrow = await paymentPort.createEscrow({
        amountShannons: amount,
        blockSeconds: seconds,
        description: `Aperture ${id} · ${device.manifest.name} · ${seconds}s`,
      });
    } catch (err) {
      run('DELETE FROM spend_reservations WHERE id = ?', id + ':initial');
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
    rt.meta.set(escrow.paymentHash, {
      kind: 'lease',
      intent: null,
      granted: false,
      attempts: 0,
      lastAttemptAt: null,
      preimage: escrow.preimage,
    });
    lease.payments.push(payment);
    if (
      rt.ending ||
      lease.endedAt !== null ||
      lease.state !== 'requested' ||
      this.registry.get(lease.deviceId)?.currentLeaseId !== lease.id
    ) {
      transaction(() => {
        rt.ending = true;
        rt.policy ??= 'abort';
        rt.meta.get(payment.paymentHash)!.intent = 'cancel';
        payment.status = 'unresolved';
        lease.state = rt.policy === 'settle' || rt.policy === 'settle-refund' ? 'settling' : 'refunding';
        this.refreshMoney(rt);
        this.persistPayment(rt, payment);
        this.persist(rt);
        run('DELETE FROM spend_reservations WHERE id = ?', id + ':initial');
      });
      await this.converge(rt);
      throw new LeaseError(409, 'The reservation ended before the invoice was ready.');
    }
    lease.state = 'invoiced';
    rt.payDeadline = now + this.config.payWindowMs;
    this.refreshMoney(rt);
    transaction(() => {
      this.persist(rt);
      this.persistPayment(rt, payment);
      run('DELETE FROM spend_reservations WHERE id = ?', id + ':initial');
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
   *
   * A duplicate request joins the payment already in flight instead of paying
   * a second time, and a lease that has already locked is returned as it is.
   */
  async payLease(leaseId: string, actor: LeaseActor, opts: LeaseActionOptions = {}): Promise<Lease> {
    const rt = this.mustRuntime(leaseId);
    this.assertOwner(rt, actor);
    if (rt.paying) return rt.paying;
    const state = rt.lease.state;
    if (state === 'escrowed' || state === 'active') return rt.lease;
    if (rt.ending || state !== 'invoiced') {
      throw new LeaseError(409, `the lease is ${state}`, 'only an invoiced lease can be paid');
    }
    const payment = rt.lease.payments.find((p) => p.status === 'pending');
    if (!payment) throw new LeaseError(409, 'this lease has no unpaid invoice');

    const work = this.runPay(rt, payment, actor).finally(() => {
      rt.paying = null;
    });
    rt.paying = work;
    return work;
  }

  private async runPay(rt: Runtime, payment: LeasePayment, actor: LeaseActor): Promise<Lease> {
    const leaseId = rt.lease.id;
    const readiness = await this.paymentsFor(rt).readiness();
    if (!readiness.ready) throw new LeaseError(503, 'the payment plane is not ready', readiness.note);
    // Checked again here: the wallet is shared, and the cap counts money that
    // is locked, spent or unresolved — including this lease's earlier blocks.
    this.guard?.assertWithinCap(
      actor,
      BigInt(payment.amountShannons),
      BigInt(payment.feeShannons ?? '0'),
      payment.paymentHash,
    );

    rt.payDeadline = null;
    try {
      const outcome = await this.paymentsFor(rt).payEscrow(this.escrowFor(rt, payment));
      if (rt.ending || rt.lease.endedAt !== null) {
        await this.unwind(rt, payment);
        throw new LeaseError(409, 'The session ended while payment was being confirmed.');
      }
      payment.status = 'escrowed';
      if (outcome.feeShannons) payment.feeShannons = outcome.feeShannons;
      const meta = rt.meta.get(payment.paymentHash);
      if (meta) meta.granted = true;
      rt.lease.purchasedSeconds += payment.blockSeconds;
      rt.lease.totalShannons = addShannons(rt.lease.totalShannons, payment.amountShannons);
      rt.lease.state = 'escrowed';
      this.refreshMoney(rt);
      transaction(() => {
        this.persist(rt);
        this.persistPayment(rt, payment);
      });
      this.notify(rt);
    } catch (err) {
      // The HTLC may or may not have locked. Close the invoice and believe the
      // nodes, not the error: if the money moved anyway it is owed back.
      await this.unwind(rt, payment);
      await this.abortInternal(rt, `the payment did not lock: ${errorText(err)}`);
      throw err instanceof PaymentError ? err : new LeaseError(402, 'the payment could not be made', errorText(err));
    }

    if (!this.hub?.agentConnected(rt.lease.deviceId)) {
      await this.failSafeInternal(rt, 'the agent disconnected before the machine was granted');
      throw new LeaseError(409, 'the agent is not connected', 'the escrow is being unwound');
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
  async setAutoRenew(
    leaseId: string,
    actor: LeaseActor,
    autoRenew: boolean,
    budgetShannons: string | null,
  ): Promise<Lease> {
    const rt = this.mustRuntime(leaseId);
    this.assertOwner(rt, actor);
    if (rt.ending) throw new LeaseError(409, 'the lease is ending');
    if (TERMINAL_STATES.includes(rt.lease.state)) {
      throw new LeaseError(409, `the lease is ${rt.lease.state}`, 'only a live lease can change its renewal');
    }
    if (budgetShannons !== null && !/^\d+$/.test(budgetShannons)) {
      throw new LeaseError(400, 'the budget must be a whole number of shannons');
    }
    if (autoRenew && budgetShannons !== null && BigInt(budgetShannons) < BigInt(rt.lease.totalShannons)) {
      throw new LeaseError(400, 'the budget is already spent', `the lease has paid ${rt.lease.totalShannons} shannons`);
    }
    rt.lease.autoRenew = autoRenew;
    rt.lease.autoRenewBudgetShannons =
      budgetShannons ?? (rt.lease.wallet?.mode === 'browser' ? rt.lease.autoRenewBudgetShannons : null);
    rt.autoRenewFailedAt = null;
    this.persist(rt);
    this.notify(rt);
    return rt.lease;
  }

  async abortLease(leaseId: string, actor: LeaseActor, opts: LeaseActionOptions = {}): Promise<Lease> {
    const rt = this.mustRuntime(leaseId);
    this.assertOwner(rt, actor);
    const state = rt.lease.state;
    if (rt.ending || (state !== 'requested' && state !== 'invoiced')) {
      // A retried abort is not an error: it is the same request arriving twice.
      if (this.recallIdempotency(actor, 'abort', opts.idempotencyKey ?? null) === leaseId) return rt.lease;
      throw new LeaseError(409, `the lease is ${state}`, 'only an unpaid lease can be aborted');
    }
    this.rememberIdempotency(actor, 'abort', opts.idempotencyKey ?? null, leaseId);
    await this.abortInternal(rt, 'aborted by the renter');
    return rt.lease;
  }

  async renewLease(
    leaseId: string,
    actor: LeaseActor,
    seconds?: number,
    opts: { auto?: boolean; idempotencyKey?: string | null; expectedPurchasedSeconds?: number } = {},
  ): Promise<RenewLeaseResponse> {
    const rt = this.mustRuntime(leaseId);
    this.assertOwner(rt, actor);
    const key = opts.idempotencyKey ?? null;
    if (rt.renewing) {
      // The same request again: wait for the renewal that is already running.
      if (key && rt.renewKey === key && rt.renewPromise) {
        const existing = one<{ request_json: string | null }>(
          "SELECT request_json FROM idempotency_keys WHERE renter_id=? AND scope='renew' AND key=?",
          actor.renterId,
          key,
        );
        if (existing?.request_json && existing.request_json !== JSON.stringify({ seconds: seconds ?? null }))
          throw new LeaseError(409, 'This renewal key was already used for another duration.');
        return rt.renewPromise;
      }
      throw new LeaseError(409, 'a renewal is already in flight');
    }
    if (rt.ending) throw new LeaseError(409, 'the lease is ending');
    if (rt.lease.state !== 'active') {
      throw new LeaseError(409, `the lease is ${rt.lease.state}`, 'only an active lease can be renewed');
    }
    if (key) {
      const replayed = this.recallIdempotency(actor, 'renew', key);
      if (replayed && replayed !== leaseId)
        throw new LeaseError(409, 'This renewal request belongs to another session.');
      if (replayed === leaseId) {
        const payload = one<{ request_json: string | null }>(
          "SELECT request_json FROM idempotency_keys WHERE renter_id = ? AND scope = 'renew' AND key = ?",
          actor.renterId,
          key,
        );
        if (payload?.request_json && payload.request_json !== JSON.stringify({ seconds: seconds ?? null }))
          throw new LeaseError(409, 'This renewal key was already used for another duration.');
        const saved = one<{ payment_hash: string | null }>(
          "SELECT payment_hash FROM idempotency_keys WHERE renter_id = ? AND scope = 'renew' AND key = ?",
          actor.renterId,
          key,
        );
        const attempt = rt.lease.payments.find((p) => p.paymentHash === saved?.payment_hash);
        if (attempt && ['failed', 'cancelled'].includes(attempt.status))
          throw new LeaseError(402, 'The previous renewal was not charged. Start a new renewal to try again.');
        if (attempt)
          return {
            lease: rt.lease,
            invoiceAddress: attempt.invoiceAddress,
            amountShannons: attempt.amountShannons,
            blockSeconds: attempt.blockSeconds,
            route: {
              hops: attempt.route ?? [],
              feeShannons: attempt.feeShannons ?? '0',
              totalShannons: (BigInt(attempt.amountShannons) + BigInt(attempt.feeShannons ?? '0')).toString(),
              feeIsCap: rt.lease.wallet?.mode === 'browser',
            },
          };
        if (!saved?.payment_hash && !payload?.request_json) return describeRenewed(rt.lease);
      }
    }

    if (opts.expectedPurchasedSeconds !== undefined && opts.expectedPurchasedSeconds !== rt.lease.purchasedSeconds) {
      throw new LeaseError(409, 'This time block has already been renewed. Refresh the session.');
    }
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

    if (key)
      transaction(() => {
        const payload = JSON.stringify({ seconds: seconds ?? null });
        const claimed = one<{ lease_id: string; request_json: string | null }>(
          "SELECT lease_id, request_json FROM idempotency_keys WHERE renter_id = ? AND scope = 'renew' AND key = ?",
          actor.renterId,
          key,
        );
        if (
          claimed &&
          (claimed.lease_id !== leaseId || (claimed.request_json !== null && claimed.request_json !== payload))
        )
          throw new LeaseError(409, 'This renewal key was already used for another request.');
        if (!claimed) {
          this.rememberIdempotency(actor, 'renew', key, leaseId);
          run(
            "UPDATE idempotency_keys SET request_json = ? WHERE renter_id = ? AND scope = 'renew' AND key = ? AND lease_id = ?",
            payload,
            actor.renterId,
            key,
            leaseId,
          );
        }
      });
    rt.renewing = true;
    rt.renewStartedAt = Date.now();
    rt.renewKey = key;
    const work = (async () => {
      const readiness = await this.paymentsFor(rt).readiness();
      if (!readiness.ready) throw new LeaseError(503, 'the payment plane is not ready', readiness.note);
      const route = await this.paymentsFor(rt).quoteRoute(amount);
      if (rt.ending || rt.lease.state !== 'active') throw new LeaseError(409, 'The session has ended.');
      if (rt.lease.autoRenewBudgetShannons !== null) {
        const fees = rt.lease.payments
          .filter((p) => p.blockSeconds > 0 && !['failed', 'cancelled'].includes(p.status))
          .reduce((n, p) => n + BigInt(p.feeShannons ?? '0'), 0n);
        if (
          BigInt(rt.lease.totalShannons) + fees + amount + BigInt(route.feeShannons) >
          BigInt(rt.lease.autoRenewBudgetShannons)
        ) {
          throw new LeaseError(402, 'The session budget is exhausted.');
        }
      }
      transaction(() => {
        this.guard?.assertWithinCap(actor, amount, BigInt(route.feeShannons ?? '0'));
        run(
          'INSERT INTO spend_reservations (id, renter_id, amount_shannons) VALUES (?, ?, ?)',
          leaseId + ':renew',
          actor.renterId,
          (amount + BigInt(route.feeShannons)).toString(),
        );
      });
      return this.runRenew(rt, device.manifest.name, blockSeconds, amount, route, actor, key);
    })()
      .then((response) => {
        this.rememberIdempotency(actor, 'renew', key, leaseId);
        return response;
      })
      .finally(() => {
        run('DELETE FROM spend_reservations WHERE id = ?', leaseId + ':renew');
        rt.renewing = false;
        rt.renewStartedAt = null;
        rt.renewKey = null;
        rt.renewPromise = null;
      });
    rt.renewPromise = work;
    return work;
  }

  private async runRenew(
    rt: Runtime,
    deviceName: string,
    blockSeconds: number,
    amount: bigint,
    route: RoutePreview,
    actor: LeaseActor,
    key: string | null,
  ): Promise<RenewLeaseResponse> {
    const leaseId = rt.lease.id;
    let attempt: LeasePayment | null = null;
    try {
      const escrow = await this.paymentsFor(rt).createEscrow({
        amountShannons: amount,
        blockSeconds,
        description: `Aperture ${leaseId} renewal · ${deviceName} · ${blockSeconds}s`,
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
      rt.meta.set(escrow.paymentHash, {
        kind: 'lease',
        intent: null,
        granted: false,
        attempts: 0,
        lastAttemptAt: null,
        preimage: escrow.preimage,
      });
      rt.lease.payments.push(payment);
      if (
        rt.ending ||
        rt.lease.endedAt !== null ||
        rt.lease.state !== 'active' ||
        this.registry.get(rt.lease.deviceId)?.currentLeaseId !== leaseId
      ) {
        transaction(() => {
          rt.ending = true;
          rt.policy ??= 'settle-refund';
          rt.meta.get(payment.paymentHash)!.intent = 'cancel';
          payment.status = 'unresolved';
          rt.lease.state = rt.policy === 'settle' || rt.policy === 'settle-refund' ? 'settling' : 'refunding';
          this.refreshMoney(rt);
          this.persistPayment(rt, payment);
          this.persist(rt);
        });
        await this.converge(rt);
        throw new LeaseError(409, 'The session ended before the renewal invoice was ready.');
      }
      this.refreshMoney(rt);
      transaction(() => {
        this.persistPayment(rt, payment);
        this.rememberIdempotency(actor, 'renew', key, leaseId);
        if (key)
          run(
            "UPDATE idempotency_keys SET payment_hash = ? WHERE renter_id = ? AND scope = 'renew' AND key = ? AND lease_id = ?",
            payment.paymentHash,
            actor.renterId,
            key,
            leaseId,
          );
        run('DELETE FROM spend_reservations WHERE id = ?', leaseId + ':renew');
      });
      this.notify(rt);

      const outcome = await this.paymentsFor(rt).payEscrow(this.escrowFor(rt, payment));
      if (rt.ending || rt.lease.endedAt !== null) {
        await this.unwind(rt, payment);
        throw new LeaseError(409, 'The session ended while payment was being confirmed.');
      }
      payment.status = 'escrowed';
      if (outcome.feeShannons) payment.feeShannons = outcome.feeShannons;
      const meta = rt.meta.get(payment.paymentHash);
      if (meta) meta.granted = true;
      rt.lease.purchasedSeconds += blockSeconds;
      rt.lease.totalShannons = addShannons(rt.lease.totalShannons, payment.amountShannons);
      const base = Math.max(rt.lease.expiresAt ?? Date.now(), Date.now());
      rt.lease.expiresAt = base + blockSeconds * 1000;
      rt.lease.route = route;
      this.refreshMoney(rt);
      transaction(() => {
        this.persist(rt);
        this.persistPayment(rt, payment);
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
      // The attempt is unwound the same way any other payment is — and if the
      // money reached the host anyway, it is owed back rather than forgotten.
      if (attempt) {
        await this.unwind(rt, attempt);
        this.refreshMoney(rt);
        this.persist(rt);
        this.notify(rt);
      }
      throw err instanceof PaymentError ? err : new LeaseError(402, 'the renewal could not be paid', errorText(err));
    }
  }

  async releaseLease(leaseId: string, actor: LeaseActor, opts: LeaseActionOptions = {}): Promise<Lease> {
    const rt = this.mustRuntime(leaseId);
    this.assertOwner(rt, actor);
    const state = rt.lease.state;
    if (rt.ending || TERMINAL_STATES.includes(state)) {
      if (this.recallIdempotency(actor, 'release', opts.idempotencyKey ?? null) === leaseId) return rt.lease;
      throw new LeaseError(409, `the lease is ${state}`);
    }
    if (state !== 'active') {
      throw new LeaseError(409, `the lease is ${state}`, 'only an active lease can be released');
    }
    this.rememberIdempotency(actor, 'release', opts.idempotencyKey ?? null, leaseId);
    this.beginEnding(rt, 'settle-refund', 'released by the renter');
    this.hub?.revoke(rt.lease.deviceId, leaseId, 'released');
    // Control is over, so the machine is free now. The money may still be open,
    // and the lease says so until it is not.
    this.releaseDevice(rt);
    await this.converge(rt);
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
    this.beginEnding(rt, 'settle', 'the purchased time ran out');
    // `expired` is persisted on its own so the transition is visible, then the
    // block that was being consumed settles: the machine was delivering.
    rt.lease.state = 'expired';
    this.persist(rt);
    this.notify(rt);
    this.hub?.revoke(rt.lease.deviceId, rt.lease.id, 'expired');
    this.releaseDevice(rt);
    await this.converge(rt);
  }

  private async failSafeInternal(rt: Runtime, reason: string): Promise<void> {
    if (rt.ending || TERMINAL_STATES.includes(rt.lease.state)) return;
    this.beginEnding(rt, 'refund-all', reason);
    this.hub?.revoke(rt.lease.deviceId, rt.lease.id, reason);
    this.releaseDevice(rt);
    await this.converge(rt);
  }

  private async abortInternal(rt: Runtime, reason: string): Promise<void> {
    if (rt.ending || TERMINAL_STATES.includes(rt.lease.state)) return;
    this.beginEnding(rt, 'abort', reason);
    await this.converge(rt);
  }

  /**
   * Stop delivering and record how the money will be resolved. The lease is
   * *not* finalised here: that happens in `converge`, and only once every
   * payment has an answer the nodes agree with.
   */
  private beginEnding(rt: Runtime, policy: EndPolicy, reason: string): void {
    rt.ending = true;
    this.freezeMeter(rt);
    rt.policy = policy;
    rt.payDeadline = null;
    rt.lease.endReason = reason;
    rt.lease.state = policy === 'settle' || policy === 'settle-refund' ? 'settling' : 'refunding';
    this.persist(rt);
    this.notify(rt);
  }

  // ── Internals: converging the money ──────────────────────────────────────

  /** One convergence at a time per lease; a second caller waits for the first. */
  private converge(rt: Runtime): Promise<void> {
    const leaseId = rt.lease.id;
    const inflight = this.converging.get(leaseId);
    if (inflight) return inflight;
    const work = this.runConverge(rt).finally(() => {
      this.converging.delete(leaseId);
    });
    this.converging.set(leaseId, work);
    return work;
  }

  private async runConverge(rt: Runtime): Promise<void> {
    const policy = rt.policy;
    if (!policy) return;
    await this.resolveInvoices(rt, policy, false);
    await this.convergeRefunds(rt, policy);
    this.refreshMoney(rt);
    this.persist(rt);
    this.notify(rt);
    this.maybeFinalize(rt, policy);
  }

  /**
   * Drive every open invoice to an outcome the nodes confirm.
   *
   * The intent is written to the row *before* the call, so a crash leaves
   * behind what the machine was trying to do. An answer that never came leaves
   * the row `unresolved`; the next pass re-reads the invoice and the payment
   * and either acts again or accepts what the nodes already did.
   */
  private async resolveInvoices(rt: Runtime, policy: EndPolicy | null, live: boolean): Promise<void> {
    const lease = rt.lease;
    const consumed = Math.floor(lease.consumedSeconds);
    let offset = 0;

    for (const payment of lease.payments) {
      const meta = rt.meta.get(payment.paymentHash);
      if (!meta || meta.kind !== 'lease') continue;
      const granted = meta.granted;
      const withinBlock = granted ? Math.min(Math.max(consumed - offset, 0), payment.blockSeconds) : 0;
      if (granted) offset += payment.blockSeconds;
      if (payment.status === 'settled' || payment.status === 'cancelled' || payment.status === 'failed') continue;
      if (live && (payment.status !== 'unresolved' || granted)) continue;

      const preimage = rt.preimages.get(payment.paymentHash) ?? meta.preimage;
      const settleThis = !live && (policy === 'settle' || policy === 'settle-refund') && withinBlock > 0;
      const intent: 'settle' | 'cancel' = settleThis && preimage ? 'settle' : 'cancel';

      // A node that is not answering is not asked again in a tight loop.
      const wait = meta.lastAttemptAt === null ? 0 : meta.lastAttemptAt + backoffMs(meta.attempts) - Date.now();
      if (wait > 0) continue;

      meta.intent = intent;
      meta.attempts += 1;
      meta.lastAttemptAt = Date.now();
      this.persistPayment(rt, payment);

      const outcome =
        intent === 'settle' && preimage
          ? await this.paymentsFor(rt).settle(payment.paymentHash, preimage)
          : await this.paymentsFor(rt).cancel(payment.paymentHash);
      this.applyOutcome(rt, payment, intent, outcome);
      this.persistPayment(rt, payment);
    }
  }

  /**
   * Close an invoice whose block was never handed over, recording what the
   * machine tried to do before it acts and believing the nodes afterwards.
   */
  private async unwind(rt: Runtime, payment: LeasePayment): Promise<void> {
    const meta = rt.meta.get(payment.paymentHash);
    if (meta) {
      meta.intent = 'cancel';
      meta.attempts += 1;
      meta.lastAttemptAt = Date.now();
    }
    this.persistPayment(rt, payment);
    const outcome = await this.paymentsFor(rt).cancel(payment.paymentHash);
    this.applyOutcome(rt, payment, 'cancel', outcome);
    this.persistPayment(rt, payment);
  }

  /**
   * Turn an operation's answer into a payment row. Only three facts can be
   * recorded: the money moved, the money did not move, or nobody knows yet.
   */
  private applyOutcome(rt: Runtime, payment: LeasePayment, intent: 'settle' | 'cancel', outcome: PaymentOutcome): void {
    if (outcome.ok) {
      payment.status = intent === 'settle' ? 'settled' : 'cancelled';
      payment.note = outcome.note;
      payment.resolvedAt = Date.now();
      if (outcome.feeShannons) payment.feeShannons = outcome.feeShannons;
      return;
    }
    if (outcome.settled) {
      // We asked for one thing and the money went the other way. Recording it
      // as settled is what makes the refund owed; hiding it would be theft.
      payment.status = 'settled';
      payment.note = outcome.note ?? 'the money reached the host anyway';
      payment.resolvedAt = Date.now();
      return;
    }
    if (outcome.unresolved) {
      payment.status = 'unresolved';
      payment.note = outcome.note ?? 'the outcome is not known yet';
      payment.resolvedAt = undefined;
      return;
    }
    // A definite failure: nothing was charged, so the block is not owed.
    payment.status = 'cancelled';
    payment.note = outcome.note ?? 'nothing was charged';
    payment.resolvedAt = Date.now();
  }

  /**
   * Refund what the host owes, and only ever believe a refund the host node
   * confirms.
   *
   * A refund row is keyed by the marker its payment carries, not by a hash the
   * node accepts — FNN refuses a keysend with a payment hash of our choosing.
   * The node's own hash is therefore unknown until its answer (or a lookup by
   * marker) reveals it, and a lost reply is recovered by searching the node's
   * payments for the marker. Only a node that answers "no payment carries this
   * marker", once the attempt can no longer still be landing, is read as "the
   * refund never started" and replaced by a fresh attempt.
   */
  private async convergeRefunds(rt: Runtime, policy: EndPolicy | null): Promise<void> {
    const lease = rt.lease;
    const refunds = lease.payments.filter((p) => rt.meta.get(p.paymentHash)?.kind === 'refund');

    let confirmed = 0n;
    let inFlight = 0n;
    let lastAttemptAt = 0;
    for (const refund of refunds) {
      const meta = rt.meta.get(refund.paymentHash);
      if (meta) lastAttemptAt = Math.max(lastAttemptAt, meta.lastAttemptAt ?? 0);
      if (refund.status === 'settled') {
        confirmed += BigInt(refund.amountShannons);
        continue;
      }
      if (refund.status === 'failed') continue;

      let nodeHash = meta?.nodeHash ?? null;
      if (!nodeHash) {
        const found = await this.paymentsFor(rt).findRefund(refund.paymentHash);
        if (found) {
          nodeHash = found.paymentHash;
          if (meta) meta.nodeHash = nodeHash;
          this.persistPayment(rt, refund);
        } else if (found === undefined) {
          // The node could not be read, so nothing may be concluded.
          inFlight += BigInt(refund.amountShannons);
          this.persistPayment(rt, refund);
          continue;
        } else {
          // Absence is not proof that a timed-out keysend cannot still land.
          // Keep its marker open until the node exposes a definitive outcome.
          inFlight += BigInt(refund.amountShannons);
          this.persistPayment(rt, refund);
          continue;
        }
      }

      const state = await this.awaitRefund(rt, nodeHash);
      if (state?.status === 'Success') {
        refund.status = 'settled';
        refund.resolvedAt = Date.now();
        refund.note = 'refund sent';
        if (state.feeShannons) refund.feeShannons = state.feeShannons;
        confirmed += BigInt(refund.amountShannons);
      } else if (state?.status === 'Failed') {
        refund.status = 'failed';
        refund.resolvedAt = Date.now();
        refund.note = state.failedError ?? 'the refund payment failed';
      } else {
        // In flight, or the node could not be read: leave it open.
        inFlight += BigInt(refund.amountShannons);
      }
      this.persistPayment(rt, refund);
    }
    if (inFlight > 0n) return;

    const owed = owedFor(lease, rt.meta, policy);
    const remaining = owed - confirmed;
    if (remaining <= 0n) return;
    // Back-off grows with the number of attempts this lease has already made,
    // not with the counter inside one row, so a node that keeps refusing is not
    // hammered: 1 s, 2 s, 4 s … and then once every ten minutes.
    if (lastAttemptAt > 0 && Date.now() - lastAttemptAt < refundBackoffMs(refunds.length)) return;

    const marker = refundHashFor(lease.id, refunds.length);
    const refund: LeasePayment = {
      paymentHash: marker,
      invoiceAddress: '',
      amountShannons: remaining.toString(),
      blockSeconds: 0,
      status: 'unresolved',
      createdAt: Date.now(),
      note: 'refund started, not yet confirmed',
    };
    rt.meta.set(marker, {
      kind: 'refund',
      intent: 'refund',
      granted: false,
      attempts: 1,
      lastAttemptAt: Date.now(),
      preimage: null,
      nodeHash: null,
    });
    lease.payments.push(refund);
    // Written before the call: a crash must not lose the attempt.
    this.persistPayment(rt, refund);

    const start = await this.paymentsFor(rt).startRefund({ amountShannons: remaining, marker });
    const meta = rt.meta.get(marker);
    if (meta) {
      meta.attempts += 1;
      meta.lastAttemptAt = Date.now();
      meta.nodeHash = start.paymentHash ?? null;
      this.persistPayment(rt, refund);
    }
    if (!start.started && !start.unknown) {
      refund.status = 'failed';
      refund.resolvedAt = Date.now();
      refund.note = start.note ?? 'the refund could not be started';
    } else if (start.paymentHash) {
      const state = await this.awaitRefund(rt, start.paymentHash);
      if (state?.status === 'Success') {
        refund.status = 'settled';
        refund.resolvedAt = Date.now();
        refund.note = 'refund sent';
        if (state.feeShannons) refund.feeShannons = state.feeShannons;
      } else if (state?.status === 'Failed') {
        refund.status = 'failed';
        refund.resolvedAt = Date.now();
        refund.note = state.failedError ?? 'the refund payment failed';
      } else {
        refund.status = 'unresolved';
        refund.note = start.note ?? 'the refund is in flight and not yet confirmed';
      }
    } else {
      // Started, or may have started, and the node's hash is not known yet:
      // the next pass looks the marker up instead of sending anything again.
      refund.status = 'unresolved';
      refund.note = start.note ?? 'the refund is in flight and not yet confirmed';
    }
    this.persistPayment(rt, refund);
  }

  /**
   * Wait, briefly, for a refund the host node is still sending. Bounded on
   * purpose: a refund that has not confirmed by the time this returns stays
   * `unresolved`, and the lease says so instead of claiming it was paid.
   */
  private async awaitRefund(
    rt: Runtime,
    paymentHash: string,
    budgetMs = REFUND_WAIT_MS,
  ): Promise<PaymentState | null | undefined> {
    const deadline = Date.now() + budgetMs;
    for (;;) {
      const state = await this.paymentsFor(rt).refundState(paymentHash);
      if (state === null || state === undefined) return state;
      if (state.status === 'Success' || state.status === 'Failed') return state;
      if (Date.now() >= deadline) return state;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  /** The lease may only end once nothing about its money is open. */
  private maybeFinalize(rt: Runtime, policy: EndPolicy): void {
    const lease = rt.lease;
    this.refreshMoney(rt);
    if (lease.moneyPending) return;
    const terminal: LeaseState = policy === 'abort' ? 'failed' : policy === 'refund-all' ? 'refunded' : 'settled';
    if (lease.state === terminal) return;
    lease.state = terminal;
    lease.endedAt = lease.endedAt ?? Date.now();
    this.freeDevice(rt);
    this.persist(rt);
    this.notify(rt);
  }

  private releaseDevice(rt: Runtime): void {
    // Only this lease may release the machine: an older lease's late cleanup
    // must never clear the reservation of the lease that replaced it.
    this.registry.releaseLease(rt.lease.deviceId, rt.lease.id);
  }

  private freeDevice(rt: Runtime): void {
    this.releaseDevice(rt);
    rt.payDeadline = null;
    rt.grantDeadline = null;
    rt.streamDeadline = null;
  }

  // ── Internals: the clock ─────────────────────────────────────────────────

  private tick(): void {
    const now = Date.now();
    if (now - this.lastReconcileAt >= RECONCILE_MS) {
      this.lastReconcileAt = now;
      void this.reconcile();
    }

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

      if (lease.wallet?.mode !== 'browser' && lease.autoRenew && !rt.renewing && lease.expiresAt !== null) {
        const remaining = lease.expiresAt - now;
        if (remaining <= this.config.autoRenewLeadSeconds * 1000) {
          const backedOff = rt.autoRenewFailedAt !== null && now - rt.autoRenewFailedAt < AUTO_RENEW_BACKOFF_MS;
          if (!backedOff) {
            void this.autoRenew(rt).catch((err: unknown) => {
              rt.autoRenewFailedAt = Date.now();
              this.hub?.renterError(lease.id, `automatic renewal failed: ${errorText(err)}`);
            });
          }
        }
      }
    }
  }

  /** An automatic renewal acts as the renter, so it needs a live token. */
  private async autoRenew(rt: Runtime): Promise<void> {
    const actor = this.guard?.actorFor(rt.lease.renterId) ?? null;
    if (!actor) throw new LeaseError(403, 'the renter token for this lease is no longer valid');
    await this.renewLease(rt.lease.id, actor, undefined, { auto: true });
  }

  /**
   * Ask the nodes about every lease whose money is still open. This is what
   * turns "we do not know" into an answer — after a timeout, after a failed
   * refund, and after a restart.
   */
  private reconcile(): Promise<void> {
    if (this.reconcileRun) return this.reconcileRun;
    const work = this.runReconcile().finally(() => {
      this.reconcileRun = null;
    });
    this.reconcileRun = work;
    return work;
  }

  private async runReconcile(): Promise<void> {
    try {
      const rows = all<{ id: string }>(
        `SELECT id FROM leases WHERE state NOT IN ('settled', 'refunded', 'failed') ORDER BY created_at`,
      );
      for (const { id } of rows) {
        const rt = this.runtimes.get(id) ?? this.loadRuntime(id);
        if (!rt) continue;
        if (!this.needsWork(rt)) continue;
        if (rt.ending) {
          await this.converge(rt);
        } else {
          // A live lease only has loose ends: a renewal whose payment is
          // unresolved, or money the host owes back for a block never granted.
          await this.resolveInvoices(rt, null, true);
          await this.convergeRefunds(rt, null);
          this.refreshMoney(rt);
          this.persist(rt);
          this.notify(rt);
        }
      }
    } catch (err) {
      console.error('[leases] reconciliation failed', err);
    }
  }

  private needsWork(rt: Runtime): boolean {
    for (const payment of rt.lease.payments) {
      const meta = rt.meta.get(payment.paymentHash);
      if (!meta) continue;
      if (meta.kind === 'refund') {
        if (payment.status === 'unresolved' || payment.status === 'pending') return true;
        continue;
      }
      if (rt.ending) {
        if (payment.status === 'pending' || payment.status === 'escrowed' || payment.status === 'unresolved') {
          return true;
        }
      } else if (payment.status === 'unresolved' && !meta.granted) {
        return true;
      }
    }
    if (rt.lease.owedShannons !== '0') return true;
    return false;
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

  // ── Internals: money on the wire ─────────────────────────────────────────

  /** Recompute the figures that must never be stale: settled, owed, pending. */
  private refreshMoney(rt: Runtime): void {
    this.decorate(rt.lease, rt.meta, rt.policy);
  }

  private decorate(lease: Lease, meta: Map<string, PaymentMeta>, policy: EndPolicy | null): void {
    let settled = 0n;
    let open = 0n;
    let refunded = 0n;
    for (const payment of lease.payments) {
      const entry = meta.get(payment.paymentHash);
      const kind = entry?.kind ?? (payment.blockSeconds === 0 ? 'refund' : 'lease');
      if (kind === 'refund') {
        if (payment.status === 'settled') refunded += BigInt(payment.amountShannons);
        if (payment.status === 'unresolved') open += BigInt(payment.amountShannons);
        continue;
      }
      if (payment.status === 'settled') settled += BigInt(payment.amountShannons);
      if (payment.status === 'pending' || payment.status === 'escrowed' || payment.status === 'unresolved') {
        open += BigInt(payment.amountShannons);
      }
    }
    lease.settledShannons = settled.toString();
    const owed = owedFor(lease, meta, policy) - refunded;
    lease.owedShannons = (owed > 0n ? owed : 0n).toString();
    lease.moneyPending = open > 0n || lease.owedShannons !== '0';
  }

  // ── Internals: idempotency ───────────────────────────────────────────────

  private recallIdempotency(actor: LeaseActor, scope: string, key: string | null): string | null {
    if (!key) return null;
    const row = one<IdempotencyRow>(
      'SELECT * FROM idempotency_keys WHERE renter_id = ? AND scope = ? AND key = ?',
      actor.renterId,
      scope,
      key,
    );
    return row?.lease_id ?? null;
  }

  private rememberIdempotency(actor: LeaseActor, scope: string, key: string | null, leaseId: string): void {
    if (!key) return;
    run(
      `INSERT INTO idempotency_keys (renter_id, scope, key, lease_id, created_at)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT (renter_id, scope, key) DO NOTHING`,
      actor.renterId,
      scope,
      key,
      leaseId,
      Date.now(),
    );
  }

  // ── Internals: persistence ───────────────────────────────────────────────

  private insertLease(lease: Lease): void {
    run(
      `INSERT INTO leases (
         id, device_id, renter_id, state, price_per_second_shannons, purchased_seconds, consumed_seconds,
         total_shannons, settled_shannons, created_at, started_at, expires_at, ended_at, end_reason,
         end_policy, route_json, auto_renew, auto_renew_budget_shannons, median_latency_ms
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      null,
      lease.route ? JSON.stringify(lease.route) : null,
      lease.autoRenew ? 1 : 0,
      lease.autoRenewBudgetShannons,
      lease.medianLatencyMs,
    );
    run('UPDATE leases SET wallet_json = ? WHERE id = ?', JSON.stringify(lease.wallet ?? { mode: 'guest' }), lease.id);
  }

  private persist(rt: Runtime): void {
    const lease = rt.lease;
    run(
      `UPDATE leases SET
         state = ?, purchased_seconds = ?, consumed_seconds = ?, total_shannons = ?, settled_shannons = ?,
         started_at = ?, expires_at = ?, ended_at = ?, end_reason = ?, end_policy = ?, route_json = ?,
         auto_renew = ?, auto_renew_budget_shannons = ?, median_latency_ms = ?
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
      rt.policy,
      lease.route ? JSON.stringify(lease.route) : null,
      lease.autoRenew ? 1 : 0,
      lease.autoRenewBudgetShannons,
      lease.medianLatencyMs,
      lease.id,
    );
  }

  private persistPayment(rt: Runtime, payment: LeasePayment): void {
    const meta = rt.meta.get(payment.paymentHash);
    run(
      `INSERT INTO payments (
         payment_hash, lease_id, kind, invoice_address, amount_shannons, block_seconds, status,
         fee_shannons, route_json, created_at, resolved_at, note, preimage, intent, granted, attempts,
         last_attempt_at, node_hash
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(payment_hash) DO UPDATE SET
         status = excluded.status,
         fee_shannons = excluded.fee_shannons,
         resolved_at = excluded.resolved_at,
         note = excluded.note,
         intent = excluded.intent,
         granted = excluded.granted,
         attempts = excluded.attempts,
         last_attempt_at = excluded.last_attempt_at, node_hash = excluded.node_hash`,
      payment.paymentHash,
      rt.lease.id,
      meta?.kind ?? 'lease',
      payment.invoiceAddress,
      payment.amountShannons,
      payment.blockSeconds,
      payment.status,
      payment.feeShannons ?? null,
      payment.route ? JSON.stringify(payment.route) : null,
      payment.createdAt,
      payment.resolvedAt ?? null,
      payment.note ?? null,
      meta?.preimage ?? null,
      meta?.intent ?? null,
      meta?.granted ? 1 : 0,
      meta?.attempts ?? 0,
      meta?.lastAttemptAt ?? null,
      meta?.nodeHash ?? null,
    );
  }

  private hydrate(row: LeaseRow): {
    lease: Lease;
    meta: Map<string, PaymentMeta>;
    preimages: Map<string, string>;
    policy: EndPolicy | null;
  } {
    const payments = all<PaymentRow>('SELECT * FROM payments WHERE lease_id = ? ORDER BY created_at', row.id);
    const lease = this.toLease(row, payments);
    const meta = new Map<string, PaymentMeta>();
    const preimages = new Map<string, string>();
    for (const payment of payments) {
      meta.set(payment.payment_hash, {
        kind: payment.kind === 'refund' ? 'refund' : 'lease',
        intent: (payment.intent as PaymentMeta['intent']) ?? null,
        granted: payment.granted === 1,
        attempts: payment.attempts ?? 0,
        lastAttemptAt: payment.last_attempt_at ?? null,
        nodeHash: payment.node_hash ?? null,
        preimage: payment.preimage ?? null,
      });
      if (payment.preimage) preimages.set(payment.payment_hash, payment.preimage);
    }
    const policy = (row.end_policy as EndPolicy | null) ?? null;
    this.decorate(lease, meta, policy);
    return { lease, meta, preimages, policy };
  }

  private loadRuntime(leaseId: string): Runtime | null {
    const row = one<LeaseRow>('SELECT * FROM leases WHERE id = ?', leaseId);
    if (!row) return null;
    const { lease, meta, preimages, policy } = this.hydrate(row);
    const rt: Runtime = {
      lease,
      preimages,
      meta,
      policy,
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
      renewKey: null,
      renewPromise: null,
      paying: null,
      ending: ENDING_STATES.includes(lease.state),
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
      wallet: row.wallet_json ? JSON.parse(row.wallet_json) : { mode: 'guest' },
      state: row.state as LeaseState,
      pricePerSecondShannons: row.price_per_second_shannons,
      purchasedSeconds: row.purchased_seconds,
      consumedSeconds: row.consumed_seconds,
      totalShannons: row.total_shannons,
      settledShannons: row.settled_shannons,
      payments: payments.map(toLeasePayment),
      moneyPending: false,
      owedShannons: '0',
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

  private paymentContext(actor: LeaseActor): PaymentPort {
    return this.payments.forActor?.(actor) ?? this.payments;
  }

  private paymentsFor(rt: Runtime): PaymentPort {
    return this.paymentContext({
      renterId: rt.lease.renterId,
      displayName: '',
      spendCapShannons: null,
      wallet: rt.lease.wallet,
    });
  }

  private assertOwner(rt: Runtime, actor: LeaseActor): void {
    if (rt.lease.renterId !== actor.renterId) {
      throw new LeaseError(403, 'that lease belongs to another renter');
    }
  }

  private runtimeForDevice(deviceId: string): Runtime | null {
    const device = this.registry.get(deviceId);
    const leaseId = device?.currentLeaseId;
    if (!leaseId) return null;
    return this.runtimes.get(leaseId) ?? null;
  }

  private escrowFor(rt: Runtime, payment: LeasePayment): EscrowInvoice {
    const preimage = rt.preimages.get(payment.paymentHash) ?? rt.meta.get(payment.paymentHash)?.preimage ?? null;
    if (!preimage) throw new LeaseError(409, 'the escrow secret is missing for this invoice');
    return {
      paymentHash: payment.paymentHash,
      maxFeeShannons: BigInt(payment.feeShannons ?? '0'),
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
    if (rt) return rt.meta.get(paymentHash)?.kind === 'refund';
    const row = one<{ kind: string }>('SELECT kind FROM payments WHERE payment_hash = ?', paymentHash);
    return row?.kind === 'refund';
  }

  private notify(rt: Runtime): void {
    this.hub?.leaseUpdated(rt.lease);
  }
}

/**
 * What the host owes the renter, in shannons, from the blocks that actually
 * reached it. A block that is not settled yet contributes nothing: the refund
 * grows when a block settles late, and a new attempt covers the difference.
 */
function owedFor(lease: Lease, meta: Map<string, PaymentMeta>, policy: EndPolicy | null): bigint {
  const consumed = Math.floor(lease.consumedSeconds);
  const price = BigInt(lease.pricePerSecondShannons || '0');
  let offset = 0;
  let owed = 0n;
  for (const payment of lease.payments) {
    const entry = meta.get(payment.paymentHash);
    if (!entry || entry.kind !== 'lease') continue;
    const withinBlock = entry.granted ? Math.min(Math.max(consumed - offset, 0), payment.blockSeconds) : 0;
    if (entry.granted) offset += payment.blockSeconds;
    if (payment.status !== 'settled') continue;
    if (!entry.granted) {
      // Paid for time that was never handed over: every shannon is owed back.
      owed += BigInt(payment.amountShannons);
      continue;
    }
    if (policy === 'refund-all' || policy === 'abort') {
      // The machine failed, so even the delivered part is not owed to the host.
      owed += BigInt(payment.amountShannons);
      continue;
    }
    if (policy === 'settle-refund') {
      owed += price * BigInt(Math.max(0, payment.blockSeconds - withinBlock));
    }
  }
  return owed;
}

/** A refund's payment hash: stable per lease and attempt, so retries are safe. */
function refundHashFor(leaseId: string, attempt: number): string {
  return `0x${crypto.createHash('sha256').update(`aperture-refund:${leaseId}:${attempt}`).digest('hex')}`;
}

/** Exponential back-off, capped at a minute, so a broken node is not hammered. */
function backoffMs(attempts: number): number {
  if (attempts <= 0) return 0;
  return Math.min(60_000, 1_000 * 2 ** Math.min(attempts - 1, 6));
}

/**
 * Back-off before a *new* refund attempt, counted across every attempt the
 * lease has made. It grows to a minute and then settles at ten, so a refund
 * the node keeps refusing is retried without filling the lease with rows.
 */
function refundBackoffMs(attemptsSoFar: number): number {
  if (attemptsSoFar <= 0) return 0;
  return Math.min(600_000, 1_000 * 2 ** Math.min(attemptsSoFar - 1, 9));
}

function describeCreated(lease: Lease): CreateLeaseResponse {
  const payment = lease.payments.find((p) => p.blockSeconds > 0);
  return {
    lease,
    invoiceAddress: payment?.invoiceAddress ?? '',
    amountShannons: payment?.amountShannons ?? '0',
    blockSeconds: payment?.blockSeconds ?? 0,
    route: lease.route,
  };
}

function describeRenewed(lease: Lease): RenewLeaseResponse {
  return {
    lease,
    invoiceAddress: '',
    amountShannons: '0',
    blockSeconds: 0,
    route: lease.route,
  };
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
