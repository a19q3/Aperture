import { FocusRing } from '../components/FocusRing';
import { formatCountdown, shannonsToCkb, subjectFor, subjects } from '@aperture/shared';
import { pendingPair } from '../lib/pairs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Camera, Check, Clock3, Crosshair, Grid3X3, Layers2, Plus, SlidersHorizontal, Square } from 'lucide-react';
import { Icon } from '../design/Icon';
import { useParams, useSearchParams } from 'react-router-dom';
import {
  formatDuration,
  formatLatency,
  shortHash,
  type Capture,
  type ControlValue,
  type Lease,
} from '@aperture/shared';
import { AutoRenew } from '../components/AutoRenew';
import { ControlSurface } from '../components/ControlSurface';
import { useIris } from '../components/Iris';
import { PlateViewer } from '../components/PlateViewer';
import { FrameCaption, studyFocus } from '../components/FocusStudy';
import { StreamVideo } from '../components/StreamVideo';
import { Aperture, Button, Field, Label, Latency, Meter, Money, Plate, RouteDiagram, Shannons } from '../design';
import { api } from '../lib/api';
import { describeEnd, isControllable, isEnded } from '../lib/copy';
import { formatState, initialControlValue, realPlace, saysSimulation, telemetryRows } from '../lib/format';
import { usePoll, useQueryFlag, useReducedMotion } from '../lib/hooks';
import { cue } from '../lib/sound';
import { useLease } from '../lib/useLease';
import { approvedLeaseBudget, approveLeaseBudget } from '../wallet/state';

/**
 * Frames 4 to 7 — First light, The Work, The Record, The Handover.
 *
 * The darkroom. The live image is the only light source; everything else is a
 * hairline and a number. The aperture in the meter is the lease itself: it
 * opens when the payment locks, closes as the purchased time runs out, re-opens
 * on renewal and shuts at expiry.
 */

const LINK: Record<string, string> = {
  idle: '',
  connecting: 'Connecting',
  open: 'Link open',
  reconnecting: 'Reconnecting',
  closed: 'Link closed',
};

