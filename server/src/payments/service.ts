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
import { channelStateName, type Channel, type Hex } from '../fiber/fnn.js';
import { bigIntToHex, hexToBigInt, scriptToAddress } from '../fiber/ckb-address.js';
import {
  cancelHoldInvoice,
  createHoldInvoice,
  keysend,
  settleHoldInvoice,
  waitForInvoiceStatus,
  waitForPaymentStatus,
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

export interface PaymentOutcome {
  ok: boolean;
  feeShannons?: string;
  note?: string;
}

export interface RefundOutcome {
  sent: boolean;
  paymentHash?: string;
  feeShannons?: string;
  note?: string;
}

const STATUS_CACHE_MS = 2_000;
const INVOICE_EXPIRY_SECS = 300;
/** The relay charges 1000 ppm per hop; 1% leaves room without being a blank cheque. */
const FEE_CAP_DIVISOR = 100n;
const FEE_CAP_FLOOR = 100_000n;

export class PaymentService {
  private pubkeys: Map<NodeId, string> | null = null;
  private statusCache: { at: number; status: NetworkStatus } | null = null;

  constructor(private readonly wallet: RenterWallet) {}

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
        timeoutMs: 30_000,
      });
      status = waited.status;
    } catch (err) {
      throw new PaymentError('impossible', 'the escrow never locked', errorText(err));
    }
    if (status !== 'Received') {
      throw new PaymentError('impossible', `the escrow did not lock (invoice is ${status})`);
    }

    const payment = await this.wallet.payment(invoice.paymentHash).catch(() => null);
    if (payment?.status === 'Failed') {
      throw new PaymentError('impossible', `the renter payment failed: ${payment.failedError ?? 'unknown reason'}`);
    }
    return { ok: true, feeShannons: payment?.feeShannons };
  }

  /** Reveal the preimage: the machine delivered, so the host claims the funds. */
  async settle(paymentHash: Hex, preimage: Hex): Promise<PaymentOutcome> {
    try {
      await settleHoldInvoice(this.host(), { paymentHash, preimage });
    } catch (err) {
      return { ok: false, note: `settle_invoice failed: ${errorText(err)}` };
    }
    const payment = await waitForPaymentStatus(this.renter(), paymentHash, ['Success', 'Failed'], {
      intervalMs: 300,
      timeoutMs: 20_000,
    }).catch(() => null);
    if (payment?.status === 'Success') {
      return { ok: true, feeShannons: hexToBigInt(payment.fee ?? '0x0').toString() };
    }
    return { ok: false, note: `renter payment is ${payment?.status ?? 'unresolved'} after settling` };
  }

  /** Cancel the invoice: pending HTLCs unwind and the renter is not charged. */
  async cancel(paymentHash: Hex): Promise<PaymentOutcome> {
    try {
      await cancelHoldInvoice(this.host(), paymentHash);
    } catch (err) {
      // An invoice that is already cancelled or paid cannot be cancelled again;
      // that is not a failure of the refund, it is a race we lost.
      return { ok: false, note: `cancel_invoice failed: ${errorText(err)}` };
    }
    const payment = await waitForPaymentStatus(this.renter(), paymentHash, ['Failed', 'Success'], {
      intervalMs: 300,
      timeoutMs: 20_000,
    }).catch(() => null);
    if (!payment) return { ok: true, note: 'no renter payment to unwind' };
    if (payment.status === 'Failed') return { ok: true };
    return { ok: false, note: `renter payment is ${payment.status} after cancelling` };
  }

  /** Pro-rata refund for unused seconds: a keysend from the host node back to the renter. */
  async refundUnused(amountShannons: bigint): Promise<RefundOutcome> {
    if (amountShannons <= 0n) return { sent: false, note: 'nothing to refund' };
    const target = await this.wallet.nodePubkey();
    let paymentHash: string;
    try {
      const started = await keysend(this.host(), {
        targetPubkey: target,
        amountShannons,
        timeoutSecs: 30,
        maxFeeShannons: feeCap(amountShannons),
      });
      paymentHash = started.payment_hash;
    } catch (err) {
      return { sent: false, note: `keysend could not start: ${errorText(err)}` };
    }
    const final = await waitForPaymentStatus(this.host(), paymentHash, ['Success', 'Failed'], {
      intervalMs: 400,
      timeoutMs: 30_000,
    }).catch(() => null);
    if (final?.status === 'Success') {
      return { sent: true, paymentHash, feeShannons: hexToBigInt(final.fee ?? '0x0').toString() };
    }
    return {
      sent: false,
      paymentHash,
      note: final?.failed_error ?? 'the refund payment did not complete',
    };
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
