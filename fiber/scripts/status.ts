/**
 * One-screen status of the Aperture payment plane for the active network profile.
 *
 *   pnpm fiber:status
 *   APERTURE_NETWORK=devnet pnpm fiber:status
 *   pnpm fiber:status -- --json
 *
 * Exits non-zero unless the plane can actually route a lease payment from the
 * renter node to the host node *and* a refund back. "Channels exist" is not the
 * same as "payments work", so the route is proved with `build_router`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isRunning, pidPath } from './lib.js';
import {
  NODE_IDS,
  NODES,
  PROFILE,
  ACTIVE_PROFILE,
  CKB_RPC_URL,
  clientFor,
  nodeRpcUrl,
  repoRoot,
  type NodeId,
} from '../../server/src/fiber/nodes.js';
import { channelStateName, parseOutpoint, type Channel } from '../../server/src/fiber/fnn.js';
import { scriptToAddress, shannonsToCkb } from '../../server/src/fiber/ckb-address.js';
import { installProxyFromEnv } from '../../server/src/lib/http.js';

installProxyFromEnv();

const asJson = process.argv.includes('--json');
const SHANNONS = 100_000_000n;
/** Probe amount for the route check: the smallest lease payment we care about. */
const PROBE = 1n * SHANNONS;

interface NodeReport {
  id: NodeId;
  name: string;
  rpc: string;
  running: boolean;
  pid: number | null;
  reachable: boolean;
  error?: string;
  pubkey?: string;
  version?: string;
  address?: string;
  onChainCkb?: string;
  peers?: number;
  channels?: Channel[];
}

interface ChannelRow {
  id: string;
  seenBy: NodeId;
  peer: string;
  state: string;
  localCkb: string;
  remoteCkb: string;
  outpoint: string;
}

interface RouteCheck {
  from: NodeId;
  to: NodeId;
  ok: boolean;
  error?: string;
  hops?: number;
  totalShannons?: string;
  feeShannons?: string;
  totalCkb?: string;
  feeCkb?: string;
}

async function ckbRpc<T>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(CKB_RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
  });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}

function readPid(id: NodeId): number | null {
  const p = pidPath(id);
  if (!fs.existsSync(p)) return null;
  const pid = Number(fs.readFileSync(p, 'utf8').trim());
  return Number.isFinite(pid) ? pid : null;
}

function shortPubkey(pk: string): string {
  return `${pk.slice(0, 10)}…${pk.slice(-6)}`;
}

function shortOutpoint(channel: Channel): string {
  const o = channel.channel_outpoint;
  if (!o) return '—';
  try {
    const { tx_hash, index } = parseOutpoint(o);
    return `${tx_hash.slice(0, 10)}…:${index}`;
  } catch {
    return o.slice(0, 12);
  }
}

async function reportNode(id: NodeId): Promise<NodeReport> {
  const def = NODES[id];
  const base: NodeReport = {
    id,
    name: def.name,
    rpc: nodeRpcUrl(def),
    running: isRunning(id),
    pid: readPid(id),
    reachable: false,
  };
  try {
    const client = clientFor(def);
    const info = await client.nodeInfo();
    base.reachable = true;
    base.pubkey = info.pubkey;
    base.version = info.version;
    const lock = info.default_funding_lock_script;
    base.address = scriptToAddress(
      { code_hash: lock.code_hash, hash_type: lock.hash_type, args: lock.args },
      ACTIVE_PROFILE.addressNetwork,
    );
    const [{ peers }, { channels }] = await Promise.all([client.listPeers(), client.listChannels()]);
    base.peers = peers.length;
    base.channels = channels;
    try {
      const cap = await ckbRpc<{ capacity: string }>('get_cells_capacity', [
        { script: lock, script_type: 'lock' },
      ]);
      base.onChainCkb = shannonsToCkb(BigInt(cap.capacity));
    } catch (err) {
      base.onChainCkb = `unavailable (${(err as Error).message})`;
    }
  } catch (err) {
    base.error = (err as Error).message;
  }
  return base;
}

