import { ArrowLeftRight, ArrowRight, Camera, Microscope, Telescope, Bot } from 'lucide-react';
import { Icon } from '../design/Icon';
import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { formatDuration, formatRelative, shortHash, type LedgerSummary, type NetworkStatus } from '@aperture/shared';
import { PageNote } from '../components/PageNote';
import { Button, Field, Label, Money, Rule, Table, type TableColumn } from '../design';
import { api } from '../lib/api';
import { setRenterToken, useRenterToken } from '../lib/auth';
import { usePoll } from '../lib/hooks';

/**
 * Frames H1 to H3 — Plug in, Set the price, The night shift. The host's side of
 * the marketplace, in the same daylight room as the index: one page that says
 * how to list a machine, and then shows exactly what the machines have earned.
 */

const STEPS = [
  {
    no: '01',
    title: 'Open the agent on the machine',
    body: 'A phone, a laptop, anything with a camera and a browser. There is no app to install and no account to make.',
  },
  {
    no: '02',
    title: 'Let the browser use the camera',
    body: 'The agent shows the picture it will stream, and only the controls the hardware really supports.',
  },
  {
    no: '03',
    title: 'Name it, place it, price it',
    body: 'A price per second, in CKB. Untick anything you would rather strangers did not touch.',
  },
  {
    no: '04',
    title: 'It is in the index',
    body: 'Within a second. Every lease is exclusive, every payment is held until the machine delivers, and you can end one at any moment.',
  },
];

const HOST_ADAPTERS = [
  { id: 'phone', label: 'Phone camera', detail: 'Camera · WebRTC', glyph: Camera },
  { id: 'telescope', label: 'Telescope', detail: 'Focus · Exposure', glyph: Telescope },
  { id: 'rover', label: 'Rover', detail: 'Drive · Gimbal', glyph: Bot },
  { id: 'microscope', label: 'Microscope', detail: 'Stage · Objectives', glyph: Microscope },
] as const;

type LedgerDevice = LedgerSummary['devices'][number];
type LedgerRecent = LedgerSummary['recent'][number];
type NetworkNode = NetworkStatus['nodes'][number];
type NetworkChannel = NetworkStatus['channels'][number];

const DEVICE_COLUMNS: TableColumn<LedgerDevice>[] = [
  { key: 'name', label: 'Instrument', width: 'minmax(0, 2fr)', render: (row) => row.name },
  { key: 'leases', label: 'Leases', width: '96px', align: 'end', mono: true, render: (row) => row.leases },
  { key: 'seconds', label: 'Time', width: '132px', align: 'end', mono: true, render: (row) => formatDuration(row.seconds) },
  {
    key: 'earned',
    label: 'Earned',
    width: '168px',
    align: 'end',
    render: (row) => <Money shannons={row.earnedShannons} />,
  },
  {
    key: 'last',
    label: 'Last lease',
    width: '132px',
    align: 'end',
    className: 'table__cell--minor',
    mono: true,
    render: (row) => (row.lastLeaseAt ? formatRelative(row.lastLeaseAt) : '—'),
  },
];

const RECENT_COLUMNS: TableColumn<LedgerRecent>[] = [
  { key: 'device', label: 'Instrument', width: 'minmax(0, 2fr)', render: (row) => row.deviceName },
  { key: 'state', label: 'Outcome', width: '132px', render: (row) => row.state },
  { key: 'seconds', label: 'Time', width: '120px', align: 'end', mono: true, render: (row) => formatDuration(row.seconds) },
  {
    key: 'amount',
    label: 'Amount',
    width: '168px',
    align: 'end',
    render: (row) => <Money shannons={row.amountShannons} />,
  },
  { key: 'when', label: 'When', width: '120px', align: 'end', mono: true, render: (row) => formatRelative(row.at) },
  {
    key: 'hash',
    label: 'Payment',
    width: '190px',
    align: 'end',
    className: 'table__cell--minor',
    mono: true,
    render: (row) => shortHash(row.paymentHash, 10, 6),
  },
];

