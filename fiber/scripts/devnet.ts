/**
 * Local CKB dev chain for the offline demo profile.
 *
 *   pnpm devnet:chain start   # init (once), start the CKB node + block producer
 *   pnpm devnet:chain fund    # fund the three Fiber nodes from the genesis account
 *   pnpm devnet:chain stop
 *
 * The chain spec (fiber/devnet/dev.toml) puts the Fiber funding-lock and
 * commitment-lock scripts in genesis, exactly like the upstream Fiber e2e
 * harness, so no contract deployment transaction is needed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import {
  NODES,
  NODE_IDS,
  ACTIVE_PROFILE,
  PROFILE,
  nodeDir,
  repoRoot,
  clientFor,
} from '../../server/src/fiber/nodes.js';
import { scriptToAddress, shannonsToCkb } from '../../server/src/fiber/ckb-address.js';

const DEVNET_DIR = path.join(repoRoot(), 'fiber', 'devnet');
const CKB_DATA = path.join(DEVNET_DIR, 'ckb-data');
const DEPLOYER_KEY = path.join(DEVNET_DIR, 'deployer.key');
const CONTRACTS_SRC = path.join(DEVNET_DIR, 'contracts');
const SPEC_SRC = path.join(DEVNET_DIR, 'dev.toml');
const RPC = ACTIVE_PROFILE.ckbRpcUrl;

/** Genesis account of the dev chain spec (test-only key, no value). */
const DEPLOYER_PRIVKEY = 'd00c06bfd800d27397002dca6fb0993d5ba6399b4238b2f29ee9deb97593d2bc';
const DEPLOYER_LOCK_ARG = '0xc8328aabcd9b9e8e64fbc566c4385c3bdeb219d7';

const CKB_PID = path.join(CKB_DATA, 'ckb.pid');
const MINER_PID = path.join(CKB_DATA, 'miner.pid');
const CKB_LOG = path.join(CKB_DATA, 'ckb.log');

function findBin(name: string): string {
  const local = path.join(repoRoot(), 'fiber', 'bin', name);
  if (fs.existsSync(local)) return local;
  try {
    return execFileSync('bash', ['-lc', `command -v ${name}`], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error(
      `${name} not found. Run pnpm fiber:install or put the CKB v0.202.0 binaries in fiber/bin/ (ckb, ckb-cli) or on PATH.`,
    );
  }
}

async function ckbRpc<T>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
  });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`ckb ${method}: ${body.error.message}`);
  return body.result as T;
}

