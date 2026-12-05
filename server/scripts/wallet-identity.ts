/** Signed invoice authentication and browser CKB transport checks. No payments are sent. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { FnnClient } from '../src/fiber/fnn.js';

const option = (name: string, fallback: string) => {
  const index = process.argv.indexOf('--' + name);
  return index < 0 ? fallback : (process.argv[index + 1] ?? fallback);
};
const base = option('base', 'http://localhost:8794');
const rpc = new FnnClient(option('rpc', 'http://127.0.0.1:18227'));
const checks: Array<{ name: string; ok: boolean }> = [];
function check(name: string, ok: boolean) {
  checks.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
}
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const challenge = async () => (await post('/api/wallet/challenge', {})).json();
async function proof(message: string, amount = '0x1', extra: Record<string, unknown> = {}) {
  const node = extra.currency === 'Fibd' ? new FnnClient('http://127.0.0.1:19227') : rpc;
  const result = await node.newInvoice({
    amount,
    currency: 'Fibt',
    description: message,
    payment_preimage: '0x' + crypto.randomBytes(32).toString('hex'),
    expiry: '0xb4',
    ...extra,
  });
  return result.invoice_address;
}
const first = await challenge();
const invoice = await proof(first.message);
const races = await Promise.all([
  post('/api/wallet/connect', { challengeId: first.id, invoice }),
  post('/api/wallet/connect', { challengeId: first.id, invoice }),
]);
check(
  'A signed challenge is accepted exactly once under concurrent replay',
  races.filter((r) => r.status === 200).length === 1 && races.filter((r) => r.status === 401).length === 1,
);
const session = await races.find((r) => r.status === 200)!.json();
const me = await fetch(base + '/api/me', { headers: { authorization: 'Bearer ' + session.token } }).then((r) =>
  r.json(),
);
const info = await rpc.nodeInfo();
check(
  'Session identity is the signing Fiber node on Testnet',
  me.renter.wallet.mode === 'browser' &&
    me.renter.wallet.network === 'testnet' &&
    me.renter.wallet.nodePubkey === info.pubkey.replace(/^0x/, ''),
);
for (const [name, modify] of [
  ['Wrong amount', async (c: any) => proof(c.message, '0x2')],
  ['Wrong purpose', async () => proof('A different wallet action')],
  ['Wrong network', async (c: any) => proof(c.message, '0x1', { currency: 'Fibd' })],
  ['MPP invoice', async (c: any) => proof(c.message, '0x1', { allow_mpp: true })],
  ['Excessive expiry', async (c: any) => proof(c.message, '0x1', { expiry: '0xe10' })],
  [
    'Corrupted signature',
    async (c: any) => {
      const a = await proof(c.message);
      return a.slice(0, -1) + (a.endsWith('q') ? 'p' : 'q');
    },
  ],
] as const) {
  const c = await challenge();
  const response = await post('/api/wallet/connect', { challengeId: c.id, invoice: await modify(c) });
  check(name + ' cannot authenticate', response.status === 401);
}
const foreign = await challenge();
const foreignInvoice = await proof(foreign.message.replace(new URL(base).origin, 'https://other.example'));
check(
  'A signature for another origin is rejected',
  (await post('/api/wallet/connect', { challengeId: foreign.id, invoice: foreignInvoice })).status === 401,
);
const old = await challenge();
const oldInvoice = await proof(old.message, '0x1', { expiry: '0x1' });
await new Promise((resolve) => setTimeout(resolve, 1100));
check(
  'Expired proof is rejected',
  (await post('/api/wallet/connect', { challengeId: old.id, invoice: oldInvoice })).status === 401,
);
const chain = await fetch(base + '/api/wallet/ckb', {
  method: 'POST',
  headers: { 'content-type': 'text/plain' },
  body: JSON.stringify({ id: 7, jsonrpc: '2.0', method: 'get_tip_block_number' }),
});
check(
  'Native WASM requests support text content type and omitted params',
  chain.ok && typeof (await chain.json()).result === 'string',
);
const batch = await post('/api/wallet/ckb', [
  { id: 1, jsonrpc: '2.0', method: 'get_tip_block_number' },
  { id: 2, jsonrpc: '2.0', method: 'get_blockchain_info', params: [] },
]);
check('Read-only CKB batch requests are supported', batch.ok && Array.isArray(await batch.json()));
check(
  'Privileged Fiber RPC is never forwarded',
  (await post('/api/wallet/ckb', { id: 1, jsonrpc: '2.0', method: 'node_info', params: [] })).status === 403,
);
check('Guest funds require exact local Origin', (await post('/api/wallet/guest', {})).status === 403);
check(
  'Guest funds reject forwarded requests',
  (await post('/api/wallet/guest', {}, { origin: base, 'x-forwarded-for': '203.0.113.1' })).status === 403,
);
check('Local Guest mode remains available', (await post('/api/wallet/guest', {}, { origin: base })).status === 200);
const destination = option('out', '/tmp/aperture-wallet-identity.json');
fs.writeFileSync(destination, JSON.stringify({ checks }, null, 2));
console.log(`${checks.filter((c) => c.ok).length}/${checks.length} checks passed`);
process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
