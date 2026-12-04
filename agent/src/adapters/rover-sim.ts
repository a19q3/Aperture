import type { ControlCommand, ControlSpec, TelemetrySpec, TelemetryValues } from '@aperture/shared';
import { CanvasSimAdapter, type SimDescription } from './canvas-sim.js';
import { booleanValue, clamp, numberValue, snap, wrapDegrees, xyValue } from './values.js';

const DEG = Math.PI / 180;

/** The arena is 24 m × 15 m and the frame shows 9.6 m × 5.4 m at 1 cm per pixel. */
const WORLD_W = 2400;
const WORLD_H = 1500;
const ROVER_RADIUS = 26;
const MAX_SPEED_CM_S = 120;
const TURN_DEG_PER_S = 90;
/** The arm reaches this far, in centimetres. */
const REACH_CM = 60;

/** Battery drain in percent per second. */
const IDLE_DRAIN = 0.006;
const DRIVE_DRAIN = 0.2;
const LIGHT_DRAIN = 0.04;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Pillar {
  x: number;
  y: number;
  r: number;
}

interface SampleSite {
  label: string;
  x: number;
  y: number;
  collected: boolean;
}

const BLOCKS: Rect[] = [
  { x: 500, y: 500, w: 320, h: 140 },
  { x: 1450, y: 250, w: 160, h: 420 },
  { x: 850, y: 1050, w: 420, h: 140 },
  { x: 1950, y: 850, w: 220, h: 220 },
  { x: 250, y: 900, w: 200, h: 180 },
];

const PILLARS: Pillar[] = [
  { x: 1300, y: 650, r: 70 },
  { x: 700, y: 250, r: 55 },
  { x: 2050, y: 350, r: 60 },
  { x: 1600, y: 1200, r: 65 },
];

function initialSites(): SampleSite[] {
  return [
    { label: 'S1', x: 300, y: 300, collected: false },
    { label: 'S2', x: 1200, y: 250, collected: false },
    { label: 'S3', x: 2100, y: 600, collected: false },
    { label: 'S4', x: 700, y: 1250, collected: false },
    { label: 'S5', x: 1800, y: 1250, collected: false },
  ];
}

/**
 * A top-down rover in an arena with obstacles and sample sites.
 *
 * The stick is a real stick: a drive command sets the throttle and the rover
 * keeps going until the renter centres it, the battery runs out, or the host
 * stops it. That is why `safeState()` matters here — it is the only thing that
 * guarantees the motors are off when a lease ends.
 */
export class RoverSimAdapter extends CanvasSimAdapter {
  readonly kind = 'robot' as const;

  private x = 1200;
  private y = 800;
  private heading = 0;
  private drive = { x: 0, y: 0 };
  private speedPct = 60;
  private headlights = false;
  private battery = 100;
  private samples = 0;
  private odometerCm = 0;
  private blocked = false;
  private lastSample = 'none yet';
  private readonly sites = initialSites();

  constructor() {
    super(960, 540, 15);
  }

  protected describe(): SimDescription {
    const controls: ControlSpec[] = [
      {
        id: 'drive',
        label: 'Drive',
        type: 'xy',
        group: 'Motion',
        min: -1,
        max: 1,
        step: 0.05,
        precision: 2,
        axes: [{ label: 'Turn' }, { label: 'Throttle' }],
        critical: true,
        hint: 'Skid-steer: x turns, y drives. The rover keeps moving until you centre the stick or the host stops it.',
      },
      {
        id: 'speed',
        label: 'Top speed',
        type: 'range',
        group: 'Motion',
        unit: '%',
        min: 0,
        max: 100,
        step: 1,
        precision: 0,
        default: 60,
        hint: '100% is 1.2 m/s.',
      },
      {
        id: 'headlights',
        label: 'Headlights',
        type: 'toggle',
        group: 'Lighting',
        default: false,
        hint: 'Lights cost battery.',
      },
      {
        id: 'sample',
        label: 'Sample',
        type: 'action',
        group: 'Sampling',
        hint: 'Collect the sample within 0.6 m. Out of reach does nothing.',
      },
      this.captureControl(),
    ];

    const telemetry: TelemetrySpec[] = [
      { id: 'x', label: 'Position X', unit: 'm', precision: 2, kind: 'number' },
      { id: 'y', label: 'Position Y', unit: 'm', precision: 2, kind: 'number' },
      { id: 'heading', label: 'Heading', unit: '°', precision: 0, kind: 'number' },
      { id: 'speed', label: 'Speed', unit: 'm/s', precision: 2, kind: 'number' },
      { id: 'battery', label: 'Battery', unit: '%', precision: 1, kind: 'number' },
      { id: 'nearestSample', label: 'Nearest sample', unit: 'm', precision: 2, kind: 'number' },
      { id: 'samples', label: 'Samples', precision: 0, kind: 'number' },
      { id: 'state', label: 'State', kind: 'state' },
      { id: 'headlights', label: 'Headlights', kind: 'state' },
      { id: 'sample', label: 'Last sample', kind: 'text' },
      { id: 'captures', label: 'Plates', precision: 0, kind: 'number' },
    ];

    return {
      model: 'Rover (simulation)',
      description:
        'A software rover in a 24 m × 15 m test arena with obstacles and five sample sites. Drive it, light it, sample what is within reach, and keep a plate of what the camera sees.',
      controls,
      telemetry,
    };
  }

