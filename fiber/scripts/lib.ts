/**
 * Shared helpers for the Fiber node scripts: render per-node config from the
 * template, create the wallet key on first run, and supervise the fnn process.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  NODES,
  NODE_IDS,
  ACTIVE_PROFILE,
  PROFILE,
  nodeDir,
  nodeMultiaddr,
  nodeRpcUrl,
  repoRoot,
  CKB_RPC_URL,
  BIND_IP,
  ADVERTISE_IP,
  type NodeDef,
  type NodeId,
} from '../../server/src/fiber/nodes.js';
import { FnnClient } from '../../server/src/fiber/fnn.js';

export const FIBER_BIN = path.join(repoRoot(), 'fiber', 'bin', 'fnn');

/** One JSON-RPC call against the CKB node the Fiber nodes follow. */
export async function ckbRpc<T>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(CKB_RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
  });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}
export const TEMPLATE = path.join(
  repoRoot(),
  'fiber',
  'config',
  PROFILE === 'devnet' ? 'devnet.template.yml' : 'node.template.yml',
);
export const DEVNET_SPEC = path.join(repoRoot(), 'fiber', 'devnet', 'dev.toml');
export const SECRET_PASSWORD =
  process.env.FIBER_SECRET_KEY_PASSWORD ?? 'aperture-testnet-dev-password';

export function ensureKey(def: NodeDef): { created: boolean; keyPath: string } {
  const dir = nodeDir(def.id);
  const ckbDir = path.join(dir, 'ckb');
  fs.mkdirSync(ckbDir, { recursive: true });
  const keyPath = path.join(ckbDir, 'key');
  if (fs.existsSync(keyPath)) return { created: false, keyPath };
  // FNN expects a plain hex secp256k1 secret key (no 0x prefix) and encrypts it
  // in place on first start using FIBER_SECRET_KEY_PASSWORD.
  fs.writeFileSync(keyPath, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return { created: true, keyPath };
}

export function renderConfig(def: NodeDef): string {
  const tpl = fs.readFileSync(TEMPLATE, 'utf8');
  const replacements: Record<string, string> = {
    NODE_NAME: def.name,
    BIND_IP,
    ADVERTISE_IP,
    P2P_PORT: String(def.p2pPort),
    RPC_PORT: String(def.rpcPort),
    AUTO_ACCEPT_MIN_CKB: (def.autoAcceptMinShannons / 100_000_000n).toString(),
    AUTO_ACCEPT_CKB: (def.autoAcceptShannons / 100_000_000n).toString(),
    AUTO_ACCEPT_MIN_SHANNONS: def.autoAcceptMinShannons.toString(),
    AUTO_ACCEPT_SHANNONS: def.autoAcceptShannons.toString(),
    CKB_RPC_URL,
  };
  let out = tpl;
  for (const [key, value] of Object.entries(replacements)) {
    out = out.split(`{{${key}}}`).join(value);
  }
  if (/\{\{[A-Z_]+\}\}/.test(out)) {
    throw new Error(`unresolved template placeholder in ${TEMPLATE}`);
  }
  if (PROFILE === 'testnet' && process.env.FIBER_USE_BOOTNODES === '1') {
    out = out.replace(
      '  bootnode_addrs: []',
      `  bootnode_addrs:\n    - "/ip4/54.179.226.154/tcp/8228/p2p/Qmes1EBD4yNo9Ywkfe6eRw9tG1nVNGLDmMud1xJMsoYFKy"\n    - "/ip4/16.163.7.105/tcp/8228/p2p/QmdyQWjPtbK4NWWsvy8s69NGJaQULwgeQDT5ZpNDrTNaeV"`,
    );
  }
  return out;
}

export function writeConfig(def: NodeDef): string {
  const dir = nodeDir(def.id);
  fs.mkdirSync(dir, { recursive: true });
  const cfgPath = path.join(dir, 'config.yml');
  fs.writeFileSync(cfgPath, renderConfig(def));
  if (PROFILE === 'devnet') {
    // `chain: dev.toml` is resolved against the node's base directory, and the
    // contract paths inside the spec are relative to the spec file itself.
    fs.copyFileSync(DEVNET_SPEC, path.join(dir, 'dev.toml'));
    fs.cpSync(path.join(repoRoot(), 'fiber', 'devnet', 'contracts'), path.join(dir, 'contracts'), {
      recursive: true,
    });
  }
  return cfgPath;
}

export function pidPath(id: NodeId): string {
  return path.join(nodeDir(id), 'fnn.pid');
}

export function logPath(id: NodeId): string {
  return path.join(nodeDir(id), 'fnn.log');
}

export function isRunning(id: NodeId): boolean {
  const p = pidPath(id);
  if (!fs.existsSync(p)) return false;
  const pid = Number(fs.readFileSync(p, 'utf8').trim());
  if (!Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function startNode(def: NodeDef): ChildProcess {
  const dir = nodeDir(def.id);
  const cfg = writeConfig(def);
  const out = fs.openSync(logPath(def.id), 'a');
  const child = spawn(FIBER_BIN, ['-c', cfg, '-d', dir], {
    cwd: dir,
    env: {
      ...process.env,
      FIBER_SECRET_KEY_PASSWORD: SECRET_PASSWORD,
      RUST_LOG: process.env.RUST_LOG ?? 'info,fnn=info',
    },
    detached: true,
    stdio: ['ignore', out, out],
  });
  child.unref();
  fs.writeFileSync(pidPath(def.id), String(child.pid));
  return child;
}

export async function waitForRpc(def: NodeDef, timeoutMs = 90_000): Promise<void> {
  const client = new FnnClient(nodeRpcUrl(def));
  const started = Date.now();
  for (;;) {
    try {
      await client.nodeInfo();
      return;
    } catch {
      if (Date.now() - started > timeoutMs) {
        const tail = fs.existsSync(logPath(def.id))
          ? fs.readFileSync(logPath(def.id), 'utf8').split('\n').slice(-25).join('\n')
          : '(no log)';
        throw new Error(`${def.id} RPC did not come up in ${timeoutMs}ms\n${tail}`);
      }
      await new Promise((r) => setTimeout(r, 700));
    }
  }
}

export function stopNode(id: NodeId): boolean {
  const p = pidPath(id);
  if (!fs.existsSync(p)) return false;
  const pid = Number(fs.readFileSync(p, 'utf8').trim());
  try {
    process.kill(pid, 'SIGTERM');
    fs.rmSync(p, { force: true });
    return true;
  } catch {
    fs.rmSync(p, { force: true });
    return false;
  }
}

export { NODES, NODE_IDS, nodeDir, nodeMultiaddr, nodeRpcUrl, ACTIVE_PROFILE, PROFILE };
export type { NodeDef, NodeId };
