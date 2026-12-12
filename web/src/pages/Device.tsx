import { ArrowLeft, ArrowLeftRight, Crosshair, Play, Wallet } from 'lucide-react';
import { Icon } from '../design/Icon';
import { openWallet, useWalletState } from '../wallet/state';
import { SelectionIndicator } from '../lib/interaction';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { formatDuration, type Capture, type Lease, type RoutePreview } from '@aperture/shared';
import { AutoRenew } from '../components/AutoRenew';
import { FilmViewer } from '../components/FilmViewer';
import { useIris } from '../components/Iris';
import { FrameCaption, isStudyInstrument, studyFocus, StudyPlate } from '../components/FocusStudy';
import { LivePreview } from '../components/LivePreview';
import { PageNote } from '../components/PageNote';
import { PlateViewer } from '../components/PlateViewer';
import { Aperture, Button, Field, Label, Latency, Money, Plate, RouteDiagram, Rule, StatusDot } from '../design';
import { api } from '../lib/api';
import { setRenterToken, useRenterToken } from '../lib/auth';
import { describeFailure, describeUnavailable, type Failure } from '../lib/copy';
import { cue } from '../lib/sound';
import { formatState } from '../lib/format';
import { usePoll } from '../lib/hooks';

/**
 * Frames 2 and 3 — The Specimen and The Key.
 *
 * The left column is the machine as it is right now; the right column is the
 * decision. Taking control is a press and a hold, not a click: the invoice is
 * issued when the press begins, the payment leaves after the hold has lasted a
 * moment, and letting go at any point before the funds lock cancels the
 * invoice, so nothing is charged. You do not rent a machine by accident.
 */

/** How long the press must last before the payment is allowed to leave. */
const HOLD_COMMIT_MS = 700;
/** Roughly how long a three-hop Fiber payment takes to lock, for the travelling hairline. */
const TRAVEL_MS = 4200;

type HoldPhase = 'idle' | 'holding' | 'paying' | 'locked';

/**
 * 0 → 1 while the payment travels, one hop at a time: the mark runs to the next
 * node, rests there while that node forwards it, then runs again. It stops short
 * of the last node until the funds actually lock, because a payment that has
 * not locked has not arrived.
 */
function useTravel(active: boolean, durationMs: number, hops: number): number {
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    if (!active) {
      setProgress(0);
      return;
    }
    const legs = Math.max(1, hops - 1);
    const legMs = durationMs / legs;
    /** The share of a leg spent running; the rest is the pause on the node. */
    const RUN = 0.62;
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = (now - start) / legMs;
      const leg = Math.min(legs - 1, Math.floor(t));
      const run = Math.min(1, Math.max(0, t - leg) / RUN);
      const eased = 1 - (1 - run) ** 3;
      // Every node but the last is reached exactly; the last one waits for the
      // funds to lock, because a payment that has not locked has not arrived.
      setProgress(Math.min(0.94, (leg + eased) / legs));
      if (t < legs) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [active, durationMs, hops]);
  return progress;
}

/** 0 → 1 over the hold, so the ring shows how long until the payment leaves. */
function useHoldProgress(active: boolean, durationMs: number): number {
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    if (!active) {
      setProgress(0);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      setProgress(t);
      if (t < 1) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [active, durationMs]);
  return progress;
}

