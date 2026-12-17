import { cue } from '../lib/sound';
import { OtherHalf } from '../components/OtherHalf';
import { Aperture, LayoutGrid, List, ArrowDown, ArrowRight, ArrowUpRight, Camera, Clock3, Play, Telescope } from 'lucide-react';
import { Icon } from '../design/Icon';
import { AnimatePresence, motion } from 'motion/react';
import { SelectionIndicator } from '../lib/interaction';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { formatRelative, type Device, type DeviceKind } from '@aperture/shared';
import { OpticalEntrance } from '../components/OpticalEntrance';
import { FocusStudy, isStudyInstrument } from '../components/FocusStudy';
import { FilmViewer, type Film } from '../components/FilmViewer';
import { LivePreview } from '../components/LivePreview';
import { PageNote } from '../components/PageNote';
import { Button, Latency, Money, StatusDot, Table, type TableColumn } from '../design';
import { api } from '../lib/api';
import { saysSimulation } from '../lib/format';
import { usePoll, useReducedMotion } from '../lib/hooks';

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
          {line && <span className="index__model t-small">{line}</span>}
          {/* On a narrow screen the place and kind columns fold into this line,
              and lower down the latency joins them. */}
          <span className="index__meta t-small">
            {place.label}{name.toLowerCase().includes(kind) ? '' : ' · ' + kind}
            {simulation && !saysSimulation(name) && <span className="index__simulation"> · Simulation</span>}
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
    render: (row) => (
      <>
        <span className="index__frame-label">Last frame </span>
        {row.device.previewUpdatedAt ? formatRelative(row.device.previewUpdatedAt) : '—'}
      </>
    ),
  },
  {
    key: 'status',
    label: 'Status',
    width: '128px',
    className: 'table__cell--status',
    render: (row) => <><StatusDot status={row.device.status} testId={`status-${row.device.id}`} /> <Icon glyph={ArrowRight} className="index__row-arrow" /></>,
  },
];

const subjects = [
  {
    kind: 'telescope',
    image: 'paranal',
    width: 3000,
    thumb: 'sky',
    name: 'Night sky',
    title: 'Beyond Earth.',
    description: 'Point a remote telescope. Adjust its optics and capture your own patch of sky.',
    scene: 'Paranal Observatory, Chile',
    credit: 'ESO/Y. Beletsky',
    alt: 'A laser from Paranal Observatory reaches into the Milky Way.',
  },
  {
    kind: 'camera',
    image: 'field-1',
    width: 1920,
    thumb: 'ocean',
    name: 'Deep ocean',
    title: 'Below the surface.',
    description: 'Look through a remote camera. See which cameras are available and what their hosts let you control.',
    scene: 'Windows to the Deep, Atlantic',
    credit: 'NOAA Ocean Exploration',
    alt: 'A warty octopus extends its arms across the seafloor during a NOAA dive.',
  },
  {
    kind: 'microscope',
    image: 'field-2',
    width: 3000,
    thumb: 'micro',
    name: 'Microscopy',
    title: 'Invisible worlds.',
    description: 'Explore at the scale of a single organism. Find microscopes and inspect their imaging capabilities.',
    scene: 'Micrasterias rotata, light microscopy',
    credit: 'Anatoly Mikhaltsov',
    alt: 'A green Micrasterias cell under a light microscope, with finely branching lobes.',
  },
  {
    kind: 'robot',
    image: 'field-3',
    width: 3000,
    thumb: 'robot',
    name: 'Robotics',
    title: 'Remote bodies.',
    description: 'Discover machines that move. Inspect their controls before you take the operator’s seat.',
    scene: 'Deep Discoverer, 2026 ROV Shakedown',
    credit: 'NOAA Ocean Exploration',
    alt: 'The Deep Discoverer vehicle on the Okeanos Explorer deck, with its cameras, lights and cabling visible.',
  },
] as const;

