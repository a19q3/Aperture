import { useEffect, useMemo, useRef, useState } from 'react';
import { formatRelative, type Capture, type Device, type DeviceKind } from '@aperture/shared';
import { LivePreview } from '../components/LivePreview';
import { PageNote } from '../components/PageNote';
import { Aperture, Button, Dial, Label, Latency, Money, Rule, StatusDot, Table, type TableColumn } from '../design';
import { api } from '../lib/api';
import { saysSimulation } from '../lib/format';
import { useInterval, usePoll, useReducedMotion } from '../lib/hooks';

/**
 * Frame 1 — The Index, and the window above it.
 *
 * The page opens in the dark. One machine is live inside an aperture large
 * enough to fill the first screen, ringed by sixty marks and a hand that walks
 * them: time on a machine is sold by the second, so the ring is the price list.
 * Stepping to the next machine closes the blades over the frame that is
 * showing and opens them on the next one, and a line of serif type says what
 * the world is doing right now.
 *
 * Below, on paper, the table is the contents page of a journal. Moving through
 * the index moves the window; nothing else on the page moves, and nothing
 * moves for its own sake.
 */

interface Row {
  device: Device;
  no: number;
}

const KINDS: Array<{ id: 'all' | DeviceKind; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'camera', label: 'Cameras' },
  { id: 'telescope', label: 'Telescopes' },
  { id: 'robot', label: 'Robots' },
  { id: 'microscope', label: 'Microscopes' },
];

/** Machines that can be leased first; the index does not reshuffle otherwise. */
const STATUS_RANK: Record<Device['status'], number> = { available: 0, leased: 1, starting: 2, offline: 3 };

const COLUMNS: TableColumn<Row>[] = [
  {
    key: 'no',
    width: '48px',
    mono: true,
    className: 'table__cell--no',
    render: (row) => String(row.no).padStart(2, '0'),
  },
  {
    key: 'preview',
    width: '120px',
    className: 'table__cell--minor table__cell--preview',
    render: (row) => <LivePreview device={row.device} testId={`preview-${row.device.id}`} />,
  },
  {
    key: 'name',
    label: 'Instrument',
    width: 'minmax(0, 2.4fr)',
    className: 'table__cell--name',
    render: (row) => {
      const { name, model, simulation, place, kind } = row.device.manifest;
      // The second line exists to say what the machine is when the name does
      // not. A host who named the machine after its model gets one line, not two.
      const line =
        model !== name
          ? `${model}${simulation && !saysSimulation(name, model) ? ' · Simulation' : ''}`
          : simulation && !saysSimulation(name)
            ? 'Simulation'
            : '';
      return (
        <span className="index__name">
          <span className="index__title">{name}</span>
          {line ? <span className="index__model t-small">{line}</span> : null}
          {/* On a phone the place and kind columns fold into this line. */}
          <span className="index__meta t-small">
            {place.label} · {kind}
          </span>
        </span>
      );
    },
  },
  {
    key: 'place',
    label: 'Place',
    width: 'minmax(0, 1.3fr)',
    className: 'table__cell--place',
    render: (row) => row.device.manifest.place.label,
  },
  {
    key: 'kind',
    label: 'Kind',
    width: '112px',
    className: 'table__cell--minor table__cell--kind',
    render: (row) => row.device.manifest.kind,
  },
  {
    key: 'price',
    label: 'Price',
    width: '148px',
    align: 'end',
    className: 'table__cell--price',
    render: (row) => <Money shannons={row.device.pricing.pricePerSecondShannons} unit="CKB/s" />,
  },
  {
    key: 'latency',
    label: 'Latency',
    width: '96px',
    align: 'end',
    className: 'table__cell--minor table__cell--latency',
    render: (row) => <Latency ms={row.device.stats.medianLatencyMs} />,
  },
  {
    key: 'frame',
    label: 'Frame',
    width: '112px',
    align: 'end',
    mono: true,
    className: 'table__cell--minor',
    render: (row) => (row.device.previewUpdatedAt ? formatRelative(row.device.previewUpdatedAt) : '—'),
  },
  {
    key: 'status',
    label: 'Status',
    width: '128px',
    className: 'table__cell--status',
    render: (row) => <StatusDot status={row.device.status} testId={`status-${row.device.id}`} />,
  },
];

