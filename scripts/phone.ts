/**
 * Local Devnet camera preview. The renter app and wallet stay on loopback.
 * Only the phone listener is bound to the selected private network address.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isIPv4 } from 'node:net';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const privateIP = (address: string) =>
  isIPv4(address) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address);
const addresses = Object.entries(os.networkInterfaces())
  .filter(([name]) => !/^(docker|br-|veth|tailscale|tun|utun|wg|virbr|vmnet|vbox|podman)/i.test(name))
  .flatMap(([, entries]) =>
    (entries ?? []).filter((entry) => !entry.internal && privateIP(entry.address)).map((entry) => entry.address),
  );
const host = process.env.APERTURE_PHONE_HOST || (addresses.length === 1 ? addresses[0] : undefined);
if (!host || !privateIP(host))
  throw new Error('Choose your Wi-Fi or Ethernet address with APERTURE_PHONE_HOST. Found ' + addresses.join(', '));
const port = process.env.APERTURE_PHONE_PORT || '8787';
const dir = path.join(repo, 'server', 'tls', 'phone-' + host);
const cert = path.join(dir, 'cert.pem');
const key = path.join(dir, 'key.pem');
const ca = path.join(dir, 'Aperture-local.crt');

function setup() {
  if (fs.existsSync(cert) || fs.existsSync(key) || fs.existsSync(ca)) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The temporary signing key is discarded. Only the public test root and
  // the server's one-address leaf and private key survive issuance.
  const scratch = fs.mkdtempSync(path.join(dir, 'issue-'));
  const openssl = (...args: string[]) =>
    execFileSync('openssl', args, { cwd: scratch, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const id = randomBytes(6).toString('hex');
    openssl(
      'req',
      '-x509',
      '-nodes',
      '-newkey',
      'rsa:2048',
      '-sha256',
      '-days',
      '180',
      '-subj',
      '/CN=Aperture local ' + host + ' ' + id,
      '-keyout',
      'sign.key',
      '-out',
      'root.crt',
      '-addext',
      'basicConstraints=critical,CA:TRUE,pathlen:0',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign',
    );
    openssl(
      'req',
      '-new',
      '-nodes',
      '-newkey',
      'rsa:2048',
      '-keyout',
      'leaf.key',
      '-out',
      'leaf.csr',
      '-subj',
      '/CN=' + host,
    );
    fs.writeFileSync(
      path.join(scratch, 'extensions'),
      [
        'subjectAltName=IP:' + host,
        'basicConstraints=critical,CA:FALSE',
        'extendedKeyUsage=serverAuth',
        'keyUsage=critical,digitalSignature,keyEncipherment',
        'authorityKeyIdentifier=keyid,issuer',
      ].join('\n'),
    );
    openssl(
      'x509',
      '-req',
      '-in',
      'leaf.csr',
      '-CA',
      'root.crt',
      '-CAkey',
      'sign.key',
      '-CAcreateserial',
      '-days',
      '179',
      '-sha256',
      '-out',
      'leaf.crt',
      '-extfile',
      'extensions',
    );
    openssl('verify', '-CAfile', 'root.crt', '-verify_ip', host!, 'leaf.crt');
    fs.chmodSync(path.join(scratch, 'leaf.key'), 0o600);
    fs.renameSync(path.join(scratch, 'leaf.key'), key);
    fs.renameSync(path.join(scratch, 'leaf.crt'), cert);
    fs.renameSync(path.join(scratch, 'root.crt'), ca);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (!process.env.APERTURE_PHONE_CERT && !process.env.APERTURE_PHONE_KEY) {
  setup();
  const root = new X509Certificate(fs.readFileSync(ca));
  console.log('Local test certificate', ca);
  console.log('SHA-256', root.fingerprint256);
  process.env.APERTURE_PHONE_CERT = cert;
  process.env.APERTURE_PHONE_KEY = key;
} else if (!process.env.APERTURE_PHONE_CERT || !process.env.APERTURE_PHONE_KEY)
  throw new Error('Set both APERTURE_PHONE_CERT and APERTURE_PHONE_KEY.');
if (!process.argv.includes('--cert-only')) {
  if (!['web', 'agent'].every((name) => fs.existsSync(path.join(repo, name, 'dist/index.html'))))
    throw new Error('Run pnpm build before pnpm phone.');
  process.env.APERTURE_NETWORK = 'devnet';
  process.env.APERTURE_BIND_HOST = '127.0.0.1';
  process.env.PORT = process.env.PORT || '8818';
  process.env.APERTURE_PRINT_TOKENS = '0';
  process.env.APERTURE_DATA_DIR ||= path.join(
    os.homedir(),
    '.local',
    'share',
    'aperture',
    'previews',
    'phone',
    'devnet',
  );
  process.env.APERTURE_PHONE_HOST = host;
  process.env.APERTURE_PHONE_PORT = port;
  console.log('Pair your phone from http://localhost:' + process.env.PORT + '/host');
  await import('../server/src/index.js');
}