export function Explore() {
  const reduced = useReducedMotion();
  const { data, error, refresh } = usePoll(() => api.devices(), 4000, 'devices');
  const location = useLocation();
  const navigate = useNavigate();
  // Keep the long, reversible Orion sequence available on demand. Once
  // opened, leave it mounted so navigating within the index cannot jump.
  const studyAnchor = location.hash === '#iris' || location.hash === '#focus-study';
  const [studyOpened, openStudy] = useState(studyAnchor);
  useEffect(() => { if (studyAnchor) openStudy(true); }, [studyAnchor]);
  const params = new URLSearchParams(location.search);
  const kind = KINDS.find((entry) => entry.id === params.get('kind'))?.id ?? 'all';
  const availableOnly = params.get('available') === '1';
  const updateFilter = (nextKind: typeof kind, onlyAvailable = availableOnly) => {
    if (kind!==nextKind || onlyAvailable!==availableOnly) cue('select');
    const next = new URLSearchParams(location.search);
    if (nextKind === 'all') next.delete('kind');
    else next.set('kind', nextKind);
    if (onlyAvailable) next.set('available', '1');
    else next.delete('available');
    navigate({ search: next.toString(), hash: location.hash }, { replace: true, preventScrollReset: true });
  };
  const field = Math.max(
    0,
    subjects.findIndex((entry) => entry.kind === kind),
  );
  const subject = subjects[field]!;
  const [gallery, setGallery] = useState(() => {
    try {
      const saved = localStorage.getItem('aperture.directory');
      if (saved) return saved === 'gallery';
    } catch { /* session only */ }
    return matchMedia('(min-width: 880px)').matches;
  });
  function switchLayout(next: boolean) {
    if (gallery === next) return;
    cue('select');
    setGallery(next);
    try { localStorage.setItem('aperture.directory', next ? 'gallery' : 'list'); } catch { /* session only */ }
  }
  const [film, setFilm] = useState<Film | null>(null);
  const devices = useMemo(
    () =>
      [...(data ?? [])].sort(
        (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.manifest.name.localeCompare(b.manifest.name),
      ),
    [data],
  );
  const matching = devices.filter((d) => kind === 'all' || d.manifest.kind === kind);
  const available = matching.filter((device) => device.status === 'available').length;
  const rows = matching
    .filter((device) => !availableOnly || device.status === 'available')
    .map((device, i) => ({ device, no: i + 1 }));

  const fieldDevices = devices.filter((device) => device.manifest.kind === subject.kind);
  const featured = fieldDevices[0];
  const directoryLink =
    kind === 'all' ? 'Browse instruments' : 'Browse ' + KINDS.find((entry) => entry.id === kind)!.label.toLowerCase();
  const selectField = (index: number) => updateFilter(subjects[index]!.kind);

  return (
    <div className="page page--index">
      <OtherHalf devices={devices} />

      <section id="fields" className="edition" data-room="darkroom" aria-labelledby="edition-title">
        <div className="edition__rail">
          <div className="field-selector" role="tablist" aria-label="Choose a field of exploration">
            {subjects.map((entry, index) => (
              <button
                key={entry.kind}
                id={'tab-' + entry.kind}
                type="button"
                role="tab"
                aria-selected={index === field}
                aria-controls="edition-panel"
                tabIndex={index === field ? 0 : -1}
                onClick={() => selectField(index)}
                onKeyDown={(event) => {
                  const next =
                    event.key === 'ArrowRight'
                      ? (index + 1) % subjects.length
                      : event.key === 'ArrowLeft'
                        ? (index + subjects.length - 1) % subjects.length
                        : event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? subjects.length - 1
                            : null;
                  if (next === null) return;
                  event.preventDefault();
                  selectField(next);
                  document.getElementById('tab-' + subjects[next]!.kind)?.focus({ preventScroll: true });
                }}
              >
                <img src={'/media/' + entry.thumb + '.webp'} width="88" height="52" alt="" />
                <span>{entry.name}</span>
                {index === field && <SelectionIndicator group="fields" />}
              </button>
            ))}
          </div>
          <a className="edition__browse" href="#index">
            {directoryLink}
            <Icon glyph={ArrowDown} />
          </a>
        </div>
        <div
          className="edition__frame"
          id="edition-panel"
          role="tabpanel"
          aria-labelledby={'tab-' + subject.kind}
          data-field={subject.kind}
        >
          <EditorialPhoto subject={subject} />
          <div className="edition__matte" aria-hidden="true" />
          <div className="edition__top">
            <a className="edition__credit" href="/media/credits.html">
              Editorial · {subject.scene}
              <span>{subject.credit} <Icon glyph={ArrowUpRight} size={13} /></span>
            </a>
            <button className="edition__play" onClick={() => setFilm('editorial')}>
              <Icon glyph={Play} /> Play field film <small>0:20</small>
            </button>
          </div>
          <AnimatePresence initial={false} mode="wait">
            <motion.div
              className="edition__body"
              key={subject.kind}
              initial={reduced ? false : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.1 } }}
              transition={{ duration: reduced ? 0 : 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="edition__copy">
                <h2 id="edition-title">{subject.title}</h2>
                <p>{subject.description}</p>
              </div>
              <aside className="field-instrument" aria-label="Instruments in this field">
                <span className="sr-only" role="status">
                  {subject.name}.{' '}
                  {featured
                    ? featured.manifest.name + ', ' + featured.status
                    : data
                      ? 'No instruments listed'
                      : 'Checking availability'}
                </span>
                {featured ? (
                  <>
                    <div className="field-instrument__status">
                      <StatusDot status={featured.status} />
                      <span>
                        {featured.manifest.model === 'Recorded demo camera'
                          ? 'Recorded demo'
                          : featured.manifest.simulation
                            ? 'Simulation'
                            : featured.manifest.kind}
                      </span>
                    </div>
                      <Link className="field-instrument__link" to={'/devices/' + featured.id} viewTransition>
                      <LivePreview device={featured} intervalMs={6000} />
                      <span>
                        <strong>{featured.manifest.name}</strong>
                        <Money shannons={featured.pricing.pricePerSecondShannons} unit="CKB/s" />
                      </span>
                      <Icon glyph={ArrowRight} className="field-instrument__arrow" />
                    </Link>
                  </>
                ) : (
                  <>
                    <p className="field-instrument__empty">
                      {data ? 'No instruments listed' : error ? 'Directory unavailable' : 'Checking availability'}
                    </p>
                    <button className="field-instrument__demo" type="button" onClick={() => setFilm('demo')}>
                      Watch telescope demo <Icon glyph={Play} />
                    </button>
                  </>
                )}
              </aside>
            </motion.div>
          </AnimatePresence>
        </div>
      </section>

      <div className="shell">
        <section id="index" className="directory" aria-labelledby="directory-title">
          <header className="directory__head">
            <h2 id="directory-title">Instrument <em>directory</em></h2>
            {data && (
              <p className="directory__status" data-testid="world-state">
                {available} available · {matching.length} listed
              </p>
            )}
          </header>
          {data ? (
            <>
              <div className="directory__filters">
              <nav className="filter" aria-label="Filter by kind">
                {KINDS.map((entry) => {
                  const count =
                    entry.id === 'all'
                      ? devices.length
                      : devices.filter((d) => d.manifest.kind === entry.id).length;
                  if (entry.id !== 'all' && entry.id !== kind && !count) return null;
                  return (
                    <button
                      key={entry.id}
                      className="filter__item"
                      type="button"
                      aria-pressed={kind === entry.id}
                      onClick={() => updateFilter(entry.id)}
                    >
                      <span>{entry.label}</span>
                      {count > 0 && <span className="filter__count t-mono">{count}</span>}
                      {kind === entry.id && <SelectionIndicator group="directory" />}
                    </button>
                  );
                })}
              </nav>
              <div className="directory__options">
              <label className="directory__available">
                <input type="checkbox" checked={availableOnly} onChange={(event) => updateFilter(kind, event.target.checked)} />
                Available now
              </label>
              <div className="view-choice" role="group" aria-label="Directory layout">
                <button type="button" aria-label="Gallery view" title="Gallery view" aria-pressed={gallery} onClick={() => switchLayout(true)}><Icon glyph={LayoutGrid} /></button>
                <button type="button" aria-label="List view" title="List view" aria-pressed={!gallery} onClick={() => switchLayout(false)}><Icon glyph={List} /></button>
              </div>
              </div>
              </div>
              {error && <p role="status">Showing the last directory update. Reconnecting…</p>}
              {rows.length ? (
                <Table
                  linkColumn="name"
                  className={gallery ? 'index index--gallery' : 'index'}
                  columns={COLUMNS}
                  rows={rows}
                  rowKey={(row) => row.device.id}
                  rowHref={(row) => '/devices/' + row.device.id}
                  rowLabel={(row) => row.device.manifest.name + ', ' + row.device.manifest.place.label}
                  rowTestId={(row) => 'row-' + row.device.id}
                  caption="Instruments listed on Aperture"
                />
              ) : (
                <PageNote
                  label="No listings"
                  action={
                    availableOnly || kind !== 'all' ? (
                      <Button onClick={() => updateFilter('all', false)}>Show all instruments</Button>
                    ) : (
                      <Button to="/host">List an instrument</Button>
                    )
                  }
                >
                  {availableOnly
                    ? 'No matching instruments are available right now.'
                    : kind === 'all'
                    ? 'There are no instruments in the directory yet.'
                    : 'No instruments of this kind are listed.'}
                </PageNote>
              )}
              {rows.length > 0 && !available && (
                <p className="directory__recovery">
                  These instruments are currently unavailable.{' '}
                  <button onClick={() => setFilm('demo')}>Watch a recorded session <Icon glyph={Play} size={14} /></button>
                </p>
              )}
            </>
          ) : (
            <PageNote label="Directory" action={error && <Button onClick={refresh}>Try again</Button>}>
              {error ? 'The directory could not be reached.' : 'Checking instrument availability…'}
            </PageNote>
          )}
        </section>
        <section className="guide" aria-labelledby="guide-title">
          <header className="directory__head">
            <h2 id="guide-title">How renting <em>works</em></h2>
            <button className="guide__demo" type="button" onClick={() => setFilm('demo')}>
              Recorded demo <Icon glyph={Play} />
            </button>
          </header>
          <ol>
            <li>
              <Icon glyph={Telescope} size={22} />
              <h3>Choose an instrument</h3>
              <p>Check its availability, capabilities and rate. Simulated instruments are labelled.</p>
            </li>
            <li>
              <Icon glyph={Clock3} size={22} />
              <h3>Reserve your time</h3>
              <p>Select a duration and review the cost. Hold to confirm an exclusive lease.</p>
            </li>
            <li>
              <Icon glyph={Camera} size={22} />
              <h3>Control and capture</h3>
              <p>
                Save a frame to Field notes, then end your session. <Link to="/pairs/new" className="pair-link">Invite a friend</Link> to complete the other half.
              </p>
            </li>
          </ol>
        </section>
      </div>
      {studyOpened || studyAnchor ? (
        <>
          <OpticalEntrance />
          <FocusStudy device={devices.find(isStudyInstrument)} />
        </>
      ) : (
        <section className="shell study-invite" aria-labelledby="study-heading">
          <div>
            <h2 id="study-heading">Orion <em>study</em></h2>
            <p>Compare two recorded focus settings on the Orion Nebula.</p>
          </div>
          <Link className="type-link" to="#iris">
            <Icon glyph={Aperture} /> Open the iris <Icon glyph={ArrowRight} />
          </Link>
        </section>
      )}
      {film && <FilmViewer film={film} onClose={() => setFilm(null)} />}
    </div>
  );
}

/** Keep the previous exposure painted until its replacement has decoded. */
function EditorialPhoto({ subject }: { subject: (typeof subjects)[number] }) {
  const [exposure, setExposure] = useState(subject);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (exposure.image === subject.image) return;
    let current = true;
    const image = new Image();
    image.sizes = '100vw';
    image.srcset = `/media/${subject.image}-small.webp 960w, /media/${subject.image}.webp ${subject.width}w`;
    image.src = `/media/${subject.image}.webp`;
    void image
      .decode()
      .then(() => {
        if (current) setExposure(subject);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [subject, exposure.image]);
  return (
    <div className="edition__visual" role="img" aria-label={exposure.alt}>
      <AnimatePresence initial={false}>
        <motion.img
          key={exposure.image}
          className="edition__photo"
          alt=""
          decoding="async"
          src={`/media/${exposure.image}.webp`}
          srcSet={`/media/${exposure.image}-small.webp 960w, /media/${exposure.image}.webp ${exposure.width}w`}
          sizes="100vw"
          style={{ objectPosition: exposure.kind === 'telescope' ? 'center 86%' : '50% 56%' }}
          initial={{ opacity: reduced ? 1 : 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 1 }}
          transition={{ duration: reduced ? 0 : 0.26, ease: [0.22, 1, 0.36, 1] }}
        />
      </AnimatePresence>
    </div>
  );
}