export function Cockpit() {
  const [tools,setTools]=useState(false);
  const [fit,setFit]=useState(false);
  const [invitation]=useState(()=>pendingPair());
  const [, setApprovedBudget] = useState('');
  const { leaseId = '' } = useParams();
  const [params] = useSearchParams();
  const loopback = useQueryFlag('loopback');
  const reduced = useReducedMotion();
  const iris = useIris();
  const lease = useLease(leaseId || null, { loopback });

  const {
    device,
    clock,
    busy,
    failure,
    connection,
    video,
    stream,
    telemetry,
    lastAck,
    controlRtt,
    linkRtt,
    captures,
    pay,
    renew,
    release,
    setAutoRenew,
    sendControl,
    sendCapture,
  } = lease;
  const current = lease.lease;

  /* ── Controls: what the operator set, corrected by what the machine reports ── */

  const [values, setValues] = useState<Record<string, ControlValue>>({});
  const [pendingControls, setPendingControls] = useState<Record<string, number>>({});
  const [ackRtt, setAckRtt] = useState<Record<string, number>>({});
  const [flashId, setFlashId] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [openPlate, setOpenPlate] = useState<Capture | null>(null);
  const [grid, setGrid] = useState(false);
  const [reference, setReference] = useState<Capture | null>(null);
  const [proofFrame, setProofFrame] = useState<Capture | null>(null);
  const newestCapture = captures[0];
  useEffect(() => {
    if (!newestCapture || current?.state !== 'active' || reduced) return;
    let active = true;
    let timer: number | undefined;
    const image = new Image();
    image.onload = () => {
      if (!active) return;
      setProofFrame(newestCapture);
      timer = window.setTimeout(() => setProofFrame(null), 540);
    };
    image.src = api.captureImageUrl(newestCapture.id);
    return () => {
      active = false;
      window.clearTimeout(timer);
      setProofFrame(null);
    };
  }, [newestCapture, current?.state, reduced]);
  const [reveal, setReveal] = useState<'shut' | 'open' | null>(null);
  const [paintedStream, setPaintedStream] = useState<MediaStream | null>(null);
  const firstFrame = Boolean(stream && stream === paintedStream && video === 'connected');
  const wasLive = useRef(false);
  const plateCount = useRef(0);
  const warned = useRef(false);

  // First light: the machine's own aperture is shut over the stage and opens
  // onto the live image, once per connection. It is the same object as the
  // meter and the mark, arriving — not a fade over a picture that was there.
  useEffect(() => {
    if (!firstFrame) {
      wasLive.current = false;
      setReveal(null);
      return;
    }
    if (wasLive.current) return;
    wasLive.current = true;
    cue('live');
    if (reduced) return;
    setReveal('shut');
    const opening = window.setTimeout(() => setReveal('open'), 60);
    // The blades take 700 ms to part, so the reveal is not removed until they have.
    const done = window.setTimeout(() => setReveal(null), 820);
    return () => {
      window.clearTimeout(opening);
      window.clearTimeout(done);
    };
  }, [firstFrame, reduced]);

  // A plate was just taken.
  useEffect(() => {
    if (captures.length > plateCount.current) cue('shutter');
    plateCount.current = captures.length;
  }, [captures]);

  // Ten seconds of purchased time left, said once.
  useEffect(() => {
    const remaining = clock.remainingMs;
    if (current?.state !== 'active' || remaining > 10_000) {
      warned.current = false;
      return;
    }
    if (remaining <= 0 || warned.current) return;
    warned.current = true;
    cue('low');
  }, [clock.remainingMs, current?.state]);

  useEffect(() => {
    if (!device) return;
    setValues((previous) => {
      const next = { ...previous };
      for (const spec of device.manifest.controls) {
        if (!(spec.id in next)) next[spec.id] = initialControlValue(spec);
      }
      return next;
    });
  }, [device]);

  // The machine's read-back is the truth for anything it reports.
  const controlValues = useMemo(() => {
    const merged: Record<string, ControlValue> = { ...values };
    for (const spec of device?.manifest.controls ?? []) {
      if (spec.id in telemetry && !pendingControls[spec.id]) merged[spec.id] = telemetry[spec.id] ?? null;
    }
    return merged;
  }, [values, telemetry, device, pendingControls]);

  const lastCommand = useRef<Record<string, number>>({});
  const onControl = useCallback(
    (controlId: string, value: ControlValue) => {
      const seq = sendControl(controlId, value);
      if (seq === null) return;
      lastCommand.current[controlId]=seq;
      cue('send');
      setValues((previous) => ({ ...previous, [controlId]: value }));
      setPendingControls((previous) => ({ ...previous, [controlId]: seq }));
    },
    [sendControl],
  );

  useEffect(() => {
    if (!lastAck?.controlId) return;
    const controlId = lastAck.controlId;
    if (lastCommand.current[controlId] !== lastAck.seq) return;
    setPendingControls((previous) => {
      if ((previous[controlId] ?? 0) > lastAck.seq) return previous;
      const next = { ...previous };
      delete next[controlId];
      return next;
    });
    setAckRtt((previous) => ({ ...previous, [controlId]: lastAck.rttMs }));
    setFlashId(controlId);
    // Let a drag settle before sounding the last confirmed adjustment.
    const answer = window.setTimeout(() => {
      if(lastCommand.current[controlId]===lastAck.seq) cue('ack');
    },55);
    const timer = window.setTimeout(() => setFlashId(null), 700);
    return () => {window.clearTimeout(timer);window.clearTimeout(answer)};
  }, [lastAck]);

  /* ── Words ─────────────────────────────────────────────────────────────── */

  const controllable = isControllable(current);
  const ended = isEnded(current);
  const subject=subjectFor(device);
  const immersive=!!subject && !ended;
  const hasRing=immersive && device?.manifest.controls.some(c=>c.id==='focus'&&!c.readonly&&c.type==='range');
  const plannedFocus = studyFocus(device, params.get('frame'));
  const focusMatchesPlan = plannedFocus !== undefined && telemetry.focus === plannedFocus && !pendingControls.focus;
  const planAcknowledged =
    plannedFocus !== undefined && telemetry.focus === undefined && ackRtt.focus !== undefined &&
    controlValues.focus === plannedFocus && !pendingControls.focus;
  const planReady = focusMatchesPlan || planAcknowledged;
  const focusStatus = focusMatchesPlan
    ? 'Instrument at planned focus'
    : planAcknowledged
      ? 'Focus command acknowledged'
      : pendingControls.focus ? 'Awaiting instrument' : 'From the recorded study';

  const saved = usePoll(() => (ended ? api.captures(leaseId) : Promise.resolve([])), null, ended ? leaseId : '');
  const latest = [...captures, ...(saved.data ?? [])]
    .filter((frame) => frame.leaseId === leaseId)
    .sort((a, b) => b.capturedAt - a.capturedAt)[0];
  const previousState=useRef(current?.state);
  const previousTime=useRef(current?.purchasedSeconds);
  useEffect(()=>{
    if(previousState.current==='active' && ended) cue('ended');
    if(previousState.current==='active' && current?.state==='active' && previousTime.current!==undefined &&
      current.purchasedSeconds>previousTime.current) cue('lock');
    previousState.current=current?.state;
    previousTime.current=current?.purchasedSeconds;
  },[current?.state,current?.purchasedSeconds,ended]);
  useEffect(()=>{ if(failure?.message) cue('error') },[failure?.message]);

  const toolsButton=useRef<HTMLButtonElement>(null);
  const closeButton=useRef<HTMLButtonElement>(null);
  function closeTools() {
    setTools(false);
    requestAnimationFrame(()=>toolsButton.current?.focus({preventScroll:true}));
  }
  useEffect(() => {
    if (!tools || !immersive) return;
    const close = closeButton.current;
    close?.parentElement?.scrollTo(0, 0);
    close?.focus({ preventScroll: true });
    // A touch outside dismisses the sheet. Keyboard navigation stays inside it.
    const header = document.querySelector<HTMLElement>('.site-header');
    const wasInert = header?.inert;
    if (header) header.inert = true;
    return () => { if (header) header.inert = Boolean(wasInert); };
  }, [tools, immersive]);

  function panelKeys(event: React.KeyboardEvent<HTMLElement>) {
    if (!immersive || !tools || openPlate) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeTools();
      return;
    }
    if (event.key !== 'Tab') return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'a[href],button:enabled,input:enabled,select:enabled,textarea:enabled,summary,[tabindex="0"]'
    )).filter(el => el.tabIndex >= 0 && el.getClientRects().length && !el.closest('[inert]'));
    const edge = event.shiftKey ? controls[0] : controls.at(-1);
    if (document.activeElement === edge) {
      event.preventDefault();
      (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
    }
  }

  const stateLine = !current
    ? 'Reading the lease'
    : ended
      ? 'Lease ended'
      : current.state === 'active'
        ? firstFrame
          ? 'Live'
          : 'Control granted · metering · awaiting frame'
        : current.state === 'escrowed'
          ? 'Funds locked · granting'
          : 'Awaiting payment';

  const manifest = device?.manifest ?? null;
  const place = realPlace(manifest?.place.label);
  const kindWord = manifest ? (manifest.simulation ? `simulated ${manifest.kind}` : manifest.kind) : 'machine';
  const where = place ? ` in ${place}` : '';
  const firstLight = `You are operating a ${kindWord}${where}. ${formatLatency(controlRtt.median ?? linkRtt)}.`;
  const simulationTag = manifest?.simulation && !saysSimulation(manifest.name) ? ' · Simulation' : '';

  const lastBlock =
    [...(current?.payments ?? [])].reverse().find((payment) => payment.blockSeconds > 0)?.blockSeconds ?? 60;
  const defaultBudget = current
    ? (BigInt(current.pricePerSecondShannons || '0') * BigInt(lastBlock) * 10n).toString()
    : '0';
  const readout = telemetryRows(manifest, telemetry);
  const starWidth = readout.find((row) => row.id === 'fwhm');

  return (
    <div
      className="cockpit"
      data-room="darkroom" data-finder={immersive || undefined} data-tools={tools || undefined} data-fit={fit || undefined}
      data-ended={ended || undefined}
      data-operating={controllable || undefined}
    >
      <div className="cockpit__bar" aria-label="Instrument connection" role="group">
        <span className="cockpit__device t-label">
          {manifest ? `${manifest.name}${place ? ` · ${place}` : ''}${simulationTag}` : '—'}
        </span>
        <span className="cockpit__state t-label" data-testid="lease-state" data-live={firstFrame && controllable ? 'true' : undefined}>
          <span className="cockpit__state-dot" aria-hidden="true" />
          {stateLine}
          {LINK[connection] && connection !== 'open' ? ` · ${LINK[connection]}` : ''}
        </span>
        <span className="cockpit__latency">
          <Latency label="Control" ms={controlRtt.latest} testId="control-rtt" />
          <Latency label="Link" ms={linkRtt} />
        </span>
      </div>

      <header className="observing-title cockpit-title">
        <p className="optical-label">
          {ended ? 'Field notes' : 'Control room'} <span>/</span> {manifest?.kind ?? 'Instrument'}
        </p>
        <h1>{ended && latest ? latest.caption || 'Your observation' : (manifest?.name ?? 'Instrument session')}</h1>
      </header>
      <div className="cockpit__body">
        {immersive && tools && <button className="tools-backdrop" tabIndex={-1} aria-label="Dismiss controls" onClick={closeTools}/>}
        <section inert={immersive && tools} className="cockpit__stage" aria-label={ended ? 'Session result' : 'Live image'}>
          {!(ended && latest) && <div className="stage" data-video={video} data-ended={ended ? 'true' : undefined}>
            {ended ? (
              // The image is gone because the machine is. A closed aperture says
              // that better than a black rectangle holding the last frame.
              <div className="stage__parked" data-testid="parked">
                <Aperture open={0} size={36} tone="ink" />
                <div className="stage__parked-copy">
                  <p className="t-label">The machine is parked</p>
                  {manifest && !latest ? (
                    <p className="t-small">
                      {manifest.name} · {formatDuration(current?.consumedSeconds ?? 0)} operated
                    </p>
                  ) : null}
                </div>
              </div>
            ) : (
              <>
                <StreamVideo
                  stream={stream}
                  className="stage__video"
                  testId="live-video"
                  onFirstFrame={setPaintedStream}
                  label="Live image from the machine"
                />
                {immersive && (
                  <>
                    {firstFrame && <i className="focus-target" aria-hidden="true"/>}
                    <div className="finder-overlay">
                      <div>
                        <p className="field-kind">Simulation / {manifest?.kind}</p>
                        <strong>{subjects[subject].title}</strong>
                        <span className="finder-state" data-testid="field-state">{stateLine}{(controlRtt.median ?? linkRtt) != null ? ' · '+formatLatency(controlRtt.median ?? linkRtt):''}</span>
                      </div>
                      <div className="field-clock" data-low={clock.remainingMs>0 && clock.remainingMs<=10000 || undefined}>
                        <strong>{formatCountdown(clock.remainingMs).split('.')[0]} <small>remaining</small></strong>
                        <small>{shannonsToCkb(clock.costShannons,4)} CKB used</small>
                      </div>
                      <Button disabled={!controllable || busy==='release'} onClick={()=>void release()} data-testid="end-field">{busy==='release'?'Ending…':'End session'}</Button>
                    </div>
                    {firstFrame && <div className="finder-options">
                      <button aria-pressed={fit} type="button" onClick={()=>{cue('select');setFit(!fit)}}>{fit?'Fill view':'Fit frame'}</button>
                      {plannedFocus!==undefined && !planReady && <button disabled={!controllable || connection!=='open' || !!pendingControls.focus}
                        onClick={()=>onControl('focus',plannedFocus)}>Apply {plannedFocus} µm</button>}
                      <span role="status">{busy==='capture'?'Saving…':pendingControls.focus?'Awaiting instrument':planReady?'At planned focus':null}</span>
                    </div>}
                  </>
                )}
                {firstFrame && reference && (
                  <div className="stage-reference">
                    <img src={api.captureImageUrl(reference.id)} alt="" />
                    <span>Plate {reference.plate} over live view</span>
                  </div>
                )}
                {firstFrame && grid && <div className="stage-grid" aria-hidden="true"><i /><i /><i /><i /></div>}
                {!firstFrame ? (
                  <p className="stage__wait t-label">
                    {current?.state === 'active'
                      ? 'Control granted. Time is running. Waiting for the first frame.'
                      : current
                        ? 'The machine is not granted yet'
                        : 'Connecting'}
                  </p>
                ) : null}
                {proofFrame && (
                  <div className="proof-frame" aria-hidden="true">
                    <img src={api.captureImageUrl(proofFrame.id)} alt="" />
                    <span>Plate {String(proofFrame.plate).padStart(2, '0')} saved</span>
                  </div>
                )}
                {reveal ? <Aperture className="stage__reveal" open={reveal === 'open' ? 1 : 0} size="260%" /> : null}
              </>
            )}
          </div>}

          {!ended && manifest && (
            <div className={immersive?"finder-tools":"viewfinder-actions"}>
              <div className="viewfinder-actions__tools" aria-label="Viewfinder tools" role="group">
                <button type="button" aria-pressed={grid} onClick={() => {cue('select');setGrid(!grid)}}>
                  <Icon glyph={Grid3X3} /> Grid
                </button>
                <button type="button" aria-pressed={Boolean(reference)} disabled={!newestCapture || !firstFrame}
                  onClick={() => {cue('select');setReference(reference ? null : newestCapture ?? null)}}>
                  <Icon glyph={Layers2} /> Reference
                </button>
              </div>
              {immersive && <>
                {hasRing ? <FocusRing value={Number(controlValues.focus??50)} onChange={n=>onControl('focus',n)}
                  disabled={!controllable||connection!=='open'} actual={typeof telemetry.focus==='number'?telemetry.focus:undefined}
                  pending={!!pendingControls.focus}/> : <span>Fixed focus</span>}
                <div className="finder-buttons">
                  <button type="button" className="type-link" aria-expanded={tools} aria-haspopup="dialog" ref={toolsButton} aria-controls="instrument-tools" onClick={()=>{cue('select');setTools(!tools)}}>
                    <Icon glyph={SlidersHorizontal} size={17}/> Controls
                  </button>
                  {newestCapture && <button className="finder-thumbnail" aria-label="Review latest plate" onClick={()=>setOpenPlate(newestCapture)}>
                    <img src={api.captureImageUrl(newestCapture.id)} alt=""/>
                  </button>}
                </div>
              </>}
              {manifest.capture.supported && (
                <Button variant="primary" type="submit" form="capture-form" className="viewfinder-actions__capture"
                  aria-label="Capture" disabled={!controllable || !firstFrame || busy === 'capture'} data-testid="capture" size="sm">
                  <Icon glyph={Camera} /> {busy === 'capture' ? 'Saving…' : 'Capture'}
                </Button>
              )}
            </div>
          )}
          {!ended && manifest && !immersive && (
            <FrameCaption
              name={manifest.name}
              source={
                (manifest.simulation ? 'Simulation · ' : '') + (firstFrame ? 'Device stream' : 'Awaiting device frame')
              }
            />
          )}
          {firstFrame && controllable ? (
            <p className="firstlight t-mono" data-testid="first-light">
              {firstLight}
            </p>
          ) : null}

          <span className="sr-only" role="status">
            {!ended && newestCapture ? 'Plate ' + newestCapture.plate + ' saved to Field notes.' : ''}
          </span>

          {failure ? (
            <div className="fault" role="alert" data-testid="cockpit-fault">
              <Label as="p">What happened</Label>
              <p className="fault__message">{failure.message}</p>
              {failure.detail ? <p className="fault__detail t-small t-mono">{failure.detail}</p> : null}
            </div>
          ) : null}

          {current && !ended && current.state !== 'active' && current.state !== 'escrowed' ? (
            <div className="fault" data-testid="cockpit-unpaid">
              <Label as="p">Not paid</Label>
              <p className="fault__message">This lease has an unpaid invoice. Nothing is charged until you pay it.</p>
              {current.wallet?.mode === 'browser' &&
                approvedLeaseBudget(current) === null &&
                current.autoRenewBudgetShannons && (
                  <Button
                    onClick={() => {
                      approveLeaseBudget(current, current.autoRenewBudgetShannons!);
                      setApprovedBudget(current.id);
                    }}
                  >
                    Approve session budget · <Money shannons={current.autoRenewBudgetShannons} />
                  </Button>
                )}
              <Button variant="primary" onClick={() => void pay()} disabled={busy !== null}>
                Pay now
              </Button>
            </div>
          ) : null}

          {ended && latest && (
            <div className="session-plate">
              <div className="invite-line">
                <Button variant="primary" to={'/pairs/'+(invitation||'new')+'?plate='+latest.id}>
                  {invitation?'Complete the pair':'Invite a friend'} <Icon glyph={ArrowRight}/>
                </Button>
                <span>{invitation?'Review your photograph before sending.':'Let someone else shoot the other half.'}</span>
              </div>
              <Plate
                capture={latest}
                imageUrl={api.captureImageUrl(latest.id)}
                priority
                deviceName={manifest?.name}
                state={formatState(manifest, latest.telemetry, 4)}
                onOpen={() => setOpenPlate(latest)}
              />
            </div>
          )}
          {ended && saved.error && !latest && (
            <p role="status">
              Saved plates could not be read. <button onClick={saved.refresh}>Retry</button>
            </p>
          )}
        </section>

        {current && ended && <Receipt lease={current} onDone={() => iris.transition('/#index', 'darkroom')} />}
        {!ended && (
          <aside onKeyDown={panelKeys} id="instrument-tools" className="cockpit__side" inert={immersive && !tools}
            role={immersive ? 'dialog' : undefined} aria-modal={immersive && tools || undefined}
            aria-label="Instrument controls">
            {immersive && <button className="tools-close" type="button" ref={closeButton} onClick={closeTools}>Close controls ×</button>}
            <nav className="cockpit__jump" aria-label="Cockpit panels">
              <a href="#lease-meter"><Icon glyph={Clock3} size={15} /> Time &amp; cost</a>
              <a href="#controls"><Icon glyph={SlidersHorizontal} size={15} /> Controls</a>
              {manifest?.capture.supported && <a href="#capture"><Icon glyph={Camera} size={15} /> Capture</a>}
            </nav>
            {current ? (
              <section id="lease-meter" className="panel panel--meter" aria-label="Lease meter">
                <Meter
                  open={clock.open}
                  remainingMs={clock.remainingMs}
                  consumedSeconds={clock.consumedSeconds}
                  purchasedSeconds={current.purchasedSeconds}
                  costShannons={clock.costShannons}
                  pricePerSecondShannons={current.pricePerSecondShannons}
                  live={controllable}
                  second={Math.floor(clock.consumedSeconds) % 60}
                  testId="countdown"
                  through={stream ? <StreamVideo stream={stream} className="meter__through" /> : null}
                >
                  <Button
                    onClick={() => void renew()}
                    disabled={!controllable || busy === 'renew'}
                    data-testid="renew"
                    size="sm"
                  >
                    <Icon glyph={Plus} /> Renew {formatDuration(lastBlock)}
                  </Button>
                  <Button
                    variant="text"
                    onClick={() => void release()}
                    disabled={!controllable || busy === 'release'}
                    data-testid="release"
                    size="sm"
                  >
                    <Icon glyph={Square} size={13} /> End session
                  </Button>
                </Meter>

                <AutoRenew
                  checked={current.autoRenew}
                  budgetShannons={current.autoRenewBudgetShannons}
                  defaultBudgetShannons={defaultBudget}
                  disabled={ended || busy === 'auto-renew'}
                  hint="Add time automatically up to your spending limit."
                  onChange={(checked, budget) => void setAutoRenew(checked, budget)}
                />
              </section>
            ) : null}

            <section id="controls" className="panel" aria-label="Controls">
              <Label as="h2">Controls</Label>
              {plannedFocus !== undefined && (
                <div className="shot-setting" data-matched={planReady || undefined}>
                  <Icon glyph={planReady ? Check : Crosshair} size={20} />
                  <div>
                    <strong>Planned focus · {plannedFocus} µm</strong>
                    <p role="status">{focusStatus}</p>
                  </div>
                  {!planReady && (
                    <Button size="sm" disabled={!controllable || connection !== 'open' || Boolean(pendingControls.focus)} onClick={() => onControl('focus', plannedFocus)}>
                      Apply focus
                    </Button>
                  )}
                </div>
              )}
              {manifest ? (
                <div className="controls-stack">
                  {!hasRing && manifest.controls.some((c) => c.id === 'focus') && (
                    <div className="primary-optics">
                      <ControlSurface
                        controls={manifest.controls.filter((c) => c.id === 'focus')}
                        values={controlValues}
                        onChange={onControl}
                        ackRtt={ackRtt}
                        pending={pendingControls}
                        flashId={flashId}
                        disabled={!controllable}
                      />
                      {starWidth && (
                        <p className="focus-reading">
                          <span>Star width (FWHM)</span>
                          <strong>{starWidth.value}</strong>
                        </p>
                      )}
                    </div>
                  )}
                  {manifest.controls.some((c) => c.id !== 'focus' && c.id !== 'capture') && (
                    <ControlSurface
                      controls={manifest.controls.filter((control) => control.id !== 'focus' && control.id !== 'capture')}
                      values={controlValues}
                      onChange={onControl}
                      ackRtt={ackRtt}
                      pending={pendingControls}
                      flashId={flashId}
                      disabled={!controllable}
                    />
                  )}
                </div>
              ) : (
                <p className="t-small">The instrument is not described yet.</p>
              )}
            </section>

            {manifest?.capture.supported && <section id="capture" className="panel" aria-label="Capture">
              <Label as="h2">Capture</Label>
              <form
                id="capture-form"
                className="capture"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!controllable || !firstFrame || busy === 'capture' || !manifest?.capture.supported) return;
                  const draft = caption;
                  void sendCapture(draft.trim()).then((saved) => {
                    if (saved) setCaption((current) => current === draft ? '' : current);
                  });
                }}
              >
                <Field label="Caption" className="capture__field">
                  <input
                    className="field__input"
                    type="text"
                    maxLength={280}
                    value={caption}
                    placeholder="Optional caption for Field notes"
                    disabled={!controllable}
                    onChange={(event) => setCaption(event.target.value)}
                  />
                </Field>
              </form>

              {captures.length > 0 && <p className="capture__saved icon-text"><Icon glyph={Check} size={14} /> {captures.length} {captures.length === 1 ? 'frame' : 'frames'} saved to Field notes</p>}
              {captures.length > 0 ? (
                <div className="strip" data-testid="capture-strip">
                  {captures.map((capture) => (
                    <Plate
                      key={capture.id}
                      capture={capture}
                      imageUrl={api.captureImageUrl(capture.id)}
                      state={formatState(manifest, capture.telemetry, 4)}
                      compact
                      onOpen={() => setOpenPlate(capture)}
                    />
                  ))}
                </div>
              ) : (
                <p className="t-small">
                  Your saved frame, caption and instrument settings appear in public Field notes.
                </p>
              )}
            </section>}

            <section className="panel" aria-label="Instrument readout">
              <Label as="h2">Instrument</Label>
              {readout.length === 0 ? (
                <p className="t-small">The machine has not reported anything yet.</p>
              ) : (
                <dl className="readout">
                  {readout.map((row) => (
                    <div className="readout__row" key={row.id}>
                      <dt>{row.label}</dt>
                      <dd className="t-mono">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
          </aside>
        )}
      </div>

      {openPlate ? (
        <PlateViewer operating={!ended}
          capture={openPlate}
          imageUrl={api.captureImageUrl(openPlate.id)}
          deviceName={manifest?.name ?? 'Instrument'}
          state={formatState(manifest, openPlate.telemetry, 10)}
          onClose={() => setOpenPlate(null)}
        />
      ) : null}
    </div>
  );
}

/** 0 → 1 while a refund is on its way back; it never reaches 1 until the nodes confirm it. */
function useReturnTravel(active: boolean, durationMs = 4200): number {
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
      setProgress(Math.min(0.94, t));
      if (t < 1) frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
  }, [active, durationMs]);
  return progress;
}

