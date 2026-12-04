/**
 * Device manifest validation and control-command checking.
 *
 * The manifest is the machine's contract with the rest of the system: it says
 * what the device is and which controls it exposes. Control commands are
 * validated against it *server side* before they are relayed, because the
 * server is the only place where "who is allowed to move this machine" can be
 * enforced — the agent is on the renter's side of the trust boundary.
 */
import { z } from 'zod';
import { ckbToShannons, type ControlSpec, type ControlValue, type DeviceKind, type DeviceManifest, type DevicePricing } from '@aperture/shared';

export const DeviceKindSchema = z.enum(['camera', 'telescope', 'robot', 'microscope']);

const ControlOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
});

const AxisSchema = z.object({
  label: z.string(),
  unit: z.string().optional(),
});

export const ControlSpecSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  type: z.enum(['range', 'toggle', 'enum', 'xy', 'action']),
  group: z.string(),
  unit: z.string().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  precision: z.number().optional(),
  options: z.array(ControlOptionSchema).optional(),
  default: z.union([z.number(), z.string(), z.boolean()]).optional(),
  axes: z.tuple([AxisSchema, AxisSchema]).optional(),
  hint: z.string().optional(),
  critical: z.boolean().optional(),
  readonly: z.boolean().optional(),
});

export const TelemetrySpecSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  unit: z.string().optional(),
  precision: z.number().optional(),
  kind: z.enum(['number', 'text', 'state']).optional(),
});

export const DevicePlaceSchema = z.object({
  label: z.string().min(1),
  city: z.string().optional(),
  country: z.string().optional(),
  lat: z.number().optional(),
  lon: z.number().optional(),
  altitudeM: z.number().optional(),
});

export const DeviceManifestSchema = z.object({
  name: z.string().min(1).max(120),
  kind: DeviceKindSchema,
  model: z.string(),
  place: DevicePlaceSchema,
  simulation: z.boolean(),
  description: z.string(),
  controls: z.array(ControlSpecSchema),
  telemetry: z.array(TelemetrySpecSchema),
  media: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.number().positive(),
  }),
  capture: z.object({
    supported: z.boolean(),
    maxWidth: z.number().int().positive().optional(),
    maxHeight: z.number().int().positive().optional(),
    format: z.string().optional(),
  }),
});

export const ManifestPatchSchema = DeviceManifestSchema.partial();

export const DevicePricingSchema = z
  .object({
    pricePerSecondShannons: z.string().regex(/^\d+$/, 'pricePerSecondShannons must be an integer string'),
    minBlockSeconds: z.number().int().positive(),
    maxBlockSeconds: z.number().int().positive(),
  })
  .refine((p) => p.minBlockSeconds <= p.maxBlockSeconds, {
    message: 'minBlockSeconds must not exceed maxBlockSeconds',
  });

export const PricingPatchSchema = z.object({
  pricePerSecondShannons: z.string().regex(/^\d+$/).optional(),
  minBlockSeconds: z.number().int().positive().optional(),
  maxBlockSeconds: z.number().int().positive().optional(),
});

export const ControlCommandSchema = z.object({
  controlId: z.string().min(1),
  value: z.union([
    z.number(),
    z.string(),
    z.boolean(),
    z.object({ x: z.number(), y: z.number() }),
    z.null(),
  ]),
  seq: z.number(),
  clientTs: z.number(),
});

/** Fallback prices when a host does not set their own (docs/01-product.md §5). */
const DEFAULT_PRICE_CKB_PER_SECOND: Record<DeviceKind, string> = {
  camera: '0.02',
  telescope: '0.10',
  robot: '0.05',
  microscope: '0.04',
};

export const DEFAULT_MIN_BLOCK_SECONDS = 30;
export const DEFAULT_MAX_BLOCK_SECONDS = 600;

export function defaultPricing(kind: DeviceKind): DevicePricing {
  return {
    pricePerSecondShannons: ckbToShannons(DEFAULT_PRICE_CKB_PER_SECOND[kind]),
    minBlockSeconds: DEFAULT_MIN_BLOCK_SECONDS,
    maxBlockSeconds: DEFAULT_MAX_BLOCK_SECONDS,
  };
}

/**
 * Check one command against the manifest. Returns a human-readable reason when
 * the command must be dropped, or null when it may be relayed to the machine.
 */
export function validateControlValue(spec: ControlSpec, value: ControlValue): string | null {
  if (spec.readonly) return `control "${spec.id}" is read-only`;
  switch (spec.type) {
    case 'range': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return `control "${spec.id}" expects a number`;
      }
      if (spec.min !== undefined && value < spec.min) return `control "${spec.id}" is below ${spec.min}`;
      if (spec.max !== undefined && value > spec.max) return `control "${spec.id}" is above ${spec.max}`;
      return null;
    }
    case 'toggle':
      return typeof value === 'boolean' ? null : `control "${spec.id}" expects true or false`;
    case 'enum': {
      if (typeof value !== 'string') return `control "${spec.id}" expects one of its options`;
      const allowed = spec.options?.map((o) => o.value) ?? [];
      return allowed.length === 0 || allowed.includes(value)
        ? null
        : `control "${spec.id}" does not accept "${value}"`;
    }
    case 'xy': {
      if (value === null || typeof value !== 'object' || !('x' in value) || !('y' in value)) {
        return `control "${spec.id}" expects { x, y }`;
      }
      const { x, y } = value;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return `control "${spec.id}" expects finite x and y`;
      if (spec.min !== undefined && (x < spec.min || y < spec.min)) {
        return `control "${spec.id}" is below ${spec.min}`;
      }
      if (spec.max !== undefined && (x > spec.max || y > spec.max)) {
        return `control "${spec.id}" is above ${spec.max}`;
      }
      return null;
    }
    case 'action':
      // An action is a trigger; the payload is ignored.
      return null;
    default:
      return `control "${spec.id}" has an unsupported type`;
  }
}

export function findControl(manifest: DeviceManifest, controlId: string): ControlSpec | undefined {
  return manifest.controls.find((c) => c.id === controlId);
}

/** Parse and normalise a manifest, filling in the fields the server needs. */
export function parseManifest(input: unknown): DeviceManifest {
  return DeviceManifestSchema.parse(input) as DeviceManifest;
}
