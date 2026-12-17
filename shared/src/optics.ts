import type { Device } from './protocol.js';

export const subjects = {
  moon: { title: 'Moon', kind: 'telescope', model: 'Tycho · Lunar telescope', detail: 'Tycho crater' },
  diatom: {
    title: 'Diatom',
    kind: 'microscope',
    model: 'Arachnoidiscus · Microscope',
    detail: 'Arachnoidiscus · False colour',
  },
} as const;
export type Subject = keyof typeof subjects;

export function subjectFor(device?: Device | null): Subject | undefined {
  const manifest = device?.manifest;
  if (!manifest?.simulation) return;
  return (Object.keys(subjects) as Subject[]).find(
    (key) => subjects[key].kind === manifest.kind && subjects[key].model === manifest.model,
  );
}

export function hasFocus(device: Device, value: number) {
  return device.manifest.controls.some(
    (c) =>
      c.id === 'focus' && c.type === 'range' && !c.readonly && value >= (c.min ?? 0) && value <= (c.max ?? 100),
  );
}

export function plannedOptics(device: Device | null, frame: string | null) {
  if (!device || !subjectFor(device) || !frame?.match(/^f\d{1,2}(\.5)?$/)) return;
  const value = Number(frame.slice(1));
  if (hasFocus(device, value)) return value;
}

// Map transmitted intensity to a false-colour display. The original slide is
// monochrome. The palette never changes the position or shape of the pores.
const palette = [
  [2, 7, 9],
  [9, 37, 41],
  [31, 104, 115],
  [115, 200, 199],
  [235, 245, 223],
  [247, 177, 72],
  [188, 88, 16],
];
const spectral = Array.from({ length: 256 }, (_, index) => {
  const t = (1 - index / 255) * (palette.length - 1);
  const i = Math.min(Math.floor(t), palette.length - 2);
  return palette[i]!.map((a, c) => Math.round(a + (palette[i + 1]![c]! - a) * (t - i)));
});

export async function photographicField(subject: Subject, detail: boolean, small = false, base = '/') {
  const img = new Image();
  const tycho = subject === 'moon' && detail;
  img.src = base + 'media/half/' + (tycho ? 'tycho' : subject + (small ? '-sm' : '')) + '.webp';
  await img.decode();
  const field = document.createElement('canvas');
  const micro = subject === 'diatom';
  const size = Math.round(img.width * (micro ? 0.612 : 0.826));
  field.width = tycho ? img.width : size;
  field.height = tycho ? img.height : size;
  const ctx = field.getContext('2d')!;
  if (tycho) {
    ctx.filter = 'contrast(1.4)';
    ctx.drawImage(img, 0, 0);
    return field;
  }
  // Register the two optical centres and limbs at the same radius.
  const x = img.width * (micro ? 0.493 : 0.502);
  const y = img.height * (micro ? 0.517 : 0.51);
  ctx.drawImage(img, Math.round(size / 2 - x), Math.round(size / 2 - y));
  const pixels = ctx.getImageData(0, 0, size, size);
  const data = pixels.data;
  for (let i = 0; i < data.length; i += 4) {
    if (micro) {
      const colour = spectral[data[i]!]!;
      data[i] = colour[0]!;
      data[i + 1] = colour[1]!;
      data[i + 2] = colour[2]!;
    } else {
      data[i] = data[i + 1] = data[i + 2] = (data[i + 1]! - 12) * 1.23;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return field;
}

/** One optical model for the free study, the stream and the saved photograph. */
export function projectField(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  subject: Subject,
  focus: number,
  zoom = 1,
  x = 0,
  y = 0,
  light = 100,
) {
  const { width: w, height: h } = ctx.canvas;
  const micro = subject === 'diatom';
  const width = (source.width * (micro ? 0.69 : 1)) / zoom;
  const height = (width * h) / w;
  const left = (source.width - width) * (0.5 + x / 200);
  const top = (source.height - height) * ((micro ? 0.67 : 0.5) + y / 200);
  const blur = (Math.min(15, Math.abs(focus - 50) ** 1.4 * 0.35) * w) / 1920;
  ctx.save();
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  ctx.filter = 'brightness(' + light + '%) blur(' + blur + 'px)';
  ctx.drawImage(source, left, top, width, height, 0, 0, w, h);
  ctx.restore();
}