  async apply(command: ControlCommand): Promise<TelemetryValues | void> {
    switch (command.controlId) {
      case 'drive': {
        const stick = xyValue(command.value, { x: 0, y: 0 });
        this.drive = { x: snap(stick.x, -1, 1, 0.05), y: snap(stick.y, -1, 1, 0.05) };
        return this.pick(['state', 'speed']);
      }
      case 'speed':
        this.speedPct = snap(numberValue(command.value, this.speedPct), 0, 100, 1);
        return this.pick(['speed']);
      case 'headlights':
        this.headlights = booleanValue(command.value, this.headlights);
        return this.pick(['headlights']);
      case 'sample': {
        const nearest = this.nearestSite();
        if (!nearest) {
          this.lastSample = 'no samples left';
        } else if (nearest.site.collected) {
          this.lastSample = 'all samples collected';
        } else if (nearest.distance > REACH_CM) {
          this.lastSample = `${nearest.site.label} out of reach`;
        } else {
          nearest.site.collected = true;
          this.samples += 1;
          this.lastSample = `${nearest.site.label} collected`;
        }
        return this.pick(['samples', 'nearestSample', 'sample']);
      }
      case 'capture':
        await this.capture();
        return this.pick(['captures']);
      default:
        throw new Error(`This rover has no control "${command.controlId}".`);
    }
  }

  telemetry(): TelemetryValues {
    return {
      x: Number((this.x / 100).toFixed(2)),
      y: Number((this.y / 100).toFixed(2)),
      heading: Math.round(this.heading),
      speed: Number((this.velocityCmPerSecond() / 100).toFixed(2)),
      battery: Number(this.battery.toFixed(1)),
      nearestSample: Number(((this.nearestSite()?.distance ?? 0) / 100).toFixed(2)),
      samples: this.samples,
      state: this.motionState(),
      headlights: this.headlights ? 'on' : 'off',
      sample: this.lastSample,
      captures: this.capturesTaken(),
    };
  }

  async safeState(): Promise<void> {
    // Motors off, lights off. Nothing else on this machine can hurt anyone,
    // and the battery is left as it is: it is a fact about the rover, not a
    // control the renter left behind.
    this.drive = { x: 0, y: 0 };
    this.headlights = false;
    this.blocked = false;
  }

  // ── model ─────────────────────────────────────────────────────────────────

  private velocityCmPerSecond(): number {
    if (this.battery <= 0) return 0;
    return this.drive.y * MAX_SPEED_CM_S * (this.speedPct / 100);
  }

  private motionState(): string {
    if (this.battery <= 0) return 'depleted';
    if (this.blocked) return 'blocked';
    return this.velocityCmPerSecond() !== 0 || this.drive.x !== 0 ? 'driving' : 'idle';
  }

  /**
   * Nearest sample site that has not been collected yet. When everything has
   * been collected the nearest site of any kind is reported instead, so the
   * readout stays a distance rather than becoming a sentinel value.
   */
  private nearestSite(): { site: SampleSite; distance: number } | null {
    let best: { site: SampleSite; distance: number } | null = null;
    for (const site of this.sites) {
      if (site.collected && this.sites.some((other) => !other.collected)) continue;
      const distance = Math.hypot(site.x - this.x, site.y - this.y);
      if (!best || distance < best.distance) best = { site, distance };
    }
    return best;
  }

