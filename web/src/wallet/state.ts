import { useSyncExternalStore } from 'react';
import type { Lease, LeasePayment } from '@aperture/shared';

export interface WalletState {
  mode: 'guest' | 'browser';
  phase: 'locked' | 'starting' | 'ready' | 'funding' | 'closing';
  nodePubkey: string | null;
  spendableShannons: string;
  budgetShannons: string;
  open: boolean;
  loaded: boolean;
}
function saved(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
const savedMode = saved('aperture.wallet.mode') === 'browser' ? 'browser' : 'guest';
let state: WalletState = {
  mode: savedMode,
  phase: 'locked',
  nodePubkey: null,
  spendableShannons: '0',
  budgetShannons: saved('aperture.wallet.budget') ?? '1000000000',
  open: false,
  loaded: false,
};
const subscribers = new Set<() => void>();
let payer: ((lease: Lease, payment: LeasePayment) => Promise<void>) | null = null;

export function walletState() {
  return state;
}
export function updateWallet(patch: Partial<WalletState>) {
  state = { ...state, ...patch };
  for (const listener of subscribers) listener();
}
export function useWalletState() {
  return useSyncExternalStore((listener) => {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }, walletState);
}
export function openWallet() {
  updateWallet({ loaded: true, open: true });
}
export function setWalletPayer(callback: typeof payer) {
  payer = callback;
}
export async function payWithBrowserWallet(lease: Lease, payment: LeasePayment) {
  if (!payer || state.phase !== 'ready') {
    openWallet();
    throw new Error('Unlock your wallet to approve this payment.');
  }
  await payer(lease, payment);
}

interface Approval {
  nodePubkey: string;
  network: string;
  maximumShannons: string;
}
const approvals = new Map<string, Approval>();
export function approveLeaseBudget(lease: Lease, maximumShannons: string) {
  if (lease.wallet?.mode !== 'browser' || !lease.wallet.nodePubkey || !lease.wallet.network) return;
  const approval: Approval = { nodePubkey: lease.wallet.nodePubkey, network: lease.wallet.network, maximumShannons };
  approvals.set(lease.id, approval);
  try {
    localStorage.setItem('aperture.wallet.approval.' + lease.id, JSON.stringify(approval));
  } catch {
    /* A reload requires fresh approval. */
  }
}
export function approvedLeaseBudget(lease: Lease): bigint | null {
  const valid = (approval: Approval | undefined): bigint | null => {
    if (
      !approval ||
      approval.nodePubkey !== lease.wallet?.nodePubkey ||
      approval.network !== lease.wallet.network ||
      !/^[0-9]+$/.test(approval.maximumShannons)
    )
      return null;
    return BigInt(approval.maximumShannons);
  };
  try {
    const raw = localStorage.getItem('aperture.wallet.approval.' + lease.id);
    const approval = raw ? (JSON.parse(raw) as Approval) : approvals.get(lease.id);
    return valid(approval);
  } catch {
    return valid(approvals.get(lease.id));
  }
}
