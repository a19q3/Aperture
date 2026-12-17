/**
 * HTTP + WebSocket bootstrap.
 *
 * One process serves everything: the REST API, both WebSocket endpoints, the
 * web build at `/` and the agent build at `/agent/`. HTTPS is optional and
 * only needed for one thing — a phone will not hand out its camera over plain
 * HTTP on a LAN — so `APERTURE_TLS_CERT` / `APERTURE_TLS_KEY` switch the whole
 * server over.
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { installProxyFromEnv } from './lib/http.js';
import { loadConfig, tlsEnabled, type Config } from './config.js';
import { closeDatabase, openDatabase } from './db.js';
import { DeviceRegistry } from './devices/registry.js';
import { CaptureStore } from './captures/store.js';
import { SelfHostedRenterWallet } from './payments/wallet.js';
import { PaymentService } from './payments/service.js';
import { LeaseManager } from './leases/manager.js';
import { RenterAuth } from './auth/tokens.js';
import { RealtimeHub } from './realtime/hub.js';
import { phoneListener } from './http/phone-listener.js';
import { createRouter } from './http/routes.js';

// Node's fetch ignores HTTP(S)_PROXY; the Fiber nodes and the dev chain are on
// localhost and stay direct, public endpoints go through the proxy.
installProxyFromEnv();

const config = loadConfig();
openDatabase(config.dbPath);

const registry = new DeviceRegistry(config);
const captures = new CaptureStore(config);
const wallet = new SelfHostedRenterWallet(config.renterId, config.renterName);
const payments = new PaymentService(wallet, { opTimeoutMs: config.paymentOpTimeoutMs });
const auth = new RenterAuth(config);
const manager = new LeaseManager(config, registry, payments, auth);

const app = express();
const server = createServer(app, config);
const hub = new RealtimeHub({ server, config, registry, manager, captures, auth });
manager.setHub(hub);

app.disable('x-powered-by');
app.use((req, res, next) => {
  const signingWindow = req.path === '/wallet-bridge.html';
  res.setHeader('Cross-Origin-Opener-Policy', signingWindow ? 'same-origin-allow-popups' : 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', signingWindow ? 'unsafe-none' : 'require-corp');
  next();
});
app.use(cors);
app.use(express.json({ limit: '2mb' }));

const mobile = phoneListener(app, hub);
const startedAt = Date.now();
app.use('/api', createRouter({
  config, registry, manager, payments, captures, hub, auth, startedAt,
  phoneOrigin: mobile?.origin, phoneCertificate: mobile?.fingerprint,
}));

// Static builds are optional: the API works without them.
if (fs.existsSync(config.webDist)) {
  app.use(express.static(config.webDist));
  app.use((req, res, next) => {
    // Single-page fallback for the web app, never for the API or the agent.
    if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/agent')) {
      next();
      return;
    }
    const index = path.join(config.webDist, 'index.html');
    if (!fs.existsSync(index)) {
      next();
      return;
    }
    // Resolve the fixed file within the build root. An absolute deployment
    // path can include a hidden parent directory such as ~/.local/share.
    res.sendFile('index.html', { root: config.webDist });
  });
}
if (fs.existsSync(config.agentDist)) {
  app.use('/agent', express.static(config.agentDist));
}

app.use((_req, res) => {
  res.status(404).json({ error: 'not found' });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof SyntaxError) {
    res.status(400).json({ error: 'invalid JSON body' });
    return;
  }
  console.error('[server] unhandled error', err);
  res.status(500).json({ error: 'internal error', detail: err instanceof Error ? err.message : String(err) });
});

/** Local development: the web app and the agent may run on another port. */
function cors(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('access-control-allow-origin', req.header('origin') ?? '*');
  res.setHeader('vary', 'origin');
  res.setHeader('access-control-allow-methods', 'GET,POST,PATCH,OPTIONS');
  res.setHeader(
    'access-control-allow-headers',
    'content-type,x-device-key,authorization,x-renter-token,x-admin-token,idempotency-key',
  );
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

function createServer(appInstance: Express, cfg: Config): http.Server | https.Server {
  if (tlsEnabled(cfg)) {
    return https.createServer({ cert: cfg.tlsCertPath!, key: cfg.tlsKeyPath! }, appInstance);
  }
  return http.createServer(appInstance);
}

async function main(): Promise<void> {
  // Nothing is live after a restart, so unwind anything the previous process
  // left mid-flight before accepting new work.
  await manager.recoverOnBoot();
  manager.start();

  // The demo renter needs a token to do anything at all, so one is minted on
  // first boot and written 0600 into the data directory.
  const demo = auth.ensureDemoToken();

  await new Promise<void>((resolve) => {
    server.listen(config.port, config.bindHost, () => resolve());
  });

  if (mobile) {
    await new Promise<void>((resolve, reject) => {
      mobile.server.once('error', reject);
      mobile.server.listen(mobile.port, mobile.host, () => resolve());
    });
    console.log('  phone camera  ' + mobile.origin + '/agent/?adapter=phone');
  }

  const scheme = tlsEnabled(config) ? 'https' : 'http';
  const host = config.bindHost === '0.0.0.0' ? 'localhost' : config.bindHost;
  const base = `${scheme}://${host}:${config.port}`;
  console.log(`Aperture server listening on ${base}`);
  console.log(`  network   ${config.network} (${config.currency})`);
  console.log(`  data      ${config.dataDir}`);
  console.log(`  renter    ${config.renterId} via the self-hosted renter node`);
  console.log(`  token     ${demo.path}${demo.created ? ' (minted)' : ''}`);
  console.log(`  admin     ${auth.adminTokenPath}`);
  if (process.env.APERTURE_PRINT_TOKENS !== '0') {
    // Local demo convenience: without a token the app cannot lease anything.
    console.log(`  open      ${base}/?token=${demo.token}`);
  }
  console.log(`  agent ws  ${base.replace(/^http/, 'ws')}/ws/agent?deviceKey=…`);
  console.log(`  renter ws ${base.replace(/^http/, 'ws')}/ws/renter?leaseId=…&token=…`);
  if (fs.existsSync(config.webDist)) console.log(`  web       ${base}/`);
  if (fs.existsSync(config.agentDist)) console.log(`  agent     ${base}/agent/`);
}

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[server] ${signal}: shutting down`);
  manager.stop();
  hub.close();
  mobile?.server.close();
  server.close();
  closeDatabase();
  // Give in-flight sockets a moment, then leave.
  setTimeout(() => process.exit(0), 250).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// A rejected promise must never take the process down: a lease that failed to
// settle still has to be unwound by the state machine, not by a crash.
process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandled rejection', reason);
});

main().catch((err: unknown) => {
  console.error('[server] failed to start', err);
  process.exit(1);
});
