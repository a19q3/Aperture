import { useEffect, useRef } from 'react';
import { formatRelative, formatStamp, shortHash, type Capture } from '@aperture/shared';
import { Button, Label, type PlateStateEntry } from '../design';

export interface PlateViewerProps {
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
export function PlateViewer({ capture, imageUrl, deviceName, state, onClose }: PlateViewerProps) {
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      opener.current?.focus();
    };
  }, [onClose]);

  const caption = capture.caption.trim();

  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label={`Plate ${capture.plate}`} onClick={onClose}>
      <div className="viewer__sheet" onClick={(event) => event.stopPropagation()}>
        <div className="viewer__head">
          <Label as="span">
            Plate {String(capture.plate).padStart(2, '0')} · {deviceName}
          </Label>
          <Button variant="text" size="sm" onClick={onClose} autoFocus>
            Close
          </Button>
        </div>

        <img className="viewer__img" src={imageUrl} alt={caption ? `Plate ${capture.plate}: ${caption}` : `Plate ${capture.plate}`} />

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
        </div>
      </div>
    </div>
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
