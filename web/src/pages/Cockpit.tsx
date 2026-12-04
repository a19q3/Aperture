import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { formatDuration, formatLatency, shortHash, type Capture, type ControlValue, type Lease } from '@aperture/shared';
import { AutoRenew } from '../components/AutoRenew';
import { ControlSurface } from '../components/ControlSurface';
import { useIris } from '../components/Iris';
import { PlateViewer } from '../components/PlateViewer';
import { StreamVideo } from '../components/StreamVideo';
import { Aperture, Button, Field, Label, Latency, Meter, Money, Plate, Shannons } from '../design';
import { api } from '../lib/api';
import { describeEnd, isControllable, isEnded } from '../lib/copy';
import { formatState, initialControlValue, realPlace, saysSimulation, telemetryRows } from '../lib/format';
import { useQueryFlag } from '../lib/hooks';
import { useLease } from '../lib/useLease';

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
  const { leaseId = '' } = useParams();
  const loopback = useQueryFlag('loopback');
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
  const [ackRtt, setAckRtt] = useState<Record<string, number>>({});
  const [flashId, setFlashId] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [openPlate, setOpenPlate] = useState<Capture | null>(null);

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
      if (spec.id in telemetry) merged[spec.id] = telemetry[spec.id] ?? null;
    }
    return merged;
  }, [values, telemetry, device]);

  const onControl = useCallback(
    (controlId: string, value: ControlValue) => {
      setValues((previous) => ({ ...previous, [controlId]: value }));
      sendControl(controlId, value);
    },
    [sendControl],
  );

  useEffect(() => {
    if (!lastAck?.controlId) return;
    const controlId = lastAck.controlId;
    setAckRtt((previous) => ({ ...previous, [controlId]: lastAck.rttMs }));
    setFlashId(controlId);
    const timer = window.setTimeout(() => setFlashId(null), 700);
    return () => window.clearTimeout(timer);
  }, [lastAck]);

  /* ── Words ─────────────────────────────────────────────────────────────── */

  const controllable = isControllable(current);
  const ended = isEnded(current);

  const stateLine = !current
    ? 'Reading the lease'
    : ended
      ? 'Lease ended'
      : current.state === 'active'
        ? video === 'connected'
          ? 'Live'
          : 'Granting the machine'
        : current.state === 'escrowed'
          ? 'Funds locked · granting'
          : 'Awaiting payment';

  const manifest = device?.manifest ?? null;
  const place = realPlace(manifest?.place.label);
  const kindWord = manifest ? (manifest.simulation ? `simulated ${manifest.kind}` : manifest.kind) : 'machine';
  const where = place ? ` in ${place}` : '';
  const firstLight = `You are operating a ${kindWord}${where}. ${formatLatency(controlRtt.median ?? linkRtt)}.`;
  const simulationTag = manifest?.simulation && !saysSimulation(manifest.name) ? ' · Simulation' : '';

  const lastBlock = [...(current?.payments ?? [])].reverse().find((payment) => payment.blockSeconds > 0)?.blockSeconds ?? 60;
  const defaultBudget = current
    ? (BigInt(current.pricePerSecondShannons || '0') * BigInt(lastBlock) * 10n).toString()
    : '0';
  const readout = telemetryRows(manifest, telemetry);

  return (
    <div className="cockpit">
      <header className="cockpit__bar">
        <span className="cockpit__brand">
          <Aperture open={0} size={18} />
          Aperture
        </span>
        <span className="cockpit__device t-label">
          {manifest ? `${manifest.name}${place ? ` · ${place}` : ''}${simulationTag}` : '—'}
        </span>
        <span className="cockpit__state t-label" data-testid="lease-state">
          {stateLine}
          {LINK[connection] && connection !== 'open' ? ` · ${LINK[connection]}` : ''}
        </span>
        <span className="cockpit__latency">
          <Latency label="Control" ms={controlRtt.latest} testId="control-rtt" />
          <Latency label="Link" ms={linkRtt} />
        </span>
      </header>

      <div className="cockpit__body">
        <section className="cockpit__stage" aria-label="Live image">
          <div className="stage" data-video={video} data-ended={ended ? 'true' : undefined}>
            {ended ? (
              // The image is gone because the machine is. A closed aperture says
              // that better than a black rectangle holding the last frame.
              <div className="stage__parked" data-testid="parked">
                <Aperture open={0} size={72} tone="ink" />
                <p className="t-label">The machine is parked</p>
              </div>
            ) : (
              <>
                <StreamVideo stream={stream} className="stage__video" testId="live-video" label="Live image from the machine" />
                {!stream ? (
                  <p className="stage__wait t-label">
                    {current?.state === 'active' ? 'Waiting for the image' : current ? 'The machine is not granted yet' : 'Connecting'}
                  </p>
                ) : null}
              </>
            )}
          </div>

          {video === 'connected' && controllable ? (
            <p className="firstlight t-mono" data-testid="first-light">
              {firstLight}
            </p>
          ) : null}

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
              <Button variant="primary" onClick={() => void pay()} disabled={busy !== null}>
                Pay now
              </Button>
            </div>
          ) : null}

          {current && ended ? <Receipt lease={current} onDone={() => iris.transition('/', 'paper')} /> : null}
        </section>

        <aside className="cockpit__side">
          {current ? (
            <section className="panel panel--meter" aria-label="Lease meter">
              <Meter
                open={clock.open}
                remainingMs={clock.remainingMs}
                consumedSeconds={clock.consumedSeconds}
                purchasedSeconds={current.purchasedSeconds}
                costShannons={clock.costShannons}
                pricePerSecondShannons={current.pricePerSecondShannons}
                live={controllable}
                testId="countdown"
                through={stream ? <StreamVideo stream={stream} className="meter__through" /> : null}
              >
                <Button
                  onClick={() => void renew()}
                  disabled={!controllable || busy === 'renew'}
                  data-testid="renew"
                  size="sm"
                >
                  Renew {formatDuration(lastBlock)}
                </Button>
                <Button
                  variant="text"
                  onClick={() => void release()}
                  disabled={!controllable || busy === 'release'}
                  data-testid="release"
                  size="sm"
                >
                  Let go
                </Button>
              </Meter>

              <AutoRenew
                checked={current.autoRenew}
                budgetShannons={current.autoRenewBudgetShannons}
                defaultBudgetShannons={defaultBudget}
                disabled={ended || busy === 'auto-renew'}
                hint="Buys the next block by itself when the time runs low, up to a cap you set."
                onChange={(checked, budget) => void setAutoRenew(checked, budget)}
              />
            </section>
          ) : null}

          <section className="panel" aria-label="Controls">
            <Label as="h2">Controls</Label>
            {manifest ? (
              <ControlSurface
                controls={manifest.controls}
                values={controlValues}
                onChange={onControl}
                ackRtt={ackRtt}
                flashId={flashId}
                disabled={!controllable}
              />
            ) : (
              <p className="t-small">The instrument is not described yet.</p>
            )}
          </section>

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

          <section className="panel" aria-label="Capture">
            <Label as="h2">Capture</Label>
            <form
              className="capture"
              onSubmit={(event) => {
                event.preventDefault();
                const text = caption.trim();
                setCaption('');
                void sendCapture(text);
              }}
            >
              <Field label="Caption" className="capture__field">
                <input
                  className="field__input"
                  type="text"
                  maxLength={280}
                  value={caption}
                  placeholder="first light, zoomed."
                  disabled={!controllable}
                  onChange={(event) => setCaption(event.target.value)}
                />
              </Field>
              <Button type="submit" disabled={!controllable || busy === 'capture'} data-testid="capture" size="sm">
                {busy === 'capture' ? 'Capturing' : 'Capture'}
              </Button>
            </form>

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
              <p className="t-small">A plate keeps the frame, the caption and the instrument state at that instant.</p>
            )}
          </section>
        </aside>
      </div>

      {openPlate ? (
        <PlateViewer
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

  return (
    <section className="receipt" data-testid="receipt">
      <Label as="p">Receipt</Label>
      <p className="t-h4 receipt__headline">{describeEnd(lease)}</p>

      <dl className="receipt__rows">
        <div className="receipt__row">
          <dt>Time used</dt>
          <dd className="t-mono">{formatDuration(lease.consumedSeconds)}</dd>
        </div>
        <div className="receipt__row">
          <dt>Settled to the host</dt>
          <dd data-testid="receipt-settled">
            {settling ? <span className="t-mono">settling…</span> : <Money shannons={settled} />}
          </dd>
        </div>
        {unconfirmed > 0n ? (
          <div className="receipt__row">
            <dt>Still being confirmed</dt>
            <dd data-testid="receipt-unconfirmed">
              <Money shannons={unconfirmed} />
            </dd>
          </div>
        ) : null}
        {owed > 0n ? (
          <div className="receipt__row">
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
        <div className="receipt__row">
          <dt>Payment</dt>
          <dd className="t-mono">{shortHash(paid?.paymentHash ?? null, 12, 8)}</dd>
        </div>
      </dl>

      {settling ? (
        <p className="receipt__note t-small" data-testid="receipt-pending-note">
          We are still waiting for the Fiber nodes to confirm this payment. Nothing above is final until they do.
        </p>
      ) : null}

      {refundNote ? <p className="receipt__note t-small">{refundNote}</p> : null}

      <details className="receipt__raw">
        <summary className="t-label">Check the arithmetic</summary>
        <dl className="receipt__rows">
          <div className="receipt__row">
            <dt>Rate</dt>
            <dd>
              <Shannons shannons={lease.pricePerSecondShannons} /> per second
            </dd>
          </div>
          {lease.payments.map((payment) => (
            <div className="receipt__row" key={payment.paymentHash}>
              <dt className="t-mono">
                {payment.blockSeconds === 0 ? 'refund' : `${payment.blockSeconds} s`} · {describePaymentStatus(payment.status)}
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
          Back to the index
        </Button>
        <Button to="/captures">Field notes</Button>
      </div>
    </section>
  );
}
