import type { DeviceKind } from '@aperture/shared';
import { Aperture } from '../design';

/**
 * What a frontier with nothing listed shows instead of a picture.
 *
 * It is a drawing, not a photograph. The card under it says so in words
 * ("Nothing listed yet") and offers the next step, and the drawing itself is
 * hidden from assistive technology. Each kind draws its own instrument, so
 * that four empty frontiers do not read as one picture shown four times.
 */
export function FrontierPlate({ kind }: { kind: DeviceKind }) {
  return (
    <span className="frontier__plate" aria-hidden="true">
      {kind === 'telescope' ? <Aperture open={0.32} size={132} /> : <Motif kind={kind} />}
    </span>
  );
}

function Motif({ kind }: { kind: DeviceKind }) {
  return (
    <svg className="frontier__motif" viewBox="0 0 120 120" fill="none" stroke="currentColor" aria-hidden="true">
      {kind === 'camera' ? (
        <>
          {/* A viewfinder: four corners, a horizon, and something out there. */}
          <path d="M22 40V26h14M84 26h14v14M98 80v14H84M36 94H22V80" />
          <path d="M22 68h76" opacity="0.5" />
          <circle cx="70" cy="50" r="9" />
        </>
      ) : kind === 'robot' ? (
        <>
          {/* An arm: a base, two joints, and something to hold with. */}
          <path d="M30 98h60" />
          <circle cx="60" cy="90" r="6" />
          <path d="M60 84L40 56" />
          <circle cx="40" cy="56" r="5" />
          <path d="M44 52L76 36" />
          <circle cx="76" cy="36" r="4" />
          <path d="M80 33l10-4M80 39l10 4" />
        </>
      ) : (
        <>
          {/* A field of view: a ring, a crosshair, a scale bar, and a few things in it. */}
          <circle cx="60" cy="54" r="34" />
          <circle cx="60" cy="54" r="24" strokeDasharray="3 5" opacity="0.6" />
          <path d="M60 28v10M60 70v10M34 54h10M76 54h10" opacity="0.7" />
          <circle cx="52" cy="48" r="3" />
          <circle cx="68" cy="60" r="2" />
          <circle cx="64" cy="44" r="1.5" />
          <path d="M34 102h52M34 98v8M86 98v8" opacity="0.8" />
        </>
      )}
    </svg>
  );
}
