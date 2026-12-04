/**
 * Lease-scoped escrow over the Fiber Network.
 *
 * One lease block is one hold invoice created on the **host** node and paid by
 * the **renter** node through the **relay**:
 *
 *   quote   → build_router (explicit hops renter → relay → host) + dry-run fee
 *   invoice → new_invoice on the host node, payment_hash only
 *   pay     → send_payment from the renter node; the HTLC locks
 *   confirm → get_invoice on the host node reports `Received`
 *   settle  → settle_invoice with the preimage we generated (machine delivered)
 *   cancel  → cancel_invoice; the HTLC unwinds and the renter is not charged
 *   refund  → keysend from the host node for unused seconds
 *
 * Two rules this module exists to enforce:
 *
 *   1. **An answer that never came is not an answer.** Every operation that
 *      moves money reports one of three things: it worked, it definitively
 *      did not, or *we do not know yet*. The third is `unresolved` and is
 *      never treated as a result — the lease state machine keeps the money
 *      open and asks the nodes again.
 *   2. **The nodes are the source of truth.** After any failure or timeout the
 *      outcome is re-read from `get_invoice` on the host and `get_payment` on
 *      the renter, so a lost reply cannot turn a settled payment into a refund
 *      or a cancelled one into a charge.
 *
 * Preimages live in this process and in the database. They are never logged,
 * never returned by the API, and never included in an error message.
 */
import type { NetworkChannel, NetworkNode, NetworkStatus, RouteHop, RoutePreview } from '@aperture/shared';
import {
  ACTIVE_PROFILE,
  CKB_NETWORK,
  CKB_RPC_URL,
  FIBER_CURRENCY,
  NODES,
  NODE_IDS,
  PROFILE,
  client,
  type NodeId,
} from '../fiber/nodes.js';
import {
  FnnRpcError,
  channelStateName,
  type Channel,
  type Hex,
  type InvoiceStatus,
  type PaymentResult,
} from '../fiber/fnn.js';
import { bigIntToHex, hexToBigInt, scriptToAddress } from '../fiber/ckb-address.js';
import {
  REFUND_RECORD_KEY,
  cancelHoldInvoice,
  createHoldInvoice,
  keysend,
  normaliseHex,
  refundMarkerOf,
  settleHoldInvoice,
  waitForInvoiceStatus,
} from '../fiber/payments.js';
import type { RenterWallet } from './wallet.js';

/** Why a payment could not be made. Maps onto 402 / 503 at the HTTP edge. */
export class PaymentError extends Error {
  constructor(
    readonly kind: 'impossible' | 'unavailable',
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'PaymentError';
  }
}

export interface EscrowInvoice {
  paymentHash: Hex;
  /** Hold-invoice secret. Never serialise this. */
  preimage: Hex;
  invoiceAddress: string;
  amountShannons: bigint;
  blockSeconds: number;
  description: string;
  createdAt: number;
}

/**
 * The result of an operation that moves money.
 *
 * `ok` is the happy path. `unresolved` means the outcome is not known yet and
 * the caller must keep the money open. `settled` means the money reached the
 * host even though we asked for something else — a cancel that lost a race,
 * for instance — which the caller has to refund rather than forget.
 */
export interface PaymentOutcome {
  ok: boolean;
  unresolved?: boolean;
  settled?: boolean;
  feeShannons?: string;
  note?: string;
}

export type InvoiceState = InvoiceStatus;

export interface PaymentState {
  status: 'Created' | 'Inflight' | 'Success' | 'Failed';
  feeShannons: string;
  failedError: string | null;
}

export interface RefundStart {
  /** The hash the host node gave the payment, when the answer revealed it. */
  paymentHash: Hex | null;
  /** True when a payment for this marker exists or may exist on the host node. */
  started: boolean;
  /** False only when the node definitely refused: no payment was created. */
  unknown: boolean;
  note?: string;
}

/** A refund the host node holds, found again by the marker it carries. */
export interface RefundFound {
  paymentHash: Hex;
  state: PaymentState;
}

