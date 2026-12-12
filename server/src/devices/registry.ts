/**
 * Device registry: registration, updates, listing, availability and the latest
 * preview frame.
 *
 * A device's *status* is derived, never stored as truth: it is a function of
 * whether an agent socket is attached, whether its heartbeat is fresh, and
 * whether a lease holds it. Storing it would let a crashed agent leave a
 * device looking available forever.
 */
import crypto from 'node:crypto';
import { median, type Device, type DeviceManifest, type DevicePricing, type DeviceStats, type DeviceStatus } from '@aperture/shared';
import { all, one, run, transaction, parseJson, type DeviceRow } from '../db.js';
import type { Config } from '../config.js';
import { defaultPricing, DevicePricingSchema, PricingPatchSchema } from './manifest.js';

export interface RegisterInput {
  /** Supplied by the agent so it can reconnect to the same device. */
  deviceKey?: string | null;
  manifest: DeviceManifest;
  pricing?: Partial<DevicePricing> | null;
  hostName?: string | null;
}

export interface RegisterResult {
  device: Device;
  deviceKey: string;
  created: boolean;
}

export interface UpdateInput {
  manifest?: Partial<DeviceManifest>;
  pricing?: Partial<DevicePricing>;
  hostName?: string;
}

export interface PreviewFrame {
  jpeg: Buffer;
  updatedAt: number;
}

const MIN_DEVICE_KEY_LENGTH = 8;

export class DeviceRegistry {
  /** Preview frames are ephemeral and cheap; they stay in memory only. */
  private readonly previews = new Map<string, PreviewFrame>();
  private readonly connected = new Set<string>();

  constructor(private readonly config: Config) {}

  // ── Registration ─────────────────────────────────────────────────────────

  register(input: RegisterInput): RegisterResult {
    const provided = input.deviceKey?.trim() ?? '';
    if (provided && provided.length < MIN_DEVICE_KEY_LENGTH) {
      throw new Error(`deviceKey must be at least ${MIN_DEVICE_KEY_LENGTH} characters`);
    }
    const deviceKey = provided || crypto.randomBytes(24).toString('hex');
    const existing = one<DeviceRow>('SELECT * FROM devices WHERE device_key = ?', deviceKey);

    const pricing = this.resolvePricing(input.manifest.kind, input.pricing);
    const hostName = input.hostName?.trim() || existing?.host_name || 'Anonymous host';

    if (existing) {
      run(
        'UPDATE devices SET manifest_json = ?, pricing_json = ?, host_name = ? WHERE id = ?',
        JSON.stringify(input.manifest),
        JSON.stringify(pricing),
        hostName,
        existing.id,
      );
      return { device: this.mustGet(existing.id), deviceKey, created: false };
    }

    const id = `dev_${crypto.randomBytes(8).toString('hex')}`;
    const createdAt = Date.now();
    run(
      `INSERT INTO devices (id, device_key, host_name, manifest_json, pricing_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'offline', ?)`,
      id,
      deviceKey,
      hostName,
      JSON.stringify(input.manifest),
      JSON.stringify(pricing),
      createdAt,
    );
    return { device: this.mustGet(id), deviceKey, created: true };
  }

  update(id: string, patch: UpdateInput): Device {
    const row = this.row(id);
    if (!row) throw new Error(`unknown device ${id}`);
    const manifest = { ...parseJson<DeviceManifest>(row.manifest_json, {} as DeviceManifest), ...patch.manifest };
    const currentPricing = parseJson<DevicePricing>(row.pricing_json, defaultPricing(manifest.kind));
    const pricingPatch = patch.pricing ? PricingPatchSchema.parse(patch.pricing) : {};
    const pricing = DevicePricingSchema.parse({ ...currentPricing, ...pricingPatch }) as DevicePricing;
    const hostName = patch.hostName?.trim() || row.host_name;

    transaction(() => {
      run(
        'UPDATE devices SET manifest_json = ?, pricing_json = ?, host_name = ? WHERE id = ?',
        JSON.stringify(manifest),
        JSON.stringify(pricing),
        hostName,
        id,
      );
    });
    return this.mustGet(id);
  }

  private resolvePricing(kind: DeviceManifest['kind'], supplied?: Partial<DevicePricing> | null): DevicePricing {
    const base = defaultPricing(kind);
    if (!supplied) return base;
    const patch = PricingPatchSchema.parse(supplied);
    return DevicePricingSchema.parse({ ...base, ...patch }) as DevicePricing;
  }

  // ── Reads ────────────────────────────────────────────────────────────────

  get(id: string): Device | null {
    const row = this.row(id);
    return row ? this.toDevice(row) : null;
  }

  mustGet(id: string): Device {
    const device = this.get(id);
    if (!device) throw new Error(`unknown device ${id}`);
    return device;
  }

  getByKey(deviceKey: string): Device | null {
    const row = one<DeviceRow>('SELECT * FROM devices WHERE device_key = ?', deviceKey);
    return row ? this.toDevice(row) : null;
  }

  list(): Device[] {
    const rows = all<DeviceRow>('SELECT * FROM devices ORDER BY created_at DESC');
    const devices = rows.map((row) => this.toDevice(row));
    const rank: Record<DeviceStatus, number> = { available: 0, leased: 1, starting: 2, offline: 3 };
    return devices.sort((a, b) => rank[a.status] - rank[b.status] || b.createdAt - a.createdAt);
  }

