import { randomBytes } from 'node:crypto';
import type { Router } from 'express';
import { z } from 'zod';
import type { DeviceRegistry } from '../devices/registry.js';

const pulse = z.object({
  client: z.string().regex(/^[a-f0-9]{32}$/),
  step: z.enum(['opened', 'preview', 'joining', 'online', 'paused', 'reconnecting', 'offline', 'denied']),
  device: z.string().max(120).optional(),
  sequence: z.number().int().nonnegative(),
});
type Link = { expires: number; seen: number; phone?: z.infer<typeof pulse> };

// A link conveys progress only. Never put the listing key, camera frames or a
// renter identity in the pairing code. The registry decides availability.
export function mountPhone(router: Router, registry: DeviceRegistry) {
  const links = new Map<string, Link>();
  const lifetime = 10 * 60_000;
  router.use('/phones', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.post('/phones', (_req, res) => {
    const now = Date.now();
    for (const [code, link] of links) if (link.expires <= now) links.delete(code);
    if (links.size >= 1024) return res.status(429).json({ error: 'Try again shortly.' });
    const code = randomBytes(16).toString('base64url');
    links.set(code, { expires: now + lifetime, seen: 0 });
    res.status(201).json({ code, validFor: lifetime });
  });

  router.delete('/phones/:code', (req, res) => {
    links.delete(req.params.code);
    res.json({ closed: true });
  });

  router.post('/phones/:code', (req, res) => {
    const link = links.get(req.params.code);
    if (!link || link.expires <= Date.now()) return res.sendStatus(410);
    const body = pulse.safeParse(req.body);
    if (!body.success) return res.sendStatus(400);
    const next = body.data;
    if (link.phone && link.phone.client !== next.client) return res.sendStatus(409);
    if (next.step === 'online') {
      if (!next.device || !registry.verifyKey(next.device, req.get('x-device-key'))) return res.sendStatus(403);
    } else delete next.device;
    if (!link.phone || next.sequence > link.phone.sequence) {
      link.phone = next;
      link.seen = Date.now();
      link.expires = link.seen + lifetime;
    }
    res.sendStatus(204);
  });

  router.get('/phones/:code', (req, res) => {
    const link = links.get(req.params.code);
    const now = Date.now();
    if (!link || link.expires <= now) return res.status(410).json({ error: 'Code expired' });
    const phone = link.phone;
    const device = phone?.device ? registry.get(phone.device) : null;
    const late = now - link.seen > 6500;
    let step: string = phone?.step ?? 'waiting';
    if (step === 'online')
      step = device && ['available', 'leased'].includes(device.status) ? device.status : 'reconnecting';
    if (phone && late && !['offline', 'paused', 'denied'].includes(step)) step = 'lost';
    const live = step === 'available' || step === 'leased';
    res.json({
      step,
      validFor: link.expires - now,
      device:
        live && device
          ? {
              id: device.id,
              name: device.manifest.name,
              preview:
                step === 'available' && device.previewUpdatedAt && now - device.previewUpdatedAt < 6500
                  ? device.previewUpdatedAt
                  : null,
            }
          : null,
    });
  });
}
