import { Link } from 'react-router-dom';
import type { Device } from '@aperture/shared';
import { Label, Latency } from '../design';

/** The limb's radius, as a fraction of the width, and where its top sits. */
const RADIUS = 90;
const TOP = 56;
/** How far round the limb the lights spread, in degrees. */
const SPREAD = 26;

/**
 * The network, as a horizon.
 *
 * Every light on the limb is a machine that is listed right now, with the
 * place and the latency the server reported. The curve is not geography and
 * nothing on it is invented: it is a horizon, and the lights are the index.
 */
export function Horizon({ devices }: { devices: Device[] }) {
  const count = devices.length;
  const awake = devices.filter((device) => device.status === 'available').length;
  const inUse = devices.filter((device) => device.status === 'leased').length;
  return (
    <section className="horizon" aria-labelledby="horizon-title">
      <div className="shell horizon__head">
        <Label as="p">The network, live</Label>
        <h2 className="t-h1 horizon__title" id="horizon-title">
          Every light is a machine you can take.
        </h2>
        <p className="t-lead measure">
          {count === 1 ? 'One machine is' : `${count} machines are`} listed right now. The limb is not a map: it is a
          horizon, and the lights on it are the index, with the place and the latency each one reports.
        </p>
        {/* What the server counted, in the typeface of an instrument. */}
        <dl className="horizon__readout t-mono">
          <div>
            <dt>Listed</dt>
            <dd>{count}</dd>
          </div>
          <div>
            <dt>Awake</dt>
            <dd>{awake}</dd>
          </div>
          <div>
            <dt>In use</dt>
            <dd>{inUse}</dd>
          </div>
        </dl>
      </div>

      <div className="horizon__field">
        <span className="horizon__limb" aria-hidden="true" />
        <ul className="horizon__nodes">
          {devices.map((device, index) => {
            const t = count === 1 ? 0 : index / (count - 1) - 0.5;
            const angle = (t * 2 * SPREAD * Math.PI) / 180;
            const left = 50 + RADIUS * Math.sin(angle);
            const drop = RADIUS * (1 - Math.cos(angle));
            return (
              <li
                className="horizon__node"
                key={device.id}
                data-status={device.status}
                data-side={index % 2 === 0 ? 'above' : 'below'}
                data-edge={t < 0 ? 'start' : 'end'}
                style={{ left: `${left}%`, top: `calc(${TOP}% + ${drop}vw)` }}
              >
                <Link className="horizon__link" to={`/devices/${device.id}`}>
                  <span className="horizon__light" aria-hidden="true" />
                  <span className="horizon__label">
                    <span className="horizon__name">{device.manifest.name}</span>
                    <span className="horizon__meta t-mono">
                      {device.manifest.place.label} · <Latency ms={device.stats.medianLatencyMs} />
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
