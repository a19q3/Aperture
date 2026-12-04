import type { DeviceStatus } from '@aperture/shared';
import { Label } from './Label';

export type DotStatus = DeviceStatus | 'live';

const TEXT: Record<DotStatus, string> = {
  available: 'Available',
  leased: 'Leased',
  offline: 'Offline',
  starting: 'Starting',
  /** A lease of your own. The only state that is vermilion. */
  live: 'Live',
};

export interface StatusDotProps {
  status: DotStatus;
  /** Show the word beside the dot. */
  withLabel?: boolean;
  /** Stable hook for automated drivers. */
  testId?: string;
  className?: string;
}

/**
 * Availability, in seven pixels. Vermilion is reserved for a lease that is
 * live and yours; every other state is drawn in the room's ink.
 */
export function StatusDot({ status, withLabel = true, testId, className }: StatusDotProps) {
  return (
    <span className={['status', `status--${status}`, className].filter(Boolean).join(' ')} data-testid={testId}>
      <span className="status__dot" aria-hidden="true" />
      {withLabel ? (
        <Label as="span" className="status__text">
          {TEXT[status]}
        </Label>
      ) : (
        <span className="sr-only">{TEXT[status]}</span>
      )}
    </span>
  );
}