/** What the lease state machine needs from the payment plane. */
export interface PaymentPort {
  readiness(): Promise<{ ready: boolean; note: string }>;
  quoteRoute(amountShannons: bigint): Promise<RoutePreview>;
  createEscrow(opts: { amountShannons: bigint; blockSeconds: number; description: string }): Promise<EscrowInvoice>;
  payEscrow(invoice: EscrowInvoice): Promise<PaymentOutcome>;
  settle(paymentHash: Hex, preimage: Hex): Promise<PaymentOutcome>;
  cancel(paymentHash: Hex): Promise<PaymentOutcome>;
  invoiceState(paymentHash: Hex): Promise<InvoiceState | null>;
  paymentState(paymentHash: Hex): Promise<PaymentState | null>;
  /**
   * Start a pro-rata refund. The marker travels in the payment's custom
   * records, because a keysend cannot be pinned to a hash of our choosing.
   */
  startRefund(opts: { amountShannons: bigint; marker: Hex }): Promise<RefundStart>;
  /**
   * The host's view of a refund. `undefined` means the node could not be read,
   * `null` means it answered that no such payment exists.
   */
  refundState(paymentHash: Hex): Promise<PaymentState | null | undefined>;
  /**
   * Find the refund the host node holds for a marker. `null` means the node
   * answered and holds no payment with that marker; `undefined` means it could
   * not be read, so nothing may be concluded.
   */
  findRefund(marker: Hex): Promise<RefundFound | null | undefined>;
}

const STATUS_CACHE_MS = 2_000;
const INVOICE_EXPIRY_SECS = 300;
/** The relay charges 1000 ppm per hop; 1% leaves room without being a blank cheque. */
const FEE_CAP_DIVISOR = 100n;
const FEE_CAP_FLOOR = 100_000n;
const DEFAULT_OP_TIMEOUT_MS = 30_000;

export class PaymentService implements PaymentPort {
  private pubkeys: Map<NodeId, string> | null = null;
  private statusCache: { at: number; status: NetworkStatus } | null = null;
  private readonly opTimeoutMs: number;

  constructor(
    private readonly wallet: RenterWallet,
    opts: { opTimeoutMs?: number } = {},
  ) {
    this.opTimeoutMs = opts.opTimeoutMs ?? DEFAULT_OP_TIMEOUT_MS;
  }

  private host() {
    return client('host');
  }

  private renter() {
    return client('renter');
  }

  private relay() {
    return client('relay');
  }

  // ── Node identity ────────────────────────────────────────────────────────

  /** Pubkeys are stable for the life of a node, so they are fetched once. */
  async nodePubkeys(): Promise<Map<NodeId, string>> {
    if (this.pubkeys) return this.pubkeys;
    const entries = await Promise.all(
      NODE_IDS.map(async (id) => [id, (await client(id).nodeInfo()).pubkey] as const),
    );
    this.pubkeys = new Map(entries);
    return this.pubkeys;
  }

  // ── Quote ────────────────────────────────────────────────────────────────

