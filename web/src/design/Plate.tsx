import { ArrowUpRight, Check, Plus } from 'lucide-react';
import { Icon } from './Icon';
import { Link } from 'react-router-dom';
import { formatStamp } from '@aperture/shared';
import type { Capture } from '@aperture/shared';

export interface PlateStateEntry {
  label: string;
  value: string;
}

export interface PlateProps {
  capture: Capture;
  imageUrl: string;
  /** Instrument state at the moment of capture, already formatted. */
  state: PlateStateEntry[];
  deviceName?: string;
  /** When given, the frame becomes a button that opens the large view. */
  onOpen?: () => void;
  /** Tighter type, for the cockpit's capture strip. */
  compact?: boolean;
  /**
   * The plate the reader will see first: load it eagerly and decode it in
   * step with the paint. Lazy + async decoding leaves the frame blank for a
   * moment after the image reports itself loaded.
   */
  priority?: boolean;
  compare?: { selected: boolean; toggle: () => void };
  className?: string;
}

/**
 * A plate: the frame exactly as the machine produced it (uncropped, 1px frame),
 * its number in mono, the operator's caption in serif italic, and the
 * instrument state that produced it.
 */
export function Plate({ capture, imageUrl, state, deviceName, onOpen, compact, priority, compare, className }: PlateProps) {
  const caption = capture.caption.trim();
  const alt = caption ? `Plate ${capture.plate}: ${caption}` : `Plate ${capture.plate}, uncaptioned`;
  const image = (
    <img
      className="plate__img"
      src={imageUrl}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      decoding={priority ? 'sync' : 'async'}
    />
  );

  return (
    <figure className={['plate', compact ? 'plate--compact' : '', className].filter(Boolean).join(' ')}>
      {onOpen ? (
        <button className="plate__frame plate__frame--button" type="button" onClick={onOpen} aria-label={`Open ${alt}`}>
          {image}
        </button>
      ) : (
        <div className="plate__frame">{image}</div>
      )}

      <figcaption className="plate__body">
        <div className="plate__meta">
          <span className="plate__no t-mono">Plate {String(capture.plate).padStart(2, '0')}</span>
          <span className="plate__when t-mono">{formatStamp(capture.capturedAt)}</span>
          {compare && (
            <button className="plate__pin" type="button" onClick={compare.toggle} aria-pressed={compare.selected}
              aria-label={'Select ' + alt + ' for comparison'}>
              <Icon glyph={compare.selected ? Check : Plus} size={15} />
              <span>{compare.selected ? 'Selected' : 'Compare'}</span>
            </button>
          )}
        </div>

        <p className="plate__caption t-serif">{caption || 'Untitled.'}</p>

        {state.length > 0 ? (
          <dl className="plate__state">
            {state.map((entry) => (
              <div className="plate__state-row" key={entry.label}>
                <dt>{entry.label}</dt>
                <dd className="t-mono">{entry.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        <p className="plate__by">
          {capture.author}
          {deviceName ? <> · <Link to={'/devices/'+capture.deviceId}>{deviceName} <Icon glyph={ArrowUpRight} size={13} /></Link></> : null}
        </p>
      </figcaption>
    </figure>
  );
}
