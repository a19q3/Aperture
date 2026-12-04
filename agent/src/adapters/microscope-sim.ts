import type { ControlCommand, ControlSpec, TelemetrySpec, TelemetryValues } from '@aperture/shared';
import { CanvasSimAdapter, type SimDescription } from './canvas-sim.js';
import { context2d, createCanvas, hash2 } from './canvas.js';
import { clamp, numberValue, snap, stringValue, xyValue } from './values.js';

const MAGNIFICATIONS = [40, 100, 400] as const;
type Magnification = (typeof MAGNIFICATIONS)[number];

/** Field of view in millimetres across the frame, per objective. */
const FIELD_WIDTH_MM: Record<Magnification, number> = { 40: 2.0, 100: 0.8, 400: 0.2 };

/** One cell per grid square, so a 40× field holds a thousand and a 400× field a handful. */
const GRID_MM = 0.05;
const STAGE_LIMIT_MM = 10;
const STAGE_SPEED_MM_S = 1.5;
const BEST_FOCUS = 50;

interface Cell {
  x: number;
  y: number;
  radius: number;
  nucleusX: number;
  nucleusY: number;
  nucleusRadius: number;
  /** 0..1, how heavily this cell took the stain. */
  stain: number;
}

interface Fibre {
  points: Array<[number, number]>;
  widthMm: number;
}

interface Bubble {
  x: number;
  y: number;
  radius: number;
}

const FIBRES: Fibre[] = [
  { points: [[-4.2, 2.1], [-3.1, 2.9], [-1.6, 3.3]], widthMm: 0.006 },
  { points: [[2.4, -3.6], [3.3, -2.2], [3.0, -0.9]], widthMm: 0.004 },
  { points: [[-6.5, -5.0], [-5.2, -5.6], [-4.4, -5.1]], widthMm: 0.005 },
];

const BUBBLES: Bubble[] = [
  { x: 1.4, y: 1.9, radius: 0.42 },
  { x: -2.6, y: -1.2, radius: 0.28 },
  { x: 5.6, y: 4.4, radius: 0.55 },
  { x: -7.1, y: 6.2, radius: 0.35 },
];

function hash01(i: number, j: number): number {
  return hash2(i, j) / 4294967296;
}

