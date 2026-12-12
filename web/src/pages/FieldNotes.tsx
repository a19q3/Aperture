import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowRight, Columns2, ScanLine } from 'lucide-react';
import { Icon } from '../design/Icon';
import { shortHash, type Capture, type DeviceKind } from '@aperture/shared';
import { PageNote } from '../components/PageNote';
import { ObservationCompare } from '../components/ObservationCompare';
import { PlateViewer } from '../components/PlateViewer';
import { Button, Plate, Rule } from '../design';
import { api } from '../lib/api';
import { formatState } from '../lib/format';
import { usePoll } from '../lib/hooks';
import { SelectionIndicator } from '../lib/interaction';

const KINDS: Array<{ id: 'all' | DeviceKind; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'telescope', label: 'Telescopes' },
  { id: 'camera', label: 'Cameras' },
  { id: 'robot', label: 'Robots' },
  { id: 'microscope', label: 'Microscopes' },
];

/**
 * Frame 6, from the outside — The Record. Every plate any operator has taken
 * with any machine on Aperture, in the order it was taken. A plate is the frame
 * exactly as the machine produced it, the caption the operator wrote, and the
 * instrument state at that instant.
 */
export function FieldNotes() {
  const captures = usePoll(() => api.captures(), 10000, 'captures');
  const devices = usePoll(() => api.devices(), 30000, 'devices');
  const [openPlate, setOpenPlate] = useState<Capture | null>(null);
  const [kind, setKind] = useState<'all' | DeviceKind>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [params, setParams] = useSearchParams();

  const byId = useMemo(() => new Map((devices.data ?? []).map((device) => [device.id, device])), [devices.data]);
  const allPlates = useMemo(
    () => [...(captures.data ?? [])].sort((a, b) => b.capturedAt - a.capturedAt),
    [captures.data],
  );
  const plates = useMemo(
    () =>
      kind === 'all'
        ? allPlates
        : allPlates.filter((capture) => byId.get(capture.deviceId)?.manifest.kind === kind),
    [allPlates, byId, kind],
  );

  const opened = openPlate ? (byId.get(openPlate.deviceId) ?? null) : null;
  const openPosition = openPlate ? plates.findIndex((plate) => plate.id === openPlate.id) : -1;
  const selectedPlates = allPlates.filter((plate) => selected.includes(plate.id));
  const comparisonLink = params.get('compare');
  const comparisonIds = comparisonLink?.split(',');
  const first = comparisonIds?.length === 2 ? allPlates.find((plate) => plate.id === comparisonIds[0]) : undefined;
  const second = comparisonIds?.length === 2 ? allPlates.find((plate) => plate.id === comparisonIds[1] && plate.id !== first?.id) : undefined;
  const setComparison = (pair?: readonly [Capture, Capture]) => {
    const next = new URLSearchParams(params);
    if (pair) next.set('compare', pair.map((plate) => plate.id).join(','));
    else next.delete('compare');
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const selectPlate = (id: string) => setSelected((previous) =>
    previous.includes(id) ? previous.filter((entry) => entry !== id) : [...previous.slice(-1), id],
  );

  return (
    <div className="page archive-page">
      <div className="shell">
        <header className="observing-title">
          <h1 className="t-display masthead__title">Field notes</h1>
          <p className="t-lead measure">
            {captures.data ? allPlates.length + (allPlates.length === 1 ? ' observation' : ' observations') + ' · ' : ''}
            Frames saved by operators, with the instrument settings at the moment of capture.
          </p>
        </header>

        <Rule weight="ink" />

        {comparisonLink !== null && captures.data && !(first && second) && (
          <PageNote label="Comparison unavailable" action={<Button size="sm" onClick={() => setComparison()}>Clear comparison</Button>}>
            One of the linked observations could not be found. Choose two available frames below.
          </PageNote>
        )}

        {allPlates.length > 0 && (
          <div className="archive-tools">
            <nav className="filter archive-filter" aria-label="Filter observations by instrument kind">
              {KINDS.map((entry) => {
                const count =
                  entry.id === 'all'
                    ? allPlates.length
                    : allPlates.filter((capture) => byId.get(capture.deviceId)?.manifest.kind === entry.id).length;
                if (entry.id !== 'all' && count === 0) return null;
                return (
                  <button
                    key={entry.id}
                    className="filter__item"
                    type="button"
                    aria-pressed={kind === entry.id}
                    onClick={() => setKind(entry.id)}
                  >
                    <span>{entry.label}</span>
                    <span className="filter__count t-mono">{count}</span>
                    {kind === entry.id && <SelectionIndicator group="archive" />}
                  </button>
                );
              })}
            </nav>
            {allPlates.length > 1 && (
              <div className="archive-tools__compare">
                <span role="status">{selectedPlates.length} of 2 frames selected</span>
                <Button size="sm" disabled={selectedPlates.length !== 2}
                  onClick={() => setComparison([selectedPlates[1]!, selectedPlates[0]!])}>
                  <Icon glyph={Columns2} /> Compare frames
                </Button>
              </div>
            )}
          </div>
        )}

        {captures.error && !captures.data ? (
          <PageNote label="Field notes" action={<Button onClick={captures.refresh}>Try again</Button>}>
            The server did not answer, so the log could not be read.
          </PageNote>
        ) : captures.loading && !captures.data ? (
          <PageNote label="Field notes">Reading the log.</PageNote>
        ) : allPlates.length === 0 ? (
          <section className="archive-intro" aria-labelledby="archive-intro-title">
            <figure>
              <img src="/media/optics/focus-50.jpg" alt="A recorded focus study of the Orion Nebula" width="960" height="540" />
              <figcaption className="t-label">Recorded focus study · Orion Nebula</figcaption>
            </figure>
            <div className="archive-intro__copy">
              <h2 id="archive-intro-title">Keep what you see.</h2>
              <p>Save a frame during a session and its instrument settings will appear here with it.</p>
              <div className="archive-intro__actions">
                <Button variant="primary" to="/#index">Find an instrument <Icon glyph={ArrowRight} /></Button>
                <Button variant="text" to="/#focus-study"><Icon glyph={ScanLine} /> Try the focus study</Button>
              </div>
            </div>
          </section>
        ) : plates.length === 0 ? (
          <PageNote
            label="Field notes"
            action={
              kind !== 'all' ? (
                <Button onClick={() => setKind('all')}>Show all observations</Button>
              ) : (
                <Button variant="primary" to="/">
                  Find a machine
                </Button>
              )
            }
          >
            {kind !== 'all'
              ? 'No observations from this kind of instrument yet.'
              : 'No plates have been taken yet. Take control of a machine and the first one is yours.'}
          </PageNote>
        ) : (
          <div className="plates">
            {plates.map((capture, index) => {
              const device = byId.get(capture.deviceId);
              return (
                <Plate
                  key={capture.id}
                  capture={capture}
                  imageUrl={api.captureImageUrl(capture.id)}
                  state={formatState(device?.manifest, capture.telemetry, 6)}
                  deviceName={device?.manifest.name ?? shortHash(capture.deviceId, 10, 4)}
                  priority={index === 0}
                  compare={allPlates.length > 1 ? { selected: selected.includes(capture.id), toggle: () => selectPlate(capture.id) } : undefined}
                  onOpen={() => setOpenPlate(capture)}
                />
              );
            })}
          </div>
        )}
      </div>

      {first && second && <ObservationCompare pair={[first, second]} devices={byId} onClose={() => setComparison()} />}
      {openPlate ? (
        <PlateViewer
          capture={openPlate}
          imageUrl={api.captureImageUrl(openPlate.id)}
          deviceName={opened?.manifest.name ?? shortHash(openPlate.deviceId, 10, 4)}
          state={formatState(opened?.manifest, openPlate.telemetry, 10)}
          navigation={openPosition >= 0 && plates.length > 1 ? {
            index: openPosition,
            total: plates.length,
            go: (index) => { if (plates[index]) setOpenPlate(plates[index]); },
          } : undefined}
          onClose={() => setOpenPlate(null)}
        />
      ) : null}
    </div>
  );
}
