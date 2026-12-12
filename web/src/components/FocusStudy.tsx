import { ArrowDown, ArrowRight, ArrowUpRight, ChevronsLeftRight, Columns2 } from 'lucide-react';
import { Icon } from '../design/Icon';
import { useEffect, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import type { Device } from '@aperture/shared';
import { StatusDot } from '../design';

export const plates = [
  { id: 'A', focus: 92, width: '8.44″', src: '/media/optics/focus-92.jpg' },
  { id: 'B', focus: 50, width: '2.27″', src: '/media/optics/focus-50.jpg' },
] as const;

export function isStudyInstrument(device: Device) {
  return (
    device.manifest.kind === 'telescope' &&
    device.manifest.simulation &&
    device.manifest.model === 'Telescope (simulation)'
  );
}

export function FrameCaption({ name, source }: { name: string; source: string }) {
  return (
    <div className="frame-caption">
      <strong>{name}</strong>
      <span>{source}</span>
    </div>
  );
}

export function StudyPlate({ division, onChange }: { division: number; onChange?: (n: number) => void }) {
  return (
    <div
      className="focus-frame"
      data-draggable={Boolean(onChange)}
      style={{ '--division': division + '%' } as CSSProperties}
    >
      <img src={plates[1].src} alt="Orion field at 50 micrometres focus" />
      <img className="focus-before" src={plates[0].src} alt="The same field at 92 micrometres focus" />
      <i className="star-mark" aria-hidden="true" />
      {onChange && (
        <>
          <span className="focus-hud focus-hud--left" aria-hidden="true">
            A · 92 µm
          </span>
          <span className="focus-hud focus-hud--right" aria-hidden="true">
            B · 50 µm
          </span>
        </>
      )}
      <i className="split-rule" aria-hidden="true" />
      {onChange && (
        <span className="split-handle" aria-hidden="true">
          <Icon glyph={ChevronsLeftRight} size={18} />
        </span>
      )}
      {onChange && (
        <input
          className="focus-swipe"
          type="range"
          min="0"
          max="100"
          value={division}
          aria-label="Compare recorded focus frames"
          aria-valuetext={division + ' percent frame A'}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      )}
    </div>
  );
}

export function FocusStudy({ device }: { device?: Device }) {
  const [mix, setMix] = useState(() => {
    try {
      const value = window.sessionStorage.getItem('aperture.focusDivision');
      if (value !== null && Number.isFinite(Number(value))) return Math.max(0, Math.min(100, Number(value)));
    } catch {
      /* The study also works without browser storage. */
    }
    return 50;
  });
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        window.sessionStorage.setItem('aperture.focusDivision', String(mix));
      } catch {
        /* The slider also works without browser storage. */
      }
    }, 160);
    return () => window.clearTimeout(timer);
  }, [mix]);
  const sample = mix > 50 ? 0 : 1;
  return (
    <section className="focus-study shell" id="focus-study" tabIndex={-1} aria-labelledby="study-name">
      <header className="observing-title">
        <p className="optical-label">
          Recorded focus study <span>/</span> M42
        </p>
        <h2 id="study-name">Orion Nebula</h2>
      </header>
      <div className="observation-layout">
        <div>
          <StudyPlate division={mix} onChange={setMix} />
          <FrameCaption
            name={device?.manifest.name ?? 'Orion telescope simulator'}
            source="Recorded simulation · 15 s · Visual filter"
          />
          <a className="study-source" href="/media/optics/vista-orion.webp" target="_blank" rel="noreferrer">
            Open the VISTA source photograph <Icon glyph={ArrowUpRight} size={14} />
          </a>
        </div>
        <aside className="study-side">
          <h3>Bring Orion into focus.</h3>
          <p>Drag the divider over the marked star to see what changes as the lens comes into focus.</p>
          <div className="focus-options">
            {plates.map((f, i) => (
              <button
                key={f.id}
                type="button"
                aria-label={'Show frame ' + f.id + ', ' + f.focus + ' micrometres'}
                aria-pressed={mix === (i ? 0 : 100)}
                onClick={() => setMix(i ? 0 : 100)}
              >
                <span className="star-detail">
                  <img src={f.src} alt="" />
                </span>
                <span className="optical-label">
                  {f.id} · {f.focus} µm
                </span>
                <strong>{f.width}</strong>
              </button>
            ))}
          </div>
          <div className="study-measure-row">
            <button type="button" className="study-compare icon-text" onClick={() => setMix(50)} aria-pressed={mix > 0 && mix < 100}>
              <Icon glyph={Columns2} /> Compare
            </button>
            <span className="study-delta t-mono">Star width 8.44″ to 2.27″</span>
          </div>
          {device ? (
            <div className="study-cta">
              <Link
                className="ink-action"
                to={'/devices/' + device.id + '?frame=' + plates[sample].id + '&division=' + mix}
              >
                View this telescope <Icon glyph={ArrowRight} />
              </Link>
              <div className="study-status">
                <StatusDot status={device.status} />
                <span>Simulation</span>
              </div>
            </div>
          ) : (
            <a className="ink-action" href="#index">
              Browse instruments <Icon glyph={ArrowDown} />
            </a>
          )}
        </aside>
      </div>
    </section>
  );
}
