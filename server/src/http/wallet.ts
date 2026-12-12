import express from 'express';
import { z } from 'zod';
import { client, CKB_RPC_URL, NODES, PROFILE, FIBER_CURRENCY } from '../fiber/nodes.js';
import type { RenterAuth } from '../auth/tokens.js';
import { all, one, run, transaction } from '../db.js';
import { AuthError } from '../auth/tokens.js';
import { verifySignedInvoice } from '../payments/invoice.js';
import type { LeaseManager } from '../leases/manager.js';
import { walletChallenge, connectWallet } from '../auth/wallet.js';

const CKB_METHODS = new Set([
  'get_block',
  'get_block_by_number',
  'get_block_hash',
  'get_blockchain_info',
  'get_block_median_time',
  'get_cells',
  'get_cells_capacity',
  'get_consensus',
  'get_current_epoch',
  'get_epoch_by_number',
  'get_fee_rate_statistics',
  'get_header',
  'get_header_by_number',
  'get_indexer_tip',
  'get_live_cell',
  'get_tip_header',
  'get_tip_block_number',
  'get_transaction',
  'get_transactions',
  'estimate_fee_rate',
  'send_transaction',
  'tx_pool_info',
]);
const Proof = z.object({ challengeId: z.string().length(64), invoice: z.string().min(20).max(4096) });

