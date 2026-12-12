import type { ControlCommand, ControlSpec, TelemetrySpec, TelemetryValues } from '@aperture/shared';
import { CanvasSimAdapter, type SimDescription } from './canvas-sim.js';
import { context2d, createCanvas, hash2, seededRandom } from './canvas.js';
import { booleanValue, clamp, numberValue, snap, stringValue, wrapHours, xyValue } from './values.js';

const DEG = Math.PI / 180;
const RAD2ARCSEC = 3600 / DEG;

/** Image scale: 1 arcsecond per pixel, so the frame is 16′ × 9′. */
const ARCSEC_PER_PX = 1;
const PX_PER_ARCSEC = 1 / ARCSEC_PER_PX;

/** Sidereal drift when the mount is not tracking: 15 arcseconds per second. */
const DRIFT_ARCSEC_PER_S = 15;
/** The mount does not teleport: it slews at this rate and settles. */
const SLEW_DEG_PER_S = 4;

const BEST_FOCUS = 50;
const BEST_FWHM_ARCSEC = 2.2;
/** Reference magnitude for the flux scale, and the constant that turns flux into peak brightness. */
const FLUX_REF_MAG = 8;
const FLUX_TO_PEAK = 14;
/** A star counts as detected when its peak reaches this. */
const DETECTION_PEAK = 0.06;

const MAG_MAX = 14.5;
/** Number counts: N(<m) ∝ 10^(MAG_SLOPE·m). Shallower than the real sky on purpose — see below. */
const MAG_SLOPE = 0.35;

/**
 * Stars per square degree at the faint limit. This is denser than the real sky
 * at this image scale (a 16′ field at mag 14.5 holds a couple of stars), and
 * that is deliberate: the simulation exists so that slewing reveals something,
 * and an honest-but-empty frame would make the controls impossible to judge.
 * The SIMULATION stamp in the frame is what keeps that honest.
 */
const STARS_PER_SQ_DEG = 3000;
const CELL_DEG = 0.25;
const CELL_HOURS = CELL_DEG / 15;
const RA_CELLS = Math.round(24 / CELL_HOURS);
const DEC_CELLS = Math.round(180 / CELL_DEG);
const CELLS_PER_SQ_DEG = 1 / (CELL_DEG * CELL_DEG);

/** North galactic pole (J2000), used to make the Milky Way band denser. */
const NGP_RA_DEG = 192.85948;
const NGP_DEC_DEG = 27.12825;

type Filter = 'visual' | 'halpha' | 'oiii';
type DsoType = 'galaxy' | 'nebula' | 'planetary' | 'cluster' | 'remnant';

interface Star {
  ra: number; // hours
  dec: number; // degrees
  mag: number;
  tone: number; // index into TONES
  name?: string;
}

interface DeepSkyObject {
  id: string;
  label: string;
  ra: number;
  dec: number;
  /** Major axis in arcseconds. */
  size: number;
  mag: number;
  type: DsoType;
  /** Position angle in degrees, and how flattened the object is. */
  pa: number;
  flatten: number;
}

/**
 * Bright-star catalogue. The first fifty entries are real stars with
 * approximate J2000 positions and V magnitudes; the remainder are synthetic
 * filler so the catalogue holds a few hundred entries, as the spec asks. This
 * is a simulation and says so in every frame.
 */
