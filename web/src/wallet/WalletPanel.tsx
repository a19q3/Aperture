import { cue } from '../lib/sound';
import { ArrowUpRight, Fingerprint, FlaskConical, LockKeyhole, Wallet, X } from 'lucide-react';
import { Icon } from '../design/Icon';
import { useFundingBridge } from './funding-bridge';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFiberNode } from '@fiber-pay/react';
import { buildMultiaddrFromNodeId, normalizeChannelStateName, type Channel } from '@fiber-pay/sdk/browser';
import { ckbToShannons, shannonsToCkb, type Lease, type LeasePayment } from '@aperture/shared';
import { Button, Field } from '../design';
import { request } from '../lib/api';
import { renterToken, setRenterToken } from '../lib/auth';
import { useDialogMotion } from '../lib/interaction';
import { testnetFactory } from './runtime';
import { setWalletPayer, updateWallet, useWalletState, walletState, approvedLeaseBudget } from './state';

interface WalletConfig {
  supported: boolean;
  network: string;
  chainHash: string;
  runtimeVersion: string;
  relayPubkey: string;
  hostPubkey: string;
  relayAddress: string;
  ckbRpcPath: string;
  minimumFundingShannons: string;
  minimumPeerFundingShannons: string;
  testnetUrl: string;
}
const canonicalKey = (key: string) => key.replace(/^0x/, '').toLowerCase();
const isReady = (channel: Channel) => normalizeChannelStateName(channel.state.state_name) === 'CHANNEL_READY';
const isCkb = (channel: Channel) => !channel.funding_udt_type_script;
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* The active session remains usable. */
  }
}

export default function WalletPanel() {
  const state = useWalletState();
  const [config, setConfig] = useState<WalletConfig | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    void request<WalletConfig>('/api/wallet/config')
      .then(setConfig)
      .catch((e) => setError(e.message));
  }, []);
  if (!config)
    return state.open ? (
      <WalletSheet error={error} title="Connect your wallet">
        <p role="status">{error || 'Checking the payment network…'}</p>
      </WalletSheet>
    ) : null;
  return <WalletContents config={config} />;
}

