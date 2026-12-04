/**
 * `?loopback=1` — a local canvas published as if it were the machine's video.
 *
 * This exists so the video path, the layout, the capture flow and the aperture
 * can be checked without a device. It is not a simulation of a machine: the
 * frame says LOOPBACK in the corner, because a picture that pretends to be a
 * remote camera would be exactly the kind of lie this product is built against.
 */

export interface LoopbackStream {
  stream: MediaStream;
  canvas: HTMLCanvasElement;
  stop(): void;
}

export function createLoopbackStream(width = 1280, height = 720): LoopbackStream {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot draw to a canvas.');

  const started = performance.now();
  let frame = 0;
  let raf = 0;
  let stopped = false;

  // A dim room with a window, a slow pan and a reticle: enough structure for
  // the eye to judge motion, latency and framing.
  const lights = Array.from({ length: 22 }, (_, i) => ({
    x: (i * 197) % width,
    y: height * 0.42 + ((i * 53) % Math.round(height * 0.2)),
    w: 6 + ((i * 7) % 14),
    h: 8 + ((i * 11) % 26),
    phase: i * 0.7,
  }));

  const draw = () => {
    if (stopped) return;
    const t = (performance.now() - started) / 1000;
    frame += 1;
    const pan = (t * 14) % width;

    // Room: a vertical luminance ramp, no colour.
    const ramp = ctx.createLinearGradient(0, 0, 0, height);
    ramp.addColorStop(0, '#0d0e11');
    ramp.addColorStop(0.55, '#1b1c20');
    ramp.addColorStop(1, '#070709');
    ctx.fillStyle = ramp;
    ctx.fillRect(0, 0, width, height);

    // Window band with a slow pan, wrapped so it never runs out.
    ctx.fillStyle = '#23252b';
    ctx.fillRect(0, height * 0.38, width, height * 0.26);
    for (const light of lights) {
      const x = (light.x + pan) % width;
      const flicker = 0.55 + 0.45 * Math.sin(t * 1.7 + light.phase);
      ctx.fillStyle = `rgba(237, 235, 230, ${(0.18 + 0.5 * flicker).toFixed(3)})`;
      ctx.fillRect(x, light.y, light.w, light.h);
    }

    // Reticle, drawn as hairlines.
    ctx.strokeStyle = 'rgba(237, 235, 230, 0.55)';
    ctx.lineWidth = 1;
    const cx = width / 2;
    const cy = height / 2;
    ctx.beginPath();
    ctx.moveTo(cx - 28, cy);
    ctx.lineTo(cx - 8, cy);
    ctx.moveTo(cx + 8, cy);
    ctx.lineTo(cx + 28, cy);
    ctx.moveTo(cx, cy - 28);
    ctx.lineTo(cx, cy - 8);
    ctx.moveTo(cx, cy + 8);
    ctx.lineTo(cx, cy + 28);
    ctx.stroke();

    // Burn-in, lower left, in mono — the same place a simulation marks itself.
    ctx.font = '500 15px "IBM Plex Mono", ui-monospace, monospace';
    ctx.fillStyle = 'rgba(237, 235, 230, 0.86)';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('LOOPBACK · LOCAL CANVAS · NO MACHINE', 24, height - 24);
    ctx.textAlign = 'right';
    ctx.fillText(`${String(frame).padStart(5, '0')}  ${t.toFixed(1)} s`, width - 24, height - 24);
    ctx.textAlign = 'left';

    raf = window.requestAnimationFrame(draw);
  };

  draw();

  const stream = canvas.captureStream(30);

  return {
    stream,
    canvas,
    stop() {
      stopped = true;
      window.cancelAnimationFrame(raf);
      stream.getTracks().forEach((track) => track.stop());
    },
  };
}
