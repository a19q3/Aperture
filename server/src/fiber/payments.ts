/**
 * Escrow payments over the Fiber Network.
 *
 * Every Aperture lease is paid with a **hold invoice**: the host node publishes
 * an invoice that contains only a payment hash, the renter's node locks the
 * funds in an HTLC, and the host node only reveals the preimage — settling the
 * payment — once the machine has actually delivered. If the machine fails, the
 * host cancels the invoice and the HTLC unwinds, so the renter's money comes
 * back without anyone having to send a refund.
 *
 * This is the trust mechanism that lets strangers share hardware: the payment
 * is committed before control is granted, and it is only captured when the
 * device did its job.
 *
 * API reference: FNN v0.10.1 RPC docs (invoice + payment modules).
 */
import crypto from 'node:crypto';
import {
  type FnnClient,
  type Hex,
  type InvoiceResult,
  type InvoiceStatus,
  type PaymentResult,
  type PaymentStatus,
  pollUntil,
} from './fnn.js';
import { bigIntToHex } from './ckb-address.js';

export interface HoldInvoice {
  /** sha256(preimage) — what travels in the HTLC. */
  paymentHash: Hex;
  /** The secret that settles the payment. Never leaves the host side. */
  preimage: Hex;
  /** Encoded Fiber invoice the renter pays. */
  invoiceAddress: string;
  amountShannons: bigint;
  currency: string;
  /** Unix seconds after which the invoice can no longer be paid. */
  expiresAt: number;
  description: string;
}

export interface CreateHoldInvoiceOptions {
  amountShannons: bigint;
  currency: 'Fibb' | 'Fibt' | 'Fibd';
  description: string;
  /** How long the invoice stays payable, in seconds. */
  expirySecs?: number;
  /** Final HTLC timeout in ms (FNN requires ≥ 16h). */
  finalExpiryDeltaMs?: number;
}

/** 32 random bytes, and its sha256 — the pair a hold invoice is built from. */
export function newPreimagePair(): { preimage: Hex; paymentHash: Hex } {
  const preimage = crypto.randomBytes(32);
  const paymentHash = crypto.createHash('sha256').update(preimage).digest();
  return { preimage: `0x${preimage.toString('hex')}`, paymentHash: `0x${paymentHash.toString('hex')}` };
}

export function sha256Hex(preimage: Hex): Hex {
  const bytes = Buffer.from(preimage.replace(/^0x/, ''), 'hex');
  return `0x${crypto.createHash('sha256').update(bytes).digest('hex')}`;
}

/**
 * Ask the host node for a hold invoice. The node keeps no preimage: we hold it
 * and reveal it with `settleHoldInvoice` when the machine has delivered.
 */
export async function createHoldInvoice(
  host: FnnClient,
  opts: CreateHoldInvoiceOptions,
): Promise<HoldInvoice> {
  const { preimage, paymentHash } = newPreimagePair();
  const expirySecs = opts.expirySecs ?? 300;
  const result = await host.newInvoice({
    amount: bigIntToHex(opts.amountShannons),
    currency: opts.currency,
    description: opts.description,
    payment_hash: paymentHash,
    hash_algorithm: 'sha256',
    expiry: bigIntToHex(BigInt(expirySecs)),
    ...(opts.finalExpiryDeltaMs
      ? { final_expiry_delta: bigIntToHex(BigInt(opts.finalExpiryDeltaMs)) }
      : {}),
  });
  return {
    paymentHash,
    preimage,
    invoiceAddress: result.invoice_address,
    amountShannons: opts.amountShannons,
    currency: opts.currency,
    expiresAt: Math.floor(Date.now() / 1000) + expirySecs,
    description: opts.description,
  };
}

export interface PayInvoiceOptions {
  invoice: string;
  /** Give up (and unwind the HTLC) after this many seconds. */
  timeoutSecs?: number;
  maxFeeShannons?: bigint;
  maxParts?: number;
}

/** Start paying an invoice from the renter node. Returns as soon as it is in flight. */
export async function payInvoice(renter: FnnClient, opts: PayInvoiceOptions): Promise<PaymentResult> {
  return renter.sendPayment({
    invoice: opts.invoice,
    ...(opts.maxParts ? { max_parts: bigIntToHex(BigInt(opts.maxParts)) } : {}),
    ...(opts.timeoutSecs ? { timeout: bigIntToHex(BigInt(opts.timeoutSecs)) } : {}),
    ...(opts.maxFeeShannons !== undefined ? { max_fee_amount: bigIntToHex(opts.maxFeeShannons) } : {}),
  });
}

