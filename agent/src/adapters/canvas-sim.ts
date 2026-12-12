import type { ControlCommand, ControlSpec, DeviceKind, DeviceManifest, TelemetrySpec, TelemetryValues } from '@aperture/shared';
import { burnSimulationLabel, context2d, createCanvas, encodeJpeg, warmMonoFont } from './canvas.js';
import type { DeviceAdapter } from './types.js';

export interface SimDescription {
  model: string;
  description: string;
  controls: ControlSpec[];
  telemetry: TelemetrySpec[];
}

/**
 * Shared machinery for the software instruments: one canvas, one timer, one
 * stream, and the SIMULATION stamp on every frame.
 *
 * Subclasses only implement `render()`, `describe()`, `apply()`,
 * `telemetry()` and `safeState()`. Rendering is driven by a timer rather than
 * requestAnimationFrame on purpose: a host may leave the tab in the
 * background, and rAF stops there, which would freeze the renter's video while
 * the lease is still being paid for. A timer keeps producing frames (throttled
 * by the browser, but alive).
 */
export abstract class CanvasSimAdapter implements DeviceAdapter {
  abstract readonly kind: DeviceKind;

  protected readonly canvas: HTMLCanvasElement;
  protected readonly ctx: CanvasRenderingContext2D;
  protected readonly width: number;
  protected readonly height: number;

  private stream: MediaStream | null = null;
  private timer: number | null = null;
  private lastFrameAt = 0;
  private frameCount = 0;
  private captureCount = 0;
  private lastCaptureAt = 0;

  protected constructor(width = 960, height = 540, private readonly fps = 12) {
    this.width = width;
    this.height = height;
    this.canvas = createCanvas(width, height);
    this.ctx = context2d(this.canvas);
  }

  /** Draw one frame. `dt` is seconds since the previous frame. */
  protected abstract render(dt: number, now: number): void | false;

  /** Manifest copy and the controls/telemetry this instrument exposes. */
  protected abstract describe(): SimDescription;

  /** Brightfield instruments need a dark stamp; everything else a light one. */
  protected labelTone(): 'light' | 'dark' {
    return 'light';
  }

  abstract apply(command: ControlCommand): Promise<TelemetryValues | void>;
  abstract telemetry(): TelemetryValues;
  abstract safeState(): Promise<void>;

  manifest(): DeviceManifest {
    const { model, description, controls, telemetry } = this.describe();
    return {
      name: `${model}`,
      kind: this.kind,
      model,
      place: { label: 'Simulation' },
      // Simulated instruments must be labelled as such everywhere, including
      // in the frames they produce. The stamp is drawn by `paint()`.
      simulation: true,
      description,
      controls,
      telemetry,
      media: { width: this.width, height: this.height, fps: this.fps },
      capture: { supported: true, maxWidth: this.width, maxHeight: this.height, format: 'image/jpeg' },
    };
  }

  async start(): Promise<MediaStream> {
    await warmMonoFont();
    if (!this.stream) {
      this.paint(0, performance.now());
      this.stream = this.canvas.captureStream(this.fps);
    }
    if (this.timer === null) {
      this.lastFrameAt = performance.now();
      this.timer = window.setInterval(() => this.tick(), Math.round(1000 / this.fps));
    }
    return this.stream;
  }

  async stop(): Promise<void> {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
  }

  async capture(): Promise<Blob> {
    // Repaint first: a still must show the instrument's current state, not
    // whatever the last timer tick happened to leave on the canvas.
    this.paint(0, performance.now());
    this.captureCount += 1;
    this.lastCaptureAt = Date.now();
    return encodeJpeg(this.canvas, { quality: 0.92 });
  }

  async preview(): Promise<Blob> {
    this.paint(0, performance.now());
    return encodeJpeg(this.canvas, { maxWidth: 960, quality: 0.83 });
  }

  /** Frames produced since the last start(), for the host's own diagnostics. */
  protected framesRendered(): number {
    return this.frameCount;
  }

  /** Stills taken since this adapter was created. */
  protected capturesTaken(): number {
    return this.captureCount;
  }

  /** ms epoch of the last still, or 0. */
  protected lastCaptureTime(): number {
    return this.lastCaptureAt;
  }

  /**
   * Every instrument can take a plate, so the control is defined once here
   * rather than copied into three manifests.
   */
  protected captureControl(): ControlSpec {
    return {
      id: 'capture',
      label: 'Capture',
      type: 'action',
      group: 'Capture',
      hint: 'Take a plate at full resolution.',
    };
  }

  private tick(): void {
    const now = performance.now();
    const dt = Math.min(0.5, Math.max(0, (now - this.lastFrameAt) / 1000));
    this.lastFrameAt = now;
    this.paint(dt, now);
  }

  private paint(dt: number, now: number): void {
    if (this.render(dt, now) !== false) {
      burnSimulationLabel(this.ctx, this.width, this.height, this.labelTone());
    } else {
      // A stationary plate still needs a video heartbeat. Keep the existing stamp.
      this.ctx.drawImage(this.canvas,0,0,1,1,0,0,1,1);
    }
    this.frameCount += 1;
  }
}
