/**
 * Fiber Network Node (FNN) JSON-RPC client.
 *
 * Method names, parameter names and hex encodings follow the official RPC
 * documentation of FNN v0.10.x:
 *   https://github.com/nervosnetwork/fiber/blob/v0.10.1/crates/fiber-lib/src/rpc/README.md
 *
 * Notable conventions:
 *   - params are passed positionally: `params: [ { ... } ]`
 *   - u64 / u128 values are hex strings ("0x..."), amounts are in shannons
 *   - peers are addressed by `pubkey` (hex, compressed secp256k1) since v0.8
 */

export type Hex = string;

export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

export class FnnRpcError extends Error {
  constructor(
    public readonly method: string,
    public readonly rpc: RpcError,
  ) {
    super(`fnn ${method}: ${rpc.message}${rpc.data ? ` (${JSON.stringify(rpc.data)})` : ''}`);
    this.name = 'FnnRpcError';
  }
}

export interface NodeInfo {
  version: string;
  commit_hash: string;
  pubkey: string;
  features: string[];
  node_name: string | null;
  addresses: string[];
  chain_hash: Hex;
  open_channel_auto_accept_min_ckb_funding_amount: Hex;
  auto_accept_channel_ckb_funding_amount: Hex;
  default_funding_lock_script: { code_hash: Hex; hash_type: string; args: Hex };
  tlc_expiry_delta: Hex;
  tlc_min_value: Hex;
  tlc_fee_proportional_millionths: Hex;
  channel_count: Hex;
  pending_channel_count: Hex;
  peers_count: Hex;
  synced_to_graph: boolean | null;
}

/**
 * A CKB out-point as FNN serialises it on the wire: 32 bytes of `tx_hash`
 * followed by a 4-byte little-endian output index, hex encoded (72 chars).
 * Every RPC that names a channel outpoint (`list_channels`, `graph_channels`,
 * `build_router` hops, `hop_hints`) uses this string form — verified against
 * FNN v0.10.1 at runtime and against the upstream `fiber-js` types.
 */
export type OutPointHex = Hex;

export interface OutPoint {
  tx_hash: Hex;
  index: number;
}

export function parseOutpoint(outpoint: OutPointHex): OutPoint {
  const hex = outpoint.startsWith('0x') ? outpoint.slice(2) : outpoint;
  if (hex.length !== 72) throw new Error(`unexpected outpoint length: ${outpoint}`);
  const indexLe = (hex.slice(64).match(/../g) ?? []).reverse().join('');
  return { tx_hash: `0x${hex.slice(0, 64)}`, index: parseInt(indexLe, 16) };
}

export function formatOutpoint(outpoint: OutPoint): OutPointHex {
  const be = outpoint.index.toString(16).padStart(8, '0');
  const le = (be.match(/../g) ?? []).reverse().join('');
  return `0x${outpoint.tx_hash.replace(/^0x/, '')}${le}`;
}

export interface Channel {
  channel_id: Hex;
  is_public: boolean;
  is_acceptor: boolean;
  is_one_way: boolean;
  /** Funding outpoint; null until the funding transaction is confirmed. */
  channel_outpoint: OutPointHex | null;
  pubkey: string;
  funding_udt_type_script: unknown | null;
  state: { state_name?: string; state_flags?: string; state?: string; flags?: number } | string;
  local_balance: Hex;
  offered_tlc_balance: Hex;
  remote_balance: Hex;
  received_tlc_balance: Hex;
  pending_tlcs: unknown[];
  latest_commitment_transaction_hash?: Hex | null;
  created_at: Hex;
  enabled: boolean;
  tlc_expiry_delta: Hex;
  tlc_fee_proportional_millionths: Hex;
  shutdown_transaction_hash?: Hex | null;
}

export interface PeerInfo {
  pubkey: string;
  address: string;
}

export type PaymentStatus = 'Created' | 'Inflight' | 'Success' | 'Failed';
export type InvoiceStatus = 'Open' | 'Cancelled' | 'Expired' | 'Received' | 'Paid';

export interface PaymentSessionRoute {
  nodes: Array<{ pubkey: string; amount: Hex; channel_outpoint?: OutPointHex }>;
}

export interface PaymentResult {
  payment_hash: Hex;
  payment_preimage?: Hex | null;
  status: PaymentStatus;
  created_at: Hex;
  last_updated_at: Hex;
  failed_error?: string | null;
  fee: Hex;
  custom_records?: Record<Hex, Hex> | null;
  /**
   * The route the payment took. The RPC docs list this field, but release
   * builds of v0.10.1 omit it (upstream `fiber-js` marks the equivalent
   * `router` as debug-only), so treat it as absent: use `build_router` for the
   * route preview and the channel outpoints it returns for the real path.
   */
  routers?: PaymentSessionRoute[];
}

