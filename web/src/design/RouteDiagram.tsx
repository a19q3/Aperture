import type { CSSProperties } from 'react';
import type { RouteHop } from '@aperture/shared';
import { Label } from './Label';
import { Money } from './Money';

export interface RouteDiagramProps {
  hops: RouteHop[];
  /**
   * 0…1 while the payment is in flight, null when nothing is travelling.
   * The hairline fills and a vermilion mark rides it; the caption counts hops.
   */
  progress?: number | null;
  feeShannons?: string | null;
  totalShannons?: string | null;
  /** A refund walks the same path backwards and says so. */
  mode?: 'payment' | 'refund';
  /** Off when the per-hop amounts are not known and must not be invented. */
  showAmounts?: boolean;
  className?: string;
}

/**
 * The route a payment takes, with the real node names: renter → relay → host.
 * This is the whole payment story in the main flow — the receipt drawer keeps
 * the hashes for people who want them.
 */
export function RouteDiagram({
  hops,
  progress = null,
  feeShannons,
  totalShannons,
  mode = 'payment',
  showAmounts = true,
  className,
}: RouteDiagramProps) {
  const last = Math.max(1, hops.length - 1);
  const p = progress == null ? null : Math.min(1, Math.max(0, progress));
  const reached = (index: number) => p != null && p >= index / last - 1e-6;

  const caption = describe(hops, p, last, mode);

  return (
    <div className={['route', className].filter(Boolean).join(' ')}>
      <div className="route__track" aria-hidden="true">
        <span className="route__line" />
        {p != null ? (
          <>
            <span className="route__filled" style={{ width: `${(p * 100).toFixed(2)}%` }} />
            <span className="route__payment" style={{ left: `${(p * 100).toFixed(2)}%` }} />
          </>
        ) : null}
      </div>

      <ol className="route__nodes" style={{ '--route-hops': hops.length } as CSSProperties}>
        {hops.map((hop, index) => {
          const position = index === 0 ? 'start' : index === hops.length - 1 ? 'end' : 'middle';
          return (
            <li
              className={['route__node', `route__node--${position}`, reached(index) ? 'route__node--reached' : '']
                .filter(Boolean)
                .join(' ')}
              key={`${hop.pubkey}-${index}`}
            >
              <Label as="span" className="route__name">
                {hop.name}
              </Label>
              <span className="route__marker" aria-hidden="true" />
              {showAmounts ? <Money className="route__amount" shannons={hop.amountShannons} size="sm" /> : null}
            </li>
          );
        })}
      </ol>

      <p className="route__caption t-mono" aria-live="polite">
        {caption}
      </p>

      {feeShannons || totalShannons ? (
        <dl className="route__totals">
          {feeShannons ? (
            <div className="route__total">
              <dt>
                <Label as="span">Routing fee</Label>
              </dt>
              <dd>
                <Money shannons={feeShannons} size="sm" />
              </dd>
            </div>
          ) : null}
          {totalShannons ? (
            <div className="route__total">
              <dt>
                <Label as="span">Total</Label>
              </dt>
              <dd>
                <Money shannons={totalShannons} size="sm" />
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </div>
  );
}

function describe(hops: RouteHop[], p: number | null, last: number, mode: 'payment' | 'refund'): string {
  const names = hops.map((hop) => hop.name);
  if (p == null) return names.join(' → ');
  const hop = Math.min(last, Math.floor(p * last) + 1);
  const from = names[hop - 1] ?? '';
  const to = names[hop] ?? '';
  if (mode === 'refund') {
    // Only a refund the nodes have confirmed is allowed to read as returned.
    if (p >= 1) return `Refund returned to the ${names[names.length - 1] ?? 'renter'}.`;
    return `Refund travelling back — hop ${hop} of ${last} — ${from} → ${to}`;
  }
  if (p >= 1) return `Payment locked at the ${names[names.length - 1] ?? 'host'}.`;
  return `Hop ${hop} of ${last} — ${from} → ${to}`;
}
