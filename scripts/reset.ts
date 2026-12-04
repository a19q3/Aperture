/**
 * Reset demo state.
 *
 *   pnpm reset                # wipe the server's disposable data (database + captures)
 *   pnpm reset -- --nodes     # also stop the Fiber nodes and wipe their data directories
 *   pnpm reset -- --chain     # devnet only: also stop and wipe the local CKB dev chain
 *   pnpm reset -- --yes       # required with --nodes on testnet
 *
 * The server database is disposable by design (docs/04-architecture.md §6).
 * Node keys are not: on testnet they hold real testnet CKB and the addresses
 * would change, so wiping them needs an explicit confirmation.
 *
 * Restart the server afterwards — it keeps the old database open until then.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isRunning, stopNode } from '../fiber/scripts/lib.js';
import { NODE_IDS, PROFILE, profileDir, repoRoot } from '../server/src/fiber/nodes.js';

const args = new Set(process.argv.slice(2));
const wipeNodes = args.has('--nodes');
const wipeChain = args.has('--chain');
const confirmed = args.has('--yes');

// ── Guards first: never delete anything before refusing. ───────────────────
if (wipeNodes && PROFILE === 'testnet' && !confirmed) {
  console.error('Refusing to wipe testnet node data: the node keys hold funded testnet CKB.');
  console.error('Re-run with --yes if that is really what you want (new addresses, new funding).');
  process.exit(1);
}
if (wipeChain && PROFILE !== 'devnet') {
  console.error(`--chain only applies to APERTURE_NETWORK=devnet (active profile: ${PROFILE}).`);
  process.exit(1);
}

function human(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function sizeOf(target: string): number {
  let total = 0;
  const walk = (p: string) => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(p);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(p)) walk(path.join(p, entry));
    } else {
      total += stat.size;
    }
  };
  walk(target);
  return total;
}

function wipe(label: string, target: string): void {
  if (!fs.existsSync(target)) {
    console.log(`• ${label}: nothing to remove (${target})`);
    return;
  }
  const size = sizeOf(target);
  fs.rmSync(target, { recursive: true, force: true });
  console.log(`• ${label}: removed ${human(size)} (${target})`);
}

function killPidFile(file: string, label: string): void {
  if (!fs.existsSync(file)) {
    console.log(`• ${label}: not running`);
    return;
  }
  const pid = Number(fs.readFileSync(file, 'utf8').trim());
  if (Number.isFinite(pid)) {
    try {
      process.kill(pid, 'SIGTERM');
      console.log(`• ${label}: stopped (pid ${pid})`);
    } catch {
      console.log(`• ${label}: already gone`);
    }
  }
  fs.rmSync(file, { force: true });
}

// ── 1. Server data ────────────────────────────────────────────────────────
const dataDir = path.resolve(
  repoRoot(),
  process.env.APERTURE_DATA_DIR ?? path.join('server', 'data'),
);
wipe('server data', dataDir);

// ── 2. Fiber nodes ────────────────────────────────────────────────────────
if (wipeNodes) {
  for (const id of NODE_IDS) {
    const was = isRunning(id);
    const stopped = stopNode(id);
    console.log(`• ${id.padEnd(7)} ${stopped ? 'stopped' : was ? 'not stopped' : 'not running'}`);
  }
  wipe(`${PROFILE} node directories`, profileDir());
}

// ── 3. Dev chain ──────────────────────────────────────────────────────────
if (wipeChain) {
  const chainData = path.join(repoRoot(), 'fiber', 'devnet', 'ckb-data');
  killPidFile(path.join(chainData, 'miner.pid'), 'block producer');
  killPidFile(path.join(chainData, 'ckb.pid'), 'ckb node');
  wipe('dev chain data', chainData);
}

console.log('');
console.log('Reset complete. Next:');
if (wipeChain) console.log('  pnpm devnet:up        # fresh chain, nodes, funding and channels');
else if (wipeNodes) console.log('  pnpm fiber:start && pnpm fiber:bootstrap   (devnet: pnpm devnet:fund first)');
console.log('  restart the server so it opens a fresh database');