export function Host() {
  const token = useRenterToken();
  const [access, setAccess] = useState('');
  const ledger = usePoll(() => token ? api.ledger() : Promise.resolve(null), token ? 10000 : null, token ?? '');
  const network = usePoll(() => api.network(), 15000, 'network');
  const health = usePoll(() => api.health(), 60000, 'health');

  // A phone cannot open "localhost", so the QR prefers an address the server
  // says it is reachable on, and falls back to the page's own origin.
  const agentUrl = useMemo(() => {
    const candidates = [new URL('/agent/', window.location.href).href, ...(health.data?.lanUrls ?? [])];
    return candidates.find(value => {
      const url = new URL(value);
      return url.protocol === 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    }) ?? null;
  }, [health.data]);

  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!agentUrl) { setQr(null); return; }
    void QRCode.toDataURL(agentUrl, {
      margin: 4,
      width: 200,
      color: { dark: '#0C0C0E', light: '#F3F1EC' },
    })
      .then((url) => {
        if (!cancelled) setQr(url);
      })
      .catch(() => {
        if (!cancelled) setQr(null);
      });
    return () => {
      cancelled = true;
    };
  }, [agentUrl]);

  const summary = ledger.data;
  const nodes = network.data?.nodes ?? [];
  const nodeName = (id: string) => nodes.find((node) => node.id === id)?.name ?? id;

  const NODE_COLUMNS: TableColumn<NetworkNode>[] = [
    { key: 'name', label: 'Node', width: 'minmax(0, 1.4fr)', render: (row) => row.name },
    { key: 'role', label: 'Role', width: 'minmax(0, 2.2fr)', className: 'table__cell--minor', render: (row) => row.role },
    { key: 'channels', label: 'Channels', width: '104px', align: 'end', mono: true, render: (row) => row.channels },
    { key: 'peers', label: 'Peers', width: '88px', align: 'end', mono: true, render: (row) => row.peers },
    {
      key: 'balance',
      label: 'On chain',
      width: '168px',
      align: 'end',
      render: (row) => <Money shannons={row.onChainShannons} decimals={2} />,
    },
  ];

  const CHANNEL_COLUMNS: TableColumn<NetworkChannel>[] = [
    { key: 'id', label: 'Channel', width: 'minmax(0, 1.2fr)', mono: true, render: (row) => shortHash(row.channelId, 12, 6) },
    {
      key: 'between',
      label: 'Between',
      width: 'minmax(0, 2fr)',
      render: (row) => <span className="icon-text">{nodeName(row.nodeA)} <Icon glyph={ArrowLeftRight} size={14} /> {nodeName(row.nodeB)}</span>,
    },
    { key: 'state', label: 'State', width: '150px', render: (row) => row.state },
    {
      key: 'capacity',
      label: 'Capacity',
      width: '150px',
      align: 'end',
      render: (row) => <Money shannons={row.capacityShannons} decimals={2} />,
    },
    {
      key: 'split',
      label: 'Balance each side',
      width: '250px',
      align: 'end',
      className: 'table__cell--minor',
      render: (row) => (
        <span className="t-mono">
          <Money shannons={row.aShannons} decimals={2} unit={null} /> / <Money shannons={row.bShannons} decimals={2} unit={null} />
        </span>
      ),
    },
  ];

  return (
    <div className="page host-page">
      <div className="shell">
        <header className="masthead">
          <h1 className="t-display masthead__title">Put an instrument online.</h1>
          <p className="t-lead measure">
            Connect an instrument, set its rate and choose which controls to share.
          </p>
        </header>

        <Rule weight="ink" />

        <section className="host" aria-label="Connect and list an instrument">


          <aside className="host__open">
            <h2 className="t-h4">Connect an instrument</h2>
            <a className="btn btn--primary" href="/agent/" data-testid="open-agent">
              Set up this device <Icon glyph={ArrowRight} />
            </a>
            {qr ? (
              <img className="qr" src={qr} alt={`QR code for ${agentUrl}`} width={200} height={200} />
            ) : null}
            <ul className="instrument-setup" aria-label="Set up by instrument kind">
              {HOST_ADAPTERS.map((adapter) => (
                <li key={adapter.id}>
                  <a href={'/agent/?adapter=' + adapter.id}>
                    <Icon glyph={adapter.glyph} size={22} />
                    <span><strong>{adapter.label}</strong><small>{adapter.detail}</small></span>
                    <Icon glyph={ArrowRight} size={15} />
                  </a>
                </li>
              ))}
            </ul>
            {agentUrl && (
              <p className="host__url t-mono" data-testid="agent-url">
                {agentUrl}
              </p>
            )}

            <p className="t-small">
              {agentUrl
                ? 'Scan on the machine you want to connect.'
                : 'For another device, open the workshop at an HTTPS address reachable from that device.'}
            </p>
          </aside>
          <ol className="steps">
            {STEPS.map((step) => (
              <li className="step" key={step.no}>
                <span className="step__no t-mono">{step.no}</span>
                <h2 className="t-h4 step__title">{step.title}</h2>
                <p className="t-small">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="ledger" aria-labelledby="ledger-title">
          <Rule weight="ink" />
          <header className="section-head">
            <h2 id="ledger-title" className="t-h3">
              The night shift
            </h2>
            <p className="t-small measure">
              {summary?.scope === 'renter'
                ? 'What these machines earned from your leases, settled on the Fiber Network.'
                : 'What the machines have earned, settled on the Fiber Network.'}
            </p>
          </header>

          {!token || (ledger.error && /token|unauth|forbidden/i.test(ledger.error)) ? (
            <form
              className="ledger-access"
              onSubmit={(event) => {
                event.preventDefault();
                if (access.trim()) {
                  setRenterToken(access);
                  setAccess('');
                  ledger.refresh();
                }
              }}
            >
              <Field label="Access your ledger" className="ledger-access__field">
                <input
                  className="field__input field__mono"
                  type="password"
                  autoComplete="off"
                  value={access}
                  onChange={(e) => setAccess(e.target.value)}
                  placeholder="Renter access token"
                />
              </Field>
              <Button type="submit" disabled={!access.trim()}>
                Open ledger
              </Button>
            </form>
          ) : ledger.error && !summary ? (
            <PageNote label="Ledger" action={<Button onClick={ledger.refresh}>Try again</Button>}>
              The ledger could not be read. {ledger.error}
            </PageNote>
          ) : !summary ? (
            <PageNote label="Ledger">Reading the ledger.</PageNote>
          ) : (
            <>
              <div className="ledger__figures">
                <div className="ledger__figure">
                  <Label as="p">Paid to hosts</Label>
                  <span data-testid="host-earned">
                    <Money shannons={summary.hostEarnedShannons} size="lg" />
                  </span>
                </div>
                <dl className="facts">
                  <div className="fact">
                    <dt>
                      <Label as="span">Leases</Label>
                    </dt>
                    <dd className="t-mono">{summary.leases}</dd>
                  </div>
                  <div className="fact">
                    <dt>
                      <Label as="span">Time leased</Label>
                    </dt>
                    <dd className="t-mono">{formatDuration(summary.seconds)}</dd>
                  </div>
                  <div className="fact">
                    <dt>
                      <Label as="span">Plates</Label>
                    </dt>
                    <dd className="t-mono">{summary.captures}</dd>
                  </div>
                  <div className="fact">
                    <dt>
                      <Label as="span">Relay fees</Label>
                    </dt>
                    <dd>
                      <Money shannons={summary.routingFeesShannons} size="sm" />
                    </dd>
                  </div>
                </dl>
              </div>

              <Table
                className="ledger__table"
                columns={DEVICE_COLUMNS}
                rows={summary.devices}
                rowKey={(row) => row.deviceId}
                rowHref={(row) => `/devices/${row.deviceId}`}
                rowLabel={(row) => row.name}
                caption="Earnings by instrument"
                empty="No machine has earned anything yet."
              />

              <Label as="p" className="ledger__sub">
                Recent settlements
              </Label>
              <Table
                className="ledger__table"
                columns={RECENT_COLUMNS}
                rows={summary.recent}
                rowKey={(row) => row.leaseId}
                caption="Recent lease settlements"
                empty="No lease has settled yet."
              />
            </>
          )}
        </section>

        <details className="network"><summary>Payment network diagnostics</summary>
          <Rule weight="ink" />
          <header className="section-head">
            <h2 id="network-title" className="t-h3">
              Payment network
            </h2>
            <p className="t-small measure">
              Aperture runs its own Fiber nodes and channels. A lease payment is a hold invoice on the host node: it
              settles only when the machine delivers.
            </p>
          </header>

          {!network.data ? (
            <PageNote label="Network">Reading the payment network.</PageNote>
          ) : (
            <>
              {!network.data.ready ? (
                <PageNote label="Not ready">{network.data.note}</PageNote>
              ) : (
                <p className="network__note t-small" data-testid="network-ready">
                  {network.data.profile} · {network.data.currency} · {network.data.note}
                </p>
              )}

              <Table
                className="ledger__table"
                columns={NODE_COLUMNS}
                rows={nodes}
                rowKey={(row) => row.id}
                caption="Fiber nodes"
              />
              <Table
                className="ledger__table"
                columns={CHANNEL_COLUMNS}
                rows={network.data.channels}
                rowKey={(row) => row.channelId}
                caption="Fiber channels"
                empty="No channels are open."
              />
            </>
          )}
        </details>
      </div>
    </div>
  );
}