  /**
   * The route a lease payment will take, with the real per-hop amounts.
   *
   * `build_router` needs the full hop list (a target-only list fails with
   * "no path found"), so the topology is stated explicitly: renter → relay →
   * host. Each hop's amount is what that hop *receives*; the difference
   * between the first and the last hop is the routing fee the relay keeps.
   */
  async quoteRoute(amountShannons: bigint): Promise<RoutePreview> {
    const keys = await this.nodePubkeys();
    const renter = keys.get('renter');
    const relayKey = keys.get('relay');
    const hostKey = keys.get('host');
    if (!renter || !relayKey || !hostKey) throw new PaymentError('unavailable', 'payment nodes are not identified');
    const nameOf = (pubkey: string): string => {
      for (const [id, key] of keys) if (key === pubkey) return id;
      return `${pubkey.slice(0, 8)}…`;
    };

    let hops: Awaited<ReturnType<ReturnType<typeof client>['buildRouter']>>['router_hops'];
    try {
      const built = await this.renter().buildRouter({
        amount: bigIntToHex(amountShannons),
        hops_info: [{ pubkey: relayKey }, { pubkey: hostKey }],
      });
      hops = built.router_hops;
    } catch (err) {
      throw new PaymentError('impossible', 'no route from the renter node to the host node', errorText(err));
    }
    if (!hops || hops.length === 0) {
      throw new PaymentError('impossible', 'the renter node found no route to the host node');
    }

    const first = hops[0]!;
    const last = hops[hops.length - 1]!;
    const total = hexToBigInt(first.amount_received);
    const delivered = hexToBigInt(last.amount_received);
    const fee = total - delivered;

    // The dry run is the doc's fee check and a cheap proof that the payment
    // plane would accept this amount right now. A mismatch means the route and
    // the node's fee policy disagree, so it is worth a line in the log.
    try {
      const dry = await this.renter().sendPayment({
        target_pubkey: hostKey,
        amount: bigIntToHex(amountShannons),
        keysend: true,
        dry_run: true,
      });
      const dryFee = hexToBigInt(dry.fee ?? '0x0');
      if (dryFee !== fee) {
        console.warn(`[payments] quoted fee ${fee} differs from dry-run fee ${dryFee}; using the routed fee`);
      }
    } catch (err) {
      console.warn(`[payments] dry-run fee check failed: ${errorText(err)}`);
    }

    const routeHops: RouteHop[] = [
      { pubkey: renter, name: 'renter', amountShannons: total.toString() },
      ...hops.map((hop) => ({
        pubkey: hop.target,
        name: nameOf(hop.target),
        amountShannons: hexToBigInt(hop.amount_received).toString(),
        channelOutpoint: hop.channel_outpoint,
      })),
    ];

    return { hops: routeHops, feeShannons: fee.toString(), totalShannons: total.toString() };
  }

  // ── Escrow ───────────────────────────────────────────────────────────────

  async createEscrow(opts: {
    amountShannons: bigint;
    blockSeconds: number;
    description: string;
  }): Promise<EscrowInvoice> {
    try {
      const invoice = await createHoldInvoice(this.host(), {
        amountShannons: opts.amountShannons,
        currency: FIBER_CURRENCY,
        description: opts.description,
        expirySecs: INVOICE_EXPIRY_SECS,
      });
      return {
        paymentHash: invoice.paymentHash,
        preimage: invoice.preimage,
        invoiceAddress: invoice.invoiceAddress,
        amountShannons: opts.amountShannons,
        blockSeconds: opts.blockSeconds,
        description: opts.description,
        createdAt: Date.now(),
      };
    } catch (err) {
      throw new PaymentError('unavailable', 'the host node could not issue a hold invoice', errorText(err));
    }
  }

  /**
   * Instruct the renter wallet to pay, then wait until the host node reports
   * the invoice as `Received` — the only evidence that counts as escrow.
   */
  async payEscrow(invoice: EscrowInvoice): Promise<PaymentOutcome> {
    try {
      await this.wallet.payInvoice(invoice.invoiceAddress, {
        timeoutSecs: invoice.blockSeconds + 120,
        maxFeeShannons: feeCap(invoice.amountShannons),
      });
    } catch (err) {
      throw new PaymentError('impossible', 'the renter wallet could not pay the invoice', errorText(err));
    }

    let status: string;
    try {
      const waited = await waitForInvoiceStatus(this.host(), invoice.paymentHash, ['Received', 'Cancelled', 'Expired'], {
        intervalMs: 300,
        timeoutMs: Math.min(this.opTimeoutMs, 30_000),
      });
      status = waited.status;
    } catch (err) {
      throw new PaymentError('impossible', 'the escrow never locked', errorText(err));
    }
    if (status !== 'Received') {
      throw new PaymentError('impossible', `the escrow did not lock (invoice is ${status})`);
    }

    const payment = await this.paymentState(invoice.paymentHash);
    if (payment?.status === 'Failed') {
      throw new PaymentError('impossible', `the renter payment failed: ${payment.failedError ?? 'unknown reason'}`);
    }
    return { ok: true, ...(payment?.feeShannons ? { feeShannons: payment.feeShannons } : {}) };
  }