/** The state of the world, in sentences rather than counters. */
function worldState(devices: Device[]): string {
  if (devices.length === 0) return 'No machines are listed yet.';
  const awake = devices.filter((device) => device.status !== 'offline').length;
  const inUse = devices.filter((device) => device.status === 'leased').length;
  const frames = devices
    .map((device) => device.previewUpdatedAt)
    .filter((ts): ts is number => typeof ts === 'number');

  const parts = [
    awake === 0 ? 'No machine is awake.' : awake === 1 ? 'One machine is awake.' : `${awake} machines are awake.`,
    inUse === 1 ? 'One is in use right now.' : inUse > 1 ? `${inUse} are in use right now.` : '',
    frames.length > 0 ? `The freshest frame arrived ${formatRelative(Math.max(...frames))}.` : '',
  ];
  return parts.filter(Boolean).join(' ');
}

/** The blades' own 420 ms, plus a frame, so the swap happens behind a shut iris. */
const SWAP_MS = 440;

/**
 * The window's subject, with the aperture as the transition: the blades close
 * over the frame that is showing, the subject changes underneath, and they open
 * on the next one. A subject that changes while the blades are closing is
 * simply the one the window opens on. Under reduced motion the window cuts.
 *
 * The window starts shut, so the first thing a visitor sees is the aperture
 * opening onto a machine rather than a picture that was already there.
 */
function useWindow(subjectId: string | null, reduced: boolean): { shownId: string | null; covered: boolean } {
  const [shownId, setShownId] = useState<string | null>(subjectId);
  const [covered, setCovered] = useState(!reduced);
  const target = useRef(subjectId);
  target.current = subjectId;

  // The blades open on whatever is showing — first paint, and after a swap.
  // While a swap is in flight they stay shut: the frame changes underneath.
  useEffect(() => {
    if (!covered) return;
    if (reduced) {
      setCovered(false);
      return;
    }
    if (!shownId || subjectId !== shownId) return;
    const timer = window.setTimeout(() => setCovered(false), 60);
    return () => window.clearTimeout(timer);
  }, [subjectId, shownId, covered, reduced]);

  // A new subject: close over the frame that is showing, change it underneath,
  // and let the effect above open on the new one.
  useEffect(() => {
    if (subjectId === shownId) return;
    // Nothing is showing yet, or the visitor asked for less motion: cut.
    if (reduced || shownId === null) {
      setShownId(subjectId);
      return;
    }
    setCovered(true);
    const timer = window.setTimeout(() => setShownId(target.current), SWAP_MS);
    return () => window.clearTimeout(timer);
  }, [subjectId, shownId, reduced]);

  return { shownId, covered };
}

