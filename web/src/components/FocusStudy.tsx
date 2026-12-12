import { cue } from '../lib/sound';
import { plannedOptics } from '@aperture/shared';
import { ArrowDown, ArrowRight, ArrowUpRight, Aperture, Columns2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Device } from '@aperture/shared';
import { StatusDot } from '../design';
import { Icon } from '../design/Icon';
import { ImageDivider } from './ImageDivider';

const plates = [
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

export function studyFocus(device: Device | null, frame: string | null) {
  if (!device || !isStudyInstrument(device)) return plannedOptics(device,frame);
  const control = device.manifest.controls.find((item) => item.id === 'focus' && item.type === 'range' && !item.readonly);
  const focus = plates.find((plate) => plate.id === frame)?.focus;
  if (focus === undefined || !control || focus < (control.min ?? 0) || focus > (control.max ?? 100)) return undefined;
  return focus;
}

export function FrameCaption({ name, source }: { name: string; source: string }) {
  return (
    <div className="frame-caption">
      <strong>{name}</strong>
      <span>{source}</span>
    </div>
  );
}

export function StudyPlate({ division, onChange }: { division: number; onChange?: (division: number) => void }) {
  const [soft, sharp] = plates;
  return (
    <ImageDivider
      before={{ src: soft.src, alt: 'Orion Nebula at 92 micrometres focus', label: 'A · 92 µm' }}
      after={{ src: sharp.src, alt: 'Orion Nebula at 50 micrometres focus', label: 'B · 50 µm' }}
      division={division}
      onChange={onChange}
      label="Compare recorded focus frames"
    >
      <i className="star-mark" aria-hidden="true" />
    </ImageDivider>
  );
}

function storedDivision() {
  try {
    const saved = sessionStorage.getItem('aperture.focusDivision');
    if (saved !== null && Number.isFinite(Number(saved))) return Math.max(0, Math.min(100, Number(saved)));
  } catch {
    /* The study is also available with storage disabled. */
  }
  return 50;
}

export function FocusStudy({ device }: { device?: Device }) {
  const [mix, setMix] = useState(storedDivision);
  const selected = mix > 50 ? plates[0] : plates[1];
  const changeDivision = (division: number) => {
    if(Math.round(division/5)!==Math.round(mix/5)) cue('detent',division/50-1);
    setMix(division);
    try {
      sessionStorage.setItem('aperture.focusDivision', String(division));
    } catch {
      /* The comparison position still applies to the current view. */
    }
  };
  const recordedPath = device && '/devices/' + device.id + '?frame=' + selected.id + '&division=' + mix;

  return (
    <section className="observatory" id="focus-study" tabIndex={-1} data-room="darkroom" aria-labelledby="observatory-title">
      <div className="observatory__layout shell">
        <header className="observatory__intro">
          <h2 id="observatory-title">Orion<br />study<span>.</span></h2>
          <p>Compare two recorded settings from a simulated telescope on the same patch of sky.</p>
          <div className="observatory__links">
            {device && <a className="observatory__browse" href="#index">All instruments <Icon glyph={ArrowDown} /></a>}
            <a className="observatory__film" href="#iris"><Icon glyph={Aperture} /> Open the iris</a>
          </div>
        </header>
        <div className="observatory__instrument">
          <div className="observatory__label">
            <h2><span>M42</span> Orion Nebula</h2>
            <a href="/media/credits.html">Recorded focus study <Icon glyph={ArrowUpRight} size={13} /></a>
          </div>
          <div className="observatory__mount">
            <StudyPlate division={mix} onChange={changeDivision} />
          </div>
          <aside className="study-side observatory__controls" aria-label="Focus study controls">
            <div className="observatory__dial" aria-label="Recorded focus settings" role="group">
              {plates.map((plate, index) => (
                <button
                  type="button"
                  key={plate.id}
                  aria-label={'Show frame ' + plate.id + ', ' + plate.focus + ' micrometres'}
                  aria-pressed={mix === (index ? 0 : 100)}
                  onClick={() => changeDivision(index ? 0 : 100)}
                >
                  <span className="observatory__slot">{plate.id}</span>
                  <span><strong>{plate.focus} µm</strong><small>{plate.width} star width</small></span>
                </button>
              ))}
              <button className="observatory__compare" type="button" onClick={() => changeDivision(50)} aria-pressed={mix > 0 && mix < 100}>
                <Icon glyph={Columns2} /> <span>Compare</span>
              </button>
            </div>
            <div className="observatory__next">
              <p>Drag to compare. Choose a frame to carry its focus into a session.</p>
              {device && recordedPath ? (
                <Link className="ink-action" to={recordedPath} viewTransition>
                  <StatusDot status={device.status} /> Plan at {selected.focus} µm <Icon glyph={ArrowRight} />
                </Link>
              ) : (
                <a className="ink-action" href="#index">Browse instruments <Icon glyph={ArrowRight} /></a>
              )}
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}
