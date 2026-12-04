import type { ControlCommand, DeviceKind, DeviceManifest, TelemetryValues } from '@aperture/shared';

/**
 * The adapter contract, exactly as specified in docs/04-architecture.md §4.
 *
 * An adapter is the only thing that knows how a machine works. The agent
 * runtime (registration, leases, WebRTC, control routing, captures, the
 * dead-man's switch) is shared; adapters differ only in how they produce
 * frames and what controls they expose.
 */
export interface DeviceAdapter {
  readonly kind: DeviceKind;
  /** Capabilities, controls and telemetry this machine exposes. */
  manifest(): DeviceManifest;
  /** Begin producing media. The stream is published over WebRTC. */
  start(): Promise<MediaStream>;
  stop(): Promise<void>;
  /** Apply one control command. Returns the telemetry that changed. */
  apply(command: ControlCommand): Promise<TelemetryValues | void>;
  /** Current instrument state. */
  telemetry(): TelemetryValues;
  /** Full-resolution still. */
  capture(): Promise<Blob>;
  /** Low-resolution frame for the Explore page. */
  preview(): Promise<Blob>;
  /** Return the machine to a safe state: torch off, motors stopped, parked. */
  safeState(): Promise<void>;
}

/**
 * Adapters that must touch the machine before they can describe it.
 *
 * A camera cannot know whether it has a torch until a track exists, so the
 * agent calls `prepare()` once — behind a user gesture, because that is what
 * camera permission needs — and only then reads `manifest()`. Until then the
 * manifest advertises no controls, because a control that is guessed rather
 * than measured is a control that can silently fail.
 */
export interface ProbeableAdapter extends DeviceAdapter {
  prepare(): Promise<void>;
  /** What probing found, and what it rejected. Shown to the host. */
  probeNotes(): string[];
}

export function isProbeable(adapter: DeviceAdapter): adapter is ProbeableAdapter {
  return typeof (adapter as Partial<ProbeableAdapter>).prepare === 'function';
}

/**
 * Adapters that can swap the published track while a lease is running — the
 * phone camera when the renter switches from the back lens to the front one.
 * The runtime rebinds the WebRTC sender instead of renegotiating.
 */
export interface StreamSwitchingAdapter extends DeviceAdapter {
  onStreamChange(listener: (stream: MediaStream) => void): () => void;
}

export function isStreamSwitching(adapter: DeviceAdapter): adapter is StreamSwitchingAdapter {
  return typeof (adapter as Partial<StreamSwitchingAdapter>).onStreamChange === 'function';
}
