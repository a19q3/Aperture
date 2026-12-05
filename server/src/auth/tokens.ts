/**
 * Renter authentication and the shared wallet's spending limit.
 *
 * Every mutating lease endpoint, and the renter WebSocket, needs a bearer
 * token. A token names one renter; the lease's `renterId` comes from the token
 * and never from the request body, so a caller cannot act as somebody else or
 * read a lease that is not theirs.
 *
 * Three properties matter here:
 *
 *   1. **Only hashes are stored.** The database holds `sha256(token)`; the
 *      plaintext exists in the response that mints it and in the demo token
 *      file, which is written 0600 inside the data directory.
 *   2. **The wallet is shared, so its spending is capped.** The demo pays from
 *      one self-hosted renter node on behalf of every caller. A token carries a
 *      cap, and the money already committed from that wallet — locked, spent,
 *      or unresolved — is counted against it before any new invoice is paid.
 *   3. **Revocation is a write, not a delete.** A revoked token stops
 *      authenticating immediately and its row stays for the audit trail.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RenterSession, WalletIdentity } from '@aperture/shared';
import { all, one, run, type RenterTokenRow } from '../db.js';
import type { Config } from '../config.js';

/** 2000 CKB: far above a demo session, far below the renter node's channel balance. */
export const DEFAULT_SPEND_CAP_SHANNONS = '200000000000';

export class AuthError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

/** Who is acting on a lease. Built from a token, never from a request body. */
export interface LeaseActor {
  wallet?: WalletIdentity;
  renterId: string;
  displayName: string;
  /** Cap for this renter, in shannons; null means uncapped. */
  spendCapShannons: string | null;
}

export interface RenterIdentity extends LeaseActor {
  tokenId: string;
}

export interface IssuedToken {
  /** Plaintext. Shown once; only its hash is stored. */
  token: string;
  tokenId: string;
  renterId: string;
  displayName: string;
  spendCapShannons: string | null;
}

export interface TokenSummary {
  id: string;
  renterId: string;
  displayName: string;
  label: string | null;
  spendCapShannons: string | null;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface IssueInput {
  wallet?: WalletIdentity;
  renterId: string;
  displayName?: string;
  label?: string;
  /** null means "no cap"; omit to use the configured default. */
  spendCapShannons?: string | null;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function envString(name: string): string | null {
  const raw = process.env[name];
  return raw === undefined || raw.trim() === '' ? null : raw.trim();
}

function writeSecretFile(file: string, secret: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Best effort: a filesystem that refuses chmod must not stop the server.
  }
}

export class RenterAuth {
  private readonly adminToken: string;
  readonly adminTokenPath: string;
  readonly demoTokenPath: string;
  readonly defaultSpendCapShannons: string | null;

  constructor(private readonly config: Config) {
    this.adminTokenPath = path.join(config.dataDir, 'admin-token.txt');
    this.demoTokenPath = path.join(config.dataDir, 'renter-token.txt');
    const configured = envString('APERTURE_ADMIN_TOKEN');
    if (configured) {
      this.adminToken = configured;
    } else {
      // A deployment that sets no admin token still gets one, on disk, so the
      // operator can mint renter tokens without a second secret store.
      this.adminToken = fs.existsSync(this.adminTokenPath)
        ? fs.readFileSync(this.adminTokenPath, 'utf8').trim()
        : `adm_${crypto.randomBytes(24).toString('hex')}`;
      if (!fs.existsSync(this.adminTokenPath)) writeSecretFile(this.adminTokenPath, this.adminToken);
    }
    const cap = envString('APERTURE_SPEND_CAP_SHANNONS');
    if (cap !== null && !/^\d+$/.test(cap)) {
      throw new Error('APERTURE_SPEND_CAP_SHANNONS must be a whole number of shannons');
    }
    this.defaultSpendCapShannons = cap ?? DEFAULT_SPEND_CAP_SHANNONS;
  }

  // ── Admin ────────────────────────────────────────────────────────────────

  /** True when the request carries the admin token. */
  isAdmin(candidate: string | null | undefined): boolean {
    return typeof candidate === 'string' && candidate.length > 0 && constantTimeEqual(candidate, this.adminToken);
  }