function pidAlive(pidFile: string): number | null {
  if (!fs.existsSync(pidFile)) return null;
  const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  if (!Number.isFinite(pid)) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

function initChain() {
  const ckb = findBin('ckb');
  if (fs.existsSync(CKB_DATA)) {
    console.log('• dev chain data already initialised');
  } else {
    console.log('• initialising dev chain…');
    execFileSync(ckb, ['init', '-C', CKB_DATA, '-c', 'dev', '--force', '--ba-arg', DEPLOYER_LOCK_ARG], {
      stdio: 'pipe',
    });
  }
  // Our spec, with the Fiber scripts in genesis. Paths inside the spec are
  // resolved relative to the spec file, so the contracts must sit next to it.
  fs.mkdirSync(path.join(CKB_DATA, 'specs'), { recursive: true });
  fs.copyFileSync(SPEC_SRC, path.join(CKB_DATA, 'specs', 'dev.toml'));
  fs.cpSync(CONTRACTS_SRC, path.join(CKB_DATA, 'specs', 'contracts'), { recursive: true });

  // Enable the IntegrationTest module so we can produce blocks on demand. The
  // file also mentions IntegrationTest in a comment, so patch the `modules =`
  // line itself rather than searching the whole document.
  const tomlPath = path.join(CKB_DATA, 'ckb.toml');
  const lines = fs.readFileSync(tomlPath, 'utf8').split('\n');
  const moduleLine = lines.findIndex((l) => /^\s*modules\s*=/.test(l));
  if (moduleLine === -1) throw new Error(`no modules line in ${tomlPath}`);
  if (!/IntegrationTest/.test(lines[moduleLine]!)) {
    const patched = lines[moduleLine]!.replace('"Debug"]', '"Debug", "IntegrationTest"]');
    if (patched === lines[moduleLine]) {
      throw new Error(`could not enable the IntegrationTest module in ${tomlPath}`);
    }
    lines[moduleLine] = patched;
    fs.writeFileSync(tomlPath, lines.join('\n'));
  }
  if (!fs.existsSync(DEPLOYER_KEY)) {
    fs.writeFileSync(DEPLOYER_KEY, `${DEPLOYER_PRIVKEY}\n`, { mode: 0o600 });
  }
}

async function startCkb() {
  if (pidAlive(CKB_PID)) {
    console.log('• ckb node already running');
  } else {
    const ckb = findBin('ckb');
    const out = fs.openSync(CKB_LOG, 'a');
    const child = spawn(ckb, ['run', '-C', CKB_DATA, '--indexer'], {
      cwd: CKB_DATA,
      detached: true,
      stdio: ['ignore', out, out],
    });
    child.unref();
    fs.writeFileSync(CKB_PID, String(child.pid));
    console.log(`• ckb node started pid=${child.pid}`);
  }

  const started = Date.now();
  for (;;) {
    try {
      await ckbRpc('get_tip_block_number');
      break;
    } catch {
      if (Date.now() - started > 60_000) throw new Error(`CKB RPC not reachable at ${RPC}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  console.log('• ckb rpc ready');

  if (pidAlive(MINER_PID)) {
    console.log('• block producer already running');
  } else {
    // A dev chain only produces blocks when asked, so run a tiny producer that
    // keeps the chain moving like a live network would.
    const minerLog = path.join(CKB_DATA, 'miner.log');
    const payload = `'{"id":1,"jsonrpc":"2.0","method":"generate_block","params":[]}'`;
    const loop = `while true; do curl -s -m 5 -X POST -H 'Content-Type: application/json' --data ${payload} ${RPC} >> ${minerLog} 2>&1; echo >> ${minerLog}; sleep 2; done`;
    const child = spawn('bash', ['-c', loop], { detached: true, stdio: 'ignore' });
    child.unref();
    fs.writeFileSync(MINER_PID, String(child.pid));
    console.log(`• block producer started pid=${child.pid} (1 block / 2s)`);
  }
}

function stopAll() {
  for (const [label, file] of [
    ['block producer', MINER_PID],
    ['ckb node', CKB_PID],
  ] as const) {
    const pid = pidAlive(file);
    if (pid) {
      try {
        process.kill(pid, 'SIGTERM');
        console.log(`• ${label} stopped (pid ${pid})`);
      } catch {
        /* already gone */
      }
    } else {
      console.log(`• ${label} not running`);
    }
    fs.rmSync(file, { force: true });
  }
}

function ckbCli(args: string[]): string {
  const cli = findBin('ckb-cli');
  return execFileSync(cli, ['--url', RPC, ...args], {
    encoding: 'utf8',
    env: { ...process.env, HOME: CKB_DATA },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

async function capacityOf(lock: { code_hash: string; hash_type: string; args: string }) {
  const res = await ckbRpc<{ capacity: string }>('get_cells_capacity', [
    { script: lock, script_type: 'lock' },
  ]);
  return BigInt(res.capacity);
}

async function fund() {
  if (PROFILE !== 'devnet') {
    throw new Error('devnet funding only applies to APERTURE_NETWORK=devnet');
  }
  // Make sure the genesis account is known to ckb-cli.
  try {
    ckbCli(['account', 'import', '--local-only', '--privkey-path', DEPLOYER_KEY]);
  } catch {
    /* already imported */
  }
  const targetCkb = Number(process.env.DEVNET_FUND_CKB ?? 50_000);
  for (const id of NODE_IDS) {
    const info = await clientFor(NODES[id]).nodeInfo();
    const s = info.default_funding_lock_script;
    const address = scriptToAddress(
      { code_hash: s.code_hash, hash_type: s.hash_type, args: s.args },
      'testnet',
    );
    const before = await capacityOf(s);
    const need = BigInt(targetCkb) * 100_000_000n - before;
    if (need <= 0n) {
      console.log(`• ${id.padEnd(7)} already funded (${shannonsToCkb(before)} CKB)`);
      continue;
    }
    const amountCkb = Number(need / 100_000_000n) + 1;
    console.log(`• ${id.padEnd(7)} funding ${amountCkb} CKB → ${address}`);
    const out = ckbCli([
      'wallet',
      'transfer',
      '--to-address',
      address,
      '--capacity',
      String(amountCkb),
      '--fee-rate',
      '2000',
      '--privkey-path',
      DEPLOYER_KEY,
      '--output-format',
      'json',
    ]);
    const txHash = /"tx_hash":\s*"(0x[0-9a-f]+)"/.exec(out)?.[1];
    console.log(`          tx ${txHash ?? out.trim().slice(0, 120)}`);

    // Wait for the block producer to confirm it.
    const started = Date.now();
    for (;;) {
      const now = await capacityOf(s);
      if (now >= before + BigInt(amountCkb) * 100_000_000n - 100_000_000n) {
        console.log(`          confirmed: ${shannonsToCkb(now)} CKB`);
        break;
      }
      if (Date.now() - started > 60_000) throw new Error(`${id} funding did not confirm`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function status() {
  const tip = await ckbRpc<string>('get_tip_block_number');
  console.log(`• ckb tip: ${BigInt(tip)}`);
  console.log(`• ckb pid: ${pidAlive(CKB_PID) ?? 'not running'}`);
  console.log(`• block producer pid: ${pidAlive(MINER_PID) ?? 'not running'}`);
  for (const id of NODE_IDS) {
    try {
      const info = await clientFor(NODES[id]).nodeInfo();
      const cap = await capacityOf(info.default_funding_lock_script);
      console.log(
        `• ${id.padEnd(7)} ${info.pubkey.slice(0, 14)}… on-chain ${shannonsToCkb(cap)} CKB, channels ${BigInt(info.channel_count)}`,
      );
    } catch (err) {
      console.log(`• ${id.padEnd(7)} unreachable (${(err as Error).message})`);
    }
  }
}

async function main() {
  const cmd = process.argv[2] ?? 'start';
  if (cmd === 'start') {
    initChain();
    await startCkb();
  } else if (cmd === 'fund') {
    await fund();
  } else if (cmd === 'stop') {
    stopAll();
  } else if (cmd === 'status') {
    await status();
  } else if (cmd === 'mine') {
    const n = Number(process.argv[3] ?? 1);
    for (let i = 0; i < n; i++) await ckbRpc('generate_block');
    console.log(`• mined ${n} block(s)`);
  } else {
    throw new Error(`unknown command ${cmd} (start|fund|stop|status|mine)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
