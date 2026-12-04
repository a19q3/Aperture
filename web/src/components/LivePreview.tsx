import { useState } from 'react';
import type { Device } from '@aperture/shared';
import { api } from '../lib/api';
import { useInterval } from '../lib/hooks';

export interface LivePreviewProps {
  device: Device;
  /** Refresh period while the machine is available. */
  intervalMs?: number;
  fit?: 'cover' | 'contain';
  className?: string;
  testId?: string;
}

/**
 * The latest frame the machine sent, refreshed every couple of seconds while it
 * is available. A leased machine's preview is frozen: the operator's view is
 * the live one, and showing a stale frame as if it were current would be a lie.
 */
export function LivePreview({ device, intervalMs = 2000, fit = 'cover', className, testId }: LivePreviewProps) {
  const available = device.status === 'available';
  const [tick, setTick] = useState(() => Date.now());
  const [broken, setBroken] = useState(false);

  useInterval(() => setTick(Date.now()), available ? intervalMs : null);

  return (
    <span className={['preview', broken ? 'preview--broken' : '', className].filter(Boolean).join(' ')} data-fit={fit}>
      <img
        className="preview__img"
        src={api.previewUrl(device.id, tick)}
        alt={`Live preview from ${device.manifest.name} in ${device.manifest.place.label}`}
        data-testid={testId}
        onLoad={() => setBroken(false)}
        onError={() => setBroken(true)}
      />
      {broken ? <span className="preview__empty t-label">No frame yet</span> : null}
    </span>
  );
}
