/**
 * lib.dom.d.ts describes the generic media track surface but not the
 * camera-specific members that Chromium actually implements: zoom, torch,
 * focus mode and distance, exposure compensation, white balance. They are real
 * and they are what the phone camera adapter probes, so they are declared here
 * rather than reached for with `any`.
 *
 * Sources: Media Capture and Streams §"MediaTrackCapabilities" and the
 * Chromium implementation of the same members on MediaTrackConstraintSet and
 * MediaTrackSettings.
 */
declare global {
  interface MediaTrackCapabilities {
    zoom?: DoubleRange;
    torch?: boolean;
    focusMode?: string[];
    focusDistance?: DoubleRange;
    exposureMode?: string[];
    exposureCompensation?: DoubleRange;
    whiteBalanceMode?: string[];
  }

  interface MediaTrackConstraintSet {
    zoom?: ConstrainDouble;
    torch?: ConstrainBoolean;
    focusMode?: ConstrainDOMString;
    focusDistance?: ConstrainDouble;
    exposureMode?: ConstrainDOMString;
    exposureCompensation?: ConstrainDouble;
    whiteBalanceMode?: ConstrainDOMString;
  }

  interface MediaTrackSettings {
    zoom?: number;
    torch?: boolean;
    focusMode?: string;
    focusDistance?: number;
    exposureMode?: string;
    exposureCompensation?: number;
    whiteBalanceMode?: string;
  }
}

/** A numeric capability range as reported by `getCapabilities()`. */
export interface NumericRange {
  min: number;
  max: number;
  step: number;
}

/**
 * The shape of every capability range the camera APIs report. lib.dom types
 * `DoubleRange` and `ULongRange` without `step`, but Chromium does send a step
 * for zoom, focus distance and exposure compensation, so it is read here.
 */
interface CapabilityRange {
  min?: number;
  max?: number;
  step?: number;
}

/**
 * Read a capability range. A range with no finite bounds is not a range, and a
 * range whose bounds are equal is a constant: neither is worth exposing as a
 * control, so both come back as null.
 */
export function readRange(range: CapabilityRange | undefined): NumericRange | null {
  if (!range) return null;
  const { min, max } = range;
  if (typeof min !== 'number' || typeof max !== 'number') return null;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (max <= min) return null;
  const step = typeof range.step === 'number' && range.step > 0 ? range.step : 0;
  return { min, max, step };
}

export {};
