import { Wallet } from 'lucide-react';
import { Aperture } from '../design/Aperture';
import { Icon } from '../design/Icon';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ccc } from '@ckb-ccc/connector-react';
import { fundChannel } from './runtime';
import { shannonsToCkb } from '@aperture/shared';
import type { FiberBrowserNode } from '@fiber-pay/sdk/browser';
import '@fontsource/instrument-sans/400.css';
import '@fontsource/instrument-sans/600.css';
import '../design/tokens.css';
import '../design/global.css';
import '../design/components.css';
import './bridge.css';

interface Request {
  requestId: string;
  amountShannons: string;
  relayPubkey: string;
  expectedAddress: string;
}
const nonce = location.hash.slice(1);
const bus = /^[0-9a-f]{32}$/.test(nonce) ? new BroadcastChannel('aperture-funding-' + nonce) : null;
const client = new ccc.ClientPublicTestnet({ url: location.origin + '/api/wallet/ckb', fallbacks: [] });

function ApprovalWindow() {
  const connector = ccc.useCcc();
  const signer = ccc.useSigner();
  const [address, setAddress] = useState('');
  const [request, setRequest] = useState<Request | null>(null);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'connect' | 'waiting' | 'preparing' | 'review' | 'signing' | 'submitted'>(
    'connect',
  );
  const sign = useRef<{
    tx: ccc.TransactionLike;
    resolve: (tx: ccc.Transaction) => void;
    reject: (error: Error) => void;
  } | null>(null);
  const rpc = useRef(new Map<string, { resolve: (result: unknown) => void; reject: (error: Error) => void }>());
  const active = useRef<string | null>(null);
  const signerRef = useRef(signer);
  signerRef.current = signer;
  const addressRef = useRef(address);
  addressRef.current = address;

  useEffect(() => {
    if (!bus) return;
    bus.postMessage({ type: 'READY' });
    const greeting = window.setInterval(() => bus.postMessage({ type: 'READY' }), 1000);
    const heartbeat = window.setInterval(() => bus.postMessage({ type: 'HEARTBEAT' }), 1000);
    bus.postMessage({ type: 'HEARTBEAT' });
    bus.onmessage = (event) => {
      const message = event.data;
      if (message?.type === 'INIT') {
        clearInterval(greeting);
        return;
      }
      if (message?.type === 'RPC_RESULT') {
        if (message.requestId !== active.current) return;
        const call = rpc.current.get(message.callId);
        if (!call) return;
        rpc.current.delete(message.callId);
        if (message.error) call.reject(new Error(message.error));
        else call.resolve(message.result);
        return;
      }
      if (message?.type === 'CANCEL' && message.requestId === active.current) {
        sign.current?.reject(new Error('Channel funding was cancelled.'));
        return;
      }
      if (message?.type !== 'FUND' || active.current || typeof message.requestId !== 'string') return;
      const selected = signerRef.current;
      if (!selected || message.expectedAddress !== addressRef.current) {
        bus.postMessage({
          type: 'RESULT',
          requestId: message.requestId,
          error: 'Connect the CKB wallet selected in Aperture.',
        });
        return;
      }
      active.current = message.requestId;
      setRequest(message);
      setError('');
      setPhase('preparing');
      const call = (method: string, params: unknown) =>
        new Promise((resolve, reject) => {
          const callId = crypto.randomUUID();
          rpc.current.set(callId, { resolve, reject });
          bus.postMessage({ type: 'RPC', requestId: message.requestId, callId, method, params });
        });
      const node = {
        openChannelWithExternalFunding: (params: unknown) => call('openChannelWithExternalFunding', params),
        submitSignedFundingTx: (params: unknown) => call('submitSignedFundingTx', params),
      } as unknown as FiberBrowserNode;
      const signingWallet = {
        client: selected.client,
        getRecommendedAddressObj: () => selected.getRecommendedAddressObj(),
        signTransaction: (tx: ccc.TransactionLike) =>
          new Promise<ccc.Transaction>((resolve, reject) => {
            sign.current = { tx, resolve, reject };
            setPhase('review');
          }),
      };
      void fundChannel(
        node,
        signingWallet as ccc.Signer,
        message.relayPubkey,
        BigInt(message.amountShannons),
        location.origin + '/api/wallet/ckb',
      )
        .then((result) => {
          setPhase('submitted');
          bus.postMessage({
            type: 'RESULT',
            requestId: message.requestId,
            result: { channelId: result.channelId, fundingTxHash: result.fundingTxHash },
          });
        })
        .catch((cause) => {
          setError(cause.message);
          setPhase('waiting');
          bus.postMessage({ type: 'RESULT', requestId: message.requestId, error: cause.message });
        })
        .finally(() => {
          active.current = null;
          sign.current = null;
        });
    };
    return () => {
      clearInterval(greeting);
      clearInterval(heartbeat);
      bus.onmessage = null;
    };
  }, []);
  useEffect(() => {
    if (!signer) return;
    let disposed = false;
    void signer
      .getRecommendedAddressObj()
      .then((value) => {
        if (disposed) return;
        setAddress(value.toString());
        setPhase('waiting');
        bus?.postMessage({
          type: 'ACCOUNT',
          address: value.toString(),
          lock: { code_hash: value.script.codeHash, hash_type: value.script.hashType, args: value.script.args },
        });
      })
      .catch((cause) => setError(cause.message));
    return () => {
      disposed = true;
    };
  }, [signer]);
  const signNow = () => {
    const pending = sign.current;
    if (!pending || !signer) return;
    setPhase('signing');
    setError('');
    void signer
      .signTransaction(pending.tx)
      .then((signed) => {
        pending.resolve(signed);
        sign.current = null;
        setPhase('preparing');
      })
      .catch((cause) => {
        setError(cause.message);
        setPhase('review');
      });
  };
  const amount = useMemo(() => (request ? shannonsToCkb(request.amountShannons, 4) : ''), [request]);
  return (
    <>
      <header className="site-header" data-room="darkroom">
        <div className="shell site-header__inner">
          <a className="site-header__brand" href="/" target="_blank" rel="noopener" aria-label="Aperture home">
            <Aperture open={0} size={20} />
            <span className="site-header__word">Aperture</span>
          </a>
        </div>
      </header>
      <main className="approval-page">
        <h1>{phase === 'submitted' ? 'Funding submitted' : 'Your payment channel'}</h1>
        {!bus ? (
          <p>Open the signing window from your Aperture wallet.</p>
        ) : (
          <>
            <p>
              CKB Testnet. Your CKB wallet signs the funding transaction. Your Fiber wallet stays in the Aperture tab.
            </p>
            {error && (
              <p className="approval-error" role="alert">
                {error}
              </p>
            )}
            {!signer ? (
              <button className="btn btn--primary" onClick={() => connector.open()}>
                <Icon glyph={Wallet} /> Connect CKB wallet
              </button>
            ) : (
              <>
                <p className="approval-address">{address}</p>
                {request && (
                  <p className="approval-amount">
                    <strong>{amount}</strong> CKB channel funding
                  </p>
                )}
                {phase === 'waiting' && (
                  <p role="status">Wallet connected. Return to Aperture to set the funding amount.</p>
                )}
                {phase === 'preparing' && <p role="status">Preparing the channel transaction…</p>}
                {phase === 'review' && (
                  <>
                    <p>
                      The remaining channel funds return to this CKB wallet when you close the channel. Your wallet will
                      show the chain fee before you approve. Channel funding includes a reserve that becomes available
                      again when you close the channel.
                    </p>
                    <button className="btn btn--primary" onClick={signNow}>
                      Review and sign in your wallet
                    </button>
                    <button
                      className="btn btn--text"
                      onClick={() => sign.current?.reject(new Error('Channel funding was cancelled.'))}
                    >
                      Cancel funding
                    </button>
                  </>
                )}
                {phase === 'signing' && <p role="status">Waiting for your CKB wallet approval…</p>}
                {phase === 'submitted' && (
                  <>
                    <p>Aperture will show when the channel confirms and funds become available.</p>
                    <button className="btn" onClick={() => window.close()}>
                      Return to Aperture
                    </button>
                  </>
                )}
                {!active.current && phase !== 'submitted' && (
                  <button className="btn btn--text" onClick={() => connector.open()}>
                    Change CKB wallet
                  </button>
                )}
              </>
            )}
          </>
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <ccc.Provider defaultClient={client} clientOptions={[{ client, name: 'CKB Testnet' }]} hideKhie name="Aperture">
    <ApprovalWindow />
  </ccc.Provider>,
);
