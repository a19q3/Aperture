import type { FiberWasmFactory } from '@fiber-pay/sdk/browser';
import { createCccExternalFundingResolver, openChannelWithExternalFundingFlow } from '@fiber-pay/sdk/browser';
import type { FiberBrowserNode, HexString } from '@fiber-pay/sdk/browser';
import type { Signer, TransactionLike } from '@ckb-ccc/core';
import { JsonRpcTransformers } from '@ckb-ccc/core/advanced';
import { KnownScript, Transaction } from '@ckb-ccc/core';
import { parseDocument } from 'yaml';

/** Official 0.10.1 deployment scripts and yamls; uses the application's private relay topology. */
export function testnetFactory(ckbRpcUrl: string, relayMultiaddr: string): FiberWasmFactory {
  return () => {
    let native: import('@nervosnetwork/fiber-js').Fiber | null = null;
    return {
      start: async (_legacyConfig, fiberKey, ckbKey, _spec, logLevel, databasePrefix) => {
        const { Fiber } = await import('@nervosnetwork/fiber-js');
        native = new Fiber();
        const cfg = parseDocument(native.getDefaultConfig('testnet', ckbRpcUrl), { schema: 'failsafe' });
        cfg.setIn(['fiber', 'bootnode_addrs'], [relayMultiaddr]);
        cfg.setIn(['fiber', 'listening_addr'], '/ip4/127.0.0.1/tcp/0');
        cfg.deleteIn(['fiber', 'listening_addrs']);
        cfg.setIn(['fiber', 'announced_addrs'], []);
        cfg.setIn(['fiber', 'announce_listening_addr'], 'false');
        cfg.setIn(['fiber', 'auto_announce_node'], 'false');
        cfg.setIn(['fiber', 'announce_private_addr'], 'true');
        return native.start(cfg.toString({ lineWidth: 0 }), fiberKey, ckbKey, undefined, logLevel, databasePrefix);
      },
      stop: async () => {
        await native?.stop();
      },
      invokeCommand: (method, params) => {
        if (!native) return Promise.reject(new Error('Unlock your wallet to continue.'));
        return native.invokeCommand(method, params);
      },
    };
  };
}

/** The caller presents the amount and external-wallet address for confirmation before calling this method. */
export async function fundChannel(
  node: FiberBrowserNode,
  signer: Signer,
  relayPubkey: HexString,
  fundingShannons: bigint,
  ckbRpcUrl: string,
) {
  const wallet = await createCccExternalFundingResolver({
    signer,
    ckbRpcUrl,
    knownScripts: Object.values(KnownScript),
    signFundingTxOptions: {
      toRpcTransaction: (signed) => ({ ...JsonRpcTransformers.transactionFrom(signed as TransactionLike) }),
    },
  })(undefined);
  return openChannelWithExternalFundingFlow({
    node,
    params: {
      pubkey: relayPubkey,
      funding_amount: ('0x' + fundingShannons.toString(16)) as HexString,
      funding_lock_script: wallet.fundingLockScript,
      funding_lock_script_cell_deps: wallet.fundingLockScriptCellDeps,
      shutdown_script: wallet.shutdownScript,
    },
    // Preserve the negotiated transaction's cells, order, versions and fees.
    // The CCC resolver handles both snake_case RPC and CCC transaction representations.
    signFundingTx: async (unsigned) => {
      const before = Transaction.from(unsigned as TransactionLike).hash();
      const rpcTx = (await wallet.signFundingTx(unsigned)) as ReturnType<typeof JsonRpcTransformers.transactionFrom>;
      const after = JsonRpcTransformers.transactionTo(rpcTx);
      if (after.hash() !== before) throw new Error('The signing wallet changed the negotiated transaction.');
      return rpcTx;
    },
  });
}
