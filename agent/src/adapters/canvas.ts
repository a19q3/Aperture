/**
 * Canvas helpers shared by the three simulated instruments and by the phone
 * camera's frame-grab fallback. Everything here is deliberately small: no
 * rendering library, just Canvas 2D.
 */

export type FrameSource = HTMLCanvasElement | HTMLVideoElement | ImageBitmap;

export function sourceSize(source: FrameSource): { width: number; height: number } {
  if (source instanceof HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  return { width: source.width, height: source.height };
}

export function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser refused a 2D canvas, so no frame can be drawn.');
  return ctx;
}

/**
 * Encode a frame as JPEG. `maxWidth` downscales while keeping the aspect
 * ratio; previews use it so the Explore page gets a cheap frame and the wire
 * stays small.
 */
export async function encodeJpeg(
  source: FrameSource,
  options: { maxWidth?: number; quality: number },
): Promise<Blob> {
  const { width, height } = sourceSize(source);
  if (width <= 0 || height <= 0) throw new Error('There is no frame to encode yet.');

  const scale = options.maxWidth && width > options.maxWidth ? options.maxWidth / width : 1;
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));

  const canvas = createCanvas(outWidth, outHeight);
  const ctx = context2d(canvas);
  // JPEG has no alpha: start from black so a transparent source does not
  // composite against whatever the canvas happened to hold.
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, outWidth, outHeight);
  ctx.drawImage(source, 0, 0, outWidth, outHeight);

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/jpeg', options.quality);
  });
  if (!blob) throw new Error('The browser could not encode a JPEG frame.');
  return blob;
}

/**
 * Re-encode a still as JPEG when the browser handed back something else (some
 * implementations return PNG from `takePhoto()`). The protocol carries captures
 * as `jpegBase64`, so the conversion belongs here rather than at the wire.
 */
export async function blobToJpeg(blob: Blob, quality: number): Promise<Blob> {
  if (blob.type === 'image/jpeg') return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    return await encodeJpeg(bitmap, { quality });
  } finally {
    bitmap.close();
  }
}

/**
 * Burn the word SIMULATION into a frame, lower-left, in mono.
 *
 * This is a hard product requirement (docs/01-product.md §6, docs/03-art-direction.md §7):
 * a simulated instrument must say so in the image itself, not only in the
 * manifest. The base class calls it after every render, so a simulation can
 * never ship an unlabelled frame.
 */
export function burnSimulationLabel(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  tone: 'light' | 'dark' = 'light',
): void {
  const size = Math.max(11, Math.round(width / 72));
  const margin = Math.round(width * 0.022);
  const text = 'SIMULATION';

  ctx.save();
  ctx.font = `500 ${size}px "IBM Plex Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const textWidth = ctx.measureText(text).width;
  const x = margin;
  const baseline = height - margin;
  const padX = Math.round(size * 0.45);
  const padY = Math.round(size * 0.28);

  // A flat plate behind the word keeps it legible on a brightfield frame as
  // well as on a dark sky. No blur, no gradient: it is a stamp, not a glow.
  ctx.fillStyle = tone === 'light' ? 'rgba(8, 8, 10, 0.62)' : 'rgba(243, 241, 236, 0.72)';
  ctx.fillRect(x - padX, baseline - size - padY, textWidth + padX * 2, size + padY * 2);
  ctx.fillStyle = tone === 'light' ? 'rgba(237, 235, 230, 0.94)' : 'rgba(12, 12, 14, 0.94)';
  ctx.fillText(text, x, baseline);
  ctx.restore();
}

/** Deterministic PRNG (mulberry32) so a simulated sky is the same sky every run. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer hash of two cell coordinates, for per-cell seeds. */
export function hash2(a: number, b: number): number {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b)) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39) >>> 0;
  h ^= h >>> 15;
  return h >>> 0;
}

/** Best-effort font warm-up: canvas text silently falls back to a system mono otherwise. */
export async function warmMonoFont(): Promise<void> {
  try {
    if (typeof document !== 'undefined' && 'fonts' in document) {
      await document.fonts.load('500 13px "IBM Plex Mono"');
    }
  } catch {
    // A missing webfont is not a reason to refuse to render a frame.
  }
}
