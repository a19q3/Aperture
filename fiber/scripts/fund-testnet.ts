/**
 * Fund the three Aperture Fiber nodes from the official Nervos testnet faucet
 * (Pudge). The faucet enforces a per-IP cooldown, so this script retries on a
 * schedule until every node has enough on-chain CKB to open its channel.
 *
 *   pnpm fiber:fund                # one pass, exits non-zero if not funded
 *   pnpm fiber:fund -- --watch     # keep retrying (default every 10 minutes)
 *
 * Status is written to fiber/nodes/funding.json so the app and the operator
 * can see what is going on.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NODES, NODE_IDS, clientFor, nodeDir, CKB_RPC_URL, type NodeId } from '../../server/src/fiber/nodes.js';
import { scriptToAddress, shannonsToCkb } from '../../server/src/fiber/ckb-address.js';
import { installProxyFromEnv } from '../../server/src/lib/http.js';

installProxyFromEnv();

const FAUCET_URL = process.env.FAUCET_URL ?? 'https://faucet-api.nervos.org/claim_events';
const CLAIM_AMOUNT_CKB = Number(process.env.FAUCET_AMOUNT ?? 10000);
/** How much on-chain CKB each node needs before we consider it funded. */
const REQUIRED_CKB: Record<NodeId, number> = { renter: 1400, relay: 1800, host: 700 };
const RETRY_MINUTES = Number(process.env.FAUCET_RETRY_MINUTES ?? 10);
const MAX_HOURS = Number(process.env.FAUCET_MAX_HOURS ?? 26);

const watch = process.argv.includes('--watch');
const statusPath = path.join(nodeDir('renter'), '..', 'funding.json');

interface NodeFunding {
  id: NodeId;
  address: string;
  requiredCkb: number;
  balanceCkb: string;
  funded: boolean;
  lastClaim?: { at: string; ok: boolean; detail: string };
}

async function ckbRpc(method: string, params: unknown[]) {
  const res = await fetch(CKB_RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
  });
  const body = (await res.json()) as { result?: unknown; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

async function capacityOf(lockScript: { code_hash: string; hash_type: string; args: string }) {
  const result = (await ckbRpc('get_cells_capacity', [
    { script: lockScript, script_type: 'lock' },
  ])) as { capacity: string };
  return BigInt(result.capacity);
}

async function nodeAddress(id: NodeId) {
  const info = await clientFor(NODES[id]).nodeInfo();
  const s = info.default_funding_lock_script;
  return {
    lock: s,
    address: scriptToAddress({ code_hash: s.code_hash, hash_type: s.hash_type, args: s.args }, 'testnet'),
  };
}

async function claim(address: string, amountCkb: number): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetch(FAUCET_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ claim_event: { address_hash: address, amount: String(amountCkb) } }),
    });
    const text = await res.text();
    if (res.ok) return { ok: true, detail: text.slice(0, 200) };
    let detail = text.slice(0, 300);
    try {
      const parsed = JSON.parse(text) as { errors?: Array<{ detail?: string }> };
      detail = parsed.errors?.map((e) => e.detail).join('; ') ?? detail;
    } catch {
      /* keep raw text */
    }
    return { ok: false, detail: `${res.status}: ${detail}` };
  } catch (err) {
    return { ok: false, detail: `network error: ${(err as Error).message}` };
  }
}

function writeStatus(nodes: NodeFunding[], note: string) {
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });
  fs.writeFileSync(
    statusPath,
    JSON.stringify({ updatedAt: new Date().toISOString(), note, faucet: FAUCET_URL, nodes }, null, 2),
  );
}

async function pass(): Promise<boolean> {
  const nodes: NodeFunding[] = [];
  let allFunded = true;
  for (const id of NODE_IDS) {
    const { lock, address } = await nodeAddress(id);
    const balance = await capacityOf(lock);
    const balanceCkb = shannonsToCkb(balance);
    const funded = balance >= BigInt(REQUIRED_CKB[id]) * 100_000_000n;
    const entry: NodeFunding = { id, address, requiredCkb: REQUIRED_CKB[id], balanceCkb, funded };
    if (!funded) {
      allFunded = false;
      const result = await claim(address, CLAIM_AMOUNT_CKB);
      entry.lastClaim = { at: new Date().toISOString(), ...result };
      console.log(
        `• ${id.padEnd(7)} balance ${balanceCkb} CKB (need ${REQUIRED_CKB[id]}) → claim ${result.ok ? 'accepted' : 'rejected'}: ${result.detail}`,
      );
    } else {
      console.log(`• ${id.padEnd(7)} balance ${balanceCkb} CKB ✓`);
    }
    nodes.push(entry);
  }
  writeStatus(nodes, allFunded ? 'all nodes funded' : 'waiting for faucet');
  return allFunded;
}

async function main() {
  const deadline = Date.now() + MAX_HOURS * 3600_000;
  for (;;) {
    let funded = false;
    try {
      funded = await pass();
    } catch (err) {
      // A node or the chain did not answer. In watch mode that is one missed
      // pass, not a reason to stop watching; funding.json keeps the last truth.
      console.error(`• this pass could not be completed: ${(err as Error).message}`);
    }
    if (funded) {
      console.log('\nAll nodes funded.');
      return;
    }
    if (!watch || Date.now() > deadline) {
      console.log('\nNot funded yet. Re-run with --watch to keep retrying.');
      process.exitCode = 1;
      return;
    }
    console.log(`\nRetrying in ${RETRY_MINUTES} minutes…\n`);
    await new Promise((r) => setTimeout(r, RETRY_MINUTES * 60_000));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