function WalletContents({ config }: { config: WalletConfig }) {
  const state = useWalletState();
  const [error, setError] = useState('');
  const [signInAttempt, setSignInAttempt] = useState(0);
  const [relay, setRelay] = useState('');
  const [channels, setChannels] = useState<Channel[]>([]);
  const [funding, setFunding] = useState(() => shannonsToCkb(BigInt(config.minimumFundingShannons), 8));
  const [budget, setBudget] = useState(() => shannonsToCkb(state.budgetShannons, 8));
  const [closingId, setClosingId] = useState<string | null>(null);
  const ckbRpcUrl = location.origin + config.ckbRpcPath;
  const factory = useMemo(() => testnetFactory(ckbRpcUrl, relay), [ckbRpcUrl, relay]);
  const fiber = useFiberNode({
    network: 'testnet',
    walletId: 'aperture-wallet-testnet-v1',
    externalWallet: true,
    wasmFactory: factory,
    nodeConfig: { ckbRpcUrl, bootnodes: relay ? [relay] : [], databasePrefix: '/aperture-wallet-testnet-v1' },
    enabled: config.supported && Boolean(relay),
  });
  const fundingBridge = useFundingBridge(fiber.node, config.relayPubkey, config.minimumPeerFundingShannons);
  const authenticating = useRef(false);
  const releaseNodeLock = useRef<(() => void) | null>(null);
  const payments = useRef(new Map<string, Promise<void>>());
  const refunds = useRef(new Map<string, string>());
  const refreshing = useRef(false);

  useEffect(() => {
    void buildMultiaddrFromNodeId(config.relayAddress, config.relayPubkey)
      .then(setRelay)
      .catch((e) => setError(e.message));
  }, [config]);
  const refresh = useCallback(async () => {
    if (!fiber.node || !fiber.isRunning || refreshing.current) return;
    refreshing.current = true;
    try {
      const result = await fiber.node.listChannels({ include_closed: true });
      const ckb = result.channels.filter(isCkb);
      const spendable = ckb.filter(isReady).reduce((total, channel) => {
        const available = BigInt(channel.local_balance) - BigInt(channel.offered_tlc_balance ?? '0x0');
        return total + (available > 0n ? available : 0n);
      }, 0n);
      setChannels(ckb);
      updateWallet({ spendableShannons: spendable.toString() });
      if (walletState().mode === 'browser' && walletState().phase === 'ready') {
        const intents = await request<{ refunds: Array<{ marker: string; leaseId: string; amountShannons: string }> }>(
          '/api/wallet/refunds',
        );
        for (const intent of intents.refunds) {
          const key = 'aperture.wallet.refund.' + intent.marker;
          let invoice = refunds.current.get(intent.marker);
          try {
            invoice = invoice ?? localStorage.getItem(key) ?? undefined;
          } catch {
            /* Use the active node's in-memory invoice. */
          }
          if (invoice) {
            const parsed = (await fiber.node.parseInvoice({ invoice })).invoice;
            const raw = Number(BigInt(parsed.data.timestamp));
            const timestamp = raw < 100_000_000_000 ? raw * 1000 : raw;
            const expiry = parsed.data.attrs.find((item) => 'expiry_time' in item)?.expiry_time;
            if (!expiry || timestamp + Number(BigInt(String(expiry))) * 1000 <= Date.now() + 30_000) {
              invoice = undefined;
              refunds.current.delete(intent.marker);
            }
          }
          if (!invoice) {
            const entropy = crypto.getRandomValues(new Uint8Array(32));
            const preimage = ('0x' +
              [...entropy].map((n) => n.toString(16).padStart(2, '0')).join('')) as `0x${string}`;
            const created = await fiber.node.newInvoice({
              amount: ('0x' + BigInt(intent.amountShannons).toString(16)) as `0x${string}`,
              currency: 'Fibt',
              payment_preimage: preimage,
              hash_algorithm: 'sha256',
              allow_mpp: false,
              expiry: '0xe10',
              description: `Aperture refund ${intent.leaseId} ${intent.marker}`,
            });
            invoice = created.invoice_address;
            refunds.current.set(intent.marker, invoice);
            save(key, invoice);
          }
          await request('/api/wallet/refunds', {
            method: 'POST',
            body: JSON.stringify({ marker: intent.marker, invoice }),
          });
        }
      }
    } finally {
      refreshing.current = false;
    }
  }, [fiber.node, fiber.isRunning]);

  useEffect(() => {
    if (!fiber.node || !fiber.isRunning || authenticating.current || !config.supported) return;
    authenticating.current = true;
    const node = fiber.node;
    void (async () => {
      const info = await node.nodeInfo();
      if (info.chain_hash !== config.chainHash || info.version !== config.runtimeVersion)
        throw new Error('The wallet and instrument must use Fiber 0.10.1 on the same network.');
      await node.connectPeer({ address: relay });
      const challenge = await request<{ id: string; message: string; currency: 'Fibt' }>('/api/wallet/challenge', {
        method: 'POST',
      });
      if (!challenge.message.startsWith('Aperture wallet sign-in v1 ' + location.origin + ' testnet '))
        throw new Error('The wallet sign-in belongs to another site.');
      const entropy = crypto.getRandomValues(new Uint8Array(32));
      const preimage = ('0x' + [...entropy].map((n) => n.toString(16).padStart(2, '0')).join('')) as `0x${string}`;
      const proof = await node.newInvoice({
        amount: '0x1',
        currency: challenge.currency,
        description: challenge.message,
        payment_preimage: preimage,
        hash_algorithm: 'sha256',
        expiry: '0xb4',
      });
      const session = await request<{ token: string }>('/api/wallet/connect', {
        method: 'POST',
        body: JSON.stringify({ challengeId: challenge.id, invoice: proof.invoice_address }),
      });
      if (walletState().mode === 'guest' && renterToken()) save('aperture.wallet.guest-token', renterToken()!);
      save('aperture.wallet.browser-token', session.token);
      setRenterToken(session.token);
      cue('wallet');
      save('aperture.wallet.mode', 'browser');
      updateWallet({ mode: 'browser', phase: 'ready', nodePubkey: info.pubkey });
      await refresh();
    })()
      .catch((e) => {
        setError(e.message);
        updateWallet({ phase: 'locked' });
      })
      .finally(() => {
        authenticating.current = false;
      });
  }, [fiber.node, fiber.isRunning, config, relay, refresh, signInAttempt]);

  useEffect(() => {
    if (!fiber.isRunning) return;
    const timer = window.setInterval(() => {
      void refresh().catch((e) => setError(e.message));
    }, 2500);
    return () => clearInterval(timer);
  }, [fiber.isRunning, refresh]);

  useEffect(() => {
    if (!fiber.node || !fiber.isRunning) return;
    const node = fiber.node;
    const pay = async (lease: Lease, invoice: LeasePayment) => {
      if (canonicalKey(lease.wallet?.nodePubkey ?? '') !== canonicalKey(walletState().nodePubkey ?? ''))
        throw new Error('Unlock the wallet that reserved this instrument.');
      const parsed = (await node.parseInvoice({ invoice: invoice.invoiceAddress })).invoice;
      const attrs = parsed.data.attrs as Record<string, unknown>[];
      const payee = attrs.filter((a) => 'payee_public_key' in a);
      if (
        !parsed.signature ||
        parsed.currency !== 'Fibt' ||
        BigInt(parsed.amount ?? '0') !== BigInt(invoice.amountShannons) ||
        parsed.data.payment_hash !== invoice.paymentHash ||
        payee.length !== 1 ||
        canonicalKey(String(payee[0]?.payee_public_key)) !== canonicalKey(config.hostPubkey) ||
        attrs.some((a) => 'udt_script' in a)
      ) {
        throw new Error('This payment does not match the instrument reservation.');
      }
      const fee = BigInt(invoice.feeShannons ?? '0');
      const reserved = lease.payments
        .filter(
          (p) =>
            p.blockSeconds > 0 && p.paymentHash !== invoice.paymentHash && !['failed', 'cancelled'].includes(p.status),
        )
        .reduce((total, p) => total + BigInt(p.amountShannons) + BigInt(p.feeShannons ?? '0'), 0n);
      const approved = approvedLeaseBudget(lease);
      if (approved === null) throw new Error('Confirm the budget for this recovered session before paying.');
      const serverLimit = BigInt(lease.autoRenewBudgetShannons ?? '0');
      const limit = approved < serverLimit ? approved : serverLimit;
      if (reserved + BigInt(invoice.amountShannons) + fee > limit)
        throw new Error('This payment exceeds your session budget.');
      try {
        const existing = await node.getPayment({ payment_hash: invoice.paymentHash as `0x${string}` });
        if (existing.status === 'Success' || existing.status === 'Inflight' || existing.status === 'Created') return;
        throw new Error(existing.failed_error || 'The payment failed. Reserve again to try another route.');
      } catch (e) {
        if (!/not found|not exist|cannot find|PaymentSessionNotFound/i.test((e as Error).message)) throw e;
      }
      await node.sendPayment({
        invoice: invoice.invoiceAddress,
        max_fee_amount: ('0x' + fee.toString(16)) as `0x${string}`,
        timeout: ('0x' + (invoice.blockSeconds + 120).toString(16)) as `0x${string}`,
      });
      await refresh();
    };
    setWalletPayer((lease, invoice) => {
      const running = payments.current.get(invoice.paymentHash);
      if (running) return running;
      const operation = pay(lease, invoice).finally(() => payments.current.delete(invoice.paymentHash));
      payments.current.set(invoice.paymentHash, operation);
      return operation;
    });
    return () => setWalletPayer(null);
  }, [fiber.node, fiber.isRunning, config.hostPubkey, refresh]);

  const start = async () => {
    setError('');
    updateWallet({ phase: 'starting' });
    try {
      if (!navigator.locks)
        throw new Error('This browser cannot safely keep a payment channel. Use a browser with Web Locks support.');
      await new Promise<void>((resolve, reject) => {
        void navigator.locks
          .request('aperture-fiber-testnet-v1', { ifAvailable: true }, async (lock) => {
            if (!lock) {
              reject(new Error('Your wallet is open in another tab. Continue there or lock it there first.'));
              return;
            }
            await new Promise<void>((release) => {
              releaseNodeLock.current = release;
              resolve();
            });
          })
          .catch(reject);
      });
      if (fiber.hasPasskeyConfigured) await fiber.startWithPasskey();
      else await fiber.createPasskeyAndStart('Aperture wallet');
    } catch (e) {
      releaseNodeLock.current?.();
      releaseNodeLock.current = null;
      setError((e as Error).message);
      updateWallet({ phase: 'locked' });
    }
  };
  const openChannel = async () => {
    if (!fiber.node || !fundingBridge.account) return;
    setError('');
    updateWallet({ phase: 'funding' });
    try {
      const amount = BigInt(ckbToShannons(funding));
      const argsLength = (fundingBridge.account.lock.args ?? '').replace(/^0x/, '').length / 2;
      const minimum = BigInt(config.minimumPeerFundingShannons) + BigInt(42 + Math.max(58, argsLength)) * 100_000_000n;
      if (amount < minimum)
        throw new Error(
          'Enter at least ' + shannonsToCkb(minimum, 0) + ' CKB for this channel, including its reserve.',
        );
      await fundingBridge.fund(amount);

      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      updateWallet({ phase: 'ready' });
    }
  };
  const closeChannel = async (channel: Channel) => {
    if (!fiber.node) return;
    setError('');
    updateWallet({ phase: 'closing' });
    try {
      await fiber.node.shutdownChannel({ channel_id: channel.channel_id });
      setClosingId(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      updateWallet({ phase: 'ready' });
    }
  };

  return state.open ? (
    <WalletSheet
      title={state.mode === 'browser' ? 'Your wallet' : 'Connect your wallet'}
      error={error || fiber.error || ''}
    >
      {!config.supported ? (
        <>
          <GuestMode primary />
          <p>Use a passkey and your own CKB wallet in the Testnet edition.</p>
          <Button
            to={undefined}
            onClick={() => {
              location.href = config.testnetUrl;
            }}
          >
            Open CKB Testnet <Icon glyph={ArrowUpRight} />
          </Button>
        </>
      ) : location.hostname !== 'localhost' && /^\d+\.\d+\.\d+\.\d+$/.test(location.hostname) ? (
        <>
          <p>Passkeys need a domain name for this local preview.</p>
          <a className="btn" href={location.href.replace(location.hostname, 'localhost')}>
            Continue on localhost
          </a>
        </>
      ) : !fiber.isRunning ? (
        <>
          <p>
            A passkey unlocks the Fiber wallet stored in this browser. Connect JoyID or another CKB wallet to fund its
            payment channel.
          </p>
          <Button
            variant="primary"
            onClick={() => void start()}
            disabled={!relay || fiber.isStarting || state.phase === 'starting'}
          >
            <Icon glyph={Fingerprint} />
            {fiber.isStarting || state.phase === 'starting'
              ? 'Unlocking wallet…'
              : fiber.hasPasskeyConfigured
                ? 'Continue with passkey'
                : 'Create wallet with passkey'}
          </Button>
          {fiber.passkeyUnavailableReason && <p>{fiber.passkeyUnavailableReason}</p>}
        </>
      ) : state.phase === 'starting' ? (
        <p role="status">Verifying your wallet identity…</p>
      ) : state.phase === 'locked' ? (
        <Button
          onClick={() => {
            setError('');
            updateWallet({ phase: 'starting' });
            setSignInAttempt((n) => n + 1);
          }}
        >
          Finish connecting wallet
        </Button>
      ) : (
        <>
          {state.mode === 'guest' && (
            <Button
              onClick={() => {
                const token = localStorage.getItem('aperture.wallet.browser-token');
                if (token) {
                  setRenterToken(token);
                  save('aperture.wallet.mode', 'browser');
                  updateWallet({ mode: 'browser' });
                }
              }}
            >
              Use this wallet
            </Button>
          )}
          <div className="wallet-summary">
            <span className="t-label">Spendable balance</span>
            <p className="wallet-balance">
              <strong>{shannonsToCkb(state.spendableShannons, 4)}</strong> <span>CKB</span>
            </p>
            <p className="wallet-network t-mono">CKB Testnet · {state.nodePubkey?.slice(0, 12)}…</p>
          </div>
          <details className="wallet-section wallet-budget">
            <summary><span>Session budget</span><strong className="t-mono">{shannonsToCkb(state.budgetShannons, 2)} CKB</strong></summary>
            <Field label="New session budget · CKB">
              <input
                id="wallet-budget"
                className="field__input field__mono"
                name="session-budget"
                inputMode="decimal"
                autoComplete="off"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                onBlur={() => {
                  try {
                    const n = BigInt(ckbToShannons(budget));
                    if (n <= 0n) throw new Error('Set a positive session budget.');
                    save('aperture.wallet.budget', n.toString());
                    updateWallet({ budgetShannons: n.toString() });
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              />
            </Field>
            <p className="wallet-hint">Caps the next reservation and its renewals, including routing fees.</p>
          </details>
          <div className="wallet-channel-list">
            {channels.map((channel) => (
              <div className="wallet-channel" key={channel.channel_id}>
                <div>
                  <strong>
                    {normalizeChannelStateName(channel.state.state_name).replaceAll('_', ' ').toLowerCase()}
                  </strong>
                  <span>{shannonsToCkb(BigInt(channel.local_balance), 4)} CKB</span>
                </div>
                {isReady(channel) &&
                  (closingId === channel.channel_id ? (
                    <>
                      <p>Return the available funds to the CKB wallet that funded this channel. Chain fees apply.</p>
                      <Button onClick={() => void closeChannel(channel)} disabled={state.phase === 'closing'}>
                        Confirm channel closure
                      </Button>
                      <Button variant="text" onClick={() => setClosingId(null)}>
                        Keep channel open
                      </Button>
                    </>
                  ) : (
                    <Button variant="text" onClick={() => setClosingId(channel.channel_id)}>
                      Close channel
                    </Button>
                  ))}
              </div>
            ))}
          </div>
          {channels.length === 0 && <p>Connect a CKB wallet to open and fund your first payment channel.</p>}
          <Button onClick={fundingBridge.open} variant={channels.length === 0 && !fundingBridge.account ? 'primary' : 'quiet'}>
            <Icon glyph={Wallet} />
            {fundingBridge.account ? 'Open signing window' : 'Connect CKB wallet'}
          </Button>
          {fundingBridge.url && !fundingBridge.account && (
            <p>
              Continue in the signing window.{' '}
              <a href={fundingBridge.url} target="_blank" rel="noopener">
                Open it again
              </a>
            </p>
          )}
          {fundingBridge.account && (
            <>
              <p>Funding wallet connected. The payment channel returns funds to this wallet when you close it.</p>
              <Field label="Channel funding · CKB">
                <input
                  id="channel-funding"
                  name="channel-funding"
                  autoComplete="off"
                  inputMode="decimal"
                  value={funding}
                  onChange={(e) => setFunding(e.target.value)}
                />
              </Field>
              <p>
                {shannonsToCkb(
                  BigInt(42 + Math.max(58, (fundingBridge.account.lock.args ?? '').replace(/^0x/, '').length / 2)) *
                    100_000_000n,
                  0,
                )}{' '}
                CKB stays in the channel reserve. It returns when you close the channel. The remainder becomes available
                after chain confirmation.
              </p>
              <p>Keep this browser’s site data until your channels are closed.</p>
              <Button variant="primary" onClick={() => void openChannel()} disabled={state.phase !== 'ready'}>
                {state.phase === 'funding' ? 'Waiting for your CKB wallet…' : 'Fund payment channel'}
              </Button>
            </>
          )}
          <p>Keep this tab available while using an instrument so renewals and refunds can reach your wallet.</p>
          <Button
            variant="text"
            onClick={() => {
              void fiber
                .stop()
                .then(() => {
                  releaseNodeLock.current?.();
                  releaseNodeLock.current = null;
                  updateWallet({ phase: 'locked', spendableShannons: '0', nodePubkey: null });
                })
                .catch((e) => setError(e.message));
            }}
          >
            <Icon glyph={LockKeyhole} /> Lock wallet
          </Button>
        </>
      )}
      {config.supported && <GuestMode />}
    </WalletSheet>
  ) : null;
}

function GuestMode({ primary = false }: { primary?: boolean }) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  return (
    <div className="wallet-guest" data-primary={primary || undefined}>
      <p>Use shared test funds for this demo. No passkey or deposit needed.</p>
      <Button
        variant={primary ? 'primary' : 'quiet'}
        disabled={pending}
        onClick={() => {
          setError('');
          setPending(true);
          void request<{ token: string }>('/api/wallet/guest', { method: 'POST' })
            .then((value) => {
              setRenterToken(value.token);
              cue('wallet');
              save('aperture.wallet.mode', 'guest');
              updateWallet({ mode: 'guest', open: false });
            })
            .catch((e) => {cue('error');setError(e.message)})
            .finally(() => setPending(false));
        }}
      >
        <Icon glyph={FlaskConical} /> {pending ? 'Starting guest session…' : 'Continue as guest'}
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

// A pair of engraved wave fronts. Static paths keep the optical pattern sharp
// at every display density, including the phone sheet.
const engraving = (
  <svg className="fiber-print" viewBox="0 0 400 128" fill="none" aria-hidden="true">
    {[0, 1].map((side) => (
      <g key={side} transform={side ? 'translate(400 128) rotate(180)' : undefined}
        stroke={side ? '#ff8c4e' : '#e5dfcf'} strokeWidth=".65">
        {Array.from({length:34}, (_, i) => (
          <path key={i} d={`M-5 ${38+i*1.67} C 102 ${-115+i*5.7} 120 ${230-i*6.8} 203 64 S 302 ${-46+i*5.8} 405 ${43+i*1.7}`} />
        ))}
      </g>
    ))}
  </svg>
);

function WalletSheet({ title, error, children }: { title: string; error: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useDialogMotion(ref, () => updateWallet({ open: false }), 'sheet');
  return (
    <dialog
      className="wallet-sheet"
      ref={ref}
      aria-labelledby="wallet-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className="wallet-sheet__head">
        <div>
          <span className="t-label wallet-sheet__eyebrow">Fiber Network</span>
          <h2 id="wallet-title">{title}</h2>
        </div>
        <Button variant="text" size="sm" onClick={close}>
          Close <Icon glyph={X} />
        </Button>
      </header>
      {title === 'Connect your wallet' && engraving}
      {error && (
        <p className="wallet-error" role="alert">
          {error}
        </p>
      )}
      {children}
    </dialog>
  );
}
