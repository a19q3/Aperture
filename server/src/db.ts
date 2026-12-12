/**
 * Storage: `node:sqlite` (no native dependency) with the four tables from
 * docs/04-architecture.md §6 — devices, leases, payments, captures.
 *
 * The database is disposable (`pnpm reset` wipes `server/data`), but it is not
 * stateless: hold-invoice preimages live in `payments.preimage` so a lease can
 * still be settled or cancelled after a restart. The file is therefore created
 * with owner-only permissions, and preimages are never selected into anything
 * that leaves the process.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type SqlParam = null | number | bigint | string | Uint8Array;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS wallet_refund_invoices (
  marker TEXT PRIMARY KEY, lease_id TEXT NOT NULL, renter_id TEXT NOT NULL,
  invoice TEXT NOT NULL, invoice_hash TEXT NOT NULL UNIQUE, amount_shannons TEXT NOT NULL,
  created_at INTEGER NOT NULL, dispatch_state TEXT NOT NULL DEFAULT 'unknown'
);

CREATE TABLE IF NOT EXISTS spend_reservations (
  id TEXT PRIMARY KEY, renter_id TEXT NOT NULL, amount_shannons TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id                  TEXT PRIMARY KEY,
  device_key          TEXT NOT NULL UNIQUE,
  host_name           TEXT NOT NULL,
  manifest_json       TEXT NOT NULL,
  pricing_json        TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'offline',
  last_seen_at        INTEGER,
  preview_updated_at  INTEGER,
  current_lease_id    TEXT,
  created_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS leases (
  id                            TEXT PRIMARY KEY,
  device_id                     TEXT NOT NULL,
  renter_id                     TEXT NOT NULL,
  state                         TEXT NOT NULL,
  price_per_second_shannons     TEXT NOT NULL,
  purchased_seconds             INTEGER NOT NULL DEFAULT 0,
  consumed_seconds              REAL NOT NULL DEFAULT 0,
  total_shannons                TEXT NOT NULL DEFAULT '0',
  settled_shannons              TEXT NOT NULL DEFAULT '0',
  created_at                    INTEGER NOT NULL,
  started_at                    INTEGER,
  expires_at                    INTEGER,
  ended_at                      INTEGER,
  end_reason                    TEXT,
  -- How this lease intends to resolve its money: 'settle', 'settle-refund',
  -- 'refund-all' or 'abort'. Written when the lease starts ending, so a restart
  -- converges the same way the original process would have.
  end_policy                    TEXT,
  route_json                    TEXT,
  auto_renew                    INTEGER NOT NULL DEFAULT 0,
  auto_renew_budget_shannons    TEXT,
  median_latency_ms             REAL
);
CREATE INDEX IF NOT EXISTS leases_device_idx ON leases (device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS leases_state_idx ON leases (state);

CREATE TABLE IF NOT EXISTS payments (
  payment_hash      TEXT PRIMARY KEY,
  lease_id          TEXT NOT NULL,
  kind              TEXT NOT NULL DEFAULT 'lease',
  invoice_address   TEXT NOT NULL,
  amount_shannons   TEXT NOT NULL,
  block_seconds     INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL,
  fee_shannons      TEXT,
  route_json        TEXT,
  created_at        INTEGER NOT NULL,
  resolved_at       INTEGER,
  note              TEXT,
  preimage          TEXT,
  -- What the state machine was trying to do with this row when it last acted:
  -- 'settle', 'cancel' or 'refund'. The reconciler re-reads it after a crash.
  intent            TEXT,
  -- 1 once the block's seconds were added to the lease's purchased time.
  granted           INTEGER NOT NULL DEFAULT 0,
  attempts          INTEGER NOT NULL DEFAULT 0,
  last_attempt_at   INTEGER
);
CREATE INDEX IF NOT EXISTS payments_lease_idx ON payments (lease_id, created_at);

-- Renter tokens. Only the SHA-256 of a token is stored: a database copy cannot
-- be replayed against the API, and the plaintext is shown exactly once.
CREATE TABLE IF NOT EXISTS renter_tokens (
  id                 TEXT PRIMARY KEY,
  token_hash         TEXT NOT NULL UNIQUE,
  renter_id          TEXT NOT NULL,
  display_name       TEXT NOT NULL,
  label              TEXT,
  spend_cap_shannons TEXT,
  created_at         INTEGER NOT NULL,
  last_used_at       INTEGER,
  revoked_at         INTEGER
);
CREATE INDEX IF NOT EXISTS renter_tokens_renter_idx ON renter_tokens (renter_id);

-- Idempotency keys for the mutating lease endpoints, so a retried request
-- cannot pay, renew or release twice.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  renter_id     TEXT NOT NULL,
  scope         TEXT NOT NULL,
  key           TEXT NOT NULL,
  lease_id      TEXT,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (renter_id, scope, key)
);

CREATE TABLE IF NOT EXISTS captures (
  id              TEXT PRIMARY KEY,
  device_id       TEXT NOT NULL,
  lease_id        TEXT NOT NULL,
  plate           INTEGER NOT NULL,
  caption         TEXT NOT NULL,
  captured_at     INTEGER NOT NULL,
  width           INTEGER NOT NULL,
  height          INTEGER NOT NULL,
  bytes           INTEGER NOT NULL,
  telemetry_json  TEXT NOT NULL,
  payment_hash    TEXT,
  author          TEXT NOT NULL,
  file_name       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS captures_device_idx ON captures (device_id, plate DESC);
CREATE INDEX IF NOT EXISTS captures_lease_idx ON captures (lease_id);

CREATE TABLE IF NOT EXISTS guest_authors (
  lease_id TEXT PRIMARY KEY REFERENCES leases(id),
  editor TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS photo_pairs (
  id TEXT PRIMARY KEY,
  creator TEXT NOT NULL,
  first_id TEXT NOT NULL REFERENCES captures(id),
  first_name TEXT NOT NULL,
  contributor TEXT,
  second_id TEXT REFERENCES captures(id),
  second_name TEXT,
  published INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pairs_creator_idx ON photo_pairs (creator, updated_at DESC);
CREATE INDEX IF NOT EXISTS pairs_contributor_idx ON photo_pairs (contributor, updated_at DESC);
`;

export interface DeviceRow {
  id: string;
  device_key: string;
  host_name: string;
  manifest_json: string;
  pricing_json: string;
  status: string;
  last_seen_at: number | null;
  preview_updated_at: number | null;
  current_lease_id: string | null;
  created_at: number;
}

export interface LeaseRow {
  wallet_json: string | null;
  id: string;
  device_id: string;
  renter_id: string;
  state: string;
  price_per_second_shannons: string;
  purchased_seconds: number;
  consumed_seconds: number;
  total_shannons: string;
  settled_shannons: string;
  created_at: number;
  started_at: number | null;
  expires_at: number | null;
  ended_at: number | null;
  end_reason: string | null;
  end_policy: string | null;
  route_json: string | null;
  auto_renew: number;
  auto_renew_budget_shannons: string | null;
  median_latency_ms: number | null;
}

export interface PaymentRow {
  node_hash: string | null;
  payment_hash: string;
  lease_id: string;
  kind: string;
  invoice_address: string;
  amount_shannons: string;
  block_seconds: number;
  status: string;
  fee_shannons: string | null;
  route_json: string | null;
  created_at: number;
  resolved_at: number | null;
  note: string | null;
  /** Hold-invoice secret. Never leaves the process. */
  preimage: string | null;
  intent: string | null;
  granted: number;
  attempts: number;
  last_attempt_at: number | null;
}