function collectChannels(nodes: NodeReport[]): ChannelRow[] {
  const byPubkey = new Map<string, NodeId>();
  for (const n of nodes) if (n.pubkey) byPubkey.set(n.pubkey, n.id);

  const rows = new Map<string, ChannelRow>();
  for (const n of nodes) {
    for (const ch of n.channels ?? []) {
      if (rows.has(ch.channel_id)) continue;
      rows.set(ch.channel_id, {
        id: ch.channel_id,
        seenBy: n.id,
        peer: byPubkey.get(ch.pubkey) ?? shortPubkey(ch.pubkey),
        state: channelStateName(ch.state),
        localCkb: shannonsToCkb(BigInt(ch.local_balance)),
        remoteCkb: shannonsToCkb(BigInt(ch.remote_balance)),
        outpoint: shortOutpoint(ch),
      });
    }
  }
  return [...rows.values()];
}

async function checkRoute(
  from: NodeId,
  via: NodeId[],
  to: NodeId,
  pubkeys: Map<NodeId, string>,
): Promise<RouteCheck> {
  const check: RouteCheck = { from, to, ok: false };
  const hops = [...via, to].map((id) => pubkeys.get(id));
  if (hops.some((h) => !h)) {
    check.error = 'node pubkeys unavailable';
    return check;
  }
  try {
    const { router_hops } = await clientFor(NODES[from]).buildRouter({
      amount: `0x${PROBE.toString(16)}`,
      hops_info: hops.map((pubkey) => ({ pubkey: pubkey as string })),
    });
    if (router_hops.length === 0) throw new Error('empty route');
    const first = BigInt(router_hops[0]!.amount_received);
    const last = BigInt(router_hops[router_hops.length - 1]!.amount_received);
    check.ok = true;
    check.hops = router_hops.length;
    check.totalShannons = first.toString();
    check.feeShannons = (first - last).toString();
    check.totalCkb = shannonsToCkb(first);
    check.feeCkb = shannonsToCkb(first - last);
  } catch (err) {
    check.error = (err as Error).message;
  }
  return check;
}

function devnetChainPids(): { ckb: number | null; miner: number | null } {
  const data = path.join(repoRoot(), 'fiber', 'devnet', 'ckb-data');
  const alive = (file: string): number | null => {
    const p = path.join(data, file);
    if (!fs.existsSync(p)) return null;
    const pid = Number(fs.readFileSync(p, 'utf8').trim());
    if (!Number.isFinite(pid)) return null;
    try {
      process.kill(pid, 0);
      return pid;
    } catch {
      return null;
    }
  };
  return { ckb: alive('ckb.pid'), miner: alive('miner.pid') };
}

