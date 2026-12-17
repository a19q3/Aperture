/**
 * Start the three self-hosted Fiber Network Nodes and wait until their RPC is
 * reachable. Safe to re-run: already-running nodes are left alone.
 *
 *   pnpm fiber:start
 */
import fs from 'node:fs';
import { FIBER_BIN, NODES, NODE_IDS, isRunning, startNode, waitForRpc, ensureKey, writeConfig } from './lib.js';
import { scriptToAddress } from '../../server/src/fiber/ckb-address.js';
import { clientFor } from '../../server/src/fiber/nodes.js';

const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));

async function main() {
  if (!fs.existsSync(FIBER_BIN)) {
    throw new Error('Missing fiber/bin/fnn. Run pnpm fiber:install before starting the nodes.');
  }
  for (const id of NODE_IDS) {
    if (only.length && !only.includes(id)) continue;
    const def = NODES[id];
    const { created } = ensureKey(def);
    writeConfig(def);
    if (isRunning(id)) {
      console.log(`• ${id.padEnd(7)} already running (pid ${process.env.PID ?? ''})`.trimEnd());
      continue;
    }
    const child = startNode(def);
    console.log(
      `• ${id.padEnd(7)} started pid=${child.pid} p2p=:${def.p2pPort} rpc=:${def.rpcPort}${created ? ' (new wallet key)' : ''}`,
    );
  }

  for (const id of NODE_IDS) {
    if (only.length && !only.includes(id)) continue;
    const def = NODES[id];
    await waitForRpc(def);
    const info = await clientFor(def).nodeInfo();
    const address = scriptToAddress(
      {
        code_hash: info.default_funding_lock_script.code_hash,
        hash_type: info.default_funding_lock_script.hash_type,
        args: info.default_funding_lock_script.args,
      },
      'testnet',
    );
    console.log(
      `  ${id.padEnd(7)} pubkey=${info.pubkey.slice(0, 16)}… v${info.version} chain=${info.chain_hash.slice(0, 10)}…\n` +
        `          ckb address: ${address}`,
    );
  }
  console.log('\nAll nodes up. Next: pnpm fiber:bootstrap');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
