import type { ControlSpec, ControlValue, DeviceManifest, TelemetrySpec, TelemetryValues } from '@aperture/shared';
import type { PlateStateEntry } from '../design';

/**
 * Turning instrument state into words. A plate is only worth keeping if you can
 * read what the machine was doing when it was taken, so every value is shown
 * with its label, its unit and the precision the manifest asks for.
 */

type AnySpec = ControlSpec | TelemetrySpec;

function decimalsFor(spec: AnySpec | undefined): number {
  if (spec?.precision != null) return spec.precision;
  const step = spec && 'step' in spec ? spec.step : undefined;
  if (step == null || step <= 0) return 0;
  // 0.1 → 1, 0.05 → 2, 1 → 0: derive the readout from the step the machine accepts.
  return Math.max(0, Math.min(4, Math.ceil(-Math.log10(step))));
}

/** A minus sign, not a hyphen: numerals are set like engraved marks. */
function signed(value: number, decimals: number): string {
  const text = Math.abs(value).toFixed(decimals);
  return value < 0 && Number(text) !== 0 ? `−${text}` : text;
}

/** One axis of an xy control, with the unit the manifest declares. */
export function formatScalar(spec: AnySpec | undefined, value: number): string {
  const decimals = decimalsFor(spec);
  const unit = spec?.unit ? ` ${spec.unit}` : '';
  return `${signed(value, decimals)}${unit}`;
}

export function formatValue(spec: AnySpec | undefined, value: ControlValue): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'number') {
    const decimals = decimalsFor(spec);
    const unit = spec?.unit ? ` ${spec.unit}` : '';
    return `${signed(value, decimals)}${unit}`;
  }
  if (typeof value === 'string') {
    const option = spec && 'options' in spec ? spec.options?.find((o) => o.value === value) : undefined;
    return option?.label ?? value;
  }
  // An xy control: name both axes so the reading can be reproduced.
  const axes = spec && 'axes' in spec ? spec.axes : undefined;
  const decimals = decimalsFor(spec);
  const x = `${axes?.[0]?.label ?? 'x'} ${signed(value.x, decimals)}`;
  const y = `${axes?.[1]?.label ?? 'y'} ${signed(value.y, decimals)}`;
  return `${x} · ${y}`;
}

/**
 * The instrument state for a plate, in the order the manifest declares it:
 * what the operator set first, then what the machine reported.
 */
export function formatState(
  manifest: DeviceManifest | null | undefined,
  values: TelemetryValues,
  limit = 8,
): PlateStateEntry[] {
  const entries: PlateStateEntry[] = [];
  const seen = new Set<string>();

  const push = (id: string, spec: AnySpec | undefined, value: ControlValue) => {
    if (seen.has(id)) return;
    seen.add(id);
    entries.push({ label: spec?.label ?? id, value: formatValue(spec, value) });
  };

  if (manifest) {
    for (const spec of manifest.controls) {
      if (spec.id in values) push(spec.id, spec, values[spec.id] ?? null);
    }
    for (const spec of manifest.telemetry) {
      if (spec.id in values) push(spec.id, spec, values[spec.id] ?? null);
    }
  }
  for (const [id, value] of Object.entries(values)) {
    if (!seen.has(id)) push(id, undefined, value);
  }

  return entries.slice(0, limit);
}

/** Telemetry rows for the cockpit's readout strip, in manifest order. */
export function telemetryRows(
  manifest: DeviceManifest | null | undefined,
  values: TelemetryValues,
): Array<{ id: string; label: string; value: string; kind: TelemetrySpec['kind'] }> {
  if (!manifest) return [];
  return manifest.telemetry
    .filter((spec) => spec.id in values)
    .map((spec) => ({
      id: spec.id,
      label: spec.label,
      value: formatValue(spec, values[spec.id] ?? null),
      kind: spec.kind ?? 'number',
    }));
}

/** The value a control starts at, when the manifest does not say. */
export function initialControlValue(spec: ControlSpec): ControlValue {
  if (spec.default !== undefined) return spec.default;
  switch (spec.type) {
    case 'range':
      return spec.min ?? 0;
    case 'toggle':
      return false;
    case 'enum':
      return spec.options?.[0]?.value ?? '';
    case 'xy':
      return { x: 0, y: 0 };
    case 'action':
      return null;
  }
}

/** True when a label already says it is a simulation, so we do not say it twice. */
export function saysSimulation(...labels: Array<string | null | undefined>): boolean {
  return labels.some((label) => label?.toLowerCase().includes('simulation') ?? false);
}

/** A place worth naming, or null for "Simulation" and "Unknown place". */
export function realPlace(label: string | null | undefined): string | null {
  if (!label) return null;
  const trimmed = label.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'unknown place' || trimmed.toLowerCase() === 'simulation') return null;
  return trimmed;
}