export function DevicePage() {
  const { deviceId = '' } = useParams();
  const iris = useIris();
  const wallet = useWalletState();
  const [params] = useSearchParams();
  const [hostView, setHostView] = useState(false);
  const frame = params.get('frame');
  const division = Number(params.get('division') ?? (frame === 'A' ? 100 : 0));

  const detail = usePoll(() => api.device(deviceId), 3000, deviceId);
  const device = detail.data?.device ?? null;
  const plannedFocus = studyFocus(device, frame);

  const [seconds, setSeconds] = useState<number | null>(null);
  const quote = usePoll(
    () => api.quote(deviceId, seconds ?? 60),
    null,
    `${deviceId}:${seconds ?? ''}:${wallet.mode}:${wallet.nodePubkey ?? ''}`,
  );

  const [autoRenew, setAutoRenew] = useState(false);
  const [budgetShannons, setBudgetShannons] = useState<string | null>(null);

  // Leasing needs a renter token: the server takes the renter from the token
  // and caps what the shared wallet may spend for them.
  const token = useRenterToken();
  const [tokenDraft, setTokenDraft] = useState('');

  const [hold, setHold] = useState<HoldPhase>('idle');
  const [route, setRoute] = useState<RoutePreview | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [released, setReleased] = useState<string | null>(null);
  const [showDemo, setShowDemo] = useState(false);
  const [openPlate, setOpenPlate] = useState<Capture | null>(null);

  const holdRef = useRef<HoldPhase>('idle');
  const leaseRef = useRef<Lease | null>(null);
  const payTimer = useRef<number | null>(null);
  const irisTimer = useRef<number | null>(null);
  const mounted = useRef(true);
  /** Bumped on every press and every release: a response from an older press is stale. */
  const pressRef = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (payTimer.current !== null) window.clearTimeout(payTimer.current);
      if (irisTimer.current !== null) window.clearTimeout(irisTimer.current);
    };
  }, []);

  const setPhase = useCallback((phase: HoldPhase) => {
    holdRef.current = phase;
    if (mounted.current) setHold(phase);
  }, []);

  /** A function, so TypeScript does not narrow the ref across an await. */
  const currentPhase = useCallback((): HoldPhase => holdRef.current, []);

  const durations = useMemo(() => {
    if (!device) return [];
    const { minBlockSeconds, maxBlockSeconds } = device.pricing;
    const candidates = [minBlockSeconds, 60, 120, 300, 600].filter((s) => s >= minBlockSeconds && s <= maxBlockSeconds);
    return [...new Set(candidates)].sort((a, b) => a - b);
  }, [device]);

  useEffect(() => {
    if (durations.length === 0) return;
    setSeconds((current) => {
      if (current !== null && durations.includes(current)) return current;
      return durations.includes(120) ? 120 : (durations[0] ?? 60);
    });
  }, [durations]);

  const blockSeconds = seconds ?? durations[0] ?? 60;
  const pricePerSecond = BigInt(device?.pricing.pricePerSecondShannons ?? '0');
  const blockShannons = (pricePerSecond * BigInt(blockSeconds)).toString();
  const defaultBudgetShannons = (pricePerSecond * BigInt(blockSeconds) * 10n).toString();

  const currentQuote = quote.data?.deviceId === deviceId && quote.data.seconds === blockSeconds ? quote.data : null;
  const shownRoute = (hold !== 'idle' ? route : null) ?? currentQuote?.route ?? null;
  const hopCount = shownRoute?.hops.length ?? 3;
  const travel = useTravel(hold === 'paying', TRAVEL_MS, hopCount);
  const holdProgress = useHoldProgress(hold === 'holding', HOLD_COMMIT_MS);

  // A tick each time the payment reaches the next node: the sound says what the
  // diagram shows, and nothing more.
  const legRef = useRef(0);
  useEffect(() => {
    if (hold !== 'paying') {
      legRef.current = 0;
      return;
    }
    const leg = Math.floor(travel * Math.max(1, hopCount - 1));
    if (leg > legRef.current) {
      legRef.current = leg;
      cue('hop');
    }
  }, [hold, travel, hopCount]);

  const abort = useCallback(async (leaseId: string) => {
    try {
      await api.abortLease(leaseId);
    } catch {
      // The lease may already be gone, or the funds may have locked first; the
      // payment path below reports that case.
    }
  }, []);

  const pay = useCallback(
    async (leaseId: string, press: number) => {
      try {
        const paid = await api.payLease(leaseId);
        if (currentPhase() === 'idle') {
          // Let go a moment too late: the funds locked anyway, so the time is
          // the renter's and the honest thing is to hand them the cockpit.
          if (mounted.current) setReleased('The payment locked a moment before you let go. Opening the cockpit.');
        }
        setPhase('locked');
        cue('lock');
        // Let the locked state register before opening the live room.
        irisTimer.current = window.setTimeout(() => {
          irisTimer.current = null;
          if (mounted.current) {
            const plan = plannedFocus === undefined ? '' : '?frame=' + frame;
            iris.transition(`/cockpit/${paid.id}${plan}`, 'darkroom');
          }
        }, 120);
      } catch (error) {
        // A press that has been superseded must not speak for the newer one.
        // This invoice was cancelled when the renter let go, and the newer
        // press has an invoice and an answer of its own: resetting the phase
        // here would silently drop the newer press's payment and leave its
        // invoice unpaid, with the machine reserved and nobody charged.
        if (pressRef.current !== press || currentPhase() === 'idle') return;
        if (mounted.current) setFailure(describeFailure(error));
        setPhase('idle');
      }
    },
    [currentPhase, frame, iris, plannedFocus, setPhase],
  );

  const begin = useCallback(async () => {
    if (currentPhase() !== 'idle' || !deviceId) return;
    setReleased(null);
    setFailure(null);
    setPhase('holding');
    // A press that starts while an older invoice is still being issued must not
    // inherit it: clear the reference and take a token of our own.
    leaseRef.current = null;
    const press = ++pressRef.current;

    let created: Lease;
    try {
      const response = await api.createLease({
        deviceId,
        seconds: blockSeconds,
        autoRenew,
        ...(autoRenew && budgetShannons ? { autoRenewBudgetShannons: budgetShannons } : null),
      });
      created = response.lease;
      if (pressRef.current !== press) {
        // This press is over — the renter let go, or a newer press already
        // holds the button — so this invoice belongs to nobody. Cancel it and
        // leave the newer press alone.
        void abort(created.id);
        return;
      }
      leaseRef.current = created;
      if (mounted.current) setRoute(response.route);
    } catch (error) {
      // The renter let go, or pressed again, while this invoice was being
      // issued. The answer belongs to a press that is over: it must not cancel
      // the newer one, whose invoice is already on its way. Without this the
      // newer press's payment is dropped and its machine stays reserved.
      if (pressRef.current !== press) return;
      if (mounted.current) setFailure(describeFailure(error));
      setPhase('idle');
      return;
    }

    if (currentPhase() !== 'holding') {
      // Released while the invoice was being issued: cancel it. Nothing was paid.
      void abort(created.id);
      return;
    }

    payTimer.current = window.setTimeout(() => {
      payTimer.current = null;
      if (currentPhase() !== 'holding' || pressRef.current !== press) return;
      setPhase('paying');
      void pay(created.id, press);
    }, HOLD_COMMIT_MS);
  }, [abort, autoRenew, blockSeconds, budgetShannons, currentPhase, deviceId, pay, setPhase]);

  const end = useCallback(() => {
    const phase = currentPhase();
    if (phase !== 'holding' && phase !== 'paying') return;
    // This press is over: an invoice still being issued for it belongs to nobody
    // and is cancelled the moment the server answers.
    pressRef.current += 1;
    if (payTimer.current !== null) {
      window.clearTimeout(payTimer.current);
      payTimer.current = null;
    }
    setPhase('idle');
    setReleased(
      phase === 'holding'
        ? 'Let go. The invoice is cancelled and nothing was charged.'
        : 'Let go. The invoice is cancelled — nothing is charged, even though a payment was already in flight.',
    );
    const leaseId = leaseRef.current?.id;
    if (leaseId) void abort(leaseId);
  }, [abort, currentPhase, setPhase]);

  const controlGroups = useMemo(() => {
    if (!device) return [];
    const groups = new Map<string, string[]>();
    for (const control of device.manifest.controls) {
      const list = groups.get(control.group);
      if (list) list.push(control.label);
      else groups.set(control.group, [control.label]);
    }
    return [...groups.entries()];
  }, [device]);

  if (detail.error && !detail.data) {
    return (
      <div className="shell page">
        <PageNote label="Specimen" action={<Button to="/">Back to the index</Button>}>
          This machine is not in the index. It may have been removed by its host.
        </PageNote>
      </div>
    );
  }

  if (!device) {
    return (
      <div className="shell page">
        <PageNote label="Specimen">Reading the instrument.</PageNote>
      </div>
    );
  }

  const { manifest, pricing, stats } = device;
  const fromStudy = isStudyInstrument(device) && (frame === 'A' || frame === 'B');
  const recorded = fromStudy && !hostView;
  const canLease = device.status === 'available';
  /**
   * The key must not vanish from under a press. The machine stops being available
   * the moment its invoice exists, so a device poll landing inside the hold would
   * otherwise take the key away mid-press — and with it the renter's ability to
   * let go and cancel. While a press is in flight the key stays.
   */
  const showKey = canLease || hold !== 'idle';
  const routeMissing = currentQuote !== null && shownRoute === null;
  const quoteStatus = quote.error ? 'Quote unavailable' : routeMissing ? 'No payment route' : 'Checking route…';
  const fieldLog = [...(detail.data?.fieldLog ?? [])].sort((a, b) => b.capturedAt - a.capturedAt);

  // The ring is the hold: it opens a little as the press lasts, runs with the
  // payment, and is fully open the moment the funds lock.
  const apertureOpen =
    hold === 'idle'
      ? 0
      : hold === 'holding'
        ? 0.02 + 0.1 * holdProgress
        : hold === 'paying'
          ? Math.max(0.12, travel)
          : 1;
  // The room goes down as the commitment deepens, and comes back the moment the
  // press is released. Only the key stays lit.
  const lights = hold === 'holding' ? 0.35 : hold === 'paying' ? 0.8 : hold === 'locked' ? 0.94 : 0;
  const holdLabel =
    hold === 'holding'
      ? 'Keep holding'
      : hold === 'paying'
        ? 'Payment travelling'
        : hold === 'locked'
          ? 'Payment locked'
          : 'Hold to reserve';
  const holdHint =
    hold === 'holding'
      ? 'Release now to cancel.'
      : hold === 'paying'
        ? 'Waiting for the payment network to confirm.'
        : hold === 'locked'
          ? 'Connecting to the instrument.'
          : token
            ? 'Press and hold to lock funds & start.'
            : 'Connect wallet or use a guest token below.';

  return (
    <div className="page device-page">
      <div className="lights" style={{ '--lights': lights } as CSSProperties} aria-hidden="true" />

      <div className="shell">
        <header className="observing-title device-title">
          <div className="observing-title__meta">
            <Link className="back-link t-label" to="/#index">
              <Icon glyph={ArrowLeft} size={14} /> Instrument directory
            </Link>
            <p className="optical-label">
              Reservation <span>/</span> {manifest.kind} <span>/</span> {manifest.place.label}
            </p>
          </div>
          <h1>{manifest.name}</h1>
        </header>
        <div className="specimen">
          <section
            className="specimen__stage"
            data-room="darkroom"
            aria-label={recorded ? 'Recorded focus study' : 'Latest instrument preview'}
          >
            {recorded ? (
              <StudyPlate division={Number.isFinite(division) ? Math.max(0, Math.min(100, division)) : 0} />
            ) : (
              <LivePreview device={device} fit="contain" className="preview--plate" testId="device-preview" />
            )}
            <FrameCaption
              name={manifest.name}
              source={
                recorded
                  ? 'Recorded simulation · focus study'
                  : (manifest.simulation ? 'Simulation · ' : '') + (canLease ? 'Host preview' : 'Last host frame')
              }
            />
            {fromStudy && (
              <div className="frame-switches">
                <Link className="view-switch" to="/#focus-study" viewTransition>
                  <Icon glyph={ArrowLeft} size={14} /> Focus study
                </Link>
                <button className="view-switch" onClick={() => setHostView(!hostView)}>
                  {recorded ? 'See current host preview' : 'Return to recorded study'} <Icon glyph={ArrowLeftRight} size={14} />
                </button>
              </div>
            )}
            <div className="specimen__caption">
              <StatusDot status={device.status} testId="device-status" />
              <span className="t-label" hidden={recorded}>
                {device.status === 'available' ? 'Preview' : 'Last frame'} · {manifest.media.width} ×{' '}
                {manifest.media.height} · {manifest.media.fps} fps
              </span>
              {manifest.simulation ? <span className="t-label t-signal">Simulation</span> : null}
            </div>
            {controlGroups.length > 0 && (
              <div className="specimen__controls">
                <h2>Available controls</h2>
                <dl className="capability-grid">
                  {controlGroups.map(([group, labels]) => (
                    <div className="capability-group" key={group}>
                      <dt className="t-label">{group}</dt>
                      <dd className="capability-chips">
                        {labels.map((label) => (
                          <span className="capability-chip" key={label}>
                            {label}
                          </span>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
            <details className="specimen-description">
              <summary>About this instrument</summary>
              {manifest.model !== manifest.name && <p className="t-mono">{manifest.model}</p>}
              <p>{manifest.description}</p>
            </details>
          </section>

          <aside className="specimen__side">
            <header className="specimen__head">
              <h2>Reserve time</h2>
            </header>

            {plannedFocus !== undefined && (
              <div className="shot-setting">
                <Icon glyph={Crosshair} size={22} />
                <div>
                  <strong>Planned focus · {plannedFocus} µm</strong>
                  <p>Apply this setting once the instrument grants control.</p>
                </div>
              </div>
            )}

            <Rule />

            <div className="price">
              <div className="price__row">
                <Money shannons={pricing.pricePerSecondShannons} unit="CKB/s" size="lg" />
                {canLease && !token && (
                  <button className="device-demo" type="button" onClick={() => setShowDemo(true)}>
                    Watch rental demo <Icon glyph={Play} size={14} />
                  </button>
                )}
              </div>
              <p className="t-small">
                Time starts when the instrument grants control, including while you wait for its first frame.
              </p>
            </div>

            {showKey ? (
              <div className="key">
                <div className="duration" role="radiogroup" aria-label="How long">
                  {durations.map((option) => (
                    <button
                      key={option}
                      type="button"
                      role="radio"
                      aria-checked={option === blockSeconds}
                      tabIndex={option === blockSeconds ? 0 : -1}
                      onKeyDown={(event) => {
                        const index = durations.indexOf(option);
                        const step = ['ArrowRight', 'ArrowDown'].includes(event.key)
                          ? 1
                          : ['ArrowLeft', 'ArrowUp'].includes(event.key)
                            ? -1
                            : 0;
                        const next =
                          event.key === 'Home'
                            ? 0
                            : event.key === 'End'
                              ? durations.length - 1
                              : step
                                ? (index + step + durations.length) % durations.length
                                : null;
                        if (next === null) return;
                        event.preventDefault();
                        setSeconds(durations[next]!);
                        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
                      }}
                      className="duration__option"
                      disabled={hold !== 'idle'}
                      onClick={() => setSeconds(option)}
                    >
                      {formatDuration(option)}
                      {blockSeconds === option && <SelectionIndicator group="duration" />}
                    </button>
                  ))}
                </div>

                <dl className="quote-breakdown" aria-label="Rental estimate">
                  <div>
                    <dt>Rental · {formatDuration(blockSeconds)}</dt>
                    <dd>
                      <Money shannons={blockShannons} />
                    </dd>
                  </div>
                  <div>
                    <dt>{shownRoute?.feeIsCap ? 'Routing fee limit' : 'Routing fee'}</dt>
                    <dd aria-live="polite">
                      {shownRoute ? <Money shannons={shownRoute.feeShannons} /> : <span>{quoteStatus}</span>}
                    </dd>
                  </div>
                </dl>
                <div className="reservation-bar" data-guest={!token || undefined}>
                  <p className="key__total">
                    <span>
                      {shownRoute?.feeIsCap ? 'Maximum authorized' : shownRoute ? 'Total incl. fee' : 'Rental price'} ·{' '}
                      {formatDuration(blockSeconds)}
                    </span>
                    <span className="key__dot" aria-hidden="true">
                      ·
                    </span>
                    <Money shannons={shownRoute?.totalShannons ?? blockShannons} />
                  </p>

                  <button
                    type="button"
                    className="hold"
                    data-phase={hold}
                    data-testid="take-control"
                    disabled={
                      (!canLease && hold === 'idle') ||
                      (hold === 'idle' && (!currentQuote || routeMissing || quote.error != null)) ||
                      !token ||
                      (wallet.mode === 'browser' &&
                        (wallet.phase !== 'ready' ||
                          BigInt(wallet.spendableShannons) < BigInt(shownRoute?.totalShannons ?? blockShannons)))
                    }
                    aria-label="Take control. Press and hold."
                    onPointerDown={(event) => {
                      event.currentTarget.setPointerCapture(event.pointerId);
                      void begin();
                    }}
                    onPointerUp={end}
                    onPointerCancel={end}
                    onKeyDown={(event) => {
                      if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
                        event.preventDefault();
                        void begin();
                      }
                    }}
                    onKeyUp={(event) => {
                      if (event.key === ' ' || event.key === 'Enter') {
                        event.preventDefault();
                        end();
                      }
                    }}
                    onBlur={end}
                    onContextMenu={(event) => event.preventDefault()}
                  >
                    <Aperture
                      className="hold__aperture"
                      open={apertureOpen}
                      size={52}
                      tone={hold === 'idle' ? 'ink' : 'signal'}
                      animate={hold === 'idle' || hold === 'locked'}
                      label={`${holdLabel}. ${holdHint}`}
                    >
                      <img src={api.previewUrl(device.id, device.previewUpdatedAt ?? undefined)} alt="" />
                    </Aperture>
                    <span className="hold__label" aria-hidden="true">
                      {holdLabel}
                    </span>
                    <span className="hold__hint t-small" aria-hidden="true">
                      {holdHint}
                    </span>
                  </button>

                  {(!token ||
                    (wallet.mode === 'browser' &&
                      (wallet.phase !== 'ready' ||
                        BigInt(wallet.spendableShannons) < BigInt(shownRoute?.totalShannons ?? blockShannons)))) && (
                    <Button onClick={openWallet} variant="primary" className="reservation-bar__unlock">
                      <Icon glyph={Wallet} />
                      {!token ? 'Connect wallet' : 'Prepare your wallet'}
                    </Button>
                  )}
                  {token && (
                    <p className="payment-mode">
                      {wallet.mode === 'guest' ? 'Guest mode · shared demo funds' : 'Your wallet · CKB Testnet'}
                    </p>
                  )}
                </div>
                {shownRoute ? (
                  <details className="payment-details">
                    <summary>Payment route and fees</summary>
                    <RouteDiagram
                      hops={shownRoute.hops}
                      progress={hold === 'paying' ? travel : hold === 'locked' ? 1 : null}
                      feeShannons={shownRoute.feeShannons}
                      totalShannons={shownRoute.totalShannons}
                    />
                  </details>
                ) : routeMissing ? (
                  <p className="t-small t-signal" role="status">
                    The payment network cannot reach this host yet, so nothing can be charged.
                  </p>
                ) : null}

                {!token ? (
                  <details className="key__token">
                    <summary>Guest access token</summary>
                    <Field
                      label="Guest token"
                      hint="Guest mode uses the shared demo wallet. Use the token supplied with your demo link."
                    >
                      <input
                        className="field__input field__mono"
                        type="password"
                        value={tokenDraft}
                        autoComplete="off"
                        spellCheck={false}
                        id="renter-access"
                        data-testid="renter-token"
                        onChange={(event) => setTokenDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && tokenDraft.trim()) setRenterToken(tokenDraft);
                        }}
                      />
                    </Field>
                    <Button
                      size="sm"
                      data-testid="use-token"
                      disabled={!tokenDraft.trim()}
                      onClick={() => setRenterToken(tokenDraft)}
                    >
                      Use guest token
                    </Button>
                  </details>
                ) : null}

                <AutoRenew
                  checked={autoRenew}
                  budgetShannons={budgetShannons}
                  defaultBudgetShannons={defaultBudgetShannons}
                  disabled={hold !== 'idle'}
                  hint="Buys the next block by itself when the time runs low, up to a cap you set."
                  onChange={(checked, budget) => {
                    setAutoRenew(checked);
                    setBudgetShannons(budget);
                  }}
                />

                {released ? (
                  <p className="key__note t-small" role="status" data-testid="released-note">
                    {released}
                  </p>
                ) : null}
                {failure ? (
                  <p className="key__note t-small t-signal" role="alert" data-testid="take-control-failure">
                    {failure.message}
                  </p>
                ) : null}
                {quote.error ? (
                  <p className="key__note t-small t-signal" role="alert">
                    The price could not be quoted: {quote.error}
                  </p>
                ) : null}

                <p className="key__fine t-small">
                  {quote.data?.escrowNote ?? 'The payment is held until the machine delivers.'}
                </p>
              </div>
            ) : (
              <PageNote
                label="Not available"
                action={
                  <div className="recovery-actions">
                    <Button onClick={() => setShowDemo(true)}>Watch recorded demo</Button>
                    <Button to="/#index">Instrument directory</Button>
                  </div>
                }
              >
                {describeUnavailable(device.status)}
              </PageNote>
            )}

            <Rule />

            <dl className="facts">
              <div className="fact">
                <dt>
                  <Label as="span">Leases</Label>
                </dt>
                <dd className="t-mono">{stats.leases}</dd>
              </div>
              <div className="fact">
                <dt>
                  <Label as="span">Time leased</Label>
                </dt>
                <dd className="t-mono">{formatDuration(stats.seconds)}</dd>
              </div>
              <div className="fact">
                <dt>
                  <Label as="span">Plates</Label>
                </dt>
                <dd className="t-mono">{stats.captures}</dd>
              </div>
              <div className="fact">
                <dt>
                  <Label as="span">Median control</Label>
                </dt>
                <dd>
                  <Latency ms={stats.medianLatencyMs} />
                </dd>
              </div>
              <div className="fact">
                <dt>
                  <Label as="span">Host</Label>
                </dt>
                <dd>{device.hostName}</dd>
              </div>
            </dl>
          </aside>
        </div>

        <section className="fieldlog" aria-labelledby="fieldlog-title">
          <Rule weight="ink" />
          <header className="fieldlog__head">
            <h2 id="fieldlog-title" className="t-h3">
              Field log
            </h2>
            <p className="t-small measure">
              Every plate anyone has taken with this machine, numbered in the order it was taken. The log is public; the
              frame is the machine&rsquo;s, the caption is the operator&rsquo;s.
            </p>
          </header>

          {fieldLog.length === 0 ? (
            <PageNote label="Field log">No plates yet. The first one is yours to take.</PageNote>
          ) : (
            <div className="plates">
              {fieldLog.map((capture) => (
                <Plate
                  key={capture.id}
                  capture={capture}
                  imageUrl={api.captureImageUrl(capture.id)}
                  state={formatState(manifest, capture.telemetry, 6)}
                  deviceName={manifest.name}
                  onOpen={() => setOpenPlate(capture)}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      {showDemo && <FilmViewer film="demo" onClose={() => setShowDemo(false)} />}
      {openPlate ? (
        <PlateViewer
          capture={openPlate}
          imageUrl={api.captureImageUrl(openPlate.id)}
          deviceName={manifest.name}
          state={formatState(manifest, openPlate.telemetry, 10)}
          onClose={() => setOpenPlate(null)}
        />
      ) : null}
    </div>
  );
}