/** `unresolved` is not an outcome; the receipt must not read like one. */
function describePaymentStatus(status: string): string {
  return status === 'unresolved' ? 'awaiting confirmation' : status;
}

function sumShannons(payments: Lease['payments'], pick: (payment: Lease['payments'][number]) => boolean): bigint {
  let total = 0n;
  for (const payment of payments) {
    if (pick(payment)) total += BigInt(payment.amountShannons || '0');
  }
  return total;
}

/**
 * The handover. Every figure is read from the lease's own payments, so the
 * arithmetic can be checked against the payment hash by anyone who wants to.
 */
function Receipt({ lease, onDone }: { lease: Lease; onDone: () => void }) {
  const blocks = lease.payments.filter((payment) => payment.blockSeconds > 0);
  const refunds = lease.payments.filter((payment) => payment.blockSeconds === 0);
  const settled = BigInt(lease.settledShannons || '0');
  const returned = sumShannons(refunds, (payment) => payment.status === 'settled');
  const rental = settled - returned;
  const browserWallet = lease.wallet?.mode === 'browser';
  const renterFees = browserWallet
    ? 0n
    : blocks.reduce(
        (total, block) => (block.status === 'settled' ? total + BigInt(block.feeShannons ?? '0') : total),
        0n,
      );
  const neverCharged = sumShannons(blocks, (payment) => payment.status === 'cancelled' || payment.status === 'failed');
  // Money whose fate is not known yet. It is neither charged nor returned, and
  // the receipt says so rather than picking an answer.
  const unconfirmed = sumShannons(lease.payments, (payment) => payment.status === 'unresolved');
  const owed = BigInt(lease.owedShannons || '0');
  const paid = blocks.find((payment) => payment.status === 'settled') ?? null;
  const refundNote = refunds.find((payment) => payment.note)?.note ?? null;
  // The Fiber calls that settle and refund are in flight for a moment after
  // the lease ends; a zero would be a lie, so say what is happening instead.
  const settling = lease.moneyPending;

  // The way back, drawn only for a refund that exists: the nodes it will pass
  // are the lease's own route in reverse, and the amounts are left out because
  // a refund's per-hop amounts are not known here.
  const pendingRefund = refunds.find((payment) => payment.status === 'unresolved') ?? null;
  const settledRefund = refunds.find((payment) => payment.status === 'settled') ?? null;
  const shownRefund = pendingRefund ?? settledRefund;
  const refundHops = shownRefund ? (shownRefund.route ?? (lease.route ? [...lease.route.hops].reverse() : null)) : null;
  const refundTravel = useReturnTravel(pendingRefund !== null);

  return (
    <section className="receipt" data-testid="receipt">
      <Label as="p">Receipt</Label>
      <p className="t-h4 receipt__headline">{describeEnd(lease)}</p>

      <div className="receipt__total">
        <p>{browserWallet ? 'Rental paid' : 'Total paid including fees'}</p>
        {settling ? (
          <strong>Awaiting confirmation</strong>
        ) : (
          <span data-testid="receipt-paid">
            <Money shannons={rental + renterFees} size="lg" />
          </span>
        )}
      </div>
      <dl className="receipt__rows">
        <div className="receipt__row">
          <dt>Time used</dt>
          <dd className="t-mono">{formatDuration(lease.consumedSeconds)}</dd>
        </div>
        <div className="receipt__row">
          <dt>Rental after refunds</dt>
          <dd data-testid="receipt-settled">
            {settling ? <span className="t-mono receipt__pending">settling…</span> : <Money shannons={rental} />}
          </dd>
        </div>
        {unconfirmed > 0n ? (
          <div className="receipt__row receipt__row--pending">
            <dt>Still being confirmed</dt>
            <dd data-testid="receipt-unconfirmed">
              <Money shannons={unconfirmed} />
            </dd>
          </div>
        ) : null}
        {owed > 0n ? (
          <div className="receipt__row receipt__row--pending">
            <dt>Refund owed, not yet confirmed</dt>
            <dd data-testid="receipt-owed">
              <Money shannons={owed} />
            </dd>
          </div>
        ) : null}
        {returned > 0n ? (
          <div className="receipt__row">
            <dt>Returned for unused time</dt>
            <dd data-testid="receipt-returned">
              <Money shannons={returned} />
            </dd>
          </div>
        ) : null}
        {neverCharged > 0n ? (
          <div className="receipt__row">
            <dt>Blocks never reached, not charged</dt>
            <dd>
              <Money shannons={neverCharged} />
            </dd>
          </div>
        ) : null}
      </dl>

      {settling ? (
        <p className="receipt__note receipt__note--pending t-small" data-testid="receipt-pending-note">
          We are still waiting for the Fiber nodes to confirm this payment. Nothing above is final until they do.
        </p>
      ) : null}

      {refundNote ? <p className="receipt__note t-small">{refundNote}</p> : null}

      <details className="receipt__raw">
        <summary className="t-label">Payment details</summary>
        <dl className="receipt__rows">
          <div className="receipt__row">
            <dt>Payment</dt>
            <dd className="t-mono">{shortHash(paid?.paymentHash ?? null, 12, 8)}</dd>
          </div>
        </dl>
        {refundHops && refundHops.length > 1 ? (
          <RouteDiagram
            className="receipt__route"
            mode="refund"
            hops={refundHops}
            progress={pendingRefund ? refundTravel : 1}
            showAmounts={false}
          />
        ) : null}
        <dl className="receipt__rows">
          <div className="receipt__row">
            <dt>Renter routing fees</dt>
            <dd>{browserWallet ? 'Shown in your wallet' : <Money shannons={renterFees} />}</dd>
          </div>
          <div className="receipt__row">
            <dt>Rate</dt>
            <dd>
              <Shannons shannons={lease.pricePerSecondShannons} /> per second
            </dd>
          </div>
          {lease.payments.map((payment) => (
            <div className="receipt__row" key={payment.paymentHash}>
              <dt className="t-mono">
                {payment.blockSeconds === 0 ? 'refund' : `${payment.blockSeconds} s`} ·{' '}
                {describePaymentStatus(payment.status)}
              </dt>
              <dd>
                <Shannons shannons={payment.amountShannons} />
              </dd>
            </div>
          ))}
        </dl>
      </details>

      <div className="receipt__actions">
        <Button variant="primary" onClick={onDone} data-testid="receipt-done">
          <Icon glyph={ArrowLeft} /> Back to the index
        </Button>
        <Button to={'/devices/' + lease.deviceId}>Use this instrument again <Icon glyph={ArrowRight} /></Button>
        <Button to="/captures">Field notes</Button>
      </div>
    </section>
  );
}
