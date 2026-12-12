/**
 * The ledger: what hosts earned, what renters spent, what the relay kept.
 *
 * Everything is derived from `leases`, `payments` and `captures` — the Fiber
 * nodes are the source of truth for money, but the server is the source of
 * truth for *which lease* a payment belongs to, so the two are joined here.
 *
 * A ledger is always scoped to whoever is asking, because the same figures mean
 * different things to different readers and one renter must never learn about
 * another's leases:
 *
 *   host    every lease on the marketplace (the operator's admin token)
 *   renter  only that renter's leases (their own token)
 *   device  only one machine's leases (that machine's device key)
 *
 * Conventions, within the scope:
 *   hostEarned   = settled lease invoices − settled pro-rata refunds
 *   renterSpent  = settled lease invoices + their routing fees − refunds
 *   routingFees  = fees on every settled payment (the relay earns both ways)
 */
import type { DeviceManifest, LedgerSummary } from '@aperture/shared';
import { all, one, parseJson } from './db.js';

interface PaymentJoin {
  wallet_json: string | null;
  lease_id: string;
  device_id: string;
  manifest_json: string;
  kind: string;
  status: string;
  amount_shannons: string;
  fee_shannons: string | null;
}

interface LeaseJoin {
  id: string;
  device_id: string;
  manifest_json: string;
  state: string;
  consumed_seconds: number;
  total_shannons: string;
  settled_shannons: string;
  created_at: number;
  ended_at: number | null;
  started_at: number | null;
}

const RECENT_LIMIT = 20;

/** The device's own name lives in its manifest; the column is the owner's name. */
function deviceName(manifestJson: string, fallback: string): string {
  const manifest = parseJson<Partial<DeviceManifest>>(manifestJson, {});
  return manifest.name ?? fallback;
}

export interface LedgerQuery {
  /** Only this renter's leases. */
  renterId?: string;
  /** Only this machine's leases. */
  deviceId?: string;
}

export function ledgerSummary(query: LedgerQuery = {}): LedgerSummary {
  const renterId = query.renterId?.trim() || null;
  const deviceId = query.deviceId?.trim() || null;
  const scope: LedgerSummary['scope'] = renterId ? 'renter' : deviceId ? 'device' : 'host';

  const filters: string[] = [];
  const params: string[] = [];
  if (renterId) {
    filters.push('l.renter_id = ?');
    params.push(renterId);
  }
  if (deviceId) {
    filters.push('l.device_id = ?');
    params.push(deviceId);
  }
  const where = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';

  const payments = all<PaymentJoin>(
    `SELECT p.lease_id, l.device_id, d.manifest_json, p.kind, p.status,
            p.amount_shannons, p.fee_shannons, l.wallet_json
       FROM payments p
       JOIN leases l ON l.id = p.lease_id
       JOIN devices d ON d.id = l.device_id
       ${where}`,
    ...params,
  );
  const leases = all<LeaseJoin>(
    `SELECT l.id, l.device_id, d.manifest_json, l.state, l.consumed_seconds,
            l.total_shannons, l.settled_shannons, l.created_at, l.ended_at, l.started_at
       FROM leases l
       JOIN devices d ON d.id = l.device_id
       ${where}
      ORDER BY l.created_at DESC`,
    ...params,
  );

  let hostEarned = 0n;
  let renterSpent = 0n;
  let routingFees = 0n;
  let pending = 0n;
  for (const payment of payments) {
    // Locked, in flight or unresolved: nobody's money yet, so it is reported
    // separately rather than counted as earned or spent.
    if (payment.status === 'escrowed' || payment.status === 'unresolved') {
      pending += BigInt(payment.amount_shannons || '0');
    }
    if (payment.status !== 'settled') continue;
    const amount = BigInt(payment.amount_shannons || '0');
    const external = payment.wallet_json && parseJson<{mode?:string}>(payment.wallet_json, {}).mode === 'browser';
    const fee = external && payment.kind === 'lease' ? 0n : BigInt(payment.fee_shannons || '0');
    routingFees += fee;
    if (payment.kind === 'refund') {
      hostEarned -= amount;
      renterSpent -= amount;
    } else {
      hostEarned += amount;
      renterSpent += amount + fee;
    }
  }

  const delivered = leases.filter((lease) => lease.started_at !== null);
  // A plate always belongs to a lease, so the same filter scopes the count.
  const captures = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM captures c JOIN leases l ON l.id = c.lease_id ${where}`,
    ...params,
  );

  const perDevice = new Map<
    string,
    { deviceId: string; name: string; earned: bigint; leases: number; seconds: number; lastLeaseAt: number | null }
  >();
  for (const lease of leases) {
    const entry = perDevice.get(lease.device_id) ?? {
      deviceId: lease.device_id,
      name: deviceName(lease.manifest_json, lease.device_id),
      earned: 0n,
      leases: 0,
      seconds: 0,
      lastLeaseAt: null,
    };
    if (lease.started_at !== null) {
      entry.leases += 1;
      entry.seconds += lease.consumed_seconds;
    }
    entry.lastLeaseAt = Math.max(entry.lastLeaseAt ?? 0, lease.created_at);
    perDevice.set(lease.device_id, entry);
  }
  for (const payment of payments) {
    if (payment.status !== 'settled') continue;
    const entry = perDevice.get(payment.device_id);
    if (!entry) continue;
    const amount = BigInt(payment.amount_shannons || '0');
    entry.earned += payment.kind === 'refund' ? -amount : amount;
  }

  const devices = [...perDevice.values()]
    .map((entry) => ({
      deviceId: entry.deviceId,
      name: entry.name,
      earnedShannons: (entry.earned < 0n ? 0n : entry.earned).toString(),
      leases: entry.leases,
      seconds: Math.round(entry.seconds),
      lastLeaseAt: entry.lastLeaseAt,
    }))
    .sort((a, b) => (b.lastLeaseAt ?? 0) - (a.lastLeaseAt ?? 0));

  const recent = leases.slice(0, RECENT_LIMIT).map((lease) => ({
    leaseId: lease.id,
    deviceName: deviceName(lease.manifest_json, lease.device_id),
    state: lease.state as LedgerSummary['recent'][number]['state'],
    // What was actually charged; for a refunded lease this is 0 and the
    // escrowed amount is still visible on the lease itself.
    amountShannons: BigInt(lease.settled_shannons || '0') > 0n ? lease.settled_shannons : lease.total_shannons,
    seconds: Math.round(lease.consumed_seconds),
    at: lease.ended_at ?? lease.created_at,
    paymentHash: latestSettledHash(lease.id),
  }));

  return {
    scope,
    hostEarnedShannons: (hostEarned < 0n ? 0n : hostEarned).toString(),
    renterSpentShannons: (renterSpent < 0n ? 0n : renterSpent).toString(),
    routingFeesShannons: routingFees.toString(),
    pendingShannons: pending.toString(),
    leases: delivered.length,
    seconds: Math.round(delivered.reduce((sum, lease) => sum + lease.consumed_seconds, 0)),
    captures: captures?.n ?? 0,
    devices,
    recent,
  };
}

function latestSettledHash(leaseId: string): string | null {
  const row = one<{ payment_hash: string }>(
    `SELECT payment_hash FROM payments
      WHERE lease_id = ? AND kind = 'lease' AND status = 'settled'
      ORDER BY created_at DESC LIMIT 1`,
    leaseId,
  );
  return row?.payment_hash ?? null;
}