export function walletRouter(auth: RenterAuth, manager: LeaseManager) {
  const router = express.Router();
  router.get('/config', async (req, res, next) => {
    try {
      const [relay, host] = await Promise.all([client('relay').nodeInfo(), client('host').nodeInfo()]);
      res.json({
        supported: PROFILE === 'testnet' && relay.version === '0.10.1' && host.version === '0.10.1',
        network: PROFILE,
        runtimeVersion: '0.10.1',
        chainHash: relay.chain_hash,
        relayPubkey: relay.pubkey,
        hostPubkey: host.pubkey,
        relayAddress: process.env.APERTURE_WALLET_RELAY_ADDRESS ?? `/ip4/127.0.0.1/tcp/${NODES.relay.p2pPort}/ws`,
        minimumFundingShannons:
          '0x' + (BigInt(relay.open_channel_auto_accept_min_ckb_funding_amount) + 100n * 100_000_000n).toString(16),
        minimumPeerFundingShannons: relay.open_channel_auto_accept_min_ckb_funding_amount,
        ckbRpcPath: '/api/wallet/ckb',
        testnetUrl: process.env.APERTURE_WALLET_TESTNET_URL ?? 'http://localhost:8794/',
      });
    } catch (error) {
      next(error);
    }
  });
  router.post('/guest', (req, res) => {
    const address = req.socket.remoteAddress;
    const origin = `${req.protocol}://${req.get('host')}`;
    const local = new URL(origin);
    const localHost =
      ['localhost', '127.0.0.1', '[::1]'].includes(local.hostname) &&
      Number(local.port || (local.protocol === 'https:' ? 443 : 80)) === req.socket.localPort;
    if (
      !localHost ||
      req.get('x-forwarded-for') ||
      req.get('forwarded') ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address ?? '') ||
      req.get('origin') !== origin
    ) {
      res.status(403).json({ error: 'Guest funds are available in the local demo. Use your own wallet here.' });
      return;
    }
    res.setHeader('cache-control', 'no-store');
    res.json({ token: auth.ensureDemoToken().token });
  });
  router.post('/challenge', (req, res) => {
    if (PROFILE !== 'testnet') {
      res.status(409).json({ error: 'Connect your wallet in the CKB Testnet edition.' });
      return;
    }
    res.json(walletChallenge(`${req.protocol}://${req.get('host')}`));
  });
  router.post('/connect', async (req, res, next) => {
    try {
      const proof = Proof.parse(req.body);
      const issued = await connectWallet(
        auth,
        `${req.protocol}://${req.get('host')}`,
        proof.challengeId,
        proof.invoice,
      );
      res.setHeader('cache-control', 'no-store');
      res.json(issued);
    } catch (error) {
      next(error);
    }
  });
  router.get('/refunds', (req, res, next) => {
    try {
      const token = req.get('authorization')?.replace(/^Bearer\s+/i, '');
      const actor = auth.verify(token);
      if (actor.wallet?.mode !== 'browser') {
        res.json({ refunds: [] });
        return;
      }
      const pending = all<{ payment_hash: string; lease_id: string; amount_shannons: string }>(
        `SELECT p.payment_hash, p.lease_id, p.amount_shannons FROM payments p JOIN leases l ON l.id=p.lease_id
         WHERE l.renter_id=? AND p.kind='refund' AND p.status='unresolved'
         AND NOT EXISTS (SELECT 1 FROM wallet_refund_invoices r WHERE r.marker=p.payment_hash)`,
        actor.renterId,
      );
      res.json({
        refunds: pending.map((item) => ({
          marker: item.payment_hash,
          leaseId: item.lease_id,
          amountShannons: item.amount_shannons,
        })),
      });
    } catch (error) {
      next(error);
    }
  });
  router.post('/refunds', async (req, res, next) => {
    try {
      const actor = auth.verify(req.get('authorization')?.replace(/^Bearer\s+/i, ''));
      if (actor.wallet?.mode !== 'browser') throw new AuthError(403, 'Connect the wallet that rented this instrument.');
      const body = z
        .object({ marker: z.string().regex(/^0x[0-9a-f]{64}$/), invoice: z.string().min(20).max(4096) })
        .parse(req.body);
      const payment = one<{ lease_id: string; amount_shannons: string; status: string }>(
        "SELECT lease_id, amount_shannons, status FROM payments WHERE payment_hash=? AND kind='refund'",
        body.marker,
      );
      if (!payment) throw new AuthError(404, 'This refund does not exist.');
      const lease = manager.getLease(payment.lease_id);
      if (
        !lease ||
        lease.wallet?.mode !== 'browser' ||
        !lease.wallet.nodePubkey ||
        lease.renterId !== actor.renterId ||
        lease.wallet?.nodePubkey !== actor.wallet.nodePubkey
      )
        throw new AuthError(403, 'This refund belongs to another wallet.');
      const existing = one<{ invoice_hash: string; invoice: string }>(
        'SELECT invoice_hash, invoice FROM wallet_refund_invoices WHERE marker=?',
        body.marker,
      );
      if (existing) {
        if (existing.invoice !== body.invoice) throw new AuthError(409, 'The refund already has a payment invoice.');
        res.json({ paymentHash: existing.invoice_hash });
        return;
      }
      const verified = await verifySignedInvoice(body.invoice, {
        currency: FIBER_CURRENCY,
        amountShannons: BigInt(payment.amount_shannons),
        description: `Aperture refund ${lease.id} ${body.marker}`,
        nodePubkey: lease.wallet.nodePubkey,
        maxExpirySeconds: 3600,
      }).catch(() => {
        throw new AuthError(400, 'The refund invoice must be signed by your wallet for this exact refund.');
      });
      transaction(() => {
        const fresh = one<{ status: string }>('SELECT status FROM payments WHERE payment_hash=?', body.marker);
        const current = manager.getLease(lease.id);
        if (
          fresh?.status !== 'unresolved' ||
          !current ||
          BigInt(current.owedShannons) < BigInt(payment.amount_shannons)
        )
          throw new AuthError(409, 'This refund has already been resolved.');
        const assigned = one<{ marker: string }>(
          'SELECT marker FROM wallet_refund_invoices WHERE marker=? OR invoice_hash=?',
          body.marker,
          verified.paymentHash,
        );
        if (assigned) throw new AuthError(409, 'This refund already has a payment invoice.');
        run(
          "INSERT INTO wallet_refund_invoices (marker,lease_id,renter_id,invoice,invoice_hash,amount_shannons,created_at,dispatch_state) VALUES (?,?,?,?,?,?,?,'idle')",
          body.marker,
          lease.id,
          actor.renterId,
          body.invoice,
          verified.paymentHash,
          payment.amount_shannons,
          Date.now(),
        );
      });
      void manager.reconcileNow().catch(() => {});
      res.status(202).json({ paymentHash: verified.paymentHash });
    } catch (error) {
      next(error);
    }
  });
  // A fixed CKB endpoint supports browser WASM and signed external funding.
  // Fiber management RPC and its credentials are never forwarded.
  router.post('/ckb', express.json({ type: () => true, limit: '2mb' }), async (req, res, next) => {
    try {
      const call = z.object({
        id: z.union([z.string(), z.number(), z.null()]),
        jsonrpc: z.literal('2.0'),
        method: z.string(),
        params: z.preprocess((value) => (value == null ? [] : value), z.array(z.unknown())),
      });
      const body = z.union([call, z.array(call).min(1).max(100)]).parse(req.body);
      if ((Array.isArray(body) ? body : [body]).some((item) => !CKB_METHODS.has(item.method))) {
        res.status(403).json({ error: 'This chain operation is unavailable.' });
        return;
      }
      const response = await fetch(CKB_RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        res.status(502).json({ error: 'The chain node is unavailable. Try again.' });
        return;
      }
      res.json(await response.json());
    } catch (error) {
      next(error);
    }
  });
  return router;
}