const REAL_BRIGHT_STARS: Array<[string, number, number, number, number]> = [
  ['Sirius', 6.752, -16.716, -1.46, 1],
  ['Canopus', 6.399, -52.696, -0.74, 2],
  ['Rigil Kentaurus', 14.66, -60.834, -0.27, 2],
  ['Arcturus', 14.261, 19.182, -0.05, 3],
  ['Vega', 18.616, 38.784, 0.03, 1],
  ['Capella', 5.278, 45.998, 0.08, 2],
  ['Rigel', 5.242, -8.202, 0.13, 0],
  ['Procyon', 7.655, 5.225, 0.34, 2],
  ['Achernar', 1.629, -57.237, 0.46, 0],
  ['Betelgeuse', 5.919, 7.407, 0.5, 4],
  ['Hadar', 14.064, -60.373, 0.61, 0],
  ['Altair', 19.846, 8.868, 0.77, 1],
  ['Acrux', 12.443, -63.099, 0.76, 0],
  ['Aldebaran', 4.599, 16.509, 0.86, 3],
  ['Antares', 16.49, -26.432, 0.96, 4],
  ['Spica', 13.42, -11.161, 0.97, 0],
  ['Pollux', 7.755, 28.026, 1.14, 3],
  ['Fomalhaut', 22.961, -29.622, 1.16, 1],
  ['Deneb', 20.69, 45.28, 1.25, 1],
  ['Mimosa', 12.795, -59.689, 1.25, 0],
  ['Regulus', 10.139, 11.967, 1.36, 0],
  ['Adhara', 6.977, -28.972, 1.5, 0],
  ['Castor', 7.577, 31.888, 1.58, 1],
  ['Shaula', 17.56, -37.104, 1.63, 0],
  ['Gacrux', 12.519, -57.113, 1.64, 4],
  ['Bellatrix', 5.419, 6.35, 1.64, 0],
  ['Elnath', 5.438, 28.608, 1.65, 0],
  ['Miaplacidus', 9.22, -69.717, 1.69, 1],
  ['Alnilam', 5.603, -1.202, 1.69, 0],
  ['Alnitak', 5.679, -1.943, 1.77, 0],
  ['Mintaka', 5.533, -0.299, 2.23, 0],
  ['Polaris', 2.53, 89.264, 1.98, 2],
  ['Alnair', 22.137, -46.961, 1.74, 0],
  ['Alioth', 12.9, 55.96, 1.77, 1],
  ['Dubhe', 11.062, 61.751, 1.79, 3],
  ['Mirfak', 3.405, 49.861, 1.79, 2],
  ['Wezen', 7.14, -26.393, 1.84, 2],
  ['Kaus Australis', 18.403, -34.385, 1.85, 0],
  ['Avior', 8.375, -59.509, 1.86, 3],
  ['Alkaid', 13.792, 49.313, 1.86, 0],
  ['Menkalinan', 5.992, 44.947, 1.9, 1],
  ['Atria', 16.811, -69.028, 1.91, 3],
  ['Alhena', 6.629, 16.399, 1.93, 1],
  ['Peacock', 20.427, -56.735, 1.94, 0],
  ['Alsephina', 8.745, -54.709, 1.96, 1],
  ['Mirzam', 6.378, -17.956, 1.98, 0],
  ['Alphard', 9.46, -8.659, 1.98, 3],
  ['Polaris Australis', 21.736, -37.096, 1.99, 2],
  ['Hamal', 2.12, 23.462, 2.0, 3],
  ['Diphda', 0.726, -17.987, 2.04, 3],
];

const CATALOGUE_SIZE = 320;

/** Deep-sky objects: approximate J2000 positions, enough to slew to. */
const DEEP_SKY: DeepSkyObject[] = [
  { id: 'm31', label: 'M31 · Andromeda galaxy', ra: 0.712, dec: 41.269, size: 620, mag: 3.4, type: 'galaxy', pa: 35, flatten: 0.62 },
  { id: 'm42', label: 'M42 · Orion nebula', ra: 5.588, dec: -5.391, size: 420, mag: 4.0, type: 'nebula', pa: 0, flatten: 0.2 },
  { id: 'm45', label: 'M45 · Pleiades', ra: 3.79, dec: 24.117, size: 520, mag: 1.6, type: 'cluster', pa: 0, flatten: 0 },
  { id: 'm13', label: 'M13 · Hercules cluster', ra: 16.695, dec: 36.46, size: 300, mag: 5.8, type: 'cluster', pa: 0, flatten: 0 },
  { id: 'm51', label: 'M51 · Whirlpool galaxy', ra: 13.498, dec: 47.195, size: 240, mag: 8.4, type: 'galaxy', pa: 160, flatten: 0.25 },
  { id: 'm57', label: 'M57 · Ring nebula', ra: 18.893, dec: 33.029, size: 130, mag: 8.8, type: 'planetary', pa: 60, flatten: 0.25 },
  { id: 'm8', label: 'M8 · Lagoon nebula', ra: 18.063, dec: -24.387, size: 520, mag: 6.0, type: 'nebula', pa: 20, flatten: 0.35 },
  { id: 'ngc7000', label: 'NGC 7000 · North America nebula', ra: 20.988, dec: 44.33, size: 700, mag: 4.5, type: 'nebula', pa: 0, flatten: 0.3 },
  { id: 'm27', label: 'M27 · Dumbbell nebula', ra: 19.993, dec: 22.721, size: 210, mag: 7.4, type: 'planetary', pa: 115, flatten: 0.3 },
  { id: 'm81', label: 'M81 · Bode’s galaxy', ra: 9.926, dec: 69.065, size: 380, mag: 6.9, type: 'galaxy', pa: 149, flatten: 0.4 },
  { id: 'ngc869', label: 'NGC 869 · Double cluster', ra: 2.317, dec: 57.133, size: 420, mag: 3.7, type: 'cluster', pa: 0, flatten: 0 },
  { id: 'm1', label: 'M1 · Crab nebula', ra: 5.575, dec: 22.014, size: 300, mag: 8.4, type: 'remnant', pa: 145, flatten: 0.35 },
];

/** Star colours, blue-white to red. */
const TONES: Array<[number, number, number]> = [
  [176, 200, 255],
  [238, 244, 255],
  [255, 244, 222],
  [255, 214, 172],
  [255, 182, 144],
];
const TONE_CUMULATIVE = [0.08, 0.3, 0.65, 0.9, 1];

