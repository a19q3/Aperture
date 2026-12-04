import { NODES, NODE_IDS, clientFor } from '../../server/src/fiber/nodes.js';
import { scriptToAddress } from '../../server/src/fiber/ckb-address.js';

const rows = [];
for (const id of NODE_IDS) {
  const info = await clientFor(NODES[id]).nodeInfo();
  const s = info.default_funding_lock_script;
  rows.push({
    id,
    pubkey: info.pubkey,
    address: scriptToAddress({ code_hash: s.code_hash, hash_type: s.hash_type, args: s.args }, 'testnet'),
    args: s.args,
    multiaddr: `/ip4/127.0.0.1/tcp/${NODES[id].p2pPort}`,
  });
}
console.log(JSON.stringify(rows, null, 2));
