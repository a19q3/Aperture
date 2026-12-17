import { ArrowRight, ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import { Loupe } from './Loupe';
import { Icon } from '../design/Icon';
import { useDialogMotion } from '../lib/interaction';
import { useRef } from 'react';
import { formatRelative, formatStamp, shortHash, type Capture } from '@aperture/shared';
import { Button, Label, type PlateStateEntry } from '../design';

export interface PlateViewerProps {
  operating?: boolean;
  navigation?: { index: number; total: number; go: (index: number) => void };
  capture: Capture;
  imageUrl: string;
  deviceName: string;
  state: PlateStateEntry[];
  onClose: () => void;
}

/**
 * A plate at full size with everything the server recorded about it. The image
 * is uncropped and the frame is the only chrome.
 */
export function PlateViewer({ capture, imageUrl, deviceName, state, navigation, operating, onClose }: PlateViewerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useDialogMotion(dialog, onClose);

  const caption = capture.caption.trim();
  const move = (offset: number) => {
    if (!navigation) return;
    const next = navigation.index + offset;
    if (next < 0 || next >= navigation.total) return;
    navigation.go(next);
    dialog.current?.scrollTo({ top: 0, behavior: 'instant' });
  };

  return (
    <dialog ref={dialog} className="viewer" onCancel={event => { event.preventDefault(); close(); }} aria-label={`Plate ${capture.plate}`} onClick={close}
      onKeyDown={(event) => {
        if (!navigation || event.altKey || event.metaKey || event.ctrlKey) return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          move(event.key === 'ArrowRight' ? 1 : -1);
        }
      }}>
      <div className="viewer__sheet" onClick={(event) => event.stopPropagation()}>
        <div className="viewer__head">
          <Label as="span">
            Plate {String(capture.plate).padStart(2, '0')} · {deviceName}
          </Label>
          <Button variant="text" size="sm" onClick={close}>
            Close <Icon glyph={X} />
          </Button>
        </div>

        {navigation && (
          <nav className="viewer__navigation" aria-label="Browse observations">
            <Button variant="text" onClick={() => move(-1)} disabled={navigation.index === 0} aria-label="Previous observation"><Icon glyph={ChevronLeft} /></Button>
            <span className="t-mono" role="status">{navigation.index + 1} / {navigation.total}</span>
            <Button variant="text" onClick={() => move(1)} disabled={navigation.index + 1 === navigation.total} aria-label="Next observation"><Icon glyph={ChevronRight} /></Button>
          </nav>
        )}

        <div className="viewer__print" key={capture.id}>
          <img className="viewer__img" src={imageUrl} draggable={false}
            alt={caption ? `Plate ${capture.plate}: ${caption}` : `Plate ${capture.plate}`} />
          <Loupe />
        </div>

        <div className="viewer__meta">
          <p className="viewer__caption t-serif">{caption || 'Untitled.'}</p>

          <dl className="viewer__rows">
            <Row label="Captured" value={`${formatStamp(capture.capturedAt)} · ${formatRelative(capture.capturedAt)}`} />
            <Row label="Operator" value={capture.author} />
            <Row label="Instrument" value={deviceName} />
            <Row label="Frame" value={`${capture.width} × ${capture.height} · ${(capture.bytes / 1024).toFixed(0)} kB`} />
            <Row label="Lease" value={capture.leaseId} />
            <Row label="Payment" value={shortHash(capture.paymentHash, 12, 8)} />
          </dl>

          {state.length > 0 ? (
            <>
              <Label as="p" className="viewer__state-label">
                Instrument state
              </Label>
              <dl className="viewer__rows">
                {state.map((entry) => (
                  <Row key={entry.label} label={entry.label} value={entry.value} />
                ))}
              </dl>
            </>
          ) : null}
          <div className="viewer__actions">
            {!operating && <>
            <Button to={"/pairs/new?plate="+capture.id}>Invite a friend</Button>
            <Button to={'/devices/' + capture.deviceId}>Use this instrument again <Icon glyph={ArrowRight} /></Button>
            </>}
            <a className="btn btn--text" href={imageUrl} download={`aperture-${capture.id}.jpg`}><Icon glyph={Download} /> Download frame</a>
          </div>
        </div>
      </div>
    </dialog>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="viewer__row">
      <dt>{label}</dt>
      <dd className="t-mono">{value}</dd>
    </div>
  );
}