export function Explore() {
  const { data, error, loading, refresh } = usePoll(() => api.devices(), 4000, 'devices');
  const plates = usePoll(() => api.captures(), 15000, 'captures');
  const [kind, setKind] = useState<'all' | DeviceKind>('all');
  /** Which machine the window is on. Null means the first of the visible list. */
  const [subjectId, setSubjectId] = useState<string | null>(null);
  const reduced = useReducedMotion();

  /** The hand on the window's ring. The price is a rate per second, so the ring tells seconds. */
  const [second, setSecond] = useState(() => new Date().getSeconds());
  useInterval(() => setSecond(new Date().getSeconds()), 1000);

  const devices = useMemo(() => {
    const list = [...(data ?? [])];
    list.sort((a, b) => {
      const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status];
      if (rank !== 0) return rank;
      return a.manifest.name.localeCompare(b.manifest.name);
    });
    return list;
  }, [data]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const device of devices) map.set(device.manifest.kind, (map.get(device.manifest.kind) ?? 0) + 1);
    return map;
  }, [devices]);

  const rows = useMemo<Row[]>(() => {
    const filtered = kind === 'all' ? devices : devices.filter((device) => device.manifest.kind === kind);
    return filtered.map((device, index) => ({ device, no: index + 1 }));
  }, [devices, kind]);

  const visible = useMemo(() => rows.map((row) => row.device), [rows]);
  const subject = visible.find((device) => device.id === subjectId) ?? visible[0] ?? null;
  const { shownId, covered } = useWindow(subject?.id ?? null, reduced);
  const shown = visible.find((device) => device.id === shownId) ?? subject;
  const position = shown ? Math.max(0, visible.findIndex((device) => device.id === shown.id)) : 0;

  /** The newest plate each machine has taken: the last thing somebody saw. */
  const latestPlate = useMemo(() => {
    const map = new Map<string, Capture>();
    for (const capture of plates.data ?? []) {
      const known = map.get(capture.deviceId);
      if (!known || capture.capturedAt > known.capturedAt) map.set(capture.deviceId, capture);
    }
    return map;
  }, [plates.data]);

  const online = devices.filter((device) => device.status === 'available').length;

  const step = (delta: number): void => {
    if (visible.length === 0) return;
    const at = Math.max(0, visible.findIndex((device) => device.id === subject?.id));
    const next = visible[(at + delta + visible.length) % visible.length];
    if (next) setSubjectId(next.id);
  };

  const plate = shown ? latestPlate.get(shown.id) ?? null : null;

  /** With nothing listed there is no window to open, so the page falls back to paper. */
  const listed = devices.length > 0;

  return (
    <div className="page page--index">
      {listed ? (
        <section className="opening" data-room="darkroom" aria-label="A machine, live">
          <div className="shell opening__inner">
            <div className="opening__lead">
              <Label as="p">
                Index of instruments · {devices.length} listed · {online} available
              </Label>
              <h1 className="t-h2 opening__title">The world is closer than you think.</h1>
              <p className="t-body opening__lede">
                Rent time on a real machine, by the second. Your payment is held until the machine answers.
              </p>
              <p className="opening__world" data-testid="world-state">
                {worldState(devices)}
              </p>
            </div>

            <div className="opening__stage">
              {shown ? (
                <div className="discovery__window" data-covered={covered ? 'true' : undefined}>
                  <LivePreview key={shown.id} device={shown} testId={'discovery-' + shown.id} spill />
                  <Aperture className="discovery__aperture" open={covered ? 0 : 1} size="100%" />
                  <Dial className="discovery__dial" ticks={60} second={second} />
                </div>
              ) : null}
            </div>

            {shown ? (
              <div className="opening__side" key={shown.id}>
                <Label as="p">
                  Now showing · {String(position + 1).padStart(2, '0')} of {String(visible.length).padStart(2, '0')}
                </Label>
                <h2 className="t-h2 discovery__title">{shown.manifest.name}</h2>
                <p className="t-small discovery__line">
                  {shown.manifest.place.label} · {shown.manifest.kind}
                  {shown.manifest.simulation && !saysSimulation(shown.manifest.name) ? ' · Simulation' : ''}
                </p>
                {plate ? (
                  <figure className="discovery__plate">
                    <blockquote className="discovery__quote">
                      “{plate.caption.trim() || 'Plate ' + plate.plate}”
                    </blockquote>
                    <figcaption className="t-label">Last plate · {formatRelative(plate.capturedAt)}</figcaption>
                  </figure>
                ) : null}

                <dl className="facts facts--list">
                  <div className="fact">
                    <dt>
                      <Label as="span">Price</Label>
                    </dt>
                    <dd>
                      <Money shannons={shown.pricing.pricePerSecondShannons} unit="CKB/s" size="sm" />
                    </dd>
                  </div>
                  <div className="fact">
                    <dt>
                      <Label as="span">Latency</Label>
                    </dt>
                    <dd>
                      <Latency ms={shown.stats.medianLatencyMs} />
                    </dd>
                  </div>
                  <div className="fact">
                    <dt>
                      <Label as="span">Frame</Label>
                    </dt>
                    <dd className="t-mono">{shown.previewUpdatedAt ? formatRelative(shown.previewUpdatedAt) : '—'}</dd>
                  </div>
                  <div className="fact">
                    <dt>
                      <Label as="span">Last seen</Label>
                    </dt>
                    <dd className="t-mono">{shown.lastSeenAt ? formatRelative(shown.lastSeenAt) : '—'}</dd>
                  </div>
                  <div className="fact">
                    <dt>
                      <Label as="span">Status</Label>
                    </dt>
                    <dd>
                      <StatusDot status={shown.status} />
                    </dd>
                  </div>
                </dl>

                <div className="discovery__actions">
                  <Button variant="primary" to={'/devices/' + shown.id} data-testid="discovery-open">
                    Look at this machine
                  </Button>
                  <Button onClick={() => step(-1)} disabled={visible.length < 2} data-testid="discovery-prev">
                    Previous
                  </Button>
                  <Button onClick={() => step(1)} disabled={visible.length < 2} data-testid="discovery-next">
                    Next
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className="shell">
        {listed ? (
          <header className="section-head catalogue__head">
            <Label as="p">Instruments</Label>
            <p className="t-lead measure">
              Every machine listed on Aperture, with what it costs and how far away it is. Take a row, or step the
              window above.
            </p>
          </header>
        ) : (
          <>
            <header className="masthead masthead--index">
              <Label as="p">
                Index of instruments · {devices.length} listed · {online} available
              </Label>
              <h1 className="t-display masthead__title">The world is closer than you think.</h1>
              <p className="t-lead measure">
                Rent time on a real machine, by the second. Your payment is held until the machine answers.
              </p>
            </header>

            <Rule weight="ink" />
          </>
        )}

        {error && !data ? (
          <PageNote label="Index" action={<Button onClick={refresh}>Try again</Button>}>
            The server did not answer, so the index is empty. Nothing is wrong with the machines themselves.
          </PageNote>
        ) : loading && !data ? (
          <PageNote label="Index">Reading the index.</PageNote>
        ) : devices.length === 0 ? (
          <PageNote
            label="Index"
            action={
              <Button variant="primary" to="/host">
                List a machine
              </Button>
            }
          >
            No machines are listed yet. Open the agent on a device you own and it appears here within a second.
          </PageNote>
        ) : (
          <>
            <nav className="filter" aria-label="Filter by kind">
              {KINDS.filter((entry) => entry.id === 'all' || (counts.get(entry.id) ?? 0) > 0).map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="filter__item"
                  aria-pressed={kind === entry.id}
                  onClick={() => setKind(entry.id)}
                >
                  {entry.label}
                  <span className="filter__count t-mono">
                    {entry.id === 'all' ? devices.length : (counts.get(entry.id) ?? 0)}
                  </span>
                </button>
              ))}
            </nav>

            {rows.length === 0 ? (
              <PageNote label="Index">Nothing of that kind is listed.</PageNote>
            ) : (
              <Table
                className="index"
                columns={COLUMNS}
                rows={rows}
                rowKey={(row) => row.device.id}
                rowHref={(row) => '/devices/' + row.device.id}
                rowLabel={(row) => `${row.device.manifest.name}, ${row.device.manifest.place.label}`}
                rowTestId={(row) => `row-${row.device.id}`}
                onRowEnter={(row) => setSubjectId(row.device.id)}
                caption="Instruments listed on Aperture"
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
