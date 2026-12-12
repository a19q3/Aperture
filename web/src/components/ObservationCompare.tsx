import { Columns2, Link2, ScanLine, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { formatStamp, type Capture, type Device } from '@aperture/shared';
import { Icon } from '../design/Icon';
import { api } from '../lib/api';
import { formatState } from '../lib/format';
import { useDialogMotion } from '../lib/interaction';
import { ImageDivider } from './ImageDivider';

export function ObservationCompare({
  pair,
  devices,
  onClose,
}: {
  pair: readonly [Capture, Capture];
  devices: Map<string, Device>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useDialogMotion(dialog, onClose);
  const [layout, setLayout] = useState(pair[0].deviceId === pair[1].deviceId ? 'split' : 'pair');
  const [mix, setMix] = useState(50);
  const [copyState, setCopyState] = useState('');
  const images = pair.map((capture, index) => ({
    src: api.captureImageUrl(capture.id),
    alt: capture.caption || 'Observation ' + capture.plate,
    label: (index ? 'B' : 'A') + ' · Plate ' + capture.plate,
  }));
  const states = pair.map((capture) => formatState(devices.get(capture.deviceId)?.manifest, capture.telemetry, 30));
  const labels = [...new Set(states.flatMap((state) => state.map(({ label }) => label)))];

  return (
    <dialog ref={dialog} className="comparison" data-room="darkroom" aria-labelledby="comparison-title"
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <header className="comparison__head">
        <h2 id="comparison-title">Compare observations</h2>
        <button className="comparison__close" type="button" onClick={close} aria-label="Close comparison"><Icon glyph={X} size={22} /></button>
      </header>
      <div className="comparison__modes" aria-label="Comparison layout" role="group">
        <button type="button" aria-pressed={layout === 'split'} onClick={() => setLayout('split')}><Icon glyph={ScanLine} /> Split image</button>
        <button type="button" aria-pressed={layout === 'pair'} onClick={() => setLayout('pair')}><Icon glyph={Columns2} /> Side by side</button>
        <button type="button" className="comparison__share" onClick={async () => {
          try {
            const url = new URL('/captures', window.location.origin);
            url.searchParams.set('compare', pair.map((capture) => capture.id).join(','));
            await navigator.clipboard.writeText(url.href);
            setCopyState('Link copied');
          } catch {
            setCopyState('Copy the address from the browser');
          }
        }}><Icon glyph={Link2} /> Share comparison</button>
      </div>
      {copyState && <p className="comparison__copied" role="status">{copyState}</p>}
      {layout === 'split' ? (
        <ImageDivider before={images[0]!} after={images[1]!} division={mix} onChange={setMix} label="Compare saved frames" />
      ) : (
        <div className="comparison__pair">
          {images.map((item) => <img key={item.src} src={item.src} alt={item.label + ': ' + item.alt} />)}
        </div>
      )}
      <table className="comparison__readings">
        <thead>
          <tr>
            <th scope="col">Instrument settings</th>
            {pair.map((capture, index) => (
              <th scope="col" key={capture.id}>
                <span>{images[index]?.label}</span>
                <small>{devices.get(capture.deviceId)?.manifest.name ?? 'Unlisted instrument'} · {formatStamp(capture.capturedAt)}</small>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {labels.map((label) => {
            const values = states.map((state) => state.find((row) => row.label === label)?.value);
            return (
              <tr key={label} data-changed={values.every(Boolean) && values[0] !== values[1] || undefined}>
                <th scope="row">{label}</th>
                <td>{values[0] ?? '—'}</td>
                <td>{values[1] ?? '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </dialog>
  );
}