/** Smooth value noise over the slide: it decides where the tissue is. */
function tissueDensity(x: number, y: number): number {
  const scale = 0.4;
  const fx = x * scale;
  const fy = y * scale;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const a = hash01(ix, iy);
  const b = hash01(ix + 1, iy);
  const c = hash01(ix, iy + 1);
  const d = hash01(ix + 1, iy + 1);
  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

/**
 * A brightfield microscope slide, rendered procedurally.
 *
 * The specimen is a field of stained cells whose presence comes from smooth
 * noise over the slide, plus the things that ruin a real slide: fibres, air
 * bubbles and stain precipitate. Magnification changes how much of the slide
 * is in the frame and how much detail each cell gets; focus blurs the whole
 * specimen plane, and the plane itself moves as the stage moves, so the
 * operator has to refocus after travelling — as on a real microscope.
 */
export class MicroscopeSimAdapter extends CanvasSimAdapter {
  readonly kind = 'microscope' as const;

  private readonly specimen: HTMLCanvasElement;
  private readonly specimenCtx: CanvasRenderingContext2D;
  private readonly cellCache = new Map<number, Cell | null>();

  private stageX = 0.4;
  private stageY = -0.3;
  private targetX = 0.4;
  private targetY = -0.3;
  private magnification: Magnification = 40;
  private focus = BEST_FOCUS;
  private illumination = 70;

  constructor() {
    super(960, 540, 12);
    this.specimen = createCanvas(this.width, this.height);
    this.specimenCtx = context2d(this.specimen);
  }

  protected override labelTone(): 'light' | 'dark' {
    // Brightfield: the frame is nearly white, so the stamp is ink on paper.
    return 'dark';
  }

  protected describe(): SimDescription {
    const controls: ControlSpec[] = [
      {
        id: 'stage',
        label: 'Stage',
        type: 'xy',
        group: 'Stage',
        min: -STAGE_LIMIT_MM,
        max: STAGE_LIMIT_MM,
        step: 0.01,
        precision: 2,
        axes: [
          { label: 'X', unit: 'mm' },
          { label: 'Y', unit: 'mm' },
        ],
        hint: 'Absolute position on the slide. The stage travels at 1.5 mm/s, so a long move takes a moment.',
      },
      {
        id: 'magnification',
        label: 'Magnification',
        type: 'enum',
        group: 'Optics',
        options: MAGNIFICATIONS.map((value) => ({ value: String(value), label: `${value}×` })),
        default: '40',
        hint: 'Higher magnification shows a smaller part of the slide and is more sensitive to focus.',
      },
      {
        id: 'focus',
        label: 'Focus',
        type: 'range',
        group: 'Optics',
        unit: 'µm',
        min: 0,
        max: 100,
        step: 0.5,
        precision: 1,
        default: BEST_FOCUS,
        hint: 'The focal plane moves with the stage. Watch the sharpness readout.',
      },
      {
        id: 'illumination',
        label: 'Illumination',
        type: 'range',
        group: 'Lighting',
        unit: '%',
        min: 0,
        max: 100,
        step: 1,
        precision: 0,
        default: 70,
        hint: 'Condenser brightness. Low light flattens the contrast.',
      },
      this.captureControl(),
    ];

    const telemetry: TelemetrySpec[] = [
      { id: 'stageX', label: 'Stage X', unit: 'mm', precision: 3, kind: 'number' },
      { id: 'stageY', label: 'Stage Y', unit: 'mm', precision: 3, kind: 'number' },
      { id: 'magnification', label: 'Magnification', kind: 'text' },
      { id: 'fieldWidth', label: 'Field width', unit: 'mm', precision: 3, kind: 'number' },
      { id: 'focus', label: 'Focus', unit: 'µm', precision: 1, kind: 'number' },
      { id: 'sharpness', label: 'Sharpness', unit: '%', precision: 0, kind: 'number' },
      { id: 'illumination', label: 'Illumination', unit: '%', precision: 0, kind: 'number' },
      { id: 'captures', label: 'Plates', precision: 0, kind: 'number' },
    ];

    return {
      model: 'Microscope (simulation)',
      description:
        'A software brightfield microscope: a stained specimen generated on a slide, with stage movement, three objectives, focus and illumination. Find the cells, then find the artefacts.',
      controls,
      telemetry,
    };
  }

  async apply(command: ControlCommand): Promise<TelemetryValues | void> {
    switch (command.controlId) {
      case 'stage': {
        const position = xyValue(command.value, { x: this.targetX, y: this.targetY });
        this.targetX = snap(position.x, -STAGE_LIMIT_MM, STAGE_LIMIT_MM, 0.01);
        this.targetY = snap(position.y, -STAGE_LIMIT_MM, STAGE_LIMIT_MM, 0.01);
        return this.pick(['stageX', 'stageY']);
      }
      case 'magnification': {
        const requested = Number(stringValue(command.value, String(this.magnification)));
        const match = MAGNIFICATIONS.find((value) => value === requested);
        if (!match) throw new Error(`This microscope has no ${requested}× objective.`);
        this.magnification = match;
        return this.pick(['magnification', 'fieldWidth', 'sharpness']);
      }
      case 'focus':
        this.focus = snap(numberValue(command.value, this.focus), 0, 100, 0.5);
        return this.pick(['focus', 'sharpness']);
      case 'illumination':
        this.illumination = snap(numberValue(command.value, this.illumination), 0, 100, 1);
        return this.pick(['illumination']);
      case 'capture':
        await this.capture();
        return this.pick(['captures']);
      default:
        throw new Error(`This microscope has no control "${command.controlId}".`);
    }
  }

  telemetry(): TelemetryValues {
    return {
      stageX: Number(this.stageX.toFixed(3)),
      stageY: Number(this.stageY.toFixed(3)),
      magnification: `${this.magnification}×`,
      fieldWidth: FIELD_WIDTH_MM[this.magnification],
      focus: Number(this.focus.toFixed(1)),
      sharpness: Math.round(this.sharpness()),
      illumination: this.illumination,
      captures: this.capturesTaken(),
    };
  }

  async safeState(): Promise<void> {
    // A microscope has nothing that can hurt anyone; the safe state is simply
    // "stop moving the stage", so the slide is where the host left it.
    this.targetX = this.stageX;
    this.targetY = this.stageY;
  }

  // ── model ─────────────────────────────────────────────────────────────────

  private bestFocusAt(x: number, y: number): number {
    return BEST_FOCUS + 14 * Math.sin(0.9 * x + 0.4) + 9 * Math.cos(1.3 * y - 0.7);
  }

  private defocus(): number {
    return Math.abs(this.focus - this.bestFocusAt(this.stageX, this.stageY));
  }

  private sharpness(): number {
    const d = this.defocus();
    return 100 * Math.exp(-((d / 12) ** 2));
  }

  private blurPixels(): number {
    const perMicron = this.magnification === 400 ? 0.35 : this.magnification === 100 ? 0.2 : 0.1;
    return Math.min(24, this.defocus() * perMicron);
  }

  private step(dt: number): void {
    if (dt <= 0) return;
    const dx = this.targetX - this.stageX;
    const dy = this.targetY - this.stageY;
    const distance = Math.hypot(dx, dy);
    if (distance < 1e-5) return;
    const stepMm = Math.min(distance, STAGE_SPEED_MM_S * dt);
    this.stageX = clamp(this.stageX + (dx / distance) * stepMm, -STAGE_LIMIT_MM, STAGE_LIMIT_MM);
    this.stageY = clamp(this.stageY + (dy / distance) * stepMm, -STAGE_LIMIT_MM, STAGE_LIMIT_MM);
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

  private cellAt(i: number, j: number): Cell | null {
    const key = (i + 4096) * 8192 + (j + 4096);
    const cached = this.cellCache.get(key);
    if (cached !== undefined) return cached;

    const x = (i + 0.5) * GRID_MM;
    const y = (j + 0.5) * GRID_MM;
    let cell: Cell | null = null;
    // Tissue is where the density is high; the rest of the slide is bare glass.
    if (tissueDensity(x, y) > 0.42) {
      const jitterX = (hash01(i * 7 + 1, j * 13 + 5) - 0.5) * GRID_MM * 0.5;
      const jitterY = (hash01(i * 11 + 3, j * 5 + 17) - 0.5) * GRID_MM * 0.5;
      const radius = 0.017 + hash01(i + 91, j - 37) * 0.007;
      cell = {
        x: x + jitterX,
        y: y + jitterY,
        radius,
        nucleusX: (hash01(i - 3, j + 71) - 0.5) * radius * 0.7,
        nucleusY: (hash01(i + 29, j - 11) - 0.5) * radius * 0.7,
        nucleusRadius: radius * (0.36 + hash01(i + 5, j + 5) * 0.14),
        stain: hash01(i - 57, j + 83),
      };
    }

    this.cellCache.set(key, cell);
    if (this.cellCache.size > 4000) this.cellCache.clear();
    return cell;
  }

  // ── rendering ─────────────────────────────────────────────────────────────

  protected render(dt: number, _now: number): void {
    this.step(dt);
    this.drawSpecimen();

    const ctx = this.ctx;
    const { width, height } = this;

    // Brightfield: light background, then the specimen plane on top of it.
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#F4F2EC';
    ctx.fillRect(0, 0, width, height);

    const blur = this.blurPixels();
    if (blur > 0.3 && typeof ctx.filter === 'string') {
      ctx.filter = `blur(${blur.toFixed(1)}px)`;
      ctx.drawImage(this.specimen, 0, 0);
      ctx.filter = 'none';
    } else if (blur > 0.3) {
      // No canvas filter (older Safari): approximate defocus with four offset
      // copies at quarter alpha. Crude, but it reads as out of focus.
      ctx.globalAlpha = 0.25;
      const offset = blur * 0.5;
      ctx.drawImage(this.specimen, -offset, -offset);
      ctx.drawImage(this.specimen, offset, -offset);
      ctx.drawImage(this.specimen, -offset, offset);
      ctx.drawImage(this.specimen, offset, offset);
      ctx.globalAlpha = 1;
    } else {
      ctx.drawImage(this.specimen, 0, 0);
    }

    this.applyIllumination();
    this.drawVignette();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  private drawSpecimen(): void {
    const ctx = this.specimenCtx;
    const { width, height } = this;
    ctx.clearRect(0, 0, width, height);

    const pxPerMm = width / FIELD_WIDTH_MM[this.magnification];
    const halfWidthMm = width / 2 / pxPerMm;
    const halfHeightMm = height / 2 / pxPerMm;
    const toScreenX = (mm: number): number => (mm - this.stageX) * pxPerMm + width / 2;
    const toScreenY = (mm: number): number => height / 2 - (mm - this.stageY) * pxPerMm;

    this.drawArtefacts(ctx, pxPerMm, toScreenX, toScreenY);

    const iMin = Math.floor((this.stageX - halfWidthMm) / GRID_MM) - 1;
    const iMax = Math.ceil((this.stageX + halfWidthMm) / GRID_MM) + 1;
    const jMin = Math.floor((this.stageY - halfHeightMm) / GRID_MM) - 1;
    const jMax = Math.ceil((this.stageY + halfHeightMm) / GRID_MM) + 1;

    for (let j = jMin; j <= jMax; j++) {
      for (let i = iMin; i <= iMax; i++) {
        const cell = this.cellAt(i, j);
        if (!cell) continue;
        const sx = toScreenX(cell.x);
        const sy = toScreenY(cell.y);
        const radius = cell.radius * pxPerMm;
        if (sx < -radius || sx > width + radius || sy < -radius || sy > height + radius) continue;
        this.drawCell(ctx, cell, sx, sy, radius, pxPerMm);
      }
    }
  }

  private drawCell(
    ctx: CanvasRenderingContext2D,
    cell: Cell,
    sx: number,
    sy: number,
    radius: number,
    pxPerMm: number,
  ): void {
    // Cytoplasm: a soft pink body. Stain variation keeps the field from
    // looking stamped.
    const pink = Math.round(214 + cell.stain * 26);
    ctx.fillStyle = `rgba(${pink}, ${Math.round(148 + cell.stain * 30)}, ${Math.round(186 + cell.stain * 20)}, 0.62)`;
    ctx.beginPath();
    ctx.arc(sx, sy, radius, 0, Math.PI * 2);
    ctx.fill();

    if (this.magnification >= 100) {
      // Cell membrane, only resolvable from 100× up.
      ctx.strokeStyle = 'rgba(140, 74, 116, 0.5)';
      ctx.lineWidth = Math.max(1, radius * 0.04);
      ctx.stroke();
    }

    const nx = sx + cell.nucleusX * pxPerMm;
    const ny = sy - cell.nucleusY * pxPerMm;
    const nucleusRadius = cell.nucleusRadius * pxPerMm;
    ctx.fillStyle = `rgba(${Math.round(74 + cell.stain * 26)}, ${Math.round(44 + cell.stain * 16)}, ${Math.round(118 + cell.stain * 26)}, 0.86)`;
    ctx.beginPath();
    ctx.arc(nx, ny, nucleusRadius, 0, Math.PI * 2);
    ctx.fill();

    if (this.magnification === 400) {
      // Chromatin granules and a nucleolus: the detail that only a high
      // objective resolves, and the reason to go to 400× at all.
      const seed = Math.round(cell.x * 1000) * 31 + Math.round(cell.y * 1000) * 17;
      ctx.fillStyle = 'rgba(48, 26, 84, 0.72)';
      for (let k = 0; k < 7; k++) {
        const angle = (k / 7) * Math.PI * 2 + (seed % 7);
        const distance = nucleusRadius * (0.25 + ((Math.sin(seed + k * 1.7) + 1) / 2) * 0.5);
        ctx.beginPath();
        ctx.arc(nx + Math.cos(angle) * distance, ny + Math.sin(angle) * distance, nucleusRadius * 0.13, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(34, 16, 62, 0.85)';
      ctx.beginPath();
      ctx.arc(nx + nucleusRadius * 0.18, ny - nucleusRadius * 0.12, nucleusRadius * 0.24, 0, Math.PI * 2);
      ctx.fill();

      // Cytoplasmic granules.
      ctx.fillStyle = 'rgba(168, 96, 132, 0.45)';
      for (let k = 0; k < 10; k++) {
        const angle = (k / 10) * Math.PI * 2 + (seed % 5);
        const distance = radius * (0.55 + ((Math.cos(seed + k * 2.3) + 1) / 2) * 0.3);
        ctx.beginPath();
        ctx.arc(sx + Math.cos(angle) * distance, sy + Math.sin(angle) * distance, radius * 0.035, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private drawArtefacts(
    ctx: CanvasRenderingContext2D,
    pxPerMm: number,
    toScreenX: (mm: number) => number,
    toScreenY: (mm: number) => number,
  ): void {
    // Fibres: long, thin, dark, and impossible to focus on.
    ctx.lineCap = 'round';
    for (const fibre of FIBRES) {
      const points = fibre.points;
      const first = points[0];
      const last = points[points.length - 1];
      if (!first || !last) continue;
      ctx.strokeStyle = 'rgba(52, 44, 66, 0.78)';
      ctx.lineWidth = Math.max(1, fibre.widthMm * pxPerMm);
      ctx.beginPath();
      ctx.moveTo(toScreenX(first[0]), toScreenY(first[1]));
      for (let i = 1; i < points.length; i++) {
        const point = points[i];
        if (point) ctx.lineTo(toScreenX(point[0]), toScreenY(point[1]));
      }
      ctx.stroke();
    }

    // Air bubbles: a dark refractive rim around clear glass.
    for (const bubble of BUBBLES) {
      const sx = toScreenX(bubble.x);
      const sy = toScreenY(bubble.y);
      const radius = bubble.radius * pxPerMm;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(40, 36, 48, 0.7)';
      ctx.lineWidth = Math.max(1.5, radius * 0.06);
      ctx.stroke();
    }

    // Stain precipitate: a scatter of dark specks.
    ctx.fillStyle = 'rgba(46, 30, 74, 0.8)';
    for (let k = 0; k < 26; k++) {
      const x = -8 + hash01(k * 3 + 1, 17) * 16;
      const y = -8 + hash01(k * 5 + 2, 29) * 16;
      // Precipitate collects in a few patches rather than evenly.
      if (Math.sin(x * 1.7) + Math.cos(y * 1.3) < 0.9) continue;
      const size = 0.004 + hash01(k, 99) * 0.008;
      ctx.beginPath();
      ctx.arc(toScreenX(x), toScreenY(y), Math.max(0.8, size * pxPerMm), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private applyIllumination(): void {
    const ctx = this.ctx;
    const brightness = 0.25 + 0.75 * (this.illumination / 100);
    const level = Math.round(brightness * 255);
    // Multiplying by a grey darkens the frame in proportion, which is what a
    // dimmer condenser does.
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = `rgb(${level}, ${level}, ${level})`;
    ctx.fillRect(0, 0, this.width, this.height);
    if (this.illumination < 60) {
      // Low light also goes warm and flat.
      const warmth = (1 - this.illumination / 60) * 0.35;
      ctx.fillStyle = `rgba(255, 236, 208, ${warmth.toFixed(3)})`;
      ctx.fillRect(0, 0, this.width, this.height);
    }
  }

  private drawVignette(): void {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    const radius = Math.hypot(this.width, this.height) / 2;
    const gradient = ctx.createRadialGradient(this.width / 2, this.height / 2, radius * 0.6, this.width / 2, this.height / 2, radius);
    gradient.addColorStop(0, 'rgba(0, 0, 0, 0)');
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0.3)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, this.width, this.height);
  }
}
