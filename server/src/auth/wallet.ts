import crypto from 'node:crypto';
import type { RenterAuth } from './tokens.js';
import { AuthError } from './tokens.js';
import { transaction } from '../db.js';
import { PROFILE, FIBER_CURRENCY } from '../fiber/nodes.js';
import { verifySignedInvoice } from '../payments/invoice.js';

interface Challenge {
  message: string;
  origin: string;
  expiresAt: number;
}
const challenges = new Map<string, Challenge>();

export function walletChallenge(origin: string) {
  for (const [id, item] of challenges) if (item.expiresAt < Date.now()) challenges.delete(id);
  if (challenges.size >= 256) throw new AuthError(429, 'Please wait a moment before connecting again.');
  const id = crypto.randomBytes(32).toString('hex');
  const message = `Aperture wallet sign-in v1 ${origin} ${PROFILE} ${id}`;
  const expiresAt = Date.now() + 180_000;
  challenges.set(id, { message, origin, expiresAt });
  return { id, message, expiresAt, currency: FIBER_CURRENCY, amountShannons: '1' };
}

/** The host verifies the node's invoice signature. This invoice is never paid. */
export async function connectWallet(auth: RenterAuth, origin: string, id: string, invoice: string) {
  const challenge = challenges.get(id);
  if (!challenge || challenge.origin !== origin || challenge.expiresAt <= Date.now()) {
    throw new AuthError(401, 'The wallet sign-in expired. Connect again.');
  }
  const { nodePubkey: pubkey } = await verifySignedInvoice(invoice, {
    currency: FIBER_CURRENCY,
    amountShannons: 1n,
    description: challenge.message,
    maxExpirySeconds: 180,
    createdAfter: challenge.expiresAt - 180_000,
  }).catch((error) => {
    throw new AuthError(401, (error as Error).message);
  });
  return transaction(() => {
    if (challenges.get(id) !== challenge || challenge.expiresAt <= Date.now())
      throw new AuthError(401, 'Connect again to continue.');
    const issued = auth.issue({
      renterId: `fiber:${PROFILE}:${pubkey}`,
      displayName: 'Wallet ' + pubkey.slice(0, 8),
      wallet: { mode: 'browser', network: PROFILE, nodePubkey: pubkey },
      spendCapShannons: null,
      label: 'Browser wallet',
    });
    challenges.delete(id);
    return issued;
  });
}
