/**
 * Wire up the payment plane and prove it works end to end:
 *
 *   1. connect renter ↔ relay ↔ host
 *   2. open the two channels from CHANNEL_PLAN (acceptors auto-accept and
 *      contribute their own side, so both directions have liquidity)
 *   3. run a real escrowed payment: hold invoice → HTLC locked → settle
 *   4. run a real refund: hold invoice → HTLC locked → cancel → funds return
 *
 * Safe to re-run: existing peers and channels are left alone.
 *
 *   pnpm fiber:bootstrap
 *   APERTURE_NETWORK=devnet pnpm fiber:bootstrap
 */
import {
  NODES,
  NODE_IDS,
  CHANNEL_PLAN,
  ACTIVE_PROFILE,
  PROFILE,
  nodeMultiaddr,
  probeGuestRoutes,
  clientFor,
  type NodeId,
} from '../../server/src/fiber/nodes.js';
import {
  channelStateName,
  pollUntil,
  type Channel,
  type NodeInfo,
} from '../../server/src/fiber/fnn.js';
import {
  createHoldInvoice,
  payInvoice,
  waitForInvoiceStatus,
  waitForPaymentStatus,
  settleHoldInvoice,
  cancelHoldInvoice,
  describeRoute,
} from '../../server/src/fiber/payments.js';
import { shannonsToCkb, bigIntToHex, hexToBigInt } from '../../server/src/fiber/ckb-address.js';
import { installProxyFromEnv } from '../../server/src/lib/http.js';
import { ckbRpc } from './lib.js';

// The CKB RPC is a public host on testnet, so outbound calls need the proxy.
installProxyFromEnv();

const CKB = 100_000_000n;
const clients = Object.fromEntries(NODE_IDS.map((id) => [id, clientFor(NODES[id])])) as Record<
  NodeId,
  ReturnType<typeof clientFor>
>;
const infos: Partial<Record<NodeId, NodeInfo>> = {};
const names = new Map<string, string>();

function log(msg: string) {
  console.log(msg);
}

async function loadInfos() {
  for (const id of NODE_IDS) {
    const info = await clients[id].nodeInfo();
    infos[id] = info;
    names.set(info.pubkey, id);
  }
}

async function connectPeers() {
  log('\n1. Peers');
  const links: Array<[NodeId, NodeId]> = [
    ['renter', 'relay'],
    ['relay', 'host'],
  ];
  for (const [a, b] of links) {
    const peers = await clients[a].listPeers();
    if (peers.peers.some((p) => p.pubkey === infos[b]!.pubkey)) {
      log(`   • ${a} ↔ ${b} already connected`);
      continue;
    }
    await clients[a].connectPeer(nodeMultiaddr(NODES[b]));
    log(`   • ${a} → ${b} connected`);
  }
}

async function channelBetween(a: NodeId, b: NodeId): Promise<Channel | undefined> {
  const { channels } = await clients[a].listChannels();
  return channels.find((c) => c.pubkey === infos[b]!.pubkey);
}

/**
 * On-chain CKB a node can spend, or null when the chain cannot answer.
 * A channel is funded on chain, so this decides whether one can open at all.
 */
async function onChainShannons(id: NodeId): Promise<bigint | null> {
  try {
    const cap = await ckbRpc<{ capacity: string }>('get_cells_capacity', [
      { script: infos[id]!.default_funding_lock_script, script_type: 'lock' },
    ]);
    return BigInt(cap.capacity);
  } catch {
    return null;
  }
}

/**
 * A freshly connected peer still has to complete the Fiber Init handshake,
 * which is what carries its feature set. Opening a channel before that arrives
 * fails with "feature not found", so wait for the peer and retry briefly.
 */
