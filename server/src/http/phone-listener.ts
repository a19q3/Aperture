import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import { isIPv4 } from 'node:net';
import path from 'node:path';
import express, { type Express } from 'express';
import { repoRoot } from '../fiber/nodes.js';
import type { RealtimeHub } from '../realtime/hub.js';

// Optional LAN companion for a loopback desktop. Only publish the camera
// client and its own host operations, never the renter or wallet surface.
export function phoneListener(app: Express, hub: RealtimeHub) {
  const host = process.env.APERTURE_PHONE_HOST;
  if (!host) return null;
  const port = Number(process.env.APERTURE_PHONE_PORT || 8787);
  if (!isIPv4(host) || host === '0.0.0.0' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Choose a specific LAN IPv4 address and phone port.');
  }
  const root = path.join(repoRoot(), 'server/tls');
  const issued = path.join(root, 'phone-' + host);
  const defaults = fs.existsSync(path.join(issued, 'cert.pem')) ? issued : root;
  const cert = fs.readFileSync(process.env.APERTURE_PHONE_CERT || path.join(defaults, 'cert.pem'));
  const key = fs.readFileSync(process.env.APERTURE_PHONE_KEY || path.join(defaults, 'key.pem'));
  const leaf = new X509Certificate(cert);
  if (!leaf.checkIP(host) || Date.parse(leaf.validTo) <= Date.now()) {
    throw new Error('The camera certificate must cover this LAN address and be current.');
  }
  // A developer may transfer the public test root from their own desktop.
  // Serve only a verified public certificate, never the underlying file.
  const publicRoot = path.join(issued, 'Aperture-local.crt');
  let fingerprint: string | undefined;
  if (fs.existsSync(publicRoot)) {
    const ca = new X509Certificate(fs.readFileSync(publicRoot));
    if (ca.ca && leaf.verify(ca.publicKey)) {
      fingerprint = ca.fingerprint256;
      app.get('/api/phones/certificate.crt', (_req, res) => {
        res
          .set('Cache-Control', 'no-store')
          .attachment('Aperture-local.crt')
          .type('application/x-x509-ca-cert')
          .send(ca.raw);
      });
    }
  }
  const mobile = express();
  mobile.disable('x-powered-by');
  mobile.use((req, res, next) => {
    const p = req.path;
    const allowed =
      (req.method === 'GET' &&
        (p.startsWith('/agent/') || p === '/api/health' || /^\/media\/half\/(moon|diatom)-sm\.webp$/.test(p))) ||
      (req.method === 'POST' && (/^\/api\/phones\/[\w-]+$/.test(p) || /^\/api\/leases\/[\w-]+\/kill$/.test(p)));
    if (!allowed) {
      res.sendStatus(404);
      return;
    }
    next();
  });
  mobile.use(app);
  const server = https.createServer({ cert, key }, mobile);
  hub.listenForPhones(server);
  return { server, host, port, fingerprint, origin: `https://${host}:${port}` };
}