  verifyKey(id: string, deviceKey: string | null | undefined): boolean {
    if (!deviceKey) return false;
    const row = this.row(id);
    return Boolean(row) && timingSafeEqual(row!.device_key, deviceKey);
  }

  // ── Live state ───────────────────────────────────────────────────────────

  setConnected(id: string, connected: boolean): void {
    if (connected) this.connected.add(id);
    else {
      this.connected.delete(id);
      if (this.get(id)?.manifest.kind === 'camera') this.previews.delete(id);
    }
    this.persistStatus(id);
  }

  isConnected(id: string): boolean {
    return this.connected.has(id);
  }

  /** Record an agent heartbeat. This is what keeps a device "alive". */
  touch(id: string, at: number): void {
    run('UPDATE devices SET last_seen_at = ? WHERE id = ?', at, id);
  }

  setCurrentLease(id: string, leaseId: string | null): void {
    if (leaseId && this.get(id)?.manifest.kind === 'camera') this.previews.delete(id);
    run('UPDATE devices SET current_lease_id = ? WHERE id = ?', leaseId, id);
    this.persistStatus(id);
  }

  /**
   * Release the machine, but only while this lease still holds it. A lease that
   * ends late must never take the reservation of the lease that replaced it.
   */
  releaseLease(id: string, leaseId: string): void {
    run('UPDATE devices SET current_lease_id = NULL WHERE id = ? AND current_lease_id = ?', id, leaseId);
    this.persistStatus(id);
  }

  setPreview(id: string, jpeg: Buffer, at: number): void {
    this.previews.set(id, { jpeg, updatedAt: at });
    run('UPDATE devices SET preview_updated_at = ? WHERE id = ?', at, id);
  }

  preview(id: string): PreviewFrame | null {
    const frame = this.previews.get(id);
    if (!frame) return null;
    const row = this.row(id);
    if (!row) return null;
    if (this.statusOf(row) !== 'available' && parseJson<Partial<DeviceManifest>>(row.manifest_json, {}).kind === 'camera') return null;
    return frame;
  }

  /** A device may be leased only when it is alive, idle and past its handshake. */
  isAvailable(id: string): boolean {
    return this.get(id)?.status === 'available';
  }

  // ── Stats ────────────────────────────────────────────────────────────────

  stats(deviceId: string): DeviceStats {
    const leases = all<{ consumed_seconds: number; median_latency_ms: number | null }>(
      'SELECT consumed_seconds, median_latency_ms FROM leases WHERE device_id = ? AND started_at IS NOT NULL',
      deviceId,
    );
    const payments = all<{ amount_shannons: string; kind: string; status: string }>(
      `SELECT p.amount_shannons, p.kind, p.status
         FROM payments p JOIN leases l ON l.id = p.lease_id
        WHERE l.device_id = ?`,
      deviceId,
    );
    let earned = 0n;
    for (const p of payments) {
      if (p.status !== 'settled') continue;
      const amount = BigInt(p.amount_shannons);
      earned += p.kind === 'refund' ? -amount : amount;
    }
    const captures = one<{ n: number }>('SELECT COUNT(*) AS n FROM captures WHERE device_id = ?', deviceId);
    const latencies = leases
      .map((l) => l.median_latency_ms)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

    return {
      leases: leases.length,
      seconds: Math.round(leases.reduce((sum, l) => sum + l.consumed_seconds, 0)),
      earnedShannons: (earned < 0n ? 0n : earned).toString(),
      captures: captures?.n ?? 0,
      medianLatencyMs: median(latencies),
    };
  }

  // ── Internals ────────────────────────────────────────────────────────────

  private row(id: string): DeviceRow | undefined {
    return one<DeviceRow>('SELECT * FROM devices WHERE id = ?', id);
  }

  private statusOf(row: DeviceRow): DeviceStatus {
    if (!this.connected.has(row.id)) return 'offline';
    // Attached but not yet heard from: the handshake is still in progress.
    if (row.last_seen_at === null) return 'starting';
    if (Date.now() - row.last_seen_at > this.config.heartbeatTimeoutMs) return 'offline';
    if (row.current_lease_id) return 'leased';
    return 'available';
  }

  private toDevice(row: DeviceRow): Device {
    return {
      id: row.id,
      deviceKey: row.device_key,
      manifest: parseJson<DeviceManifest>(row.manifest_json, {} as DeviceManifest),
      pricing: parseJson<DevicePricing>(row.pricing_json, defaultPricing('camera')),
      status: this.statusOf(row),
      hostName: row.host_name,
      lastSeenAt: row.last_seen_at,
      previewUpdatedAt: this.previews.get(row.id)?.updatedAt ?? null,
      currentLeaseId: row.current_lease_id,
      createdAt: row.created_at,
      stats: this.stats(row.id),
    };
  }

  /** The device key authenticates the agent; it must never reach a renter. */
  toPublic(device: Device): Device {
    const { deviceKey: _secret, ...rest } = device;
    return rest;
  }

  private persistStatus(id: string): void {
    const row = this.row(id);
    if (!row) return;
    run('UPDATE devices SET status = ? WHERE id = ?', this.statusOf(row), id);
  }
}

function timingSafeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