  private collides(x: number, y: number): boolean {
    if (x < ROVER_RADIUS || y < ROVER_RADIUS || x > WORLD_W - ROVER_RADIUS || y > WORLD_H - ROVER_RADIUS) return true;
    for (const block of BLOCKS) {
      const nearestX = clamp(x, block.x, block.x + block.w);
      const nearestY = clamp(y, block.y, block.y + block.h);
      if (Math.hypot(x - nearestX, y - nearestY) < ROVER_RADIUS) return true;
    }
    for (const pillar of PILLARS) {
      if (Math.hypot(x - pillar.x, y - pillar.y) < ROVER_RADIUS + pillar.r) return true;
    }
    return false;
  }

  private step(dt: number): void {
    if (dt <= 0) return;
    const powered = this.battery > 0;
    const turn = powered ? this.drive.x : 0;
    this.heading = wrapDegrees(this.heading + turn * TURN_DEG_PER_S * dt);

    const velocity = this.velocityCmPerSecond();
    this.blocked = false;
    if (velocity !== 0) {
      const rad = this.heading * DEG;
      const nx = this.x + Math.sin(rad) * velocity * dt;
      const ny = this.y - Math.cos(rad) * velocity * dt;
      if (this.collides(nx, ny)) {
        this.blocked = true;
      } else {
        this.x = nx;
        this.y = ny;
        this.odometerCm += Math.abs(velocity) * dt;
      }
    }

    const drain =
      IDLE_DRAIN + DRIVE_DRAIN * (Math.abs(velocity) / MAX_SPEED_CM_S) + (this.headlights ? LIGHT_DRAIN : 0);
    this.battery = Math.max(0, this.battery - drain * dt);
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

  // ── rendering ─────────────────────────────────────────────────────────────

  protected render(dt: number, _now: number): void {
    this.step(dt);
    const ctx = this.ctx;
    const { width, height } = this;

    // The camera follows the rover and stops at the arena wall.
    const camX = clamp(this.x - width / 2, 0, WORLD_W - width);
    const camY = clamp(this.y - height / 2, 0, WORLD_H - height);

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#08080A';
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.translate(-camX, -camY);

    ctx.fillStyle = '#111216';
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    this.drawGrid();
    this.drawObstacles();
    this.drawSites();

    if (this.headlights) this.drawHeadlightCone();
    this.drawRover();

    ctx.restore();

    this.drawScaleBar();
  }

  private drawGrid(): void {
    const ctx = this.ctx;
    ctx.lineWidth = 1;
    for (let x = 0; x <= WORLD_W; x += 100) {
      ctx.strokeStyle = x % 500 === 0 ? 'rgba(237, 235, 230, 0.13)' : 'rgba(237, 235, 230, 0.05)';
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, WORLD_H);
      ctx.stroke();
    }
    for (let y = 0; y <= WORLD_H; y += 100) {
      ctx.strokeStyle = y % 500 === 0 ? 'rgba(237, 235, 230, 0.13)' : 'rgba(237, 235, 230, 0.05)';
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(WORLD_W, y + 0.5);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(237, 235, 230, 0.4)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, WORLD_W - 2, WORLD_H - 2);
  }