  /** Reveal the preimage: the machine delivered, so the host claims the funds. */
  async settle(paymentHash: Hex, preimage: Hex): Promise<PaymentOutcome> {
    try {
      await withTimeout(
        settleHoldInvoice(this.host(), { paymentHash, preimage }),
        this.opTimeoutMs,
        'settle_invoice',
      );
    } catch (err) {
      // The call may have landed before the answer was lost, so the outcome is
      // read from the nodes rather than assumed from the error.
      return this.readSettlement(paymentHash, `settle_invoice did not answer: ${errorText(err)}`);
    }
    return this.readSettlement(paymentHash);
  }

  /** Cancel the invoice: pending HTLCs unwind and the renter is not charged. */
  async cancel(paymentHash: Hex): Promise<PaymentOutcome> {
    try {
      await withTimeout(cancelHoldInvoice(this.host(), paymentHash), this.opTimeoutMs, 'cancel_invoice');
    } catch (err) {
      return this.readCancellation(paymentHash, `cancel_invoice did not answer: ${errorText(err)}`);
    }
    return this.readCancellation(paymentHash);
  }

  // ── Reading the truth back from the nodes ────────────────────────────────

  /** The host's view of a hold invoice, or null when it cannot be read. */
  async invoiceState(paymentHash: Hex): Promise<InvoiceState | null> {
    try {
      const invoice = await withTimeout(this.host().getInvoice(paymentHash), this.opTimeoutMs, 'get_invoice');
      return (invoice.status ?? null) as InvoiceState | null;
    } catch {
      return null;
    }
  }

  /** The renter's view of a payment it started, or null when there is none. */
  async paymentState(paymentHash: Hex): Promise<PaymentState | null> {
    try {
      return toPaymentState(await withTimeout(this.renter().getPayment(paymentHash), this.opTimeoutMs, 'get_payment'));
    } catch {
      return null;
    }
  }

  /**
   * The host's view of a refund it sent. `null` means the node answered and has
   * no such payment; `undefined` means the node could not be read at all, so
   * the caller must keep the money open.
   */
  async refundState(paymentHash: Hex): Promise<PaymentState | null | undefined> {
    try {
      return toPaymentState(await withTimeout(this.host().getPayment(paymentHash), this.opTimeoutMs, 'get_payment'));
    } catch (err) {
      return err instanceof FnnRpcError ? null : undefined;
    }
  }

  private async readSettlement(paymentHash: Hex, unknownNote?: string): Promise<PaymentOutcome> {
    const payment = await this.paymentState(paymentHash);
    if (payment?.status === 'Success') return { ok: true, ...(payment.feeShannons ? { feeShannons: payment.feeShannons } : {}) };
    if (payment?.status === 'Failed') {
      return { ok: false, note: `the renter payment failed, so nothing was charged: ${payment.failedError ?? 'unknown reason'}` };
    }
    const invoice = await this.invoiceState(paymentHash);
    // FNN reports a settled hold invoice as `Paid`.
    if (invoice === 'Paid') return { ok: true, note: 'the host reports the invoice paid' };
    if (invoice === 'Cancelled' || invoice === 'Expired') return { ok: false, note: `the invoice is ${invoice}` };
    return { ok: false, unresolved: true, note: unknownNote ?? 'the settlement is not confirmed yet' };
  }

  private async readCancellation(paymentHash: Hex, unknownNote?: string): Promise<PaymentOutcome> {
    const invoice = await this.invoiceState(paymentHash);
    if (invoice === 'Paid') {
      return { ok: false, settled: true, note: 'the invoice had already been paid, so the money is the host\'s' };
    }
    if (invoice === 'Cancelled' || invoice === 'Expired') return { ok: true };
    const payment = await this.paymentState(paymentHash);
    if (payment?.status === 'Failed') return { ok: true };
    if (payment?.status === 'Success') {
      return { ok: false, settled: true, note: 'the renter payment succeeded, so the money is the host\'s' };
    }
    if (invoice === null && payment === null && !unknownNote) {
      // Nothing was ever locked and nothing is in flight: an unpaid invoice is
      // simply closed.
      return { ok: true, note: 'no payment was ever in flight' };
    }
    return { ok: false, unresolved: true, note: unknownNote ?? 'the cancellation is not confirmed yet' };
  }

  // ── Refunds ──────────────────────────────────────────────────────────────

