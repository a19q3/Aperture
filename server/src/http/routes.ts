import { walletRouter } from './wallet.js';
/**
 * The REST API (docs/04-architecture.md §5).
 *
 * Errors are always `{ error, detail? }`. The status codes carry meaning:
 * 409 the device is leased or offline, 402 the payment cannot be made, 503 the
 * payment plane is not ready, 504 the machine did not answer a capture.
 *
 * Response shapes, for the web app:
 *   GET  /api/devices            → { devices }
 *   GET  /api/devices/:id        → { device, fieldLog, stats }
 *   POST /api/devices/register   → { device, deviceKey }
 *   PATCH /api/devices/:id       → { device }
 *   GET  /api/quote              → LeaseQuote
 *   POST /api/leases             → CreateLeaseResponse
 *   GET  /api/leases/:id         → { lease }
 *   POST /api/leases/:id/pay     → { lease }   (escrow locked; activation follows)
 *   POST /api/leases/:id/abort   → { lease }
 *   PATCH /api/leases/:id        → { lease }   (auto-renew and its budget)
 *   POST /api/leases/:id/renew   → RenewLeaseResponse
 *   POST /api/leases/:id/release → { lease }
 *   POST /api/leases/:id/kill    → { lease }   (host only, device key)
 *   POST /api/leases/:id/capture → { capture }
 *   GET  /api/captures           → { captures }
 *   GET  /api/ledger             → LedgerSummary  (scoped to the caller)
 *   GET  /api/network            → NetworkStatus
 *   GET  /api/health             → { ok, …, iceServers }
 *   GET  /api/me                 → { renter }   (the token's renter and spend limit)
 *   POST /api/admin/tokens       → { token, … } (admin token; plaintext shown once)
 *   GET  /api/admin/tokens       → { tokens }
 *   DELETE /api/admin/tokens/:id → { revoked }
 *
 * Everything that acts on a lease needs a renter token (`Authorization:
 * Bearer …`). The lease's `renterId` comes from the token, never from the body,
 * and a lease that belongs to another renter answers 403. `/kill` is the host's
 * and keeps its device key. Mutating lease calls accept `Idempotency-Key`, so a
 * retry cannot pay, renew or release twice.
 */
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import os from 'node:os';
import { mountPhone } from './phone.js';
import { z } from 'zod';
import type { CreateLeaseRequest, DeviceManifest, LeaseQuote } from '@aperture/shared';
import { tlsEnabled, type Config } from '../config.js';
import type { DeviceRegistry } from '../devices/registry.js';
import { DeviceManifestSchema, ManifestPatchSchema, PricingPatchSchema } from '../devices/manifest.js';
import { LeaseError, type LeaseManager } from '../leases/manager.js';
import { AuthError, type RenterAuth } from '../auth/tokens.js';
import { PaymentError, type PaymentService } from '../payments/service.js';
import { CaptureError, type RealtimeHub } from '../realtime/hub.js';
import type { CaptureStore } from '../captures/store.js';
import { mountPairs, recordGuestAuthor } from '../captures/pairs.js';
import { ledgerSummary } from '../ledger.js';

export interface RouteDeps {
  config: Config;
  registry: DeviceRegistry;
  manager: LeaseManager;
  payments: PaymentService;
  captures: CaptureStore;
  hub: RealtimeHub;
  auth: RenterAuth;
  startedAt: number;
  phoneOrigin?: string;
  phoneCertificate?: string;
}

const RegisterBodySchema = z.object({
  manifest: DeviceManifestSchema,
  pricing: PricingPatchSchema.optional(),
  hostName: z.string().max(80).optional(),
  deviceKey: z.string().min(8).max(200).optional(),
});

const PatchDeviceBodySchema = z.object({
  manifest: ManifestPatchSchema.optional(),
  pricing: PricingPatchSchema.optional(),
  hostName: z.string().max(80).optional(),
});

const CreateLeaseBodySchema = z.object({
  deviceId: z.string().min(1),
  seconds: z.number().positive(),
  autoRenew: z.boolean().optional(),
  autoRenewBudgetShannons: z.string().regex(/^\d+$/).optional(),
});

