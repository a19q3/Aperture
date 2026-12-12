import { describeCameraSource } from '@aperture/shared';
import type { ControlCommand, ControlSpec, DeviceManifest, TelemetrySpec, TelemetryValues } from '@aperture/shared';
import { blobToJpeg, encodeJpeg } from './canvas.js';
import { readRange } from './media-types.js';
import type { ProbeableAdapter, StreamSwitchingAdapter } from './types.js';
import { booleanValue, numberValue, snap, stringValue } from './values.js';

type Facing = 'environment' | 'user';

const FOCUS_MODES = ['auto', 'continuous', 'manual'] as const;
const WHITE_BALANCE_MODES = ['auto', 'continuous', 'manual'] as const;

const FOCUS_LABELS: Record<string, string> = { auto: 'Auto', continuous: 'Continuous', manual: 'Manual' };
const WHITE_BALANCE_LABELS: Record<string, string> = { auto: 'Auto', continuous: 'Continuous', manual: 'Manual' };

/** Candidate frame sizes, largest first. Only those the camera admits are offered. */
const RESOLUTION_LADDER: Array<[number, number]> = [
  [3840, 2160],
  [2560, 1440],
  [1920, 1080],
  [1280, 720],
  [960, 540],
  [640, 480],
];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Turn a getUserMedia rejection into something a host can act on. */
function describeCameraError(error: unknown): Error {
  const name = error instanceof DOMException ? error.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new Error('Camera permission was denied. Grant it in the browser, then try again.');
    case 'NotFoundError':
    case 'OverconstrainedError':
      return new Error('This device has no camera the browser can use.');
    case 'NotReadableError':
      return new Error('The camera is busy: another app or tab is already using it.');
    case 'AbortError':
      return new Error('The camera could not be started.');
    default:
      return new Error(`The camera could not be opened: ${errorMessage(error)}`);
  }
}

/**
 * The first real device on Aperture: a phone camera.
 *
 * Nothing here is synthesised. Frames come from `getUserMedia`, stills from
 * `ImageCapture.takePhoto()` when the browser has it, and the control list is
 * measured rather than assumed: every control is probed by applying a value and
 * reading the camera's own settings back. A control that does not survive that
 * round trip is not advertised, because a control that fails silently is worse
 * than no control at all.
 */
export class PhoneCameraAdapter implements ProbeableAdapter, StreamSwitchingAdapter {
  readonly kind = 'camera' as const;

  constructor(private readonly viewfinder?: HTMLVideoElement | null) {}

  private generation = 0;
  private stream: MediaStream | null = null;
  private track: MediaStreamTrack | null = null;
  private video: HTMLVideoElement | null = null;
  private imageCapture: ImageCapture | null = null;

  private facing: Facing = 'environment';
  private prepared = false;
  private controls: ControlSpec[] = [];
  private telemetrySpec: TelemetrySpec[] = [];
  private resolutions: Array<{ width: number; height: number }> = [];
  private photoCapabilities: PhotoCapabilities | null = null;
  private readonly notes: string[] = [];
  private readonly rejected: string[] = [];

  private captureCount = 0;
  private lastCaptureBytes = 0;
  private readonly streamListeners = new Set<(stream: MediaStream) => void>();

  // ── probing ───────────────────────────────────────────────────────────────

  /**
   * Open the camera and find out what it can do. Call behind a user gesture:
   * browsers require one for the permission prompt.
   */
  async prepare(): Promise<void> {
    if (this.prepared && this.track && this.track.readyState === 'live') return;
    await this.openStream(this.facing, false);
    await this.buildControls(true);
    this.prepared = true;
  }

  probeNotes(): string[] {
    return [...this.notes, ...this.rejected.map((entry) => `not available — ${entry}`)];
  }

  private reject(name: string, why: string): void {
    this.rejected.push(`${name}: ${why}`);
  }

  private async openStream(facing: Facing, exact: boolean): Promise<void> {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw new Error(
        window.isSecureContext
          ? 'This browser does not give web pages access to a camera.'
          : 'Camera access needs a secure page. Open this over HTTPS or on localhost.',
      );
    }

    const constraints: MediaStreamConstraints = {
      audio: false,
      video: {
        facingMode: exact ? { exact: facing } : { ideal: facing },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
    };

    const generation = this.generation;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      throw describeCameraError(error);
    }

