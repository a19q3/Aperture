/**
 * The three self-hosted Fiber Network Nodes that make up Aperture's payment
 * plane. Nothing here depends on a public LSP or a public routing node:
 *
 *   renter ──channel──▶ relay ──channel──▶ host
 *
 * Every lease payment travels renter → relay → host (a real two-hop Fiber
 * payment), and refunds travel the other way. Each channel is funded from both
 * sides, so both directions always have liquidity.
 *
 * The renter node stands in for the customer's own wallet. In a production
 * deployment the renter would run their own FNN node (or point Aperture at it);
 * the demo self-hosts it so the whole flow runs without any third party.
 *
 * Two network profiles are supported:
 *   testnet — CKB testnet (Pudge) through a public CKB RPC. This is the real one.
 *   devnet  — a local CKB dev chain with the Fiber scripts in genesis. Used as
 *             an offline fallback when the testnet faucet is unavailable.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FnnClient } from './fnn.js';

export type NodeId = 'renter' | 'host' | 'relay';
export type NetworkProfile = 'testnet' | 'devnet';

export interface NodeDef {
  id: NodeId;
  /** Name announced to the Fiber network and shown in the UI. */
  name: string;
  /** Human description of the role this node plays in the product. */
  role: string;
  p2pPort: number;
  rpcPort: number;
  /** Channel auto-accept policy, in shannons. */
  autoAcceptMinShannons: bigint;
  autoAcceptShannons: bigint;
}

export interface ProfileDef {
  id: NetworkProfile;
  /** `fiber.chain` in the node config. */
  chain: string;
  /** Fiber invoice currency for this chain. */
  currency: 'Fibb' | 'Fibt' | 'Fibd';
  /** CKB node RPC used by the Fiber nodes (must expose the indexer module). */
  ckbRpcUrl: string;
  /** Address prefix network. Dev chains still use `ckt`. */
  addressNetwork: 'mainnet' | 'testnet';
  /** Dev chains only produce blocks when asked to. */
  needsBlockProduction: boolean;
  ports: Record<NodeId, { p2p: number; rpc: number }>;
}

const CKB = 100_000_000n;

export const PROFILES: Record<NetworkProfile, ProfileDef> = {
  testnet: {
    id: 'testnet',
    chain: 'testnet',
    currency: 'Fibt',
    ckbRpcUrl: process.env.CKB_RPC_URL ?? 'https://testnet.ckb.dev/rpc',
    addressNetwork: 'testnet',
    needsBlockProduction: false,
    ports: {
      renter: { p2p: 18228, rpc: 18227 },
      host: { p2p: 18238, rpc: 18237 },
      relay: { p2p: 18248, rpc: 18247 },
    },
  },
  devnet: {
    id: 'devnet',
    chain: 'dev.toml',
    currency: 'Fibd',
    ckbRpcUrl: process.env.CKB_DEV_RPC_URL ?? 'http://127.0.0.1:8114',
    addressNetwork: 'testnet',
    needsBlockProduction: true,
    ports: {
      renter: { p2p: 19228, rpc: 19227 },
      host: { p2p: 19238, rpc: 19237 },
      relay: { p2p: 19248, rpc: 19247 },
    },
  },
};

export const PROFILE: NetworkProfile =
  (process.env.APERTURE_NETWORK as NetworkProfile) ?? 'testnet';

export const ACTIVE_PROFILE: ProfileDef = PROFILES[PROFILE];

function makeNode(id: NodeId, name: string, role: string, autoAcceptCkb: bigint): NodeDef {
  const ports = ACTIVE_PROFILE.ports[id];
  return {
    id,
    name,
    role,
    p2pPort: ports.p2p,
    rpcPort: ports.rpc,
    autoAcceptMinShannons: 400n * CKB,
    autoAcceptShannons: autoAcceptCkb * CKB,
  };
}

export const NODES: Record<NodeId, NodeDef> = {
  renter: makeNode('renter', 'aperture-renter', 'Renter wallet — pays for leases', 200n),
  relay: makeNode('relay', 'aperture-relay', 'Routing node — forwards payments, earns fees', 500n),
  host: makeNode('host', 'aperture-host', 'Host node — receives lease payments for device owners', 500n),
};

export const NODE_IDS = Object.keys(NODES) as NodeId[];

/** Channel topology: who opens a channel with whom, and how much it funds. */
export const CHANNEL_PLAN: Array<{ from: NodeId; to: NodeId; fundingCkb: bigint }> = [
  { from: 'renter', to: 'relay', fundingCkb: 1000n },
  { from: 'relay', to: 'host', fundingCkb: 1000n },
];

export const BIND_IP = process.env.APERTURE_BIND_IP ?? '127.0.0.1';
export const ADVERTISE_IP = process.env.APERTURE_ADVERTISE_IP ?? BIND_IP;

export const CKB_RPC_URL = ACTIVE_PROFILE.ckbRpcUrl;
export const CKB_NETWORK = ACTIVE_PROFILE.addressNetwork;
/** Fiber invoice currency for the configured chain. */
export const FIBER_CURRENCY = ACTIVE_PROFILE.currency;

export function repoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../..');
}

export function profileDir(): string {
  return path.join(repoRoot(), 'fiber', 'nodes', PROFILE);
}

export function nodeDir(id: NodeId): string {
  return path.join(profileDir(), id);
}

/**
 * A node's JSON-RPC endpoint. `APERTURE_RENTER_RPC_URL`, `APERTURE_HOST_RPC_URL`
 * and `APERTURE_RELAY_RPC_URL` override it, which is how a node that is not on
 * this machine is pointed at — and how the fault-injection script aims the real
 * payment service at a fake node.
 */
export function nodeRpcUrl(def: NodeDef): string {
  const override = process.env[`APERTURE_${def.id.toUpperCase()}_RPC_URL`];
  if (override && override.trim() !== '') return override.trim();
  return `http://127.0.0.1:${def.rpcPort}`;
}

export function nodeMultiaddr(def: NodeDef): string {
  return `/ip4/${ADVERTISE_IP}/tcp/${def.p2pPort}`;
}

export function client(id: NodeId): FnnClient {
  return new FnnClient(nodeRpcUrl(NODES[id]));
}

export function clientFor(def: NodeDef): FnnClient {
  return new FnnClient(nodeRpcUrl(def));
}

// A channel can stay ChannelReady after its peer disconnects. Check routing in
// both directions with one test CKB. A dry run never initiates a transfer.
export async function probeGuestRoutes(renterKey: string, hostKey: string): Promise<void> {
  await Promise.all(
    ([['renter', hostKey], ['host', renterKey]] as const).map(([from, target]) =>
      client(from).sendPayment({
        target_pubkey: target,
        amount: '0x' + CKB.toString(16),
        keysend: true,
        dry_run: true,
      }),
    ),
  );
}