async function openChannelWithRetry(from: NodeId, to: NodeId, amount: bigint) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      return await clients[from].openChannel({
        pubkey: infos[to]!.pubkey,
        funding_amount: bigIntToHex(amount),
        public: true,
      });
    } catch (err) {
      const message = (err as Error).message;
      const transient = /feature not found|not connected|waiting for peer/i.test(message);
      if (!transient || Date.now() > deadline) throw err;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

async function openChannels() {
  log('\n2. Channels');

  // A channel is funded on chain: a node without on-chain CKB can never reach
  // ChannelReady, so say so now instead of polling for ten minutes. The
  // acceptor contributes its own side, so both ends need a balance.
  const needed = new Map<NodeId, bigint>();
  for (const plan of CHANNEL_PLAN) {
    const existing = await channelBetween(plan.from, plan.to);
    if (existing && channelStateName(existing.state) === 'ChannelReady') continue;
    needed.set(plan.from, (needed.get(plan.from) ?? 0n) + plan.fundingCkb * CKB);
    needed.set(plan.to, (needed.get(plan.to) ?? 0n) + NODES[plan.to].autoAcceptShannons);
  }
  const short: string[] = [];
  for (const [id, amount] of needed) {
    const have = await onChainShannons(id);
    if (have !== null && have < amount) {
      short.push(`${id} holds ${shannonsToCkb(have)} CKB and needs ${shannonsToCkb(amount)}`);
    }
  }
  if (short.length > 0) {
    throw new Error(
      `cannot open channels — ${short.join('; ')}. Fund the nodes first: ${
        PROFILE === 'devnet' ? 'pnpm devnet:fund' : 'pnpm fiber:fund'
      }`,
    );
  }

  for (const plan of CHANNEL_PLAN) {
    const existing = await channelBetween(plan.from, plan.to);
    if (existing && channelStateName(existing.state) === 'ChannelReady') {
      log(
        `   • ${plan.from} → ${plan.to} ready (local ${shannonsToCkb(hexToBigInt(existing.local_balance))} CKB / remote ${shannonsToCkb(hexToBigInt(existing.remote_balance))} CKB)`,
      );
      continue;
    }
    if (existing) {
      log(`   • ${plan.from} → ${plan.to} exists in state ${channelStateName(existing.state)}, waiting…`);
    } else {
      const amount = plan.fundingCkb * CKB;
      const { temporary_channel_id } = await openChannelWithRetry(plan.from, plan.to, amount);
      log(
        `   • ${plan.from} → ${plan.to} opening with ${plan.fundingCkb} CKB (temp id ${temporary_channel_id.slice(0, 12)}…)`,
      );
    }
    const ready = await pollUntil(
      async () => channelBetween(plan.from, plan.to),
      (c) => Boolean(c && channelStateName(c.state) === 'ChannelReady'),
      {
        intervalMs: 2000,
        timeoutMs: PROFILE === 'devnet' ? 180_000 : 600_000,
        label: `${plan.from}→${plan.to} ChannelReady`,
      },
    );
    log(
      `   • ${plan.from} → ${plan.to} ready (local ${shannonsToCkb(hexToBigInt(ready!.local_balance))} CKB / remote ${shannonsToCkb(hexToBigInt(ready!.remote_balance))} CKB)`,
    );
  }
}

async function printTopology() {
  log('\n3. Topology');
  for (const id of NODE_IDS) {
    const { channels } = await clients[id].listChannels();
    for (const c of channels) {
      const peer = names.get(c.pubkey) ?? c.pubkey.slice(0, 10);
      log(
        `   • ${id.padEnd(6)} ⇄ ${peer.padEnd(6)} ${channelStateName(c.state).padEnd(13)} local ${shannonsToCkb(hexToBigInt(c.local_balance)).padStart(10)} CKB  remote ${shannonsToCkb(hexToBigInt(c.remote_balance)).padStart(10)} CKB`,
      );
    }
  }
}

// Local readiness can precede gossip about the other end of a two-hop route.
// Retry only read-only probes, never an invoice dispatch with an unknown outcome.
async function waitForRoutes() {
  log('   • waiting for bidirectional routing');
  await pollUntil(
    async () => {
      try {
        await probeGuestRoutes(infos.renter!.pubkey, infos.host!.pubkey);
        return { ready: true };
      } catch (error) {
        return { ready: false, reason: String(error) };
      }
    },
    (probe) => probe.ready,
    { intervalMs: 1500, timeoutMs: 120_000, label: 'renter → host and host → renter routes' },
  );
}

async function smokePayment() {
  log('\n4. Escrowed payment (hold invoice → lock → settle)');
  const amount = 1n * CKB;
  const invoice = await createHoldInvoice(clients.host, {
    amountShannons: amount,
    currency: ACTIVE_PROFILE.currency,
    description: 'aperture bootstrap smoke test',
    expirySecs: 300,
  });
  log(`   • host issued hold invoice ${invoice.paymentHash.slice(0, 14)}… for ${shannonsToCkb(amount)} CKB`);

  const started = await payInvoice(clients.renter, { invoice: invoice.invoiceAddress, timeoutSecs: 120 });
  log(`   • renter payment ${started.status}`);

  const escrowed = await waitForInvoiceStatus(clients.host, invoice.paymentHash, ['Received'], {
    timeoutMs: 30_000,
  });
  log(`   • host invoice status: ${escrowed.status} (funds locked in the HTLC)`);

  const inflight = await waitForPaymentStatus(clients.renter, invoice.paymentHash, ['Inflight', 'Success'], {
    timeoutMs: 30_000,
  });
  log(`   • renter payment status: ${inflight.status}, route ${describeRoute(inflight, names)}`);

  await settleHoldInvoice(clients.host, invoice);
  const settled = await waitForPaymentStatus(clients.renter, invoice.paymentHash, ['Success', 'Failed'], {
    timeoutMs: 30_000,
  });
  if (settled.status !== 'Success') {
    throw new Error(`settlement failed: ${settled.status} ${settled.failed_error ?? ''}`);
  }
  log(
    `   • settled ✓ payment ${settled.status}, fee ${shannonsToCkb(hexToBigInt(settled.fee))} CKB, route ${describeRoute(settled, names)}`,
  );
}

async function smokeRefund() {
  log('\n5. Refund (hold invoice → lock → cancel)');
  const amount = 2n * CKB;
  const invoice = await createHoldInvoice(clients.host, {
    amountShannons: amount,
    currency: ACTIVE_PROFILE.currency,
    description: 'aperture bootstrap refund test',
    expirySecs: 300,
  });
  await payInvoice(clients.renter, { invoice: invoice.invoiceAddress, timeoutSecs: 120 });
  await waitForInvoiceStatus(clients.host, invoice.paymentHash, ['Received'], { timeoutMs: 30_000 });
  log(`   • funds locked for ${shannonsToCkb(amount)} CKB`);

  await cancelHoldInvoice(clients.host, invoice.paymentHash);
  const cancelled = await waitForInvoiceStatus(clients.host, invoice.paymentHash, ['Cancelled'], {
    timeoutMs: 30_000,
  });
  const payment = await waitForPaymentStatus(clients.renter, invoice.paymentHash, ['Failed', 'Success'], {
    timeoutMs: 30_000,
  });
  log(`   • invoice ${cancelled.status}, renter payment ${payment.status} — funds returned to the renter`);
  if (payment.status === 'Success') {
    throw new Error('cancelled invoice must not settle');
  }
}

async function main() {
  log(`Aperture payment plane — profile: ${PROFILE} (${ACTIVE_PROFILE.ckbRpcUrl})`);
  await loadInfos();
  for (const id of NODE_IDS) {
    log(`   ${id.padEnd(6)} ${infos[id]!.pubkey}`);
  }
  await connectPeers();
  if (process.argv.includes('--reconnect-only')) {
    await waitForRoutes();
    log('Payment and refund routes are available. No funds were sent.');
    return;
  }
  await openChannels();
  await printTopology();
  await waitForRoutes();
  await smokePayment();
  await smokeRefund();
  log('\nPayment plane verified: escrow, settlement and refund all work on real Fiber channels.');
}

main().catch((err) => {
  console.error('\nbootstrap failed:', err);
  process.exit(1);
});
