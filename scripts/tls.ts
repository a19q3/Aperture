/**
 * Self-signed TLS for the Aperture server, so a real phone can open the agent
 * page. Browsers only expose `getUserMedia` in a secure context, and a LAN IP
 * over plain HTTP is not one — `https://192.168.x.x:8787/agent/` is.
 *
 *   pnpm tls                 # write server/tls/{cert.pem,key.pem} for this machine
 *   pnpm start:tls           # run the server with them
 *
 * The certificate covers localhost, this machine's LAN addresses and anything
 * listed in APERTURE_TLS_HOSTS (comma separated, e.g. "DNS:aperture.example,IP:203.0.113.4").
 * A phone will show a warning the first time; accept it, or install cert.pem
 * as a trusted CA on the phone.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { repoRoot } from '../server/src/fiber/nodes.js';

const outDir = path.join(repoRoot(), 'server', 'tls');
const certPath = path.join(outDir, 'cert.pem');
const keyPath = path.join(outDir, 'key.pem');
const days = Number(process.env.APERTURE_TLS_DAYS ?? 825);

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) out.push(addr.address);
      if (addr.family === 'IPv6' && !addr.internal) out.push(addr.address);
    }
    void name;
  }
  return [...new Set(out)];
}

const extra = (process.env.APERTURE_TLS_HOSTS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const sans = [
  'DNS:localhost',
  'DNS:aperture.local',
  'IP:127.0.0.1',
  'IP:::1',
  ...lanAddresses().map((ip) => (ip.includes(':') ? `IP:${ip}` : `IP:${ip}`)),
  ...extra,
];

fs.mkdirSync(outDir, { recursive: true });
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-days',
    String(days),
    '-subj',
    '/CN=aperture.local/O=Aperture',
    '-addext',
    `subjectAltName=${sans.join(',')}`,
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign',
    '-addext',
    'extendedKeyUsage=serverAuth',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
fs.chmodSync(keyPath, 0o600);

const port = process.env.PORT ?? '8787';
const lan = lanAddresses().filter((ip) => !ip.includes(':'));

console.log(`• certificate  ${certPath}`);
console.log(`• private key  ${keyPath} (0600)`);
console.log(`• valid for    ${sans.join(', ')}`);
console.log(`• expires      ${new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)}`);
console.log('');
console.log('Run the server with:');
console.log('  pnpm start:tls');
console.log('');
console.log('Then open on the phone (same network):');
for (const ip of lan.length ? lan : ['127.0.0.1']) {
  console.log(`  https://${ip}:${port}/agent/`);
}

// A QR code in the terminal saves typing a long URL on a phone keyboard.
const url = `https://${lan[0] ?? '127.0.0.1'}:${port}/agent/`;
try {
  const require = createRequire(path.join(repoRoot(), 'web', 'package.json'));
  const QRCode = require('qrcode') as { toString: (text: string, opts: object) => Promise<string> };
  const qr = await QRCode.toString(url, { type: 'terminal', small: true });
  console.log('');
  console.log(qr.trimEnd());
} catch {
  console.log('');
  console.log('(install the web app dependencies to print a QR code here)');
}