async function main() {
  let tip: string | null = null;
  let chainError: string | null = null;
  try {
    tip = BigInt(await ckbRpc<string>('get_tip_block_number')).toString();
  } catch (err) {
    chainError = (err as Error).message;
  }

  const nodes = await Promise.all(NODE_IDS.map(reportNode));
  const pubkeys = new Map<NodeId, string>();
  for (const n of nodes) if (n.pubkey) pubkeys.set(n.id, n.pubkey);

  const channels = collectChannels(nodes);
  const readyChannels = channels.filter((c) => c.state === 'ChannelReady');

  const payRoute = await checkRoute('renter', ['relay'], 'host', pubkeys);
  const refundRoute = await checkRoute('host', ['relay'], 'renter', pubkeys);

  const hints: string[] = [];
  if (chainError) {
    hints.push(
      PROFILE === 'devnet'
        ? 'CKB dev chain is down → pnpm devnet:chain start'
        : `CKB RPC ${CKB_RPC_URL} unreachable → check the network`,
    );
  }
  const down = nodes.filter((n) => !n.reachable).map((n) => n.id);
  if (down.length) {
    hints.push(
      `Fiber nodes down (${down.join(', ')}) → ${PROFILE === 'devnet' ? 'pnpm devnet:nodes' : 'pnpm fiber:start'}`,
    );
  } else if (readyChannels.length < 2) {
    hints.push('Channels missing or not ready → pnpm fiber:bootstrap');
  } else if (!payRoute.ok || !refundRoute.ok) {
    hints.push('Route check failed → pnpm fiber:bootstrap (re-run to top up channels)');
  }
  const unfunded = nodes.filter((n) => n.onChainCkb === '0' || n.onChainCkb === '0.0');
  if (unfunded.length) {
    hints.push(
      `Nodes without on-chain CKB (${unfunded.map((n) => n.id).join(', ')}) → ${
        PROFILE === 'devnet' ? 'pnpm devnet:fund' : 'pnpm fiber:fund'
      }`,
    );
  }

  const ready = nodes.every((n) => n.reachable) && payRoute.ok && refundRoute.ok && !chainError;

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          profile: PROFILE,
          currency: ACTIVE_PROFILE.currency,
          ckbRpcUrl: CKB_RPC_URL,
          tip,
          chainError,
          nodes,
          channels,
          routes: { pay: payRoute, refund: refundRoute },
          ready,
          hints,
        },
        null,
        2,
      ),
    );
  } else {
    const line = '─'.repeat(78);
    console.log(`Aperture payment plane · ${PROFILE} · invoice currency ${ACTIVE_PROFILE.currency}`);
    console.log(`CKB RPC ${CKB_RPC_URL}`);
    console.log(
      `chain tip ${tip ?? `unavailable (${chainError})`}${
        PROFILE === 'devnet'
          ? ` · ckb pid ${devnetChainPids().ckb ?? 'down'} · block producer ${
              devnetChainPids().miner ?? 'down'
            }`
          : ''
      }`,
    );
    console.log(line);
    console.log(
      `${'node'.padEnd(8)}${'proc'.padEnd(12)}${'pubkey'.padEnd(19)}${'on-chain CKB'.padEnd(16)}${'peers'.padEnd(7)}channels`,
    );
    for (const n of nodes) {
      const proc = n.reachable ? `up${n.pid ? ` ${n.pid}` : ''}` : n.running ? 'no rpc' : 'down';
      console.log(
        `${n.id.padEnd(8)}${proc.padEnd(12)}${(n.pubkey ? shortPubkey(n.pubkey) : '—').padEnd(19)}${(
          n.onChainCkb ?? '—'
        ).padEnd(16)}${String(n.peers ?? '—').padEnd(7)}${n.channels?.length ?? '—'}${
          n.error ? `  (${n.error})` : ''
        }`,
      );
    }
    console.log(line);
    if (channels.length === 0) {
      console.log('channels: none');
    } else {
      console.log(
        `${'channel'.padEnd(10)}${'state'.padEnd(16)}${'seen by'.padEnd(9)}${'peer'.padEnd(9)}${'local CKB'.padEnd(
          13,
        )}${'remote CKB'.padEnd(12)}outpoint`,
      );
      for (const c of channels) {
        console.log(
          `${c.id.slice(0, 8).padEnd(10)}${c.state.padEnd(16)}${c.seenBy.padEnd(9)}${c.peer.padEnd(9)}${c.localCkb.padEnd(
            13,
          )}${c.remoteCkb.padEnd(12)}${c.outpoint}`,
        );
      }
    }
    console.log(line);
    const fmt = (r: RouteCheck) =>
      r.ok
        ? `${r.from} → ${r.to}: ${r.hops} hops, pays ${r.totalCkb} CKB for 1 CKB delivered (fee ${r.feeCkb} CKB)`
        : `${r.from} → ${r.to}: FAILED — ${r.error}`;
    console.log(`payment route  ${fmt(payRoute)}`);
    console.log(`refund route   ${fmt(refundRoute)}`);
    console.log(line);
    console.log(ready ? 'READY — lease payments and refunds can be routed.' : 'NOT READY');
    for (const h of hints) console.log(`  • ${h}`);
  }

  process.exitCode = ready ? 0 : 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
