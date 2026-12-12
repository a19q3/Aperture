/**
 * Wire-message validation.
 *
 * Both WebSocket ends are untrusted: a renter can send anything, and an agent
 * may be a browser tab someone tampered with. Every inbound message is parsed
 * against these schemas before it reaches the lease state machine, and the
 * `extends` assertions below fail the build if a schema drifts away from
 * `shared/src/protocol.ts`.
 */
import { z } from 'zod';
import type { AgentToServer, RenterToServer } from '@aperture/shared';
import { ControlCommandSchema, DeviceManifestSchema, DevicePricingSchema } from '../devices/manifest.js';

const TelemetryValueSchema = z.union([
  z.number(),
  z.string(),
  z.boolean(),
  z.object({ x: z.number(), y: z.number() }),
  z.null(),
]);

const TelemetryValuesSchema = z.record(z.string(), TelemetryValueSchema);

const IceCandidateSchema = z
  .object({
    candidate: z.string().optional(),
    sdpMid: z.string().nullable().optional(),
    sdpMLineIndex: z.number().nullable().optional(),
    usernameFragment: z.string().nullable().optional(),
  })
  .passthrough();

const SignalPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('offer'), sdp: z.string() }),
  z.object({ kind: z.literal('answer'), sdp: z.string() }),
  z.object({ kind: z.literal('candidate'), candidate: IceCandidateSchema }),
]);

const AgentInfoSchema = z.object({
  userAgent: z.string(),
  platform: z.string(),
  automated: z.boolean().optional(),
  notes: z.string().optional(),
});

export const AgentToServerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('agent.hello'),
    deviceKey: z.string().min(1),
    manifest: DeviceManifestSchema,
    pricing: DevicePricingSchema.optional(),
    agentInfo: AgentInfoSchema,
  }),
  z.object({
    type: z.literal('agent.heartbeat'),
    ts: z.number(),
    telemetry: TelemetryValuesSchema.optional(),
  }),
  z.object({
    type: z.literal('agent.preview'),
    jpegBase64: z.string().min(1),
    ts: z.number(),
  }),
  z.object({
    type: z.literal('agent.telemetry'),
    leaseId: z.string().min(1),
    values: TelemetryValuesSchema,
    agentTs: z.number(),
  }),
  z.object({
    type: z.literal('agent.signal'),
    leaseId: z.string().min(1),
    signal: SignalPayloadSchema,
  }),
  z.object({
    type: z.literal('agent.lease.ack'),
    leaseId: z.string().min(1),
    phase: z.enum(['granted', 'revoked', 'safestate']),
  }),
  z.object({
    type: z.literal('agent.capture.result'),
    captureId: z.string().min(1),
    ok: z.boolean(),
    jpegBase64: z.string().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    error: z.string().optional(),
  }),
  z.object({ type: z.literal('agent.pong'), ts: z.number() }),
  z.object({ type: z.literal('agent.error'), message: z.string() }),
]);

export const RenterToServerSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('renter.hello'), leaseId: z.string().min(1) }),
  z.object({
    type: z.literal('renter.signal'),
    leaseId: z.string().min(1),
    signal: SignalPayloadSchema,
  }),
  z.object({
    type: z.literal('renter.control'),
    leaseId: z.string().min(1),
    command: ControlCommandSchema,
  }),
  z.object({ type: z.literal('renter.ping'), ts: z.number() }),
  z.object({ type: z.literal('renter.capture'), leaseId: z.string().min(1), caption: z.string() }),
  z.object({ type: z.literal('renter.release'), leaseId: z.string().min(1) }),
]);

type AgentWire = z.infer<typeof AgentToServerSchema>;
type RenterWire = z.infer<typeof RenterToServerSchema>;

// Compile-time proof that the schemas still describe the shared protocol.
const agentSchemaMatches: AgentWire extends AgentToServer ? true : never = true;
const renterSchemaMatches: RenterWire extends RenterToServer ? true : never = true;
void agentSchemaMatches;
void renterSchemaMatches;

export type ParseResult<T> = { ok: true; message: T } | { ok: false; detail: string };

function detailOf(error: z.ZodError): string {
  return error.issues
    .slice(0, 4)
    .map((issue) => `${issue.path.join('.') || 'message'}: ${issue.message}`)
    .join('; ');
}

export function parseAgentMessage(raw: unknown): ParseResult<AgentToServer> {
  const parsed = AgentToServerSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, detail: detailOf(parsed.error) };
  return { ok: true, message: parsed.data as AgentToServer };
}

export function parseRenterMessage(raw: unknown): ParseResult<RenterToServer> {
  const parsed = RenterToServerSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, detail: detailOf(parsed.error) };
  return { ok: true, message: parsed.data as RenterToServer };
}