  private drawObstacles(): void {
    const ctx = this.ctx;
    for (const block of BLOCKS) {
      ctx.fillStyle = '#1C1D22';
      ctx.fillRect(block.x, block.y, block.w, block.h);
      // Hatching marks a solid object, the way a floor plan does.
      ctx.save();
      ctx.beginPath();
      ctx.rect(block.x, block.y, block.w, block.h);
      ctx.clip();
      ctx.strokeStyle = 'rgba(237, 235, 230, 0.1)';
      ctx.lineWidth = 1;
      for (let offset = -block.h; offset < block.w; offset += 12) {
        ctx.beginPath();
        ctx.moveTo(block.x + offset, block.y);
        ctx.lineTo(block.x + offset + block.h, block.y + block.h);
        ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = 'rgba(237, 235, 230, 0.42)';
      ctx.lineWidth = 1;
      ctx.strokeRect(block.x + 0.5, block.y + 0.5, block.w - 1, block.h - 1);
    }

    for (const pillar of PILLARS) {
      ctx.fillStyle = '#1C1D22';
      ctx.beginPath();
      ctx.arc(pillar.x, pillar.y, pillar.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(237, 235, 230, 0.42)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(237, 235, 230, 0.12)';
      ctx.beginPath();
      ctx.moveTo(pillar.x - pillar.r * 0.7, pillar.y - pillar.r * 0.7);
      ctx.lineTo(pillar.x + pillar.r * 0.7, pillar.y + pillar.r * 0.7);
      ctx.moveTo(pillar.x + pillar.r * 0.7, pillar.y - pillar.r * 0.7);
      ctx.lineTo(pillar.x - pillar.r * 0.7, pillar.y + pillar.r * 0.7);
      ctx.stroke();
    }
  }

  private drawSites(): void {
    const ctx = this.ctx;
    ctx.font = '500 12px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const site of this.sites) {
      const tone = site.collected ? 'rgba(237, 235, 230, 0.28)' : 'rgba(237, 235, 230, 0.86)';
      ctx.strokeStyle = tone;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(site.x, site.y, 30, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(site.x - 40, site.y);
      ctx.lineTo(site.x - 22, site.y);
      ctx.moveTo(site.x + 22, site.y);
      ctx.lineTo(site.x + 40, site.y);
      ctx.moveTo(site.x, site.y - 40);
      ctx.lineTo(site.x, site.y - 22);
      ctx.moveTo(site.x, site.y + 22);
      ctx.lineTo(site.x, site.y + 40);
      ctx.stroke();

      // The rock itself: a small irregular polygon, deterministic per site.
      ctx.fillStyle = site.collected ? 'rgba(237, 235, 230, 0.2)' : 'rgba(237, 235, 230, 0.6)';
      ctx.beginPath();
      const seed = site.x * 31 + site.y * 17;
      for (let i = 0; i < 7; i++) {
        const angle = (i / 7) * Math.PI * 2;
        const radius = 7 + ((Math.sin(seed + i * 2.4) + 1) / 2) * 6;
        const px = site.x + Math.cos(angle) * radius;
        const py = site.y + Math.sin(angle) * radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = tone;
      ctx.fillText(site.collected ? `${site.label} collected` : site.label, site.x + 44, site.y);
    }
  }

  private drawHeadlightCone(): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.heading * DEG);
    ctx.globalCompositeOperation = 'lighter';
    const reach = 340;
    const gradient = ctx.createRadialGradient(0, -ROVER_RADIUS, 0, 0, -ROVER_RADIUS, reach);
    gradient.addColorStop(0, 'rgba(255, 244, 214, 0.5)');
    gradient.addColorStop(0.5, 'rgba(255, 244, 214, 0.18)');
    gradient.addColorStop(1, 'rgba(255, 244, 214, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.moveTo(0, -ROVER_RADIUS);
    ctx.arc(0, -ROVER_RADIUS, reach, -Math.PI / 2 - 0.48, -Math.PI / 2 + 0.48);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawRover(): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.rotate(this.heading * DEG);

    // Wheels first, so the body sits on top of them.
    ctx.fillStyle = '#08080A';
    for (const wx of [-27, 19]) {
      for (const wy of [-26, 6]) ctx.fillRect(wx, wy, 8, 20);
    }
    ctx.fillStyle = '#EDEBE6';
    ctx.fillRect(-19, -31, 38, 62);
    ctx.fillStyle = '#0C0C0E';
    ctx.fillRect(-19, -31, 38, 3);
    // Mast and camera head, towards the front.
    ctx.beginPath();
    ctx.arc(0, -14, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(-1.5, -34, 3, 8);
    ctx.restore();
  }

  private drawScaleBar(): void {
    const ctx = this.ctx;
    const right = this.width - 24;
    const baseline = this.height - 24;
    ctx.strokeStyle = 'rgba(237, 235, 230, 0.7)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(right - 100 + 0.5, baseline);
    ctx.lineTo(right + 0.5, baseline);
    ctx.moveTo(right - 100 + 0.5, baseline - 4);
    ctx.lineTo(right - 100 + 0.5, baseline + 4);
    ctx.moveTo(right + 0.5, baseline - 4);
    ctx.lineTo(right + 0.5, baseline + 4);
    ctx.stroke();
    ctx.fillStyle = 'rgba(237, 235, 230, 0.7)';
    ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText('1 m', right, baseline - 6);
  }
}
