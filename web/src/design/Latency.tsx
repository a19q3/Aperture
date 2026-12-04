import { formatLatency } from '@aperture/shared';
import { Label } from './Label';

export interface LatencyProps {
  /** Round trip in milliseconds, or null when it has not been measured yet. */
  ms: number | null | undefined;
  /** Optional label set before the figure, e.g. "Control". */
  label?: string;
  /** Stable hook for automated drivers. */
  testId?: string;
  className?: string;
}

/**
 * "41 ms". Measured, never asserted: the cockpit fills this from the echoed
 * clientTs of a control acknowledgement.
 */
export function Latency({ ms, label, testId, className }: LatencyProps) {
  return (
    <span className={['latency', className].filter(Boolean).join(' ')} data-testid={testId}>
      {label ? <Label as="span">{label}</Label> : null}
      <span className="latency__value t-mono">{formatLatency(ms)}</span>
    </span>
  );
}
