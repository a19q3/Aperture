import { useRef } from 'react';
import './dial.css';

/**
 * The dial: marks engraved around an aperture, and one hand.
 *
 * The aperture is the product's only ornament and this is the ring engraved
 * around it. On the index it carries sixty marks and a vermilion hand that
 * walks them once a minute, because time on a machine is sold by the second
 * and the price is a rate per second. In the cockpit the same object keeps
 * only the hand, and it walks as the lease is consumed.
 *
 * It is drawn in the same 100-unit viewBox as the aperture and laid over it at
 * inset -4%, so the dial is 108% of the aperture's box and the aperture's
 * housing ring (r = 46 of its own box) falls at r = 42.6 here. Everything below
 * is measured from that ring: change the inset and RING goes with it.
 */

const VIEW = 100;
const C = VIEW / 2;

/** Where the aperture's housing ring falls in this viewBox. */
const RING = 42.6;
/** The rail the marks hang from. */
const BEZEL = RING + 3.8;
/** Marks, as [inner, outer] radius. Every fifth one is longer. */
const MINOR: [number, number] = [RING + 2.2, BEZEL];
const MAJOR: [number, number] = [RING + 1.0, BEZEL];
/** The hand starts on the ring, crosses the rail and reaches past it. */
const HAND: [number, number] = [RING - 0.5, RING + 6.8];

export interface DialProps {
  /** The second the hand points at, 0-59. Omit for a ring with no hand. */
  second?: number;
  /** How many marks to engrave. 0 leaves the hand alone on a bare ring. */
  ticks?: number;
  className?: string;
}

export function Dial({ second, ticks = 0, className }: DialProps) {
  // The hand may only ever move forwards: at 59 -> 0 it completes the circle
  // instead of sweeping back through every mark it has just passed. Written so
  // that a second render with the same value changes nothing.
  const walked = useRef({ last: second ?? 0, turns: 0 });
  const at = second ?? 0;
  if (at !== walked.current.last) {
    if (at < walked.current.last) walked.current.turns += 1;
    walked.current.last = at;
  }
  const angle = (walked.current.turns * 60 + at) * 6;

  const marks = [];
  for (let i = 0; i < ticks; i += 1) {
    const major = i % 5 === 0;
    const [from, to] = major ? MAJOR : MINOR;
    const theta = ((i / ticks) * 360 - 90) * (Math.PI / 180);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    marks.push(
      <line
        key={i}
        className={major ? 'dial__mark dial__mark--major' : 'dial__mark'}
        x1={C + from * cos}
        y1={C + from * sin}
        x2={C + to * cos}
        y2={C + to * sin}
      />,
    );
  }

  return (
    <svg
      className={['dial', className].filter(Boolean).join(' ')}
      viewBox={'0 0 ' + VIEW + ' ' + VIEW}
      aria-hidden="true"
      focusable="false"
    >
      {ticks > 0 ? <circle className="dial__bezel" cx={C} cy={C} r={BEZEL} /> : null}
      {marks}
      {second === undefined ? null : (
        <line
          className="dial__hand"
          x1={C}
          y1={C - HAND[0]}
          x2={C}
          y2={C - HAND[1]}
          style={{ transform: 'rotate(' + angle + 'deg)' }}
        />
      )}
    </svg>
  );
}
