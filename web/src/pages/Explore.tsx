import { useMemo, useState } from 'react';
import type { Device, DeviceKind } from '@aperture/shared';
import { LivePreview } from '../components/LivePreview';
import { PageNote } from '../components/PageNote';
import { Button, Label, Latency, Money, Rule, StatusDot, Table, type TableColumn } from '../design';
import { api } from '../lib/api';
import { saysSimulation } from '../lib/format';
import { usePoll } from '../lib/hooks';

/**
 * Frame 1 — The Index. Not a store and not a dashboard: the contents page of a
 * journal. One row per instrument, with the machine's own latest frame as the
 * only picture on the page.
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
    key: 'status',
    label: 'Status',
    width: '128px',
    className: 'table__cell--status',
    render: (row) => <StatusDot status={row.device.status} testId={`status-${row.device.id}`} />,
  },
];

export function Explore() {
  const { data, error, loading, refresh } = usePoll(() => api.devices(), 4000, 'devices');
  const [kind, setKind] = useState<'all' | DeviceKind>('all');
  /** Which machine the discovery stage is showing; the index below never moves. */
  const [shown, setShown] = useState(0);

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

  const online = devices.filter((device) => device.status === 'available').length;
  const featured = devices.length > 0 ? devices[Math.min(shown, devices.length - 1)] : null;

  return (
    <div className="page">
      <div className="shell">
        <header className="masthead">
          <Label as="p">
            Index of instruments · {devices.length} listed · {online} available
          </Label>
          <h1 className="t-display masthead__title">The world is closer than you think.</h1>
          <p className="t-lead measure">
            Rent time on a real machine, by the second. Your payment is held until the machine answers.
          </p>
        </header>

        <Rule weight="ink" />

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
            {featured ? (
              <section className="discovery" aria-label="A machine, live" data-testid="discovery">
                <div className="discovery__stage">
                  <LivePreview device={featured} testId={`discovery-${featured.id}`} />
                </div>

                <div className="discovery__meta">
                  <Label as="p">
                    Now showing · {String(Math.min(shown, devices.length - 1) + 1).padStart(2, '0')} of{' '}
                    {String(devices.length).padStart(2, '0')}
                  </Label>
                  <h2 className="t-h2 discovery__title">{featured.manifest.name}</h2>
                  <p className="t-small discovery__line">
                    {featured.manifest.place.label} · {featured.manifest.kind}
                    {featured.manifest.simulation && !saysSimulation(featured.manifest.name) ? ' · Simulation' : ''}
                  </p>

                  <dl className="facts">
                    <div className="fact">
                      <dt>
                        <Label as="span">Price</Label>
                      </dt>
                      <dd>
                        <Money shannons={featured.pricing.pricePerSecondShannons} unit="CKB/s" size="sm" />
                      </dd>
                    </div>
                    <div className="fact">
                      <dt>
                        <Label as="span">Latency</Label>
                      </dt>
                      <dd>
                        <Latency ms={featured.stats.medianLatencyMs} />
                      </dd>
                    </div>
                    <div className="fact">
                      <dt>
                        <Label as="span">Status</Label>
                      </dt>
                      <dd>
                        <StatusDot status={featured.status} />
                      </dd>
                    </div>
                  </dl>

                  <div className="discovery__actions">
                    <Button variant="primary" to={`/devices/${featured.id}`} data-testid="discovery-open">
                      Look at this machine
                    </Button>
                    <Button
                      onClick={() => setShown((current) => (current - 1 + devices.length) % devices.length)}
                      disabled={devices.length < 2}
                      data-testid="discovery-prev"
                    >
                      Previous
                    </Button>
                    <Button
                      onClick={() => setShown((current) => (current + 1) % devices.length)}
                      disabled={devices.length < 2}
                      data-testid="discovery-next"
                    >
                      Next
                    </Button>
                  </div>
                </div>
              </section>
            ) : null}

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
                rowHref={(row) => `/devices/${row.device.id}`}
                rowLabel={(row) => `${row.device.manifest.name}, ${row.device.manifest.place.label}`}
                rowTestId={(row) => `row-${row.device.id}`}
                caption="Instruments listed on Aperture"
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