  requireAdmin(candidate: string | null | undefined): void {
    if (!this.isAdmin(candidate)) {
      throw new AuthError(401, 'an admin token is required', 'send it as x-admin-token');
    }
  }

  issue(input: IssueInput): IssuedToken {
    const renterId = input.renterId.trim();
    if (!renterId) throw new AuthError(400, 'renterId is required');
    const cap = input.spendCapShannons === undefined ? this.defaultSpendCapShannons : input.spendCapShannons;
    if (cap !== null && !/^\d+$/.test(cap)) {
      throw new AuthError(400, 'the spend cap must be a whole number of shannons, or null');
    }
    const token = `apt_${crypto.randomBytes(24).toString('hex')}`;
    const id = `tok_${crypto.randomBytes(8).toString('hex')}`;
    const displayName = (input.displayName ?? this.config.renterName).trim() || renterId;
    run(
      `INSERT INTO renter_tokens (id, token_hash, renter_id, display_name, label, spend_cap_shannons, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      sha256(token),
      renterId,
      displayName,
      input.label ?? null,
      cap,
      Date.now(),
    );
    if (input.wallet) run('UPDATE renter_tokens SET wallet_json = ? WHERE id = ?', JSON.stringify(input.wallet), id);
    return { token, tokenId: id, renterId, displayName, spendCapShannons: cap };
  }

  list(): TokenSummary[] {
    return all<RenterTokenRow>('SELECT * FROM renter_tokens ORDER BY created_at DESC').map((row) => ({
      id: row.id,
      renterId: row.renter_id,
      displayName: row.display_name,
      label: row.label,
      spendCapShannons: row.spend_cap_shannons,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      revokedAt: row.revoked_at,
    }));
  }

  revoke(tokenId: string): boolean {
    return (
      run('UPDATE renter_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', Date.now(), tokenId).changes >
      0
    );
  }

  // ── Verification ─────────────────────────────────────────────────────────

  /** Resolve a bearer token to a renter, or throw 401. */
  verify(rawToken: string | null | undefined): RenterIdentity {
    const token = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (!token) {
      throw new AuthError(401, 'a renter token is required', 'send it as Authorization: Bearer <token>');
    }
    const row = one<RenterTokenRow>(
      'SELECT * FROM renter_tokens WHERE token_hash = ? AND revoked_at IS NULL',
      sha256(token),
    );
    if (!row) throw new AuthError(401, 'that renter token is not valid', 'it may have been revoked');
    run('UPDATE renter_tokens SET last_used_at = ? WHERE id = ?', Date.now(), row.id);
    return {
      renterId: row.renter_id,
      displayName: row.display_name,
      tokenId: row.id,
      wallet: row.wallet_json ? JSON.parse(row.wallet_json) : { mode: 'guest' },
      spendCapShannons: this.capFor(row.renter_id) ?? row.spend_cap_shannons,
    };
  }

  /**
   * The effective cap for a renter: the tightest cap any of their live tokens
   * carries. One uncapped token means the renter is uncapped.
   */
  capFor(renterId: string): string | null {
    const caps = all<{ spend_cap_shannons: string | null }>(
      'SELECT spend_cap_shannons FROM renter_tokens WHERE renter_id = ? AND revoked_at IS NULL',
      renterId,
    ).map((row) => row.spend_cap_shannons);
    if (caps.length === 0 || caps.some((cap) => cap === null)) return null;
    let tightest: bigint | null = null;
    for (const cap of caps) {
      const value = BigInt(cap ?? '0');
      if (tightest === null || value < tightest) tightest = value;
    }
    return tightest === null ? null : tightest.toString();
  }

  /**
   * Rebuild the actor for a lease that acts on its own — an automatic renewal.
   * Null when the renter has no live token, so revoking a token also stops the
   * wallet from spending on that renter's behalf.
   */
  actorFor(renterId: string): LeaseActor | null {
    const live = one<{ n: number }>(
      'SELECT COUNT(*) AS n FROM renter_tokens WHERE renter_id = ? AND revoked_at IS NULL',
      renterId,
    );
    if (!live || live.n === 0) return null;
    const wallet = one<{ wallet_json: string | null }>(
      'SELECT wallet_json FROM renter_tokens WHERE renter_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1',
      renterId,
    );
    return {
      wallet: wallet?.wallet_json ? JSON.parse(wallet.wallet_json) : { mode: 'guest' },
      renterId,
      displayName: this.displayName(renterId) ?? this.config.renterName,
      spendCapShannons: this.capFor(renterId),
    };
  }

  displayName(renterId: string): string | null {
    const row = one<{ display_name: string }>(
      'SELECT display_name FROM renter_tokens WHERE renter_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1',
      renterId,
    );
    return row?.display_name ?? null;
  }

  // ── The shared wallet's books ────────────────────────────────────────────

  /**
   * What this renter has already committed from the shared wallet: everything
   * locked, spent or unresolved, plus routing fees, minus refunds that have
   * actually been confirmed. An unresolved payment counts as committed, because
   * the safe assumption is that the money left.
   */
  committed(renterId: string, excludePaymentHash: string | null = null): bigint {
    const rows = all<{
      payment_hash: string;
      kind: string;
      status: string;
      amount_shannons: string;
      fee_shannons: string | null;
    }>('SELECT p.* FROM payments p JOIN leases l ON l.id = p.lease_id WHERE l.renter_id = ?', renterId);
    let total = 0n;
    for (const row of rows) {
      if (row.payment_hash === excludePaymentHash) continue;
      if (row.kind === 'lease' && ['pending', 'escrowed', 'settled', 'unresolved'].includes(row.status)) {
        total += BigInt(row.amount_shannons) + BigInt(row.fee_shannons ?? '0');
      }
      if (row.kind === 'refund' && row.status === 'settled') total -= BigInt(row.amount_shannons);
    }
    for (const reservation of all<{ amount_shannons: string }>(
      'SELECT amount_shannons FROM spend_reservations WHERE renter_id = ?',
      renterId,
    )) {
      total += BigInt(reservation.amount_shannons);
    }
    return total > 0n ? total : 0n;
  }

  /** What the API tells the renter about their own limit. */
  session(identity: LeaseActor): RenterSession {
    const committed = this.committed(identity.renterId);
    const cap = identity.spendCapShannons === null ? null : BigInt(identity.spendCapShannons);
    const remaining = cap === null ? null : cap > committed ? cap - committed : 0n;
    return {
      wallet: identity.wallet ?? { mode: 'guest' },
      renterId: identity.renterId,
      displayName: identity.displayName,
      spendCapShannons: identity.spendCapShannons,
      committedShannons: committed.toString(),
      remainingShannons: remaining === null ? null : remaining.toString(),
    };
  }

  /**
   * Refuse a payment that would take the renter past their cap. Called before
   * an invoice is issued and again before it is paid, so a cap cannot be
   * overtaken by a payment that was already in flight.
   */
  assertWithinCap(
    actor: LeaseActor,
    amountShannons: bigint,
    feeShannons: bigint = 0n,
    excludePaymentHash: string | null = null,
  ): void {
    if (actor.spendCapShannons === null) return;
    const cap = BigInt(actor.spendCapShannons);
    const projected = this.committed(actor.renterId, excludePaymentHash) + amountShannons + feeShannons;
    if (projected > cap) {
      throw new AuthError(
        402,
        'the spend limit for this renter is exhausted',
        `this payment would commit ${projected.toString()} shannons against a limit of ${cap.toString()}`,
      );
    }
  }

  // ── Boot ─────────────────────────────────────────────────────────────────

  /**
   * Make sure the configured demo renter has a token, and put it on disk so a
   * local operator (and the test drivers) can use the app. Returns the token
   * only when it was minted or read from the file.
   */
  ensureDemoToken(): { token: string; created: boolean; path: string } {
    const renterId = this.config.renterId;
    const existing = one<RenterTokenRow>(
      'SELECT * FROM renter_tokens WHERE renter_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1',
      renterId,
    );
    const onDisk = fs.existsSync(this.demoTokenPath) ? fs.readFileSync(this.demoTokenPath, 'utf8').trim() : '';
    if (existing && onDisk && constantTimeEqual(sha256(onDisk), existing.token_hash)) {
      return { token: onDisk, created: false, path: this.demoTokenPath };
    }
    const issued = this.issue({ renterId, displayName: this.config.renterName, label: 'demo renter' });
    writeSecretFile(this.demoTokenPath, issued.token);
    return { token: issued.token, created: true, path: this.demoTokenPath };
  }
}