const FILTER_LABELS: Record<Filter, string> = { visual: 'Visual', halpha: 'H-alpha', oiii: 'O-III' };
const STAR_THROUGHPUT: Record<Filter, number> = { visual: 1, halpha: 0.45, oiii: 0.4 };
const FILTER_RESPONSE: Record<Filter, Record<DsoType, number>> = {
  visual: { galaxy: 1, nebula: 0.7, planetary: 0.8, cluster: 1, remnant: 0.5 },
  halpha: { galaxy: 0.2, nebula: 2.4, planetary: 0.9, cluster: 0.25, remnant: 2.0 },
  oiii: { galaxy: 0.15, nebula: 0.35, planetary: 2.6, cluster: 0.2, remnant: 0.8 },
};
/** Sky background tint per filter: narrowband passes less sky light. */
const SKY_TINT: Record<Filter, [number, number, number]> = {
  visual: [1, 1.05, 1.25],
  halpha: [1.5, 0.8, 0.85],
  oiii: [0.75, 1.25, 1.3],
};
const NEBULA_TINT: Record<Filter, [number, number, number]> = {
  visual: [214, 118, 132],
  halpha: [232, 62, 52],
  oiii: [64, 186, 178],
};
const PLANETARY_TINT: Record<Filter, [number, number, number]> = {
  visual: [126, 214, 206],
  halpha: [204, 96, 96],
  oiii: [74, 232, 202],
};
const GALAXY_TINT: Record<Filter, [number, number, number]> = {
  visual: [238, 224, 198],
  halpha: [150, 112, 102],
  oiii: [112, 142, 142],
};

function buildCatalogue(): Star[] {
  const stars: Star[] = REAL_BRIGHT_STARS.map(([name, ra, dec, mag, tone]) => ({ name, ra, dec, mag, tone }));
  // Synthetic filler: plausible positions, magnitudes between 3.8 and 6.4, and a
  // mild concentration towards the galactic plane.
  const rand = seededRandom(0x5eed_a11e);
  while (stars.length < CATALOGUE_SIZE) {
    const ra = rand() * 24;
    const dec = clamp((rand() + rand() + rand() - 1.5) * 60, -89.5, 89.5);
    const mag = 3.8 + rand() * 2.6;
    const tone = TONE_CUMULATIVE.findIndex((edge) => rand() <= edge);
    stars.push({ ra, dec, mag, tone: tone < 0 ? 2 : tone });
  }
  return stars;
}

function galacticLatitude(raHours: number, decDeg: number): number {
  const ra = raHours * 15 * DEG;
  const dec = decDeg * DEG;
  const sinB =
    Math.sin(dec) * Math.sin(NGP_DEC_DEG * DEG) +
    Math.cos(dec) * Math.cos(NGP_DEC_DEG * DEG) * Math.cos(ra - NGP_RA_DEG * DEG);
  return Math.asin(clamp(sinB, -1, 1)) / DEG;
}

function bandFactor(raHours: number, decDeg: number): number {
  const b = galacticLatitude(raHours, decDeg);
  return 1 + 3.2 * Math.exp(-((b / 18) ** 2));
}

/**
 * A procedurally rendered sky, streamed from a canvas.
 *
 * Everything the renter sees is computed: a gnomonic projection of a star
 * catalogue around the current pointing, deep-sky objects as soft blobs,
 * defocus that grows the star profiles, exposure that raises both the signal
 * and the noise, and a sidereal drift that smears the frame into trails when
 * tracking is off. SIMULATION is stamped into every frame.
 */
export class TelescopeSimAdapter extends CanvasSimAdapter {
  readonly kind = 'telescope' as const;

  private readonly orion = new Image();
  private readonly catalogue: Star[] = buildCatalogue();
  private readonly cellCache = new Map<number, Star[]>();
  private readonly sprites: HTMLCanvasElement[];
  private readonly noiseTiles: HTMLCanvasElement[];
  private readonly projected = { x: 0, y: 0 };

  /** Mount pointing, in mount coordinates. */
  private ra = 5.588;
  private dec = -5.391;
  private targetRa = 5.588;
  private targetDec = -5.391;
  /** Accumulated sidereal drift while tracking is off, in hours. */
  private driftHours = 0;

  private focus = BEST_FOCUS;
  private exposure = 15;
  private filter: Filter = 'visual';
  private tracking = true;
  private seeing = 0;

  constructor() {
    super(960, 540, 12);
    this.orion.src = new URL('../assets/orion.webp', import.meta.url).href;
    this.sprites = TONES.map((tone) => this.buildSprite(tone));
    this.noiseTiles = [0, 1, 2].map((index) => this.buildNoiseTile(0x1234 + index * 977));
  }

  // ── manifest ──────────────────────────────────────────────────────────────

