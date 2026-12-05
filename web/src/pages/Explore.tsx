import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatRelative, type Capture, type Device, type DeviceKind } from '@aperture/shared';
import { FrontierPlate } from '../components/FrontierPlate';
import { Horizon } from '../components/Horizon';
import { LivePreview } from '../components/LivePreview';
import { PageNote } from '../components/PageNote';
import { Aperture, Button, Label, Latency, Money, Rule, StatusDot, Table, type TableColumn } from '../design';
import { api } from '../lib/api';
import { saysSimulation } from '../lib/format';
import { usePoll, useReducedMotion } from '../lib/hooks';
import { arrive, entrance, parallax, reveals } from '../lib/motion';

/**
 * Frame 1 — The Index, rebuilt from first principles.
 *
 * The page opens in the dark on a machine: its own frame, seen through an
 * aperture that shuts over it when the subject changes. The frame is shown as
 * the machine saw it, at instrument size, in a room that stays dark whatever
 * the machine happens to be looking at. Under it, the frontiers a visitor can
 * choose between, the network as a horizon of real lights, the machines
 * themselves, and only then the complete index with what everything costs.
 *
 * Curiosity first, the price list last. Nothing on the page is invented: every
 * frame is a machine's own, every number is one the server reported, and a
 * frontier with no machines says so.
 */

interface Row {
  device: Device;
  no: number;
}

/** The headline, said the same way whether or not anything is listed. */
const HERO_TITLE = 'Reality is within reach.';
const HERO_LEDE = 'Explore distant worlds. Take control of extraordinary machines.';

const KINDS: Array<{ id: 'all' | DeviceKind; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'camera', label: 'Cameras' },
  { id: 'telescope', label: 'Telescopes' },
  { id: 'robot', label: 'Robots' },
  { id: 'microscope', label: 'Microscopes' },
];

/** What a kind of machine is for, in the words a visitor would use. */
const FRONTIERS: Array<{ kind: DeviceKind; title: string; label: string; blurb: string }> = [
  {
    kind: 'telescope',
    title: 'Beyond Earth',
    label: 'Telescopes',
    blurb: 'Instruments pointed at the sky, operated by strangers.',
  },
  {
    kind: 'camera',
    title: 'Remote places',
    label: 'Cameras',
    blurb: 'A window onto somewhere you are not.',
  },
  {
    kind: 'robot',
    title: 'Remote bodies',
    label: 'Robots',
    blurb: 'Machines that move where you cannot.',
  },
  {
    kind: 'microscope',
    title: 'Invisible worlds',
    label: 'Microscopes',
    blurb: 'What is too small to see, made large.',
  },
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
    // A floor, not just a share: below a certain width a flexible track collapses
    // to nothing and the instrument's name spills over its neighbours.
    width: 'minmax(150px, 2.4fr)',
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
          {/* On a narrow screen the place and kind columns fold into this line,
              and lower down the latency joins them. */}
          <span className="index__meta t-small">
            {place.label} · {kind}
            <span className="index__latency">
              {' · '}
              <Latency ms={row.device.stats.medianLatencyMs} />
            </span>
          </span>
        </span>
      );
    },
  },
  {
    key: 'place',
    label: 'Place',
    width: 'minmax(100px, 1.3fr)',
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
    className: 'table__cell--minor table__cell--frame',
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
function useWindow(
  subjectId: string | null,
  reduced: boolean,
  readyId: string | null,
): { shownId: string | null; covered: boolean } {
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
    // The blades open onto a picture, not onto nothing: they wait for the frame
    // of the machine that is showing, and never wait for ever — a machine that
    // has not sent a frame yet still gets its window.
    const ready = readyId !== null && readyId === shownId;
    const timer = window.setTimeout(() => setCovered(false), ready ? 60 : 1500);
    return () => window.clearTimeout(timer);
  }, [subjectId, shownId, covered, reduced, readyId]);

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

/**
 * The empty hero has no frame to swap, so its blades only have to open — once,
 * on the first paint, the way the window opens on a machine.
 */
function useOpensOnce(reduced: boolean): boolean {
  const [covered, setCovered] = useState(!reduced);
  useEffect(() => {
    if (reduced) {
      setCovered(false);
      return;
    }
    const timer = window.setTimeout(() => setCovered(false), 60);
    return () => window.clearTimeout(timer);
  }, [reduced]);
  return covered;
}

