/**
 * The aperture, in the host console.
 *
 * This is the same object the renter sees: the brand mark, the "Take control"
 * control, the cockpit's lease meter and the host's own machine state are one
 * design. It is copied from web/src/design/Aperture.tsx rather than shared
 * because the two apps are built separately — the geometry constants below must
 * stay in step with that file.
 */
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import './aperture.css';

/** True when the visitor asked for reduced motion. Live-updates on change. */
function useReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState<boolean>(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const onChange = () => setReduced(mq.matches);
    setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

/**
 * The aperture — the brand mark, the "Take control" control and the cockpit's
 * lease timer are all this one object.
 *
 * Geometry, in a 100×100 viewBox centred on (50,50):
 *
 *   Each of the eight blades is "everything except a disc of radius ARC_R".
 *   The disc's centre sits at distance D from the middle, on a ray at
 *   45° × i. Because a blade is a *complement*, the union of the eight blades
 *   is the complement of the intersection of the eight discs — so the opening
 *   is a curved octagon whose inradius is ARC_R − D.
 *
 *     closed  D = ARC_R + CLOSE_MARGIN  → the discs do not reach the centre at
 *            all, the intersection is empty, and the eight blades cover the
 *            housing completely. No gap, by construction.
 *     open    D = ARC_R − HOUSING_R     → every disc contains the whole housing
 *            circle, so the blades contribute nothing and the opening is the
 *            full aperture.
 *
 *   Each blade's edge is the arc of its own disc, so what the eye sees is a
 *   pinwheel of eight arcs: each blade overlapping the next, exactly like a
 *   lens diaphragm. Blades are drawn in order, so the overlap is real
 *   geometry rather than a painted-on illustration.
 *
 * The motion is a CSS transform on each blade (translate along its own ray)
 * plus a rotation of the whole pattern, eased with the art direction's spring.
 * Nothing about the shape is animated in JS, so it stays smooth while the
 * lease meter ticks.
 */

const VIEW = 100;
const C = VIEW / 2;
/** Radius of the housing ring, and the opening's largest inradius. */
const HOUSING_R = 46;
/** Radius of each blade's inner edge. Larger than the housing, as on a real iris. */
const ARC_R = 60;
/** How far past tangency the blades travel when closed, so no pinhole survives. */
const CLOSE_MARGIN = 1.5;
const BLADES = 8;
/** Disc-centre distance when fully closed. */
const D_CLOSED = ARC_R + CLOSE_MARGIN;
/** Disc-centre distance when fully open: every disc contains the housing. */
const D_OPEN = ARC_R - HOUSING_R;
/** Degrees the whole pattern is rotated while closed; it unwinds as it opens. */
const TWIST_CLOSED = 22;

export interface ApertureProps {
  /** 0 = closed ring, 1 = fully open. */
  open: number;
  /** CSS width of the square. Height follows. */
  size?: number | string;
  /** Stroke colour: the room's ink, or vermilion when the lease is live. */
  tone?: 'ink' | 'signal';
  /** Hairline width in CSS pixels, independent of the rendered size. */
  strokeWidth?: number;
  /** Blade fill. Defaults to the room background so the blades read as paper. */
  fill?: string;
  /** Accessible name. Without one the aperture is decorative. */
  label?: string;
  /** Shown through the opening as the blades part. */
  children?: ReactNode;
  className?: string;
  /** Set false when the caller drives `open` itself and wants no spring. */
  animate?: boolean;
}

export function Aperture({
  open,
  size = '100%',
  tone = 'ink',
  strokeWidth = 1,
  fill,
  label,
  children,
  className,
  animate = true,
}: ApertureProps) {
  const reduced = useReducedMotion();
  const clipId = useId().replace(/:/g, '');
  const lastOpen = useRef(open);
  const step = useRef(0);
  const [fade, setFade] = useState<{ step: number; from: number } | null>(null);

  // Under reduced motion the blades do not travel: the previous state fades out
  // while the new one fades in. Small steps (a ticking meter) simply snap —
  // cross-fading ten times a second would be worse than the motion it replaces.
  useEffect(() => {
    const from = lastOpen.current;
    lastOpen.current = open;
    if (!reduced) {
      setFade(null);
      return;
    }
    if (Math.abs(from - open) < 0.04) {
      setFade(null);
      return;
    }
    step.current += 1;
    setFade({ step: step.current, from });
  }, [open, reduced]);

  const style = {
    width: size,
    '--aperture-stroke': `${strokeWidth}px`,
    ...(fill ? { '--aperture-fill': fill } : null),
  } as CSSProperties;

  // What the machine sees, visible through the opening as the blades part.
  const through = children ? <span className="aperture__window">{children}</span> : null;

  return (
    <span
      className={['aperture', `aperture--${tone}`, className].filter(Boolean).join(' ')}
      style={style}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {through}
      {reduced && fade ? (
        <>
          <Blades key={`out-${fade.step}`} open={fade.from} clipId={clipId} kind="out" />
          <Blades key={`in-${fade.step}`} open={open} clipId={clipId} kind="in" />
        </>
      ) : (
        <Blades open={open} clipId={clipId} kind="live" animate={animate} />
      )}
    </span>
  );
}

interface BladesProps {
  open: number;
  clipId: string;
  kind: 'live' | 'in' | 'out';
  animate?: boolean;
}

function Blades({ open, clipId, kind, animate = false }: BladesProps) {
  const clamped = Math.min(1, Math.max(0, open));
  // Distance each blade's disc centre sits from the middle.
  const d = D_CLOSED - clamped * (D_CLOSED - D_OPEN);
  const travel = d - D_CLOSED; // ≤ 0: the blade's edge withdraws toward the rim
  const twist = (1 - clamped) * TWIST_CLOSED;

  const blades = [];
  for (let i = 0; i < BLADES; i += 1) {
    const theta = ((i / BLADES) * 360 - 90) * (Math.PI / 180);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    // Base geometry is the closed state; the transform opens it.
    const cx = C + D_CLOSED * cos;
    const cy = C + D_CLOSED * sin;
    blades.push(
      <g
        key={i}
        className="aperture__blade"
        style={{ transform: `translate(${(travel * cos).toFixed(3)}px, ${(travel * sin).toFixed(3)}px)` }}
      >
        <path
          className="aperture__fill"
          fillRule="evenodd"
          d={`M0 0H${VIEW}V${VIEW}H0Z ${circlePath(cx, cy, ARC_R)}`}
        />
        <circle className="aperture__edge" cx={cx} cy={cy} r={ARC_R} />
      </g>,
    );
  }

  return (
    <svg
      className={`aperture__layer aperture__layer--${kind}${animate ? ' aperture__layer--spring' : ''}`}
      viewBox={`0 0 ${VIEW} ${VIEW}`}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <clipPath id={clipId}>
          <circle cx={C} cy={C} r={HOUSING_R} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <g className="aperture__blades" style={{ transform: `rotate(${twist.toFixed(3)}deg)` }}>
          {blades}
        </g>
      </g>
      <circle className="aperture__ring" cx={C} cy={C} r={HOUSING_R} />
    </svg>
  );
}

/** A closed circular subpath, for even-odd blade fills. */
function circlePath(cx: number, cy: number, r: number): string {
  return `M${(cx - r).toFixed(3)} ${cy.toFixed(3)}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`;
}