export interface InvoiceResult {
  invoice_address: string;
  invoice: {
    currency: string;
    amount: Hex | null;
    signature?: string | null;
    data: { timestamp: Hex; payment_hash: Hex; attrs: Array<Record<string, unknown>> };
  };
  status?: InvoiceStatus;
}

export interface NewInvoiceParams {
  amount: Hex;
  currency: 'Fibb' | 'Fibt' | 'Fibd';
  description?: string;
  /** Provide exactly one of payment_preimage / payment_hash. */
  payment_preimage?: Hex;
  payment_hash?: Hex;
  expiry?: Hex;
  final_expiry_delta?: Hex;
  hash_algorithm?: 'ckb_hash' | 'sha256';
  allow_mpp?: boolean;
  allow_trampoline_routing?: boolean;
}

export interface SendPaymentParams {
  invoice?: string;
  target_pubkey?: string;
  amount?: Hex;
  keysend?: boolean;
  payment_hash?: Hex;
  timeout?: Hex;
  final_tlc_expiry_delta?: Hex;
  tlc_expiry_limit?: Hex;
  max_fee_amount?: Hex;
  max_fee_rate?: Hex;
  max_parts?: Hex;
  trampoline_hops?: string[];
  udt_type_script?: unknown;
  custom_records?: Record<Hex, Hex>;
  dry_run?: boolean;
  allow_self_payment?: boolean;
  hop_hints?: Array<{
    pubkey: string;
    channel_outpoint: OutPointHex;
    fee_rate: Hex;
    tlc_expiry_delta: Hex;
  }>;
}

export interface OpenChannelParams {
  pubkey: string;
  funding_amount: Hex;
  public?: boolean;
  one_way?: boolean;
  tlc_expiry_delta?: Hex;
  tlc_min_value?: Hex;
  tlc_fee_proportional_millionths?: Hex;
  max_tlc_value_in_flight?: Hex;
  max_tlc_number_in_flight?: Hex;
  commitment_fee_rate?: Hex;
  funding_fee_rate?: Hex;
}

export interface GraphNode {
  node_name: string | null;
  version?: string;
  addresses: string[];
  features?: string[];
  pubkey: string;
  timestamp?: Hex;
  chain_hash: Hex;
  auto_accept_min_ckb_funding_amount?: Hex;
  udt_cfg_infos?: unknown[];
}

export interface GraphChannelUpdate {
  timestamp: Hex;
  enabled: boolean;
  outbound_liquidity?: Hex | null;
  tlc_expiry_delta: Hex;
  tlc_minimum_value: Hex;
  fee_rate: Hex;
}

export interface GraphChannel {
  channel_outpoint: OutPointHex;
  node1: string;
  node2: string;
  created_timestamp: Hex;
  update_info_of_node1?: GraphChannelUpdate | null;
  update_info_of_node2?: GraphChannelUpdate | null;
  capacity: Hex;
  chain_hash: Hex;
  udt_type_script?: unknown | null;
}

/** One hop of a route built by `build_router`. */
export interface RouterHop {
  /** Pubkey of the node this hop forwards to. */
  target: string;
  channel_outpoint: OutPointHex;
  /** Amount this hop receives, in shannons (hex). */
  amount_received: Hex;
  incoming_tlc_expiry: Hex;
}

export interface HopRequire {
  pubkey: string;
  /** Pin the route to one channel; omit to let path-finding choose. */
  channel_outpoint?: OutPointHex;
}

export class FnnClient {
  private id = 0;

  constructor(public readonly rpcUrl: string) {}

