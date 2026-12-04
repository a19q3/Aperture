import type { ControlValue } from '@aperture/shared';

/**
 * Control values arrive as JSON and are therefore only as typed as the wire
 * makes them. These coercions are the single place where an untrusted value
 * becomes a number, a boolean or a string; every adapter goes through them so
 * a malformed command fails once, in one predictable way.
 */

export function numberValue(value: ControlValue, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function booleanValue(value: ControlValue, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value === 'true' || value === 'on' || value === '1') return true;
    if (value === 'false' || value === 'off' || value === '0') return false;
  }
  if (typeof value === 'number') return value !== 0;
  return fallback;
}

export function stringValue(value: ControlValue, fallback: string): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

export function xyValue(value: ControlValue, fallback: { x: number; y: number }): { x: number; y: number } {
  if (value && typeof value === 'object' && 'x' in value && 'y' in value) {
    const x = numberValue(value.x, fallback.x);
    const y = numberValue(value.y, fallback.y);
    return { x, y };
  }
  return fallback;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Clamp to a step grid so a range control never asks for a value the hardware cannot represent. */
export function snap(value: number, min: number, max: number, step?: number): number {
  const clamped = clamp(value, min, max);
  if (!step || step <= 0) return clamped;
  const steps = Math.round((clamped - min) / step);
  return clamp(min + steps * step, min, max);
}

/** Wrap an angle in hours into [0, 24). */
export function wrapHours(hours: number): number {
  const wrapped = hours % 24;
  return wrapped < 0 ? wrapped + 24 : wrapped;
}

/** Wrap an angle in degrees into [0, 360). */
export function wrapDegrees(degrees: number): number {
  const wrapped = degrees % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}