  /**
   * Start a pro-rata refund: a keysend from the host node back to the renter.
   *
   * FNN refuses to pin a keysend to a payment hash, so the attempt is
   * identified by the marker it carries instead. The node creates the payment
   * record before it answers, which is what makes a lost reply recoverable:
   * the marker is looked up in `list_payments` before anything is concluded
   * from the error.
   */
  async startRefund(opts: { amountShannons: bigint; marker: Hex }): Promise<RefundStart> {
    if (opts.amountShannons <= 0n) {
      return { paymentHash: null, started: false, unknown: false, note: 'nothing to refund' };
    }
    const target = await this.wallet.nodePubkey();
    try {
      const sent = await withTimeout(
        keysend(this.host(), {
          targetPubkey: target,
          amountShannons: opts.amountShannons,
          customRecords: { [REFUND_RECORD_KEY]: opts.marker },
          timeoutSecs: 30,
          maxFeeShannons: feeCap(opts.amountShannons),
        }),
        this.opTimeoutMs,
        'send_payment (refund)',
      );
      return { paymentHash: sent.payment_hash, started: true, unknown: false };
    } catch (err) {
      const found = await this.findRefund(opts.marker);
      if (found) {
        // The node did create it; only the answer was lost.
        return {
          paymentHash: found.paymentHash,
          started: true,
          unknown: found.state.status === 'Created' || found.state.status === 'Inflight',
          ...(found.state.failedError ? { note: found.state.failedError } : {}),
        };
      }
      if (found === undefined) {
        // The node could not be read, so a payment may or may not exist.
        return {
          paymentHash: null,
          started: false,
          unknown: true,
          note: `the refund start could not be confirmed: ${errorText(err)}`,
        };
      }
      // The node holds no payment with this marker. A node that answered with
      // an error created nothing; a call that timed out or lost its connection
      // might still be on its way, and must not be replaced by a new attempt
      // until the caller is sure.
      const definite = err instanceof FnnRpcError || /HTTP \d{3}/.test(errorText(err));
      return {
        paymentHash: null,
        started: false,
        unknown: !definite,
        note: `the refund could not be started: ${errorText(err)}`,
      };
    }
  }

  /**
   * The refund the host node holds for a marker, if any.
   *
   * `list_payments` is the only way back to a keysend whose reply was lost:
   * the node picks the hash itself, so the marker in the payment's custom
   * records is what identifies it.
   */
  async findRefund(marker: Hex): Promise<RefundFound | null | undefined> {
    try {
      const listed = await withTimeout(this.host().listPayments(), this.opTimeoutMs, 'list_payments');
      const wanted = normaliseHex(marker);
      for (const payment of listed.payments ?? []) {
        const carried = refundMarkerOf(payment);
        if (carried && normaliseHex(carried) === wanted) {
          return { paymentHash: payment.payment_hash, state: toPaymentState(payment) };
        }
      }
      return null;
    } catch {
      return undefined;
    }
  }

  // ── Network status ───────────────────────────────────────────────────────