export function Explore() {
  const { data, error, loading, refresh } = usePoll(() => api.devices(), 4000, 'devices');
  const plates = usePoll(() => api.captures(), 15000, 'captures');
  const [kind, setKind] = useState<'all' | DeviceKind>('all');
  /** Which machine the window is on. Null means the first of the visible list. */
  const [subjectId, setSubjectId] = useState<string | null>(null);
  /** The machine whose frame has actually arrived, so the blades open onto it. */
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const reduced = useReducedMotion();
  const pageRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLElement>(null);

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
  const { shownId, covered } = useWindow(subject?.id ?? null, reduced, openedFor);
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

  /** Whether there is a machine to open a window on. */
  const listed = devices.length > 0;
  /** The server has answered, and its answer was that nothing is listed yet. */
  const empty = data !== null && devices.length === 0;
  /** The server has not answered yet: the hero is already there, shut, and says nothing it cannot know. */
  const waiting = data === null && !error;
  /** The choreography runs once per shape of hero, not once per answer. */
  const heroVariant = empty ? 'empty' : 'ready';
  /** The empty hero has no frame to swap: its blades only open, once. */
  const emptyCovered = useOpensOnce(reduced);

  /** How many of the four kinds have something listed, said in words. */
  const listedKinds = FRONTIERS.filter((frontier) => (counts.get(frontier.kind) ?? 0) > 0).length;
  const frontiersLede =
    listedKinds === 0
      ? 'Four kinds of machine. None of them has an instrument listed yet.'
      : listedKinds === FRONTIERS.length
        ? 'Four kinds of machine, and every one of them has instruments listed right now.'
        : 'Four kinds of machine. ' +
          (listedKinds === 1 ? 'One of them has' : listedKinds + ' of them have') +
          ' instruments listed right now; the others are waiting for somebody to plug one in.';

  // The hero assembles rather than appears, and its frame drifts a little
  // slower than the page. Both are thrown away when the page goes away.
  useEffect(() => {
    const scope = heroRef.current;
    if (!scope) return;
    const stopEntrance = entrance(scope, (timeline) => {
      timeline
        .from('.hero__eyebrow', { opacity: 0, y: 14, duration: 0.8 })
        .from('.hero__title', { opacity: 0, y: 46, duration: 1.3 }, '-=0.55')
        .from('.hero__lede', { opacity: 0, y: 26, duration: 1 }, '-=0.95')
        .from('.hero__world', { opacity: 0, y: 20, duration: 0.9 }, '-=0.85')
        .from('.hero__actions', { opacity: 0, y: 20, duration: 0.9 }, '-=0.8');
    });
    const stopParallax = parallax(scope, '.hero__frame');
    return () => {
      stopEntrance();
      stopParallax();
    };
  }, [heroVariant]);

  // The card belongs to the frame: it rises as the blades open on the machine,
  // and again when the window steps to the next one.
  useEffect(() => {
    const scope = heroRef.current;
    if (!scope || !shown) return;
    return arrive(scope, '.hero__card');
  }, [shown?.id]);

  useEffect(() => {
    const scope = pageRef.current;
    if (!scope) return;
    return reveals(scope, '.reveal');
  }, [devices.length, empty]);

  const chooseFrontier = (next: DeviceKind): void => {
    setKind(next);
    document.getElementById('index')?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <div className="page page--index" ref={pageRef}>
      {empty ? (
        /* Nothing is listed, so there is no frame to open on. The hero keeps its
           shape and says so: the aperture over the dark, and what can be listed. */
        <section
          className="hero hero--empty"
          data-room="darkroom"
          aria-label="Aperture, waiting for its first machine"
          ref={heroRef}
        >
          <div className="hero__frame">
            <div className="discovery__window hero__window" data-covered={emptyCovered ? 'true' : undefined}>
              <span className="hero__iris">
                <Aperture open={emptyCovered ? 0 : 0.42} size="110%" />
              </span>
            </div>
            <span className="hero__scrim" aria-hidden="true" />
          </div>

          <div className="shell hero__inner">
            <div className="hero__lead">
              <p className="hero__eyebrow">
                <Label as="span">Aperture · nothing listed yet</Label>
              </p>
              <h1 className="t-display hero__title">{HERO_TITLE}</h1>
              <p className="t-lead hero__lede">{HERO_LEDE}</p>
              <p className="hero__world" data-testid="world-state">
                {worldState(devices)}
              </p>
              <div className="hero__actions">
                <Button variant="primary" to="/host">
                  List the first machine
                </Button>
                <a className="btn btn--quiet btn--md" href="#frontiers">
                  See what can be listed
                </a>
              </div>
            </div>
          </div>
        </section>
      ) : waiting || (listed && shown) ? (
        <section
          className="hero"
          data-room="darkroom"
          aria-label={waiting ? 'Aperture' : 'A machine, live'}
          ref={heroRef}
        >
          <div className="hero__frame">
            <div className="discovery__window hero__window" data-covered={covered ? 'true' : undefined}>
              {/* The hero crops for composition. The card beside it names the machine, so the
                  frame's own stamp is not the only label here. */}
              {shown ? (
                <LivePreview
                  key={shown.id}
                  device={shown}
                  testId={'discovery-' + shown.id}
                  fit="cover"
                  stamp="crop"
                  onReady={() => setOpenedFor(shown.id)}
                />
              ) : null}
              <Aperture className="discovery__aperture" open={covered ? 0 : 1} size="110%" />
            </div>
            <span className="hero__scrim" aria-hidden="true" />
          </div>

          <div className="shell hero__inner">
            <div className="hero__lead">
              <p className="hero__eyebrow">
                <Label as="span">
                  {waiting ? 'Aperture' : `Aperture · ${devices.length} listed · ${online} available`}
                </Label>
              </p>
              <h1 className="t-display hero__title">{HERO_TITLE}</h1>
              <p className="t-lead hero__lede">{HERO_LEDE}</p>
              <p className="hero__world" data-testid={waiting ? undefined : 'world-state'}>
                {waiting ? 'Asking the network what is listed.' : worldState(devices)}
              </p>
              <div className="hero__actions">
                <a className="btn btn--primary btn--md" href="#frontiers">
                  Explore machines
                </a>
                <Button to="/host">Become a host</Button>
              </div>
            </div>

            {shown ? (
              <aside className="hero__card" key={shown.id}>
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
              </aside>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className="shell">
        {listed || empty ? (
          <section className="frontiers" id="frontiers" aria-labelledby="frontiers-title">
            <header className="section-head frontiers__head reveal">
              <Label as="p">Discovery</Label>
              <h2 className="t-h1 frontiers__title" id="frontiers-title">
                {empty ? 'Four frontiers, waiting for a machine.' : 'Choose your next frontier.'}
              </h2>
              <p className="t-lead measure">{frontiersLede}</p>
            </header>

            <ul className="frontiers__list">
              {FRONTIERS.map((frontier) => {
                const machines = devices.filter((device) => device.manifest.kind === frontier.kind);
                const first = machines[0];
                return (
                  <li className="frontier reveal" key={frontier.kind} data-empty={machines.length ? undefined : 'true'}>
                    <button
                      type="button"
                      className="frontier__card"
                      onClick={() => chooseFrontier(frontier.kind)}
                      disabled={machines.length === 0}
                    >
                      <span className="frontier__media">
                        {first ? (
                          <LivePreview device={first} fit="cover" intervalMs={4000} />
                        ) : (
                          <FrontierPlate kind={frontier.kind} />
                        )}
                      </span>
                      <span className="frontier__body">
                        <span className="frontier__kind t-label">{frontier.label}</span>
                        <span className="frontier__title t-h2">{frontier.title}</span>
                        <span className="frontier__blurb t-small">{frontier.blurb}</span>
                        <span className="frontier__foot">
                          <span className="frontier__count t-mono">
                            {machines.length === 0
                              ? 'Nothing listed yet'
                              : machines.length === 1
                                ? '1 machine listed'
                                : `${machines.length} machines listed`}
                          </span>
                          {/* Every panel says what it does, the way a product page does. */}
                          {machines.length ? <span className="frontier__go">Show in the index →</span> : null}
                        </span>
                      </span>
                    </button>
                    {/* A frontier with nothing in it is a dead end unless it offers the next step. */}
                    {machines.length === 0 ? (
                      <Link className="frontier__host" to="/host">
                        List a machine →
                      </Link>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : waiting ? null : (
          <>
            <header className="masthead masthead--index">
              <Label as="p">
                {data ? `Index of instruments · ${devices.length} listed · ${online} available` : 'Index of instruments'}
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
            {listed ? <Horizon devices={devices} /> : null}

            <section className="featured" aria-labelledby="featured-title">
              <header className="section-head featured__head reveal">
                <Label as="p">Featured machines</Label>
                <h2 className="t-h1" id="featured-title">
                  Look closer.
                </h2>
                <p className="t-lead measure">
                  Every machine on Aperture, with the frame it is sending right now and what it costs to take it.
                </p>
              </header>

              <ul className="featured__list">
                {devices.map((device) => (
                  <li className="machine reveal" key={device.id}>
                    <Link className="machine__card" to={'/devices/' + device.id}>
                      <span className="machine__media">
                        <LivePreview device={device} fit="cover" intervalMs={4000} />
                      </span>
                      <span className="machine__body">
                        <span className="machine__kind t-label">
                          {device.manifest.kind}
                          {device.manifest.simulation && !saysSimulation(device.manifest.name) ? ' · Simulation' : ''}
                        </span>
                        <span className="machine__name t-h2">{device.manifest.name}</span>
                        <span className="machine__place t-small">{device.manifest.place.label}</span>
                        <span className="machine__facts">
                          <Money shannons={device.pricing.pricePerSecondShannons} unit="CKB/s" size="sm" />
                          <Latency ms={device.stats.medianLatencyMs} />
                          <StatusDot status={device.status} />
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>

            <section className="catalogue" id="index" aria-labelledby="index-title">
              <header className="section-head catalogue__head reveal">
                <Label as="p">The complete index</Label>
                <h2 className="t-h1" id="index-title">
                  Every machine, with what it costs.
                </h2>
              </header>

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
                  caption="Instruments listed on Aperture"
                />
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