const RenewBodySchema = z.object({ seconds: z.number().positive().optional(), expectedPurchasedSeconds: z.number().int().nonnegative().optional() });

const PatchLeaseBodySchema = z.object({
  autoRenew: z.boolean(),
  autoRenewBudgetShannons: z.string().regex(/^\d+$/).nullable().optional(),
});

const CaptureBodySchema = z.object({ caption: z.string().max(280).optional() });

const IssueTokenBodySchema = z.object({
  renterId: z.string().min(1).max(120),
  displayName: z.string().min(1).max(120).optional(),
  label: z.string().max(200).optional(),
  /** null lifts the cap; omitting it uses the server's default. */
  spendCapShannons: z.string().regex(/^\d+$/).nullable().optional(),
});

const ESCROW_NOTE =
  'The payment is held in a Fiber HTLC on the host node. It settles only when the machine delivers; ' +
  'if the machine fails, the invoice is cancelled and nothing is charged.';

/** Where the agent page can be opened from another device on the same network. */
function lanAgentUrls(config: Config): string[] {
  const scheme = tlsEnabled(config) ? 'https' : 'http';
  const urls: string[] = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    if (/^(docker|br-|veth|tailscale|tun|utun|wg|virbr|vmnet|vbox|podman)/i.test(name)) continue;
    for (const entry of entries ?? []) {
      if (!['::','0.0.0.0',entry.address].includes(config.bindHost)) continue;
      if (entry.family === 'IPv4' && !entry.internal) urls.push(`${scheme}://${entry.address}:${config.port}/agent/`);
    }
  }
  return urls;
}