  async networkStatus(): Promise<NetworkStatus> {
    if (this.statusCache && Date.now() - this.statusCache.at < STATUS_CACHE_MS) {
      return this.statusCache.status;
    }

    const keys = await this.nodePubkeys().catch(() => new Map<NodeId, string>());
    const nameOf = (pubkey: string): string => {
      for (const [id, key] of keys) if (key === pubkey) return id;
      return `${pubkey.slice(0, 8)}…`;
    };
    const nodes: NetworkNode[] = [];
    const channels = new Map<string, NetworkChannel>();
    const problems: string[] = [];
    const disabled: string[] = [];

    for (const id of NODE_IDS) {
      const def = NODES[id];
      const node = client(id);
      try {
        const [info, peers, listed] = await Promise.all([
          node.nodeInfo(),
          node.listPeers().catch(() => ({ peers: [] })),
          node.listChannels(),
        ]);
        nodes.push({
          id,
          name: def.name,
          role: def.role,
          pubkey: info.pubkey,
          ckbAddress: scriptToAddress(info.default_funding_lock_script, CKB_NETWORK),
          peers: peers.peers.length,
          channels: listed.channels.length,
          onChainShannons: await onChainShannons(info.default_funding_lock_script),
        });
        for (const channel of listed.channels) {
          if (channels.has(channel.channel_id)) continue;
          channels.set(channel.channel_id, toNetworkChannel(id, channel, nameOf));
          if (!channel.enabled) disabled.push(channel.channel_id);
        }
      } catch (err) {
        problems.push(`${id} node is unreachable: ${errorText(err)}`);
      }
    }

    if (nodes.length < NODE_IDS.length) problems.push('not every node answered');
    if (channels.size < 2) problems.push('expected two channels (renter⇄relay, relay⇄host)');
    for (const channel of channels.values()) {
      if (channel.state !== 'ChannelReady') problems.push(`channel ${channel.channelId.slice(0, 10)}… is ${channel.state}`);
    }
    for (const id of disabled) problems.push(`channel ${id.slice(0, 10)}… is disabled`);
    // The route the product depends on must exist, not just "some channels".
    const pairs = new Set([...channels.values()].map((c) => [c.nodeA, c.nodeB].sort().join(':')));
    if (!pairs.has('relay:renter') || !pairs.has('host:relay')) {
      problems.push('the renter → relay → host path is incomplete');
    }

    const status: NetworkStatus = {
      profile: PROFILE,
      currency: FIBER_CURRENCY,
      chain: ACTIVE_PROFILE.chain,
      ckbRpcUrl: CKB_RPC_URL,
      nodes,
      channels: [...channels.values()],
      ready: problems.length === 0,
      note: problems.length === 0 ? 'all channels ready' : problems.join('; '),
    };
    this.statusCache = { at: Date.now(), status };
    return status;
  }

  async readiness(): Promise<{ ready: boolean; note: string }> {
    try {
      const status = await this.networkStatus();
      return { ready: status.ready, note: status.note };
    } catch (err) {
      return { ready: false, note: errorText(err) };
    }
  }

  /** Host-side client, used by the ledger checks and by tests. */
  get hostClient() {
    return this.host();
  }

  get relayClient() {
    return this.relay();
  }
}

function toPaymentState(result: PaymentResult): PaymentState {
  return {
    status: result.status,
    feeShannons: hexToBigInt(result.fee ?? '0x0').toString(),
    failedError: result.failed_error ?? null,
  };
}

/**
 * A payment call must never hold a lease open forever. The FNN client already
 * aborts its own request; this is the outer bound for a promise that never
 * settles at all.
 */
async function withTimeout<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function feeCap(amountShannons: bigint): bigint {
  const onePercent = amountShannons / FEE_CAP_DIVISOR;
  return onePercent > FEE_CAP_FLOOR ? onePercent : FEE_CAP_FLOOR;
}

function toNetworkChannel(
  localId: NodeId,
  channel: Channel,
  nameOf: (pubkey: string) => string,
): NetworkChannel {
  const local = hexToBigInt(channel.local_balance);
  const remote = hexToBigInt(channel.remote_balance);
  const offered = hexToBigInt(channel.offered_tlc_balance ?? '0x0');
  const received = hexToBigInt(channel.received_tlc_balance ?? '0x0');
  return {
    channelId: channel.channel_id,
    nodeA: localId,
    nodeB: nameOf(channel.pubkey),
    state: channelStateName(channel.state),
    aShannons: local.toString(),
    bShannons: remote.toString(),
    capacityShannons: (local + remote + offered + received).toString(),
  };
}

/** On-chain balance of a node's funding lock script, via the CKB indexer. */
async function onChainShannons(script: { code_hash: string; hash_type: string; args: string }): Promise<string> {
  try {
    const res = await fetch(CKB_RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'get_cells_capacity',
        params: [{ script, script_type: 'lock' }],
      }),
      signal: AbortSignal.timeout(5_000),
    });
    const body = (await res.json()) as { result?: { capacity?: string } };
    const capacity = body.result?.capacity;
    return capacity ? hexToBigInt(capacity).toString() : '0';
  } catch {
    // The indexer is a convenience for the network panel, never a dependency.
    return '0';
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