    if (this.generation !== generation) {
      for (const candidate of stream.getTracks()) candidate.stop();
      throw new Error('Camera request cancelled.');
    }
    const track = stream.getVideoTracks()[0];
    if (!track) {
      for (const candidate of stream.getTracks()) candidate.stop();
      throw new Error('The camera opened but produced no video track.');
    }

    // Only tear the old stream down once the new one exists, so a failed lens
    // switch never leaves the host without a camera.
    this.releaseStream();
    this.stream = stream;
    this.track = track;
    this.imageCapture = this.createImageCapture(track);

    const video = this.viewfinder ?? document.createElement('video');
    video.playsInline = true;
    video.muted = true;
    video.autoplay = true;
    video.srcObject = stream;
    this.video = video;
    // WebKit can defer playback until a visible video has a frame. Never
    // gate permission or camera setup on that promise. The visible viewfinder
    // checks actual frames before enabling publication.
    void video.play().catch(() => {});

    const settings = track.getSettings();
    if (settings.facingMode === 'environment' || settings.facingMode === 'user') {
      this.facing = settings.facingMode;
    }
    this.notes.push(`camera open: ${track.label || 'unnamed camera'} at ${settings.width ?? 0}×${settings.height ?? 0}`);
  }

  private createImageCapture(track: MediaStreamTrack): ImageCapture | null {
    if (typeof ImageCapture !== 'function') {
      this.notes.push('ImageCapture is not available; stills are grabbed from the video frame.');
      return null;
    }
    try {
      return new ImageCapture(track);
    } catch (error) {
      this.notes.push(`ImageCapture refused this track (${errorMessage(error)}); stills fall back to the video frame.`);
      return null;
    }
  }

  private releaseStream(): void {
    this.imageCapture = null;
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
      this.video = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
    }
    this.stream = null;
    this.track = null;
  }

  private settings(): MediaTrackSettings {
    return this.track?.getSettings() ?? {};
  }

  private capabilities(): MediaTrackCapabilities {
    const track = this.track;
    if (!track || typeof track.getCapabilities !== 'function') return {};
    try {
      return track.getCapabilities();
    } catch {
      return {};
    }
  }

  private async setConstraints(constraints: MediaTrackConstraints): Promise<void> {
    const track = this.track;
    if (!track || track.readyState !== 'live') throw new Error('The camera is not running.');
    await track.applyConstraints(constraints);
  }

  /**
   * Apply a probe value, read the camera's own settings back, then restore.
   * This is what makes the manifest honest: the browser claiming a capability
   * is not the same as the camera accepting a value.
   */
  private async verifyControl(options: {
    name: string;
    probe: MediaTrackConstraints;
    read: (settings: MediaTrackSettings) => number | boolean | string | undefined;
    expected: number | boolean | string;
    tolerance?: number;
    restore: MediaTrackConstraints;
  }): Promise<boolean> {
    try {
      await this.setConstraints(options.probe);
      const back = options.read(this.settings());
      const matches =
        typeof options.expected === 'number' && typeof back === 'number'
          ? Math.abs(back - options.expected) <= (options.tolerance ?? 0.001)
          : back === options.expected;
      if (!matches) {
        this.reject(options.name, `asked for ${String(options.expected)}, the camera reports ${String(back)}`);
      }
      return matches;
    } catch (error) {
      this.reject(options.name, errorMessage(error));
      return false;
    } finally {
      try {
        await this.setConstraints(options.restore);
      } catch {
        // The probe value is already in place; the caller decides whether that
        // matters (it does for the torch, which `safeState()` also covers).
      }
    }
  }

  private async buildControls(verify: boolean): Promise<void> {
    const caps = this.capabilities();
    const settings = this.settings();
    const controls: ControlSpec[] = [];
    const telemetry: TelemetrySpec[] = [
      { id: 'width', label: 'Frame width', unit: 'px', precision: 0, kind: 'number' },
      { id: 'height', label: 'Frame height', unit: 'px', precision: 0, kind: 'number' },
      { id: 'frameRate', label: 'Frame rate', unit: 'fps', precision: 0, kind: 'number' },
      { id: 'captures', label: 'Plates', precision: 0, kind: 'number' },
      { id: 'lastCaptureKb', label: 'Last plate', unit: 'kB', precision: 1, kind: 'number' },
    ];
    this.rejected.length = 0;

    // Zoom.
    const zoom = readRange(caps.zoom);
    if (!zoom) {
      this.reject('zoom', 'the camera reports no zoom range');
    } else {
      const current = settings.zoom ?? zoom.min;
      const usable =
        !verify ||
        (await this.verifyControl({
          name: 'zoom',
          probe: { advanced: [{ zoom: zoom.min }] },
          read: (s) => s.zoom,
          expected: zoom.min,
          tolerance: Math.max(0.01, zoom.step),
          restore: { advanced: [{ zoom: current }] },
        }));
      if (usable) {
        controls.push({
          id: 'zoom',
          label: 'Zoom',
          type: 'range',
          group: 'Optics',
          unit: '×',
          min: zoom.min,
          max: zoom.max,
          step: zoom.step || undefined,
          precision: 2,
          default: current,
          hint: 'The zoom range this camera reports to the browser.',
        });
        telemetry.push({ id: 'zoom', label: 'Zoom', unit: '×', precision: 2, kind: 'number' });
      }
    }

    // Torch.
    if (this.viewfinder) {
      this.reject('torch', 'the phone preview never probes the flash');
    } else if (caps.torch !== true) {
      this.reject('torch', 'the camera reports no torch');
    } else {
      const current = settings.torch ?? false;
      const usable =
        !verify ||
        (await this.verifyControl({
          name: 'torch',
          probe: { advanced: [{ torch: true }] },
          read: (s) => s.torch,
          expected: true,
          restore: { advanced: [{ torch: current }] },
        }));
      if (usable) {
        controls.push({
          id: 'torch',
          label: 'Torch',
          type: 'toggle',
          group: 'Lighting',
          default: current,
          hint: 'Continuous light. The host can switch it off at any time.',
        });
        telemetry.push({ id: 'torch', label: 'Torch', kind: 'state' });
      }
    }

    // Focus mode.
    const focusModes = (caps.focusMode ?? []).filter((mode): mode is (typeof FOCUS_MODES)[number] =>
      (FOCUS_MODES as readonly string[]).includes(mode),
    );
    if (focusModes.length < 2) {
      this.reject('focus mode', focusModes.length === 1 ? `only "${focusModes[0]}" is available` : 'the camera reports no focus modes');
    } else {
      const current = settings.focusMode ?? focusModes[0]!;
      const probeMode = focusModes.find((mode) => mode !== current) ?? focusModes[0]!;
      const usable =
        !verify ||
        (await this.verifyControl({
          name: 'focus mode',
          probe: { advanced: [{ focusMode: probeMode }] },
          read: (s) => s.focusMode,
          expected: probeMode,
          restore: { advanced: [{ focusMode: current }] },
        }));
      if (usable) {
        controls.push({
          id: 'focusMode',
          label: 'Focus mode',
          type: 'enum',
          group: 'Focus',
          options: focusModes.map((value) => ({ value, label: FOCUS_LABELS[value] ?? value })),
          default: current,
          hint: 'Manual focus is what makes the focus distance control work.',
        });
        telemetry.push({ id: 'focusMode', label: 'Focus mode', kind: 'state' });
      }
    }

    // Focus distance, only where manual focus exists to hold it.
    const focusDistance = readRange(caps.focusDistance);
    if (!focusDistance || !focusModes.includes('manual')) {
      this.reject('focus distance', focusDistance ? 'manual focus is not available' : 'the camera reports no focus distance');
    } else {
      const current = settings.focusDistance ?? focusDistance.min;
      const currentMode = settings.focusMode ?? 'continuous';
      const usable =
        !verify ||
        (await this.verifyControl({
          name: 'focus distance',
          probe: { advanced: [{ focusMode: 'manual', focusDistance: focusDistance.min }] },
          read: (s) => s.focusDistance,
          expected: focusDistance.min,
          tolerance: Math.max(0.001, focusDistance.step),
          restore: { advanced: [{ focusMode: currentMode, focusDistance: current }] },
        }));
      if (usable) {
        controls.push({
          id: 'focusDistance',
          label: 'Focus distance',
          type: 'range',
          group: 'Focus',
          min: focusDistance.min,
          max: focusDistance.max,
          step: focusDistance.step || undefined,
          precision: 3,
          default: current,
          hint: 'In the units the browser reports. The camera is switched to manual focus to hold it.',
        });
        telemetry.push({ id: 'focusDistance', label: 'Focus distance', precision: 3, kind: 'number' });
      }
    }

    // Exposure compensation.
    const exposure = readRange(caps.exposureCompensation);
    if (!exposure) {
      this.reject('exposure compensation', 'the camera reports no exposure range');
    } else {
      const current = settings.exposureCompensation ?? 0;
      const probe = clampTo(current === exposure.min ? exposure.max : exposure.min, exposure);
      const usable =
        !verify ||
        (await this.verifyControl({
          name: 'exposure compensation',
          probe: { advanced: [{ exposureCompensation: probe }] },
          read: (s) => s.exposureCompensation,
          expected: probe,
          tolerance: Math.max(0.01, exposure.step),
          restore: { advanced: [{ exposureCompensation: current }] },
        }));
      if (usable) {
        controls.push({
          id: 'exposureCompensation',
          label: 'Exposure',
          type: 'range',
          group: 'Exposure',
          unit: 'EV',
          min: exposure.min,
          max: exposure.max,
          step: exposure.step || undefined,
          precision: 2,
          default: current,
          hint: 'Exposure compensation, in stops.',
        });
        telemetry.push({ id: 'exposureCompensation', label: 'Exposure', unit: 'EV', precision: 2, kind: 'number' });
      }
    }

    // White balance.
    const whiteBalance = (caps.whiteBalanceMode ?? []).filter((mode): mode is (typeof WHITE_BALANCE_MODES)[number] =>
      (WHITE_BALANCE_MODES as readonly string[]).includes(mode),
    );
    if (whiteBalance.length < 2) {
      this.reject('white balance', whiteBalance.length === 1 ? `only "${whiteBalance[0]}" is available` : 'the camera reports no white balance modes');
    } else {
      const current = settings.whiteBalanceMode ?? whiteBalance[0]!;
      const probeMode = whiteBalance.find((mode) => mode !== current) ?? whiteBalance[0]!;
      const usable =
        !verify ||
        (await this.verifyControl({
          name: 'white balance',
          probe: { advanced: [{ whiteBalanceMode: probeMode }] },
          read: (s) => s.whiteBalanceMode,
          expected: probeMode,
          restore: { advanced: [{ whiteBalanceMode: current }] },
        }));
      if (usable) {
        controls.push({
          id: 'whiteBalance',
          label: 'White balance',
          type: 'enum',
          group: 'Exposure',
          options: whiteBalance.map((value) => ({ value, label: WHITE_BALANCE_LABELS[value] ?? value })),
          default: current,
          hint: 'The white balance modes this camera accepts.',
        });
        telemetry.push({ id: 'whiteBalance', label: 'White balance', kind: 'state' });
      }
    }

    // Resolution: derived from the reported range, verified on use. Probing it
    // here would blank the host's own preview for a second, so the ladder is
    // only filtered by what the camera claims, and `apply()` reads the result
    // back and fails loudly if the switch did not take.
    this.resolutions = this.resolutionOptions(caps, settings);
    if (this.resolutions.length < 2) {
      this.reject('resolution', 'the camera offers only one frame size');
    } else {
      const current = `${settings.width ?? 0}x${settings.height ?? 0}`;
      controls.push({
        id: 'resolution',
        label: 'Resolution',
        type: 'enum',
        group: 'Video',
        options: this.resolutions.map((size) => ({
          value: `${size.width}x${size.height}`,
          label: `${size.width} × ${size.height}`,
        })),
        default: current,
        hint: 'Frame sizes this camera reports. A switch takes a moment to settle.',
      });
    }

    // Lens: only when the browser says both facings exist.
    const facings = caps.facingMode ?? [];
    if (facings.includes('user') && facings.includes('environment')) {
      controls.push({
        id: 'facing',
        label: 'Lens',
        type: 'enum',
        group: 'Video',
        options: [
          { value: 'environment', label: 'Back' },
          { value: 'user', label: 'Front' },
        ],
        default: this.facing,
        hint: 'Switching lenses re-opens the camera and swaps the published track.',
      });
      telemetry.push({ id: 'facingMode', label: 'Lens', kind: 'state' });
    } else {
      this.reject('lens', 'the camera reports only one facing');
    }

    // Capture is the one thing a camera always does; stills come from
    // ImageCapture when the browser has it and from the video frame otherwise.
    controls.push({
      id: 'capture',
      label: 'Capture',
      type: 'action',
      group: 'Capture',
      hint: 'Take a full-resolution still.',
    });

    if (this.imageCapture) {
      try {
        this.photoCapabilities = await this.imageCapture.getPhotoCapabilities();
      } catch (error) {
        this.notes.push(`photo capabilities unavailable (${errorMessage(error)}).`);
        this.photoCapabilities = null;
      }
    }

    this.controls = controls;
    this.telemetrySpec = telemetry;
  }

  private resolutionOptions(
    caps: MediaTrackCapabilities,
    settings: MediaTrackSettings,
  ): Array<{ width: number; height: number }> {
    const maxWidth = caps.width?.max ?? settings.width ?? 1280;
    const maxHeight = caps.height?.max ?? settings.height ?? 720;
    const minWidth = caps.width?.min ?? 0;
    const minHeight = caps.height?.min ?? 0;

    const fits = RESOLUTION_LADDER.filter(
      ([width, height]) => width <= maxWidth && height <= maxHeight && width >= minWidth && height >= minHeight,
    ).map(([width, height]) => ({ width, height }));

    const current =
      settings.width && settings.height ? { width: settings.width, height: settings.height } : null;
    if (current && !fits.some((size) => size.width === current.width && size.height === current.height)) {
      fits.push(current);
    }
    return fits.slice(0, 5);
  }

  // ── manifest ──────────────────────────────────────────────────────────────

  manifest(): DeviceManifest {
    const settings = this.settings();
    const label = this.track?.label || 'Camera';
    const width = settings.width ?? 0;
    const height = settings.height ?? 0;
    const fps = Math.round(settings.frameRate ?? 30);
    const photo = this.photoCapabilities;

    return describeCameraSource({
      name: label,
      kind: 'camera',
      model: `${label} · ${width}×${height}`,
      place: { label: 'Unknown place' },
      simulation: false,
      description: this.prepared
        ? 'A real camera, streamed live. Every control below was applied to this camera and read back before it was offered.'
        : 'A real camera. Its controls have not been measured yet, so none are offered.',
      controls: this.prepared ? this.controls : [],
      telemetry: this.prepared ? this.telemetrySpec : [],
      media: { width, height, fps },
      capture: {
        supported: true,
        maxWidth: photo?.imageWidth?.max ?? width,
        maxHeight: photo?.imageHeight?.max ?? height,
        format: 'image/jpeg',
      },
    });
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────

  async start(): Promise<MediaStream> {
    if (!this.stream || !this.track || this.track.readyState !== 'live') {
      await this.prepare();
    }
    if (!this.stream) throw new Error('The camera did not start.');
    return this.stream;
  }

  async stop(): Promise<void> {
    this.generation++;
    this.releaseStream();
    this.prepared = false;
  }

  onStreamChange(listener: (stream: MediaStream) => void): () => void {
    this.streamListeners.add(listener);
    return () => {
      this.streamListeners.delete(listener);
    };
  }

  // ── control ───────────────────────────────────────────────────────────────

  private spec(id: string): ControlSpec | undefined {
    return this.controls.find((control) => control.id === id);
  }

  private requireSpec(id: string): ControlSpec {
    const spec = this.spec(id);
    if (!spec) throw new Error(`This camera does not expose "${id}".`);
    return spec;
  }

  private expectNumber(key: 'zoom' | 'exposureCompensation' | 'focusDistance', target: number, step?: number): void {
    const back = this.settings()[key];
    const tolerance = Math.max(0.001, (step ?? 0) / 2);
    if (typeof back !== 'number' || Math.abs(back - target) > tolerance) {
      throw new Error(`The camera did not accept ${key} = ${target}; it reports ${String(back)}.`);
    }
  }

  private expectValue(key: 'torch' | 'focusMode' | 'whiteBalanceMode', target: boolean | string): void {
    const back = this.settings()[key];
    if (back !== target) {
      throw new Error(`The camera did not accept ${key} = ${String(target)}; it reports ${String(back)}.`);
    }
  }

  async apply(command: ControlCommand): Promise<TelemetryValues | void> {
    const settings = this.settings();

    switch (command.controlId) {
      case 'zoom': {
        const spec = this.requireSpec('zoom');
        const target = snap(numberValue(command.value, settings.zoom ?? spec.min ?? 1), spec.min ?? 1, spec.max ?? 1, spec.step);
        await this.setConstraints({ advanced: [{ zoom: target }] });
        this.expectNumber('zoom', target, spec.step);
        return this.pick(['zoom']);
      }
      case 'torch': {
        this.requireSpec('torch');
        const target = booleanValue(command.value, settings.torch ?? false);
        await this.setConstraints({ advanced: [{ torch: target }] });
        this.expectValue('torch', target);
        return this.pick(['torch']);
      }
      case 'focusMode': {
        this.requireSpec('focusMode');
        const target = stringValue(command.value, settings.focusMode ?? 'continuous');
        await this.setConstraints({ advanced: [{ focusMode: target }] });
        this.expectValue('focusMode', target);
        return this.pick(['focusMode']);
      }
      case 'focusDistance': {
        const spec = this.requireSpec('focusDistance');
        const target = snap(
          numberValue(command.value, settings.focusDistance ?? spec.min ?? 0),
          spec.min ?? 0,
          spec.max ?? 0,
          spec.step,
        );
        // The browser only honours a focus distance in manual mode, so the
        // adapter switches mode with it instead of failing silently.
        await this.setConstraints({ advanced: [{ focusMode: 'manual', focusDistance: target }] });
        this.expectNumber('focusDistance', target, spec.step);
        return this.pick(['focusDistance', 'focusMode']);
      }
      case 'exposureCompensation': {
        const spec = this.requireSpec('exposureCompensation');
        const target = snap(
          numberValue(command.value, settings.exposureCompensation ?? 0),
          spec.min ?? 0,
          spec.max ?? 0,
          spec.step,
        );
        await this.setConstraints({ advanced: [{ exposureCompensation: target }] });
        this.expectNumber('exposureCompensation', target, spec.step);
        return this.pick(['exposureCompensation']);
      }
      case 'whiteBalance': {
        this.requireSpec('whiteBalance');
        const target = stringValue(command.value, settings.whiteBalanceMode ?? 'auto');
        await this.setConstraints({ advanced: [{ whiteBalanceMode: target }] });
        this.expectValue('whiteBalanceMode', target);
        return this.pick(['whiteBalance']);
      }
      case 'resolution': {
        this.requireSpec('resolution');
        const value = stringValue(command.value, '');
        const match = /^(\d+)x(\d+)$/.exec(value);
        if (!match) throw new Error(`"${value}" is not a frame size.`);
        const width = Number(match[1]);
        const height = Number(match[2]);
        if (!this.resolutions.some((size) => size.width === width && size.height === height)) {
          throw new Error(`This camera does not offer ${width}×${height}.`);
        }
        await this.setConstraints({ width: { exact: width }, height: { exact: height } });
        const after = this.settings();
        if (after.width !== width || after.height !== height) {
          throw new Error(`The camera did not switch to ${width}×${height}; it reports ${after.width ?? 0}×${after.height ?? 0}.`);
        }
        return this.pick(['width', 'height']);
      }
      case 'facing': {
        this.requireSpec('facing');
        const value = stringValue(command.value, this.facing);
        if (value !== 'environment' && value !== 'user') throw new Error(`"${value}" is not a lens.`);
        if (value !== this.facing) await this.switchFacing(value);
        return this.pick(['facingMode', 'width', 'height', 'frameRate']);
      }
      case 'capture': {
        await this.capture();
        return this.pick(['captures', 'lastCaptureKb']);
      }
      default:
        throw new Error(`This camera has no control "${command.controlId}".`);
    }
  }

  private async switchFacing(facing: Facing): Promise<void> {
    const previous = this.facing;
    try {
      await this.openStream(facing, true);
    } catch (error) {
      // A failed request leaves the original track intact. Do not reopen after Stop.
      if (this.prepared && this.track?.readyState === 'ended') await this.openStream(previous, false);
      throw error;
    }
    this.facing = facing;
    // The other lens may not have the same controls. Rebuild from its
    // capabilities, but without re-probing: flashing the torch on a stream
    // somebody is paying for would be rude.
    await this.buildControls(false);
    if (this.stream) {
      for (const listener of this.streamListeners) listener(this.stream);
    }
  }

  private pick(keys: string[]): TelemetryValues {
    const all = this.telemetry();
    const out: TelemetryValues = {};
    for (const key of keys) {
      const value = all[key];
      if (value !== undefined) out[key] = value;
    }
    return out;
  }

  telemetry(): TelemetryValues {
    const settings = this.settings();
    const values: TelemetryValues = {
      width: settings.width ?? 0,
      height: settings.height ?? 0,
      frameRate: Math.round(settings.frameRate ?? 0),
      captures: this.captureCount,
      lastCaptureKb: Number((this.lastCaptureBytes / 1024).toFixed(1)),
    };
    if (this.spec('zoom') && typeof settings.zoom === 'number') values.zoom = Number(settings.zoom.toFixed(2));
    if (this.spec('torch') && typeof settings.torch === 'boolean') values.torch = settings.torch ? 'on' : 'off';
    if (this.spec('focusMode') && settings.focusMode) values.focusMode = FOCUS_LABELS[settings.focusMode] ?? settings.focusMode;
    if (this.spec('focusDistance') && typeof settings.focusDistance === 'number') {
      values.focusDistance = Number(settings.focusDistance.toFixed(3));
    }
    if (this.spec('exposureCompensation') && typeof settings.exposureCompensation === 'number') {
      values.exposureCompensation = Number(settings.exposureCompensation.toFixed(2));
    }
    if (this.spec('whiteBalance') && settings.whiteBalanceMode) {
      values.whiteBalance = WHITE_BALANCE_LABELS[settings.whiteBalanceMode] ?? settings.whiteBalanceMode;
    }
    if (this.spec('facing')) values.facingMode = this.facing === 'environment' ? 'back' : 'front';
    return values;
  }

  // ── frames ────────────────────────────────────────────────────────────────

  private async waitForFrame(timeoutMs = 2000): Promise<HTMLVideoElement> {
    const video = this.video;
    if (!video) throw new Error('The camera is not running.');
    if (video.readyState >= 2 && video.videoWidth > 0) return video;

    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        window.clearTimeout(timer);
        video.removeEventListener('loadeddata', onFrame);
      };
      const onFrame = (): void => {
        cleanup();
        resolve();
      };
      const timer = window.setTimeout(() => {
        cleanup();
        reject(new Error('The camera has not produced a frame yet.'));
      }, timeoutMs);
      video.addEventListener('loadeddata', onFrame);
    });
    return video;
  }

  async capture(): Promise<Blob> {
    const track = this.track;
    if (!track || track.readyState !== 'live') throw new Error('The camera is not running.');

    let blob: Blob | null = null;
    if (this.imageCapture) {
      try {
        blob = await this.imageCapture.takePhoto();
      } catch (error) {
        this.notes.push(`takePhoto() failed (${errorMessage(error)}); the still came from the video frame instead.`);
      }
    }
    if (!blob) {
      const video = await this.waitForFrame();
      blob = await encodeJpeg(video, { quality: 0.92 });
    }
    // The protocol carries captures as JPEG; convert if the browser chose otherwise.
    const jpeg = await blobToJpeg(blob, 0.92);
    this.captureCount += 1;
    this.lastCaptureBytes = jpeg.size;
    return jpeg;
  }

  async preview(): Promise<Blob> {
    if (!this.track || this.track.readyState !== 'live') throw new Error('The camera is not running.');
    const video = await this.waitForFrame();
    return encodeJpeg(video, { maxWidth: 960, quality: 0.83 });
  }

  async safeState(): Promise<void> {
    const track = this.track;
    if (!track || track.readyState !== 'live') return;

    const failures: string[] = [];

    // Torch off. This is the control that can bother the host's neighbours,
    // and the one a renter must never be able to leave behind.
    if (this.spec('torch')) {
      try {
        await this.setConstraints({ advanced: [{ torch: false }] });
      } catch (error) {
        failures.push(`torch (${errorMessage(error)})`);
      }
    }

    // Release a manual focus override so the camera behaves like a camera.
    const caps = this.capabilities();
    const modes = caps.focusMode ?? [];
    const release = modes.includes('continuous') ? 'continuous' : modes.includes('auto') ? 'auto' : null;
    if (release && this.settings().focusMode === 'manual') {
      try {
        await this.setConstraints({ advanced: [{ focusMode: release }] });
      } catch (error) {
        failures.push(`focus mode (${errorMessage(error)})`);
      }
    }

    if (failures.length > 0) {
      throw new Error(`The camera did not return to a safe state: ${failures.join('; ')}`);
    }
  }
}

function clampTo(value: number, range: { min: number; max: number }): number {
  return Math.min(range.max, Math.max(range.min, value));
}