export function createRouter(deps: RouteDeps): Router {
  const router = express.Router();
  const { config, registry, manager, payments, captures, hub, auth } = deps;
  mountPhone(router, registry);
  mountPairs(router,deps,req=>{const token=renterTokenFrom(req);return token?auth.verify(token):null;});
  router.use('/wallet', walletRouter(auth, manager));

  // ── Health and network ───────────────────────────────────────────────────

  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'aperture-server',
      network: config.network,
      currency: config.currency,
      uptimeSeconds: Math.round((Date.now() - deps.startedAt) / 1000),
      // The wire protocol has no field for ICE servers, so they are published
      // here for the web app and the agent to pick up.
      iceServers: config.iceServers,
      // A phone cannot open "localhost", so the host page's QR code needs an
      // address this machine is actually reachable on.
      lanUrls: deps.phoneOrigin ? [deps.phoneOrigin + '/agent/'] : lanAgentUrls(config),
      phoneOrigin: deps.phoneOrigin,
      phoneCertificate: deps.phoneCertificate,
    });
  });

  router.get('/network', async (_req, res, next) => {
    try {
      res.json(await payments.networkStatus());
    } catch (err) {
      next(err);
    }
  });

  // ── Who am I, and what may I spend ───────────────────────────────────────

  router.get('/me', (req, res, next) => {
    try {
      const identity = auth.verify(renterTokenFrom(req));
      res.json({ renter: auth.session(identity) });
    } catch (err) {
      next(err);
    }
  });

  // ── Admin: renter tokens ─────────────────────────────────────────────────

  router.post('/admin/tokens', (req, res, next) => {
    try {
      auth.requireAdmin(adminTokenFrom(req));
      const body = IssueTokenBodySchema.parse(req.body ?? {});
      const issued = auth.issue({
        renterId: body.renterId,
        ...(body.displayName ? { displayName: body.displayName } : {}),
        ...(body.label ? { label: body.label } : {}),
        ...(body.spendCapShannons === undefined ? {} : { spendCapShannons: body.spendCapShannons }),
      });
      // The plaintext is shown exactly once: only its hash is stored.
      res.status(201).json({
        token: issued.token,
        tokenId: issued.tokenId,
        renterId: issued.renterId,
        displayName: issued.displayName,
        spendCapShannons: issued.spendCapShannons,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/admin/tokens', (req, res, next) => {
    try {
      auth.requireAdmin(adminTokenFrom(req));
      res.json({ tokens: auth.list() });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/admin/tokens/:id', (req, res, next) => {
    try {
      auth.requireAdmin(adminTokenFrom(req));
      res.json({ revoked: auth.revoke(req.params.id) });
    } catch (err) {
      next(err);
    }
  });

  // ── Devices ──────────────────────────────────────────────────────────────

  router.get('/devices', (_req, res) => {
    res.json({ devices: registry.list().map((device) => registry.toPublic(device)) });
  });

  router.get('/devices/:id', (req, res) => {
    const device = registry.get(req.params.id);
    if (!device) {
      res.status(404).json({ error: 'unknown device', detail: `no device with id ${req.params.id}` });
      return;
    }
    const stats = device.stats;
    res.json({
      device: registry.toPublic(device),
      fieldLog: captures.list({ deviceId: device.id, limit: 50 }),
      stats,
    });
  });

  router.get('/devices/:id/preview.jpg', (req, res) => {
    const frame = registry.preview(req.params.id);
    if (!frame) {
      res.status(404).json({ error: 'no preview yet', detail: 'the agent has not sent a frame' });
      return;
    }
    res.setHeader('cache-control', 'no-store');
    res.type('image/jpeg').send(frame.jpeg);
  });

  router.post('/devices/register', (req, res, next) => {
    try {
      const body = RegisterBodySchema.parse(req.body);
      const result = registry.register({
        manifest: body.manifest as DeviceManifest,
        pricing: body.pricing,
        hostName: body.hostName,
        deviceKey: body.deviceKey,
      });
      res.status(result.created ? 201 : 200).json({
        device: registry.toPublic(result.device),
        deviceKey: result.deviceKey,
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/devices/:id', (req, res, next) => {
    try {
      const id = req.params.id;
      if (!registry.get(id)) {
        res.status(404).json({ error: 'unknown device', detail: `no device with id ${id}` });
        return;
      }
      if (!registry.verifyKey(id, deviceKeyFrom(req))) {
        res.status(403).json({ error: 'device key required', detail: 'send it as x-device-key' });
        return;
      }
      const body = PatchDeviceBodySchema.parse(req.body);
      const device = registry.update(id, {
        ...(body.manifest ? { manifest: body.manifest as Partial<DeviceManifest> } : {}),
        ...(body.pricing ? { pricing: body.pricing } : {}),
        ...(body.hostName ? { hostName: body.hostName } : {}),
      });
      hub.pushDeviceConfig(id, (body.manifest ?? {}) as Partial<DeviceManifest>, device.pricing);
      res.json({ device: registry.toPublic(device) });
    } catch (err) {
      next(err);
    }
  });

  // ── Quote ────────────────────────────────────────────────────────────────

  router.get('/quote', async (req, res, next) => {
    try {
      const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId : '';
      const seconds = Number(req.query.seconds);
      const device = registry.get(deviceId);
      if (!device) {
        res.status(404).json({ error: 'unknown device', detail: `no device with id ${deviceId}` });
        return;
      }
      if (!Number.isFinite(seconds) || seconds <= 0) {
        res.status(400).json({ error: 'seconds must be a positive number' });
        return;
      }
      const whole = Math.floor(seconds);
      if (whole > device.pricing.maxBlockSeconds) {
        res.status(400).json({
          error: `the largest block is ${device.pricing.maxBlockSeconds} s`,
        });
        return;
      }
      const rawToken = renterTokenFrom(req);
      const actor = rawToken ? auth.verify(rawToken) : null;
      const paymentPort = actor ? payments.forActor(actor) : payments;
      const readiness = await paymentPort.readiness();
      if (!readiness.ready) {
        res.status(503).json({ error: 'the payment plane is not ready', detail: readiness.note });
        return;
      }
      const price = BigInt(device.pricing.pricePerSecondShannons);
      const amount = price * BigInt(whole);
      const route = await paymentPort.quoteRoute(amount);
      const quote: LeaseQuote = {
        deviceId: device.id,
        seconds: whole,
        pricePerSecondShannons: device.pricing.pricePerSecondShannons,
        amountShannons: amount.toString(),
        route,
        escrowNote:
          ESCROW_NOTE +
          (whole < device.pricing.minBlockSeconds
            ? ` The smallest block this machine sells is ${device.pricing.minBlockSeconds} s.`
            : ''),
      };
      res.json(quote);
    } catch (err) {
      next(err);
    }
  });

  // ── Leases ───────────────────────────────────────────────────────────────

  router.post('/leases', async (req, res, next) => {
    try {
      const identity = auth.verify(renterTokenFrom(req));
      const body = CreateLeaseBodySchema.parse(req.body);
      const created = await manager.createLease(body as CreateLeaseRequest, identity, {
        idempotencyKey: idempotencyKeyFrom(req),
      });
      if (identity.renterId === deps.config.renterId) recordGuestAuthor(req, identity.renterId, created.lease.id);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.get('/leases/:id', (req, res, next) => {
    try {
      const identity = auth.verify(renterTokenFrom(req));
      const lease = manager.getLease(req.params.id);
      if (!lease) {
        res.status(404).json({ error: 'unknown lease', detail: `no lease with id ${req.params.id}` });
        return;
      }
      if (lease.renterId !== identity.renterId) {
        throw new AuthError(403, 'that lease belongs to another renter');
      }
      res.json({ lease });
    } catch (err) {
      next(err);
    }
  });

  router.post('/leases/:id/pay', async (req, res, next) => {
    try {
      const identity = auth.verify(renterTokenFrom(req));
      res.json({
        lease: await manager.payLease(req.params.id, identity, { idempotencyKey: idempotencyKeyFrom(req) }),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/leases/:id/abort', async (req, res, next) => {
    try {
      const identity = auth.verify(renterTokenFrom(req));
      res.json({
        lease: await manager.abortLease(req.params.id, identity, { idempotencyKey: idempotencyKeyFrom(req) }),
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/leases/:id', async (req, res, next) => {
    try {
      const identity = auth.verify(renterTokenFrom(req));
      const body = PatchLeaseBodySchema.parse(req.body ?? {});
      res.json({
        lease: await manager.setAutoRenew(
          req.params.id,
          identity,
          body.autoRenew,
          body.autoRenewBudgetShannons ?? null,
        ),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/leases/:id/renewal', (req, res, next) => {
    try {
      const identity = auth.verify(renterTokenFrom(req));
      const key = z.string().min(1).max(200).parse(req.query.key);
      res.json({payment: manager.renewalPayment(req.params.id, identity, key)});
    } catch(error) { next(error); }
  });
  router.post('/leases/:id/renew', async (req, res, next) => {
    try {
      const identity = auth.verify(renterTokenFrom(req));
      const body = RenewBodySchema.parse(req.body ?? {});
      res.json(
        await manager.renewLease(req.params.id, identity, body.seconds, {
          idempotencyKey: idempotencyKeyFrom(req),
          expectedPurchasedSeconds: body.expectedPurchasedSeconds,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  router.post('/leases/:id/release', async (req, res, next) => {
    try {
      const identity = auth.verify(renterTokenFrom(req));
      res.json({
        lease: await manager.releaseLease(req.params.id, identity, { idempotencyKey: idempotencyKeyFrom(req) }),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/leases/:id/kill', async (req, res, next) => {
    try {
      const lease = manager.getLease(req.params.id);
      if (!lease) {
        res.status(404).json({ error: 'unknown lease', detail: `no lease with id ${req.params.id}` });
        return;
      }
      if (!registry.verifyKey(lease.deviceId, deviceKeyFrom(req))) {
        res.status(403).json({
          error: 'device key required',
          detail: 'the kill switch belongs to the host: send x-device-key',
        });
        return;
      }
      res.json({ lease: await manager.killLease(req.params.id) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/leases/:id/capture', async (req, res, next) => {
    try {
      const identity = auth.verify(renterTokenFrom(req));
      const lease = manager.getLease(req.params.id);
      if (!lease) {
        res.status(404).json({ error: 'unknown lease', detail: `no lease with id ${req.params.id}` });
        return;
      }
      if (lease.renterId !== identity.renterId) {
        throw new AuthError(403, 'that lease belongs to another renter');
      }
      const body = CaptureBodySchema.parse(req.body ?? {});
      const capture = await hub.requestCapture(req.params.id, body.caption ?? '');
      res.status(201).json({ capture });
    } catch (err) {
      next(err);
    }
  });

  // ── Captures and ledger ──────────────────────────────────────────────────

  router.get('/captures', (req, res) => {
    const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId : undefined;
    const leaseId = typeof req.query.leaseId === 'string' ? req.query.leaseId : undefined;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
    res.json({ captures: captures.list({ deviceId, leaseId, limit }) });
  });

  router.get('/captures/:id/image.jpg', (req, res) => {
    const file = captures.imagePath(req.params.id);
    if (!file) {
      res.status(404).json({ error: 'unknown plate', detail: `no capture with id ${req.params.id}` });
      return;
    }
    res.setHeader('cache-control', 'public, max-age=31536000, immutable');
    // `send` hides every path with a dot-prefixed component unless told not to,
    // so a data directory such as `~/.aperture` would answer 404 for a plate
    // that is on disk. The path is already reduced to a basename inside the
    // captures directory, so nothing outside it can be reached.
    res.type('image/jpeg').sendFile(file, { dotfiles: 'allow' }, (err?: Error) => {
      if (!err || res.headersSent) return;
      res.status(404).json({ error: 'unknown plate', detail: `plate ${req.params.id} could not be read` });
    });
  });

  /**
   * The ledger is scoped to whoever is asking, because its figures name leases,
   * amounts and payment hashes: the admin token sees the whole marketplace, a
   * renter token sees only that renter's leases, and a device key sees only that
   * machine's. An anonymous caller is refused.
   */
  router.get('/ledger', (req, res, next) => {
    try {
      if (auth.isAdmin(adminTokenFrom(req))) {
        res.json(ledgerSummary());
        return;
      }
      const deviceKey = deviceKeyFrom(req);
      const device = deviceKey ? registry.getByKey(deviceKey) : null;
      if (device) {
        res.json(ledgerSummary({ deviceId: device.id }));
        return;
      }
      const identity = auth.verify(renterTokenFrom(req));
      res.json(ledgerSummary({ renterId: identity.renterId }));
    } catch (err) {
      next(err);
    }
  });

  router.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  // ── Errors ───────────────────────────────────────────────────────────────

  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: 'invalid request', detail: formatIssues(err) });
      return;
    }
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message, ...(err.detail ? { detail: err.detail } : {}) });
      return;
    }
    if (err instanceof LeaseError) {
      res.status(err.status).json({ error: err.message, ...(err.detail ? { detail: err.detail } : {}) });
      return;
    }
    if (err instanceof PaymentError) {
      res.status(err.kind === 'impossible' ? 402 : 503).json({
        error: err.message,
        ...(err.detail ? { detail: err.detail } : {}),
      });
      return;
    }
    if (err instanceof CaptureError) {
      res.status(err.status).json({ error: err.message, ...(err.detail ? { detail: err.detail } : {}) });
      return;
    }
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: 'invalid JSON body' });
      return;
    }
    console.error('[api] unhandled error', err);
    res.status(500).json({ error: 'internal error', detail: err instanceof Error ? err.message : String(err) });
  });

  return router;
}

function renterTokenFrom(req: Request): string | null {
  const header = req.header('authorization');
  if (header) {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match) return match[1]!.trim();
  }
  const alternative = req.header('x-renter-token');
  return alternative ? alternative.trim() : null;
}

function adminTokenFrom(req: Request): string | null {
  return req.header('x-admin-token')?.trim() ?? null;
}

/** A client-chosen key that makes a retried mutation safe. */
function idempotencyKeyFrom(req: Request): string | null {
  const key = req.header('idempotency-key')?.trim();
  return key ? key.slice(0, 200) : null;
}

function deviceKeyFrom(req: Request): string | null {
  const header = req.header('x-device-key');
  if (header) return header;
  const body = req.body as { deviceKey?: unknown } | undefined;
  if (body && typeof body.deviceKey === 'string') return body.deviceKey;
  const query = req.query.deviceKey;
  return typeof query === 'string' ? query : null;
}

function formatIssues(err: z.ZodError): string {
  return err.issues
    .slice(0, 4)
    .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
    .join('; ');
}
