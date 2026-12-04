/**
 * Server configuration.
 *
 * Everything that can differ between a laptop, a LAN demo and a deployment
 * lives here, so the rest of the server never reads `process.env` directly.
 * The payment-plane profile (`APERTURE_NETWORK`) is owned by
 * `fiber/nodes.ts`, which resolves it at import time; we re-export it from
 * there rather than reading it twice and risking two different answers.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PROFILE, ACTIVE_PROFILE, FIBER_CURRENCY, repoRoot, type NetworkProfile } from './fiber/nodes.js';

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface Config {
  /** HTTP + WebSocket port. */
  port: number;
  /** Interface to bind. `0.0.0.0` so a phone on the same LAN can reach the agent page. */
  bindHost: string;
  network: NetworkProfile;
  currency: 'Fibb' | 'Fibt' | 'Fibd';
  /** Database file and capture plates live under here. */
  dataDir: string;
  dbPath: string;
  capturesDir: string;
  iceServers: IceServer[];
  /** Renew an auto-renewing lease when less than this many seconds remain. */
  autoRenewLeadSeconds: number;
  tlsCertPath: string | null;
  tlsKeyPath: string | null;
  /** Identity of the demo renter wallet that pays invoices on the renter's behalf. */
  renterId: string;
  renterName: string;
  /** Fail-safe windows from docs/04-architecture.md §2. */
  heartbeatTimeoutMs: number;
  grantAckTimeoutMs: number;
  streamUpTimeoutMs: number;
  /** How long an unpaid hold invoice keeps the device reserved. */
  payWindowMs: number;
  /** How long a capture request may take before the server gives up. */
  captureTimeoutMs: number;
  /** Outer bound on one payment operation. A timeout never decides the outcome. */
  paymentOpTimeoutMs: number;
  /** Static builds served when present. */
  webDist: string;
  agentDist: string;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative number, got ${JSON.stringify(raw)}`);
  }
  return Math.floor(value);
}

function envString(name: string): string | null {
  const raw = process.env[name];
  return raw === undefined || raw.trim() === '' ? null : raw.trim();
}

function parseIceServers(raw: string | null): IceServer[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`APERTURE_ICE_SERVERS must be JSON: ${(err as Error).message}`);
  }
  if (!Array.isArray(parsed)) throw new Error('APERTURE_ICE_SERVERS must be a JSON array');
  return parsed as IceServer[];
}

/** A PEM blob may be given inline or as a path; both are accepted. */
function resolvePem(value: string | null): string | null {
  if (!value) return null;
  if (value.includes('-----BEGIN')) return value;
  const file = path.resolve(value);
  if (!fs.existsSync(file)) throw new Error(`TLS file not found: ${file}`);
  return fs.readFileSync(file, 'utf8');
}

export function loadConfig(): Config {
  const root = repoRoot();
  const dataDir = envString('APERTURE_DATA_DIR')
    ? path.resolve(envString('APERTURE_DATA_DIR') as string)
    : path.join(root, 'server', 'data');

  const tlsCertPath = resolvePem(envString('APERTURE_TLS_CERT'));
  const tlsKeyPath = resolvePem(envString('APERTURE_TLS_KEY'));
  if ((tlsCertPath && !tlsKeyPath) || (!tlsCertPath && tlsKeyPath)) {
    throw new Error('APERTURE_TLS_CERT and APERTURE_TLS_KEY must be set together');
  }

  return {
    port: envInt('PORT', 8787),
    bindHost: envString('APERTURE_BIND_HOST') ?? '0.0.0.0',
    network: PROFILE,
    currency: FIBER_CURRENCY,
    dataDir,
    dbPath: path.join(dataDir, 'aperture.db'),
    capturesDir: path.join(dataDir, 'captures'),
    iceServers: parseIceServers(envString('APERTURE_ICE_SERVERS')),
    autoRenewLeadSeconds: envInt('APERTURE_AUTO_RENEW_LEAD_SECONDS', 15),
    tlsCertPath,
    tlsKeyPath,
    renterId: envString('APERTURE_RENTER_ID') ?? 'demo-renter',
    renterName: envString('APERTURE_RENTER_NAME') ?? 'Demo renter',
    heartbeatTimeoutMs: envInt('APERTURE_HEARTBEAT_TIMEOUT_MS', 3_000),
    grantAckTimeoutMs: envInt('APERTURE_GRANT_ACK_TIMEOUT_MS', 5_000),
    streamUpTimeoutMs: envInt('APERTURE_STREAM_UP_TIMEOUT_MS', 10_000),
    payWindowMs: envInt('APERTURE_PAY_WINDOW_MS', 180_000),
    captureTimeoutMs: envInt('APERTURE_CAPTURE_TIMEOUT_MS', 20_000),
    paymentOpTimeoutMs: envInt('APERTURE_PAYMENT_OP_TIMEOUT_MS', 30_000),
    webDist: path.join(root, 'web', 'dist'),
    agentDist: path.join(root, 'agent', 'dist'),
  };
}

/** True when the process should serve HTTPS (needed for camera access on a phone). */
export function tlsEnabled(config: Config): boolean {
  return Boolean(config.tlsCertPath && config.tlsKeyPath);
}

export { ACTIVE_PROFILE };