  protected describe(): SimDescription {
    const targets = [
      ...DEEP_SKY.map((dso) => ({ value: dso.id, label: dso.label })),
      ...this.catalogue
        .filter((star): star is Star & { name: string } => typeof star.name === 'string')
        .slice(0, 10)
        .map((star) => ({ value: `star:${star.name}`, label: star.name })),
    ];

    const controls: ControlSpec[] = [
      {
        id: 'slew',
        label: 'Slew',
        type: 'xy',
        group: 'Mount',
        min: -60,
        max: 60,
        step: 0.5,
        precision: 1,
        axes: [
          { label: 'ΔRA', unit: '′' },
          { label: 'ΔDec', unit: '′' },
        ],
        hint: 'Jog the mount. The field moves by this offset on the sky; the mount slews at 4°/s and settles when it arrives.',
      },
      {
        id: 'target',
        label: 'Go to',
        type: 'enum',
        group: 'Mount',
        options: targets,
        hint: 'Point at a catalogue object.',
      },
      {
        id: 'tracking',
        label: 'Tracking',
        type: 'toggle',
        group: 'Mount',
        default: true,
        hint: 'Off: the sky drifts through the frame during the exposure and stars trail.',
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
        hint: 'Best focus is near the middle. The FWHM readout tells you when you are there.',
      },
      {
        id: 'exposure',
        label: 'Exposure',
        type: 'range',
        group: 'Exposure',
        unit: 's',
        min: 1,
        max: 120,
        step: 1,
        precision: 0,
        default: 15,
        hint: 'Longer exposures reach fainter stars and add noise.',
      },
      {
        id: 'filter',
        label: 'Filter',
        type: 'enum',
        group: 'Exposure',
        options: (Object.keys(FILTER_LABELS) as Filter[]).map((value) => ({ value, label: FILTER_LABELS[value] })),
        default: 'visual',
        hint: 'Narrowband filters dim the stars and bring out emission nebulae.',
      },
      this.captureControl(),
    ];

    const telemetry: TelemetrySpec[] = [
      { id: 'ra', label: 'Right ascension', unit: 'h', precision: 4, kind: 'number' },
      { id: 'dec', label: 'Declination', unit: '°', precision: 3, kind: 'number' },
      { id: 'focus', label: 'Focus', unit: 'µm', precision: 1, kind: 'number' },
      { id: 'fwhm', label: 'FWHM', unit: '″', precision: 2, kind: 'number' },
      { id: 'limitingMag', label: 'Limiting magnitude', unit: 'mag', precision: 2, kind: 'number' },
      { id: 'tracking', label: 'Tracking', kind: 'state' },
      { id: 'exposure', label: 'Exposure', unit: 's', precision: 0, kind: 'number' },
      { id: 'filter', label: 'Filter', kind: 'text' },
      { id: 'captures', label: 'Plates', precision: 0, kind: 'number' },
    ];

    return {
      model: 'Telescope (simulation)',
      description:
        'Simulated mount with slew, focus, exposure and filter controls. The Orion field uses a VISTA infrared observation by ESO/J. Emerson/VISTA (Cambridge Astronomical Survey Unit).',
      controls,
      telemetry,
    };
  }

  // ── control ───────────────────────────────────────────────────────────────

  async apply(command: ControlCommand): Promise<TelemetryValues | void> {
    switch (command.controlId) {
      case 'slew': {
        const offset = xyValue(command.value, { x: 0, y: 0 });
        const x = snap(offset.x, -60, 60, 0.5);
        const y = snap(offset.y, -60, 60, 0.5);
        // Offsets are sky angles, so the field moves by exactly what the
        // operator asked for: convert to RA coordinate hours through cos(dec).
        const cosDec = Math.max(0.05, Math.cos(this.dec * DEG));
        this.targetRa = wrapHours(this.targetRa + x / 60 / 15 / cosDec);
        this.targetDec = clamp(this.targetDec + y / 60, -90, 90);
        return this.pick(['ra', 'dec', 'tracking']);
      }
      case 'target': {
        const id = stringValue(command.value, '');
        const dso = DEEP_SKY.find((entry) => entry.id === id);
        const star = id.startsWith('star:') ? this.catalogue.find((entry) => entry.name === id.slice(5)) : undefined;
        const target = dso ?? star;
        if (!target) throw new Error(`Unknown target "${id}".`);
        this.targetRa = target.ra;
        this.targetDec = target.dec;
        return this.pick(['ra', 'dec', 'tracking']);
      }
      case 'focus':
        this.focus = snap(numberValue(command.value, this.focus), 0, 100, 0.5);
        return this.pick(['focus', 'fwhm', 'limitingMag']);
      case 'exposure':
        this.exposure = snap(numberValue(command.value, this.exposure), 1, 120, 1);
        return this.pick(['exposure', 'limitingMag']);
      case 'filter': {
        const value = stringValue(command.value, this.filter);
        if (value !== 'visual' && value !== 'halpha' && value !== 'oiii') {
          throw new Error(`Unknown filter "${value}".`);
        }
        this.filter = value;
        return this.pick(['filter', 'limitingMag']);
      }
      case 'tracking':
        this.tracking = booleanValue(command.value, this.tracking);
        // Re-acquiring the sky is a mount decision, not a renter decision:
        // drift stops accumulating the moment tracking is back on.
        if (this.tracking) this.driftHours = 0;
        return this.pick(['tracking']);
      case 'capture':
        await this.capture();
        return this.pick(['captures']);
      default:
        throw new Error(`This telescope has no control "${command.controlId}".`);
    }
  }