  /** Raw JSON-RPC call. Params are always positional. */
  async call<T>(method: string, params: unknown[] = [], timeoutMs = 30_000): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(this.rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: ++this.id, jsonrpc: '2.0', method, params }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`fnn ${method}: HTTP ${res.status}`);
      const body = (await res.json()) as { result?: T; error?: RpcError };
      if (body.error) throw new FnnRpcError(method, body.error);
      return body.result as T;
    } finally {
      clearTimeout(timer);
    }
  }

  // ── Info ────────────────────────────────────────────────────────────────
  nodeInfo() {
    return this.call<NodeInfo>('node_info');
  }

  // ── Peers ───────────────────────────────────────────────────────────────
  connectPeer(address: string) {
    return this.call<void>('connect_peer', [{ address }]);
  }

  disconnectPeer(pubkey: string) {
    return this.call<void>('disconnect_peer', [{ pubkey }]);
  }

  listPeers() {
    return this.call<{ peers: PeerInfo[] }>('list_peers');
  }

  // ── Channels ────────────────────────────────────────────────────────────
  openChannel(params: OpenChannelParams) {
    return this.call<{ temporary_channel_id: Hex }>('open_channel', [params]);
  }

  acceptChannel(params: { temporary_channel_id: Hex; funding_amount: Hex }) {
    return this.call<{ channel_id: Hex }>('accept_channel', [params]);
  }

  listChannels(params: { pubkey?: string; include_closed?: boolean; only_pending?: boolean } = {}) {
    return this.call<{ channels: Channel[] }>('list_channels', [params]);
  }

  shutdownChannel(params: { channel_id: Hex; force?: boolean; fee_rate?: Hex }) {
    return this.call<void>('shutdown_channel', [params]);
  }

  updateChannel(params: { channel_id: Hex; enabled?: boolean; tlc_expiry_delta?: Hex }) {
    return this.call<void>('update_channel', [params]);
  }

  // ── Invoices ────────────────────────────────────────────────────────────
  newInvoice(params: NewInvoiceParams) {
    return this.call<InvoiceResult>('new_invoice', [params]);
  }

  parseInvoice(invoice: string) {
    return this.call<{ invoice: InvoiceResult['invoice'] }>('parse_invoice', [{ invoice }]);
  }

  getInvoice(paymentHash: Hex) {
    return this.call<InvoiceResult>('get_invoice', [{ payment_hash: paymentHash }]);
  }

  cancelInvoice(paymentHash: Hex) {
    return this.call<InvoiceResult>('cancel_invoice', [{ payment_hash: paymentHash }]);
  }

  settleInvoice(paymentHash: Hex, paymentPreimage: Hex) {
    return this.call<void>('settle_invoice', [
      { payment_hash: paymentHash, payment_preimage: paymentPreimage },
    ]);
  }

  // ── Payments ────────────────────────────────────────────────────────────
  sendPayment(params: SendPaymentParams) {
    return this.call<PaymentResult>('send_payment', [params]);
  }

  /**
   * Build an explicit route. `hops_info` is a strong restriction: the payment
   * must follow exactly these hops (and channels, when given). Aperture uses it
   * to show the renter the real path and per-hop amounts before they commit.
   */
  buildRouter(params: {
    amount?: Hex;
    udt_type_script?: unknown;
    hops_info: HopRequire[];
    final_tlc_expiry_delta?: Hex;
  }) {
    return this.call<{ router_hops: RouterHop[] }>('build_router', [params]);
  }

  /**
   * Pay along an explicit route returned by `buildRouter`. Aperture uses this
   * when a payment must follow exactly the route that was shown to the renter
   * (the invoice amount and the per-hop fees are then guaranteed, not hoped for).
   */
  sendPaymentWithRouter(params: {
    payment_hash?: Hex;
    router: RouterHop[];
    invoice?: string;
    custom_records?: Record<Hex, Hex>;
    keysend?: boolean;
    udt_type_script?: unknown;
    dry_run?: boolean;
  }) {
    return this.call<PaymentResult>('send_payment_with_router', [params]);
  }

  getPayment(paymentHash: Hex) {
    return this.call<PaymentResult>('get_payment', [{ payment_hash: paymentHash }]);
  }

  listPayments(params: { limit?: Hex; after?: string } = {}) {
    return this.call<{ payments: PaymentResult[]; last_cursor?: string }>('list_payments', [params]);
  }

  // ── Graph ───────────────────────────────────────────────────────────────
  graphNodes(params: { limit?: Hex; after?: string } = {}) {
    return this.call<{ nodes: GraphNode[]; last_cursor: string }>('graph_nodes', [params]);
  }

  graphChannels(params: { limit?: Hex; after?: string } = {}) {
    return this.call<{ channels: GraphChannel[]; last_cursor: string }>('graph_channels', [params]);
  }
}

/** Poll `fn` until `done` returns true, or throw after `timeoutMs`. */
export async function pollUntil<T>(
  fn: () => Promise<T>,
  done: (value: T) => boolean,
  opts: { intervalMs?: number; timeoutMs?: number; label?: string } = {},
): Promise<T> {
  const intervalMs = opts.intervalMs ?? 1000;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const started = Date.now();
  let last: T | undefined;
  for (;;) {
    last = await fn();
    if (done(last)) return last;
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `timed out after ${timeoutMs}ms waiting for ${opts.label ?? 'condition'}: ${JSON.stringify(last).slice(0, 400)}`,
      );
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

export function channelStateName(state: Channel['state']): string {
  if (typeof state === 'string') return state;
  // v0.10.x serialises the state as `{ "state_name": "ChannelReady", "flags": … }`.
  const s = state as { state_name?: string; state?: string } | null;
  return s?.state_name ?? s?.state ?? 'Unknown';
}
