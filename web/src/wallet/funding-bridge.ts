import { useEffect, useRef, useState } from 'react';
import { normalizeCkbTransactionForRpc, type FiberBrowserNode } from '@fiber-pay/sdk/browser';

interface BridgeAccount {
  address: string;
  lock: Record<string, string>;
}
interface PendingFunding {
  id: string;
  amount: string;
  relay: string;
  account: BridgeAccount;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  channelId?: `0x${string}`;
  unsigned?: Record<string, unknown>;
  submitted: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export function useFundingBridge(
  node: FiberBrowserNode | null,
  relayPubkey: string,
  minimumPeerFundingShannons: string,
) {
  const [account, setAccount] = useState<BridgeAccount | null>(null);
  const [url, setUrl] = useState('');
  const channel = useRef<BroadcastChannel | null>(null);
  const pending = useRef<PendingFunding | null>(null);
  const heartbeat = useRef(0);
  const nodeRef = useRef(node);
  nodeRef.current = node;
  const accountRef = useRef(account);
  accountRef.current = account;

  const abandon = async (operation: PendingFunding) => {
    if (operation.channelId && !operation.submitted)
      await nodeRef.current?.abandonChannel({ channel_id: operation.channelId }).catch(() => {});
  };
  const open = () => {
    if (channel.current) {
      window.open(url, '_blank', 'noopener');
      return;
    }
    const nonce = crypto.randomUUID().replaceAll('-', '');
    const destination = location.origin + '/wallet-bridge.html#' + nonce;
    const bus = new BroadcastChannel('aperture-funding-' + nonce);
    channel.current = bus;
    setUrl(destination);
    bus.onmessage = (event) => {
      const message = event.data;
      if (!message || typeof message.type !== 'string') return;
      if (message.type === 'HEARTBEAT') {
        heartbeat.current = Date.now();
        return;
      }
      if (message.type === 'READY') {
        bus.postMessage({ type: 'INIT', network: 'testnet' });
        return;
      }
      if (message.type === 'ACCOUNT') {
        if (typeof message.address === 'string' && message.address.startsWith('ckt1') && message.lock) {
          const next = { address: message.address, lock: message.lock };
          accountRef.current = next;
          setAccount(next);
          const waiting = pending.current;
          if (waiting && waiting.account.address === next.address)
            bus.postMessage({
              type: 'FUND',
              requestId: waiting.id,
              amountShannons: waiting.amount,
              relayPubkey: waiting.relay,
              expectedAddress: next.address,
            });
          if (waiting && waiting.account.address !== next.address && !waiting.submitted) {
            pending.current = null;
            clearTimeout(waiting.timer);
            bus.postMessage({ type: 'CANCEL', requestId: waiting.id });
            waiting.reject(new Error('The funding wallet changed. Review the amount again.'));
            void abandon(waiting);
          }
        }
        return;
      }
      const operation = pending.current;
      if (!operation || message.requestId !== operation.id) return;
      if (message.type === 'RESULT') {
        pending.current = null;
        clearTimeout(operation.timer);
        bus.postMessage({ type: 'ACK', requestId: operation.id });
        if (message.error) {
          operation.reject(new Error(message.error));
          void abandon(operation);
        } else operation.resolve(message.result);
        return;
      }
      if (message.type !== 'RPC' || typeof message.callId !== 'string') return;
      void (async () => {
        const active = nodeRef.current;
        if (!active) throw new Error('Unlock the wallet in Aperture before funding.');
        if (message.method === 'openChannelWithExternalFunding') {
          if (operation.channelId) throw new Error('This funding request already has a channel.');
          const params = message.params;
          const args = operation.account.lock.args?.replace(/^0x/, '');
          if (!args || !/^[0-9a-f]+$/i.test(args) || args.length % 2)
            throw new Error('The funding wallet has an invalid lock.');
          const reserve = BigInt(42 + Math.max(58, args.length / 2)) * 100_000_000n;
          if (BigInt(operation.amount) < BigInt(minimumPeerFundingShannons) + reserve)
            throw new Error('Increase channel funding to cover this wallet’s channel reserve.');
          if (
            params?.pubkey !== operation.relay ||
            BigInt(params?.funding_amount ?? '0').toString() !== operation.amount ||
            !['code_hash', 'hash_type', 'args'].every(
              (key) =>
                params?.shutdown_script?.[key] === operation.account.lock[key] &&
                params?.funding_lock_script?.[key] === operation.account.lock[key],
            )
          )
            throw new Error('The funding request changed. Review it again.');
          const result = await active.openChannelWithExternalFunding(params);
          operation.channelId = result.channel_id;
          operation.unsigned = result.unsigned_funding_tx as unknown as Record<string, unknown>;
          if (pending.current !== operation) {
            await abandon(operation);
            throw new Error('The funding request was cancelled.');
          }
          return result;
        }
        if (message.method === 'submitSignedFundingTx') {
          if (message.params?.channel_id !== operation.channelId || !operation.unsigned)
            throw new Error('This transaction belongs to another channel.');
          const shape = (transaction: unknown) =>
            JSON.stringify(normalizeCkbTransactionForRpc(transaction), (_key, value) => {
              if (value && typeof value === 'object' && !Array.isArray(value))
                return Object.fromEntries(
                  Object.entries(value)
                    .filter(([key]) => key !== 'witnesses' && key !== 'hash')
                    .sort(([a], [b]) => a.localeCompare(b)),
                );
              return value;
            });
          if (shape(operation.unsigned) !== shape(message.params.signed_funding_tx))
            throw new Error('The signing wallet changed the negotiated transaction.');
          operation.submitted = true;
          return active.submitSignedFundingTx(message.params);
        }
        throw new Error('This wallet operation is unavailable in the signing window.');
      })().then(
        (result) => bus.postMessage({ type: 'RPC_RESULT', requestId: operation.id, callId: message.callId, result }),
        (error) =>
          bus.postMessage({
            type: 'RPC_RESULT',
            requestId: operation.id,
            callId: message.callId,
            error: (error as Error).message,
          }),
      );
    };
    window.open(destination, '_blank', 'noopener');
  };
  const fund = async (amount: bigint) => {
    const owner = accountRef.current;
    if (Date.now() - heartbeat.current > 5000) throw new Error('Open the signing window again to continue.');
    if (!channel.current || !owner) throw new Error('Connect your CKB wallet in the signing window.');
    if (pending.current) throw new Error('A channel funding request is already being reviewed.');
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const operation: PendingFunding = {
        id,
        amount: amount.toString(),
        relay: relayPubkey,
        account: owner,
        resolve,
        reject,
        submitted: false,
      };
      pending.current = operation;
      operation.timer = setTimeout(() => {
        if (pending.current !== operation) return;
        pending.current = null;
        channel.current?.postMessage({ type: 'CANCEL', requestId: id });
        reject(new Error('Channel funding approval expired. Review it again.'));
        void abandon(operation);
      }, 300_000);
      channel.current!.postMessage({
        type: 'FUND',
        requestId: id,
        amountShannons: amount.toString(),
        relayPubkey,
        expectedAddress: owner.address,
      });
    });
  };
  useEffect(() => {
    const timer = setInterval(() => {
      const operation = pending.current;
      if (!operation || operation.submitted || Date.now() - heartbeat.current < 8000) return;
      pending.current = null;
      clearTimeout(operation.timer);
      channel.current?.postMessage({ type: 'CANCEL', requestId: operation.id });
      operation.reject(new Error('The signing window closed before approval. Open it again to continue.'));
      void abandon(operation);
    }, 2000);
    return () => {
      clearInterval(timer);
      channel.current?.close();
    };
  }, []);
  return { account, url, open, fund };
}
