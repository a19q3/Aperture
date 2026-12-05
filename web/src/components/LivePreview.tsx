import { useState } from 'react';
import type { Device } from '@aperture/shared';
import { api } from '../lib/api';
import { useInterval } from '../lib/hooks';

export interface LivePreviewProps {
  device: Device;
  /** Refresh period while the machine is available. */
  intervalMs?: number;
  fit?: 'cover' | 'contain';
  /**
   * Throw the frame's own light around the lens: a blurred copy of the same
   * image, behind it, blended as light. It is the machine's picture, not an
   * invented glow — when the frame is dark, so is the room.
   */
  spill?: boolean;
  className?: string;
  testId?: string;
  /**
   * A simulated frame carries its SIMULATION stamp in the lower-left corner.
   * 'keep' crops the frame so that corner survives; 'crop' lets the box crop it
   * away, for the one place that names the machine in text beside the frame.
   */
  stamp?: 'keep' | 'crop';
  /** Called when the frame has arrived, or has failed to. */
  onReady?: () => void;
}

/**
 * The latest frame the machine sent, refreshed every couple of seconds while it
 * is available. A leased machine's preview is frozen: the operator's view is
 * the live one, and showing a stale frame as if it were current would be a lie.
 */
export function LivePreview({ device, intervalMs = 2000, fit = 'cover', className, testId, spill, stamp = 'keep', onReady }: LivePreviewProps) {
  const available = device.status === 'available';
  const [tick, setTick] = useState(() => Date.now());
  const [broken, setBroken] = useState(false);

  useInterval(() => setTick(Date.now()), available ? intervalMs : null);

  if (device.manifest.model === 'Browser test camera' && !available) {
    return <span className="preview preview--archived"><span>Test pattern · offline</span></span>;
  }
  if (!device.previewUpdatedAt) {
    return <span className="preview preview--archived"><span>{available ? 'Waiting for preview' : 'No preview · offline'}</span></span>;
  }
  const src = api.previewUrl(device.id, tick);

  return (
    <>
      {spill ? <span className="preview__spill" style={{ backgroundImage: `url(${src})` }} aria-hidden="true" /> : null}
      <span
        className={['preview', broken ? 'preview--broken' : '', className].filter(Boolean).join(' ')}
        data-fit={fit}
        data-stamp={device.manifest.simulation && stamp === 'keep' ? 'keep' : undefined}
      >
      <img
        className="preview__img"
        src={src}
        alt={`Last preview from ${device.manifest.name} in ${device.manifest.place.label}`}
        data-testid={testId}
        onLoad={() => {
          setBroken(false);
          onReady?.();
        }}
        onError={() => {
          setBroken(true);
          onReady?.();
        }}
      />
      {broken ? <span className="preview__empty t-label">No frame yet</span> : null}
      </span>
    </>
  );
}