  telemetry(): TelemetryValues {
    return {
      ra: Number(this.effectiveRa().toFixed(4)),
      dec: Number(this.dec.toFixed(3)),
      focus: this.focus,
      fwhm: Number(this.fwhm().toFixed(2)),
      limitingMag: Number(this.limitingMagnitude().toFixed(2)),
      tracking: this.trackingState(),
      exposure: this.exposure,
      filter: FILTER_LABELS[this.filter],
      captures: this.capturesTaken(),
    };
  }

  async safeState(): Promise<void> {
    // Parking a telescope means: stop moving it, and keep the sky from
    // drifting through an exposure someone is still paying for.
    this.targetRa = this.ra;
    this.targetDec = this.dec;
    this.tracking = true;
    this.driftHours = 0;
  }

  // ── instrument model ──────────────────────────────────────────────────────

  private effectiveRa(): number {
    return wrapHours(this.ra + this.driftHours);
  }

  private slewDistanceDeg(): number {
    const dRa = this.shortestRaDelta(this.targetRa - this.ra);
    const cosDec = Math.max(0.05, Math.cos(this.dec * DEG));
    return Math.hypot(dRa * 15 * cosDec, this.targetDec - this.dec);
  }

  private shortestRaDelta(hours: number): number {
    let delta = hours % 24;
    if (delta > 12) delta -= 24;
    if (delta < -12) delta += 24;
    return delta;
  }

  private trackingState(): string {
    if (this.slewDistanceDeg() > 0.002) return 'slewing';
    return this.tracking ? 'tracking' : 'drifting';
  }

  /** Star profile width in arcseconds; defocus grows it quadratically. */
  private fwhm(): number {
    const defocus = this.focus - BEST_FOCUS;
    return BEST_FWHM_ARCSEC + 0.0035 * defocus * defocus + this.seeing;
  }

  private gain(): number {
    return (this.exposure / 15) * STAR_THROUGHPUT[this.filter];
  }