export interface RenterTokenRow {
  wallet_json: string | null;
  id: string;
  token_hash: string;
  renter_id: string;
  display_name: string;
  label: string | null;
  spend_cap_shannons: string | null;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export interface IdempotencyRow {
  renter_id: string;
  scope: string;
  key: string;
  lease_id: string | null;
  created_at: number;
}

export interface CaptureRow {
  id: string;
  device_id: string;
  lease_id: string;
  plate: number;
  caption: string;
  captured_at: number;
  width: number;
  height: number;
  bytes: number;
  telemetry_json: string;
  payment_hash: string | null;
  author: string;
  file_name: string;
}

let handle: DatabaseSync | null = null;
let depth = 0;

export function openDatabase(dbPath: string): DatabaseSync {
  if (handle) return handle;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  // WAL keeps readers (the ledger, the device list) from blocking the lease
  // state machine's writes.
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);
  restrictPermissions(dbPath);
  handle = db;
  return db;
}

/**
 * Additive migrations for databases created before these columns existed.
 * `CREATE TABLE IF NOT EXISTS` cannot add a column to a table that is already
 * there, and the data directory is not disposable while a demo is running.
 */
function migrate(db: DatabaseSync): void {
  const columns = (table: string): Set<string> =>
    new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));
  const add = (table: string, column: string, ddl: string): void => {
    if (columns(table).has(column)) return;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  };
  add('leases', 'wallet_json', 'TEXT');
  add('renter_tokens', 'wallet_json', 'TEXT');
  add('payments', 'node_hash', 'TEXT');
  add('wallet_refund_invoices', 'dispatch_state', "TEXT NOT NULL DEFAULT 'unknown'");
  add('idempotency_keys', 'payment_hash', 'TEXT');
  add('idempotency_keys', 'request_json', 'TEXT');
  add('payments', 'intent', 'TEXT');
  add('payments', 'granted', 'INTEGER NOT NULL DEFAULT 0');
  add('payments', 'attempts', 'INTEGER NOT NULL DEFAULT 0');
  add('payments', 'last_attempt_at', 'INTEGER');
  add('leases', 'end_policy', 'TEXT');
}

function restrictPermissions(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`;
    try {
      if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
    } catch {
      // Best effort: a filesystem that refuses chmod must not stop the server.
    }
  }
}

export function database(): DatabaseSync {
  if (!handle) throw new Error('database not opened: call openDatabase() first');
  return handle;
}

export function closeDatabase(): void {
  handle?.close();
  handle = null;
}

export function all<T>(sql: string, ...params: SqlParam[]): T[] {
  return database().prepare(sql).all(...params) as unknown as T[];
}

export function one<T>(sql: string, ...params: SqlParam[]): T | undefined {
  return database().prepare(sql).get(...params) as unknown as T | undefined;
}

export function run(sql: string, ...params: SqlParam[]): { changes: number } {
  const result = database().prepare(sql).run(...params);
  return { changes: Number(result.changes) };
}

/**
 * Run `fn` inside a transaction. Nested calls join the outer transaction so a
 * state transition and its payment rows commit together.
 */
export function transaction<T>(fn: () => T): T {
  const db = database();
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth += 1;
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    depth -= 1;
  }
}

/** Parse a JSON column that is known to be well-formed; a corrupt row must not crash a request. */
export function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