/** Wait until the host node reports one of the given invoice statuses. */
export async function waitForInvoiceStatus(
  host: FnnClient,
  paymentHash: Hex,
  statuses: InvoiceStatus[],
  opts: { intervalMs?: number; timeoutMs?: number } = {},
): Promise<{ status: InvoiceStatus; invoice: InvoiceResult }> {
  const result = await pollUntil(
    () => host.getInvoice(paymentHash),
    (inv) => statuses.includes(inv.status as InvoiceStatus),
    { intervalMs: opts.intervalMs ?? 400, timeoutMs: opts.timeoutMs ?? 30_000, label: `invoice ${statuses.join('/')}` },
  );
  return { status: result.status as InvoiceStatus, invoice: result };
}

/** Wait until the renter node reports one of the given payment statuses. */
export async function waitForPaymentStatus(
  renter: FnnClient,
  paymentHash: Hex,
  statuses: PaymentStatus[],
  opts: { intervalMs?: number; timeoutMs?: number } = {},
): Promise<PaymentResult> {
  return pollUntil(
    () => renter.getPayment(paymentHash),
    (p) => statuses.includes(p.status),
    { intervalMs: opts.intervalMs ?? 400, timeoutMs: opts.timeoutMs ?? 30_000, label: `payment ${statuses.join('/')}` },
  );
}

/** Reveal the preimage: the payment settles and the host can claim the funds. */
export async function settleHoldInvoice(
  host: FnnClient,
  invoice: Pick<HoldInvoice, 'paymentHash' | 'preimage'>,
): Promise<void> {
  await host.settleInvoice(invoice.paymentHash, invoice.preimage);
}

/** Cancel the invoice: pending HTLCs fail and the renter's funds return. */
export async function cancelHoldInvoice(host: FnnClient, paymentHash: Hex): Promise<void> {
  await host.cancelInvoice(paymentHash);
}

/**
 * Custom-record key that carries an Aperture refund marker.
 *
 * A keysend cannot be pinned to a hash of our choosing: FNN answers
 * `send_payment` with `"keysend payment should not have payment_hash"`, and a
 * `payment_preimage` is accepted but ignored — the node still picks its own
 * preimage. So a refund is made idempotent by travelling with its own marker
 * instead, and the host node's `list_payments` is searched for that marker
 * whenever a reply is lost.
 *
 * The key is a **u16 in hex**: FNN refuses anything outside 0…65535 with
 * `"custom_records key should in range 0 ~ 65535"`, and also refuses redundant
 * leading zeros. `4150` is ASCII "AP".
 */
export const REFUND_RECORD_KEY = '0x4150';

export interface KeysendOptions {
  targetPubkey: string;
  amountShannons: bigint;
  timeoutSecs?: number;
  maxFeeShannons?: bigint;
  /** Custom records to attach. Aperture puts the refund marker here. */
  customRecords?: Record<Hex, Hex>;
}

/**
 * Spontaneous payment (no invoice) — used for pro-rata refunds of unused lease
 * time and for tips. Requires outbound liquidity from the sender.
 */
export async function keysend(sender: FnnClient, opts: KeysendOptions): Promise<PaymentResult> {
  return sender.sendPayment({
    target_pubkey: opts.targetPubkey,
    amount: bigIntToHex(opts.amountShannons),
    keysend: true,
    max_parts: '0x1',
    ...(opts.customRecords ? { custom_records: opts.customRecords } : {}),
    ...(opts.timeoutSecs ? { timeout: bigIntToHex(BigInt(opts.timeoutSecs)) } : {}),
    ...(opts.maxFeeShannons !== undefined ? { max_fee_amount: bigIntToHex(opts.maxFeeShannons) } : {}),
  });
}

/** The refund marker a payment carries, or null when it carries none. */
export function refundMarkerOf(payment: Pick<PaymentResult, 'custom_records'>): Hex | null {
  const records = payment.custom_records;
  if (!records) return null;
  const wanted = normaliseHex(REFUND_RECORD_KEY);
  for (const [key, value] of Object.entries(records)) {
    if (normaliseHex(key) === wanted) return value as Hex;
  }
  return null;
}

/** Compare hex the way the node may re-serialise it: no 0x, no case, no leading zeros. */
export function normaliseHex(value: string): string {
  return value.replace(/^0x/i, '').toLowerCase().replace(/^0+(?=[0-9a-f])/, '');
}

/** Human-readable hop list for a payment, e.g. "renter → relay → host". */
export function describeRoute(payment: PaymentResult, names: Map<string, string>): string {
  const hops: string[] = [];
  for (const session of payment.routers ?? []) {
    for (const node of session.nodes ?? []) {
      const name = names.get(node.pubkey) ?? `${node.pubkey.slice(0, 8)}…`;
      if (hops[hops.length - 1] !== name) hops.push(name);
    }
  }
  return hops.join(' → ') || 'direct';
}