  /**
   * The faintest magnitude this exposure detects. Derived from the same
   * expression that draws the stars, so the readout cannot disagree with the
   * frame.
   */
  private limitingMagnitude(): number {
    const fluxMin = -Math.log(1 - DETECTION_PEAK) / (FLUX_TO_PEAK * this.gain());
    const spread = (this.fwhm() / BEST_FWHM_ARCSEC) ** 2;
    return FLUX_REF_MAG - 2.5 * Math.log10(fluxMin) - 2.5 * Math.log10(spread);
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
    this.stepMount(dt);
    const ctx = this.ctx;
    const { width, height } = this;

    // Sky background: a long exposure lifts it, and a narrowband filter keeps
    // it down. Flat fill plus noise, no gradient.
    const gain = this.gain();
    const level = 8 + 10 * Math.pow(gain, 0.7);
    const tint = SKY_TINT[this.filter];
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = `rgb(${Math.round(level * tint[0])}, ${Math.round(level * tint[1])}, ${Math.round(level * tint[2])})`;
    ctx.fillRect(0, 0, width, height);

    this.drawDeepSky();
    this.drawStars();

    // Read noise grows with the exposure.
    const noiseAlpha = clamp(0.05 + 0.11 * Math.pow(gain, 0.6), 0, 0.5);
    ctx.globalCompositeOperation = 'lighter';
    const tile = this.noiseTiles[this.frameIndex() % this.noiseTiles.length] ?? this.noiseTiles[0]!;
    ctx.globalAlpha = noiseAlpha;
    for (let y = 0; y < height; y += tile.height) {
      for (let x = 0; x < width; x += tile.width) ctx.drawImage(tile, x, y);
    }

    this.drawVignette();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  private frameIndex(): number {
    return this.framesRendered();
  }

  private stepMount(dt: number): void {
    if (dt <= 0) return;
    const distance = this.slewDistanceDeg();
    if (distance > 1e-4) {
      // Ease into the target so the frame settles instead of stopping dead.
      const rate = SLEW_DEG_PER_S * Math.min(1, distance / 0.5 + 0.12);
      const fraction = Math.min(1, (rate * dt) / distance);
      const dRa = this.shortestRaDelta(this.targetRa - this.ra);
      this.ra = wrapHours(this.ra + dRa * fraction);
      this.dec = clamp(this.dec + (this.targetDec - this.dec) * fraction, -90, 90);
    }
    if (!this.tracking) {
      this.driftHours += (DRIFT_ARCSEC_PER_S / 3600 / 15) * dt;
    }
    // Seeing wanders a little so the FWHM readout is a live measurement.
    this.seeing = 0.08 * Math.sin(performance.now() / 1900);
  }

  private project(raHours: number, decDeg: number): boolean {
    const ra0 = this.effectiveRa() * 15 * DEG;
    const dec0 = this.dec * DEG;
    const ra = raHours * 15 * DEG;
    const dec = decDeg * DEG;
    const dRa = ra - ra0;
    const cosc = Math.sin(dec0) * Math.sin(dec) + Math.cos(dec0) * Math.cos(dec) * Math.cos(dRa);
    // Beyond ~80° from the field centre the projection is meaningless.
    if (cosc < 0.17) return false;
    const xi = (Math.cos(dec) * Math.sin(dRa)) / cosc;
    const eta = (Math.cos(dec0) * Math.sin(dec) - Math.sin(dec0) * Math.cos(dec) * Math.cos(dRa)) / cosc;
    // East is to the left, north is up.
    this.projected.x = this.width / 2 - xi * RAD2ARCSEC * PX_PER_ARCSEC;
    this.projected.y = this.height / 2 - eta * RAD2ARCSEC * PX_PER_ARCSEC;
    return true;
  }

  private drawStars(): void {
    const ctx = this.ctx;
    const fwhm = this.fwhm();
    const sigma = Math.max(0.9, (fwhm / 2.355) * PX_PER_ARCSEC);
    const spread = (BEST_FWHM_ARCSEC / fwhm) ** 2;
    const gain = this.gain();
    const trail = this.tracking ? 0 : DRIFT_ARCSEC_PER_S * this.exposure * PX_PER_ARCSEC;
    const margin = 24 + sigma * 4;

    ctx.globalCompositeOperation = 'lighter';

    const draw = (star: Star): void => {
      if (!this.project(star.ra, star.dec)) return;
      const { x, y } = this.projected;
      if (x < -margin - trail || x > this.width + margin || y < -margin || y > this.height + margin) return;

      const flux = Math.pow(10, -0.4 * (star.mag - FLUX_REF_MAG)) * gain * spread;
      const energy = flux * FLUX_TO_PEAK;
      const peak = 1 - Math.exp(-energy);
      if (peak < 0.02) return;

      const tone = TONES[star.tone] ?? TONES[2]!;
      const sprite = this.sprites[star.tone] ?? this.sprites[2]!;
      // A saturated star blooms: the profile grows with the energy it cannot fit.
      const radius = sigma * (1 + Math.min(1.6, Math.max(0, energy - 1) * 0.09));
      const size = Math.max(6, 48 * (radius / 3));

      if (trail > 2) {
        // Untracked: the star smears across the frame for the length of the
        // exposure, and the same energy spread over a streak is a fainter peak.
        const streakAlpha = peak * clamp((2.5 * sigma) / trail, 0.12, 1);
        ctx.globalAlpha = streakAlpha;
        ctx.strokeStyle = `rgb(${tone[0]}, ${tone[1]}, ${tone[2]})`;
        ctx.lineWidth = Math.max(1.2, 2.2 * sigma);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x - trail, y);
        ctx.lineTo(x, y);
        ctx.stroke();
      }

      ctx.globalAlpha = peak;
      ctx.drawImage(sprite, x - size / 2, y - size / 2, size, size);

      if (energy > 1.2) {
        // Saturated core reads white, as it does on a real sensor.
        ctx.globalAlpha = Math.min(1, peak);
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.8, radius * 0.55), 0, Math.PI * 2);
        ctx.fill();
      }
      if (energy > 4) {
        // Diffraction spikes on the brightest stars.
        const spike = Math.min(90, 10 + energy * 2.2);
        ctx.globalAlpha = Math.min(0.5, peak * 0.35);
        ctx.strokeStyle = `rgb(${tone[0]}, ${tone[1]}, ${tone[2]})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x - spike, y);
        ctx.lineTo(x + spike, y);
        ctx.moveTo(x, y - spike);
        ctx.lineTo(x, y + spike);
        ctx.stroke();
      }
    };

    for (const star of this.catalogue) draw(star);
    this.forEachCellInField((stars) => {
      for (const star of stars) draw(star);
    });

    ctx.globalAlpha = 1;
  }

  private forEachCellInField(visit: (stars: Star[]) => void): void {
    const halfWidthDeg = (this.width / 2) * ARCSEC_PER_PX / 3600;
    const halfHeightDeg = (this.height / 2) * ARCSEC_PER_PX / 3600;
    const cosDec = Math.max(0.05, Math.cos(this.dec * DEG));
    // One cell of margin on every side so a star on a cell border is never missed.
    const raHalfDeg = Math.min(halfWidthDeg / cosDec, 3) + CELL_DEG;
    const decHalfDeg = halfHeightDeg + CELL_DEG;

    const decMin = Math.max(-90, this.dec - decHalfDeg);
    const decMax = Math.min(90, this.dec + decHalfDeg);
    const cj0 = clamp(Math.floor((decMin + 90) / CELL_DEG), 0, DEC_CELLS - 1);
    const cj1 = clamp(Math.floor((decMax + 90) / CELL_DEG), 0, DEC_CELLS - 1);

    // Near the pole the field spans a lot of RA; cap the sweep and accept a
    // slightly thinner field there rather than iterating hundreds of cells.
    const raHalfCells = Math.min(Math.ceil(raHalfDeg / CELL_DEG), 40);
    const centreCell = Math.floor(this.effectiveRa() / CELL_HOURS);

    for (let cj = cj0; cj <= cj1; cj++) {
      for (let k = -raHalfCells; k <= raHalfCells; k++) {
        const ci = (((centreCell + k) % RA_CELLS) + RA_CELLS) % RA_CELLS;
        visit(this.cellStars(ci, cj));
      }
    }
  }

  private cellStars(ci: number, cj: number): Star[] {
    const key = cj * RA_CELLS + ci;
    const cached = this.cellCache.get(key);
    if (cached) return cached;

    const rand = seededRandom(hash2(ci, cj));
    const decCentre = -90 + (cj + 0.5) * CELL_DEG;
    const raCentre = (ci + 0.5) * CELL_HOURS;
    // Equal-area correction: a cell of constant RA width shrinks towards the pole.
    const count = Math.round(
      (STARS_PER_SQ_DEG / CELLS_PER_SQ_DEG) * Math.max(0.02, Math.cos(decCentre * DEG)) * bandFactor(raCentre, decCentre),
    );

    const stars: Star[] = [];
    for (let i = 0; i < count; i++) {
      const ra = (ci + rand()) * CELL_HOURS;
      const dec = -90 + (cj + rand()) * CELL_DEG;
      const u = Math.max(1e-6, rand());
      const mag = MAG_MAX + Math.log10(u) / MAG_SLOPE;
      const toneRoll = rand();
      const tone = TONE_CUMULATIVE.findIndex((edge) => toneRoll <= edge);
      stars.push({ ra, dec, mag, tone: tone < 0 ? 2 : tone });
    }

    this.cellCache.set(key, stars);
    // A long slew visits many cells; drop the lot rather than grow without bound.
    if (this.cellCache.size > 600) this.cellCache.clear();
    return stars;
  }

  private drawDeepSky(): void {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'lighter';
    const gain = this.gain();

    for (const dso of DEEP_SKY) {
      if (!this.project(dso.ra, dso.dec)) continue;
      const { x, y } = this.projected;
      // VISTA's field is 71.84′ × 88.35′, north up. Project its centre with
      // the same mount coordinates and plate scale used by the star catalogue.
      if (dso.id === 'm42' && this.orion.naturalWidth) {
        const w = 71.84 * 60 * PX_PER_ARCSEC;
        const h = 88.35 * 60 * PX_PER_ARCSEC;
        if (x + w / 2 > 0 && x - w / 2 < this.width && y + h / 2 > 0 && y - h / 2 < this.height) {
          ctx.save();
          ctx.globalAlpha = Math.min(1, gain * FILTER_RESPONSE[this.filter].nebula);
          const blur = Math.max(0, (this.fwhm() - BEST_FWHM_ARCSEC) / 2.355);
          ctx.filter = `blur(${Math.min(12, blur)}px) saturate(${this.filter === 'visual' ? 1 : 0.12})`;
          ctx.drawImage(this.orion, x - w / 2, y - h / 2, w, h);
          ctx.restore();
        }
        continue;
      }
      const radius = (dso.size / 2) * PX_PER_ARCSEC;
      if (x < -radius * 2 || x > this.width + radius * 2 || y < -radius * 2 || y > this.height + radius * 2) continue;

      const response = FILTER_RESPONSE[this.filter][dso.type];
      const flux = Math.pow(10, -0.4 * (dso.mag - FLUX_REF_MAG)) * gain * response;
      const brightness = 1 - Math.exp(-flux * 3.2);
      if (brightness < 0.01) continue;

      if (dso.type === 'cluster') {
        this.drawCluster(dso, x, y, radius, brightness);
        continue;
      }
      const tint =
        dso.type === 'galaxy' ? GALAXY_TINT[this.filter] : dso.type === 'planetary' ? PLANETARY_TINT[this.filter] : NEBULA_TINT[this.filter];
      this.drawBlob(x, y, radius, tint, brightness, dso.pa, dso.flatten, dso.type === 'planetary');
    }

    ctx.globalAlpha = 1;
  }

  private drawBlob(
    x: number,
    y: number,
    radius: number,
    tint: [number, number, number],
    brightness: number,
    pa: number,
    flatten: number,
    shell: boolean,
  ): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((pa * DEG) / 1);
    ctx.scale(1, 1 - flatten);

    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    const colour = (alpha: number): string => `rgba(${tint[0]}, ${tint[1]}, ${tint[2]}, ${alpha.toFixed(3)})`;
    if (shell) {
      // A planetary nebula is a shell: bright rim, hollow middle.
      gradient.addColorStop(0, colour(brightness * 0.18));
      gradient.addColorStop(0.55, colour(brightness * 0.42));
      gradient.addColorStop(0.82, colour(brightness * 0.8));
      gradient.addColorStop(1, colour(0));
    } else {
      gradient.addColorStop(0, colour(brightness * 0.85));
      gradient.addColorStop(0.3, colour(brightness * 0.5));
      gradient.addColorStop(0.65, colour(brightness * 0.2));
      gradient.addColorStop(1, colour(0));
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawCluster(dso: DeepSkyObject, x: number, y: number, radius: number, brightness: number): void {
    const ctx = this.ctx;
    // A cluster is stars, so it is drawn as stars: a deterministic cloud
    // around the centre, plus a faint unresolved glow.
    const rand = seededRandom(hash2(Math.round(dso.ra * 1000), Math.round(dso.dec * 1000)));
    const count = dso.id === 'm45' ? 46 : 130;
    const sprite = this.sprites[0]!;
    for (let i = 0; i < count; i++) {
      // Box–Muller, so the cluster is dense in the middle and thin at the edge.
      const u1 = Math.max(1e-6, rand());
      const u2 = rand();
      const r = Math.sqrt(-2 * Math.log(u1)) * 0.42;
      const theta = 2 * Math.PI * u2;
      const sx = x + Math.cos(theta) * r * radius;
      const sy = y + Math.sin(theta) * r * radius;
      if (sx < -20 || sx > this.width + 20 || sy < -20 || sy > this.height + 20) continue;
      const mag = dso.id === 'm45' ? 2.6 + rand() * 3.4 : 9 + rand() * 5;
      const peak = 1 - Math.exp(-Math.pow(10, -0.4 * (mag - FLUX_REF_MAG)) * this.gain() * FLUX_TO_PEAK);
      if (peak < 0.02) continue;
      const size = 10 + peak * 14;
      ctx.globalAlpha = peak;
      ctx.drawImage(sprite, sx - size / 2, sy - size / 2, size, size);
    }
    ctx.globalAlpha = 1;
    this.drawBlob(x, y, radius * 0.7, GALAXY_TINT[this.filter], brightness * 0.35, 0, 0, false);
  }

  private drawVignette(): void {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    const radius = Math.hypot(this.width, this.height) / 2;
    const gradient = ctx.createRadialGradient(this.width / 2, this.height / 2, radius * 0.55, this.width / 2, this.height / 2, radius);
    gradient.addColorStop(0, 'rgba(0, 0, 0, 0)');
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0.42)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, this.width, this.height);
  }

  // ── sprites ───────────────────────────────────────────────────────────────

  /**
   * One point-spread function per star colour: a Gaussian core with a faint
   * halo, which is what an airy disc smeared by seeing and defocus looks like
   * on a sensor. Drawing a sprite scaled by the current FWHM is far cheaper
   * than building a gradient per star per frame.
   */
  private buildSprite(tint: [number, number, number]): HTMLCanvasElement {
    const size = 48;
    const sigma = 3;
    const canvas = createCanvas(size, size);
    const ctx = context2d(canvas);
    const image = ctx.createImageData(size, size);
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const r = Math.hypot(px - size / 2 + 0.5, py - size / 2 + 0.5);
        const core = Math.exp(-(r * r) / (2 * sigma * sigma));
        const halo = 0.05 / Math.pow(1 + (r / sigma) ** 2, 1.5);
        const alpha = clamp(core + halo, 0, 1);
        const offset = (py * size + px) * 4;
        image.data[offset] = tint[0];
        image.data[offset + 1] = tint[1];
        image.data[offset + 2] = tint[2];
        image.data[offset + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  /** A tile of read noise: dark, slightly Gaussian, tiled across the frame. */
  private buildNoiseTile(seed: number): HTMLCanvasElement {
    const size = 256;
    const canvas = createCanvas(size, size);
    const ctx = context2d(canvas);
    const image = ctx.createImageData(size, size);
    const rand = seededRandom(seed);
    for (let i = 0; i < size * size; i++) {
      const gaussian = Math.sqrt(-2 * Math.log(Math.max(1e-6, rand()))) * Math.cos(2 * Math.PI * rand());
      const value = clamp(Math.round(26 + gaussian * 16), 0, 255);
      const offset = i * 4;
      image.data[offset] = value;
      image.data[offset + 1] = value;
      image.data[offset + 2] = value;
      image.data[offset + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }
}
