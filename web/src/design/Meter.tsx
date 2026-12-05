import type { ReactNode } from 'react';
import { formatCountdown, formatDuration } from '@aperture/shared';
import { Aperture } from './Aperture';
import { Dial } from './Dial';
import { Label } from './Label';
import { Money } from './Money';

export interface MeterProps {
  /** The aperture is the timer: 1 = a full block, 0 = expired. */
  open: number;
  remainingMs: number;
  consumedSeconds: number;
  purchasedSeconds: number;
  /** Cost of the seconds consumed so far. */
  costShannons: string;
  pricePerSecondShannons: string;
  /** Vermilion while the lease is live. */
  live?: boolean;
  /** The second the dial's hand points at: seconds consumed, within the minute. */
  second?: number;
  /** The live image, visible through the aperture. */
  through?: ReactNode;
  /** Renewal, release, auto-renew: the actions that belong to the meter. */
  children?: ReactNode;
  /** Stable hook for automated drivers, applied to the countdown. */
  testId?: string;
  className?: string;
}

/**
 * The lease meter. The aperture closes as purchased time runs out, re-opens on
 * renewal and closes fully at expiry; every number beside it is mono with
 * tabular figures because all of them change while you watch.
 */
export function Meter({
  open,
  remainingMs,
  consumedSeconds,
  purchasedSeconds,
  costShannons,
  pricePerSecondShannons,
  live = true,
  second,
  through,
  children,
  testId,
  className,
}: MeterProps) {
  return (
    <div className={['meter', className].filter(Boolean).join(' ')}>
      <div className="meter__ring">
        <Aperture
          className="meter__aperture"
          open={open}
          tone={live ? 'signal' : 'ink'}
          size={88}
          label={`Lease meter: ${formatDuration(remainingMs / 1000)} of purchased time left`}
        >
          {through}
        </Aperture>
        <Dial className="meter__dial" second={second} />
      </div>

      <div className="meter__read">
        <div className="meter__line">
          <span className="meter__count t-mono" data-testid={testId}>
            {formatCountdown(remainingMs)}
          </span>
          <span className="meter__sep" aria-hidden="true">
            ·
          </span>
          <Money className="meter__cost" shannons={costShannons} size="md" />
        </div>

        <dl className="meter__facts">
          <div className="meter__fact">
            <dt>
              <Label as="span">Consumed</Label>
            </dt>
            <dd className="t-mono">{formatDuration(consumedSeconds)}</dd>
          </div>
          <div className="meter__fact">
            <dt>
              <Label as="span">Purchased</Label>
            </dt>
            <dd className="t-mono">{formatDuration(purchasedSeconds)}</dd>
          </div>
          <div className="meter__fact">
            <dt>
              <Label as="span">Rate</Label>
            </dt>
            <dd className="t-mono">
              <Money shannons={pricePerSecondShannons} unit="CKB/s" size="sm" />
            </dd>
          </div>
        </dl>
      </div>

      {children ? <div className="meter__actions">{children}</div> : null}
    </div>
  );
}
