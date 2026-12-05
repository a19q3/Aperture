import { useEffect, useRef } from 'react';
import { useReducedMotion } from '../lib/hooks';

const MEDIA = '/media/optics';
const LAST = 60;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
function ease(start: number, end: number, value: number) {
  const t = clamp((value - start) / (end - start));
  return t * t * (3 - 2 * t);
}

/** Each scroll position addresses a particular exposure of the real moving iris.
 * Decode a small neighbourhood, so reversing does not depend on a video keyframe. */
export function OpticalEntrance() {
  const track = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    const rail = track.current,
      pin = stage.current,
      screen = canvas.current;
    if (reduced || !rail || !pin || !screen) return;
    const g = screen.getContext('2d', { alpha: false });
    if (!g) return;
    let disposed = false,
      animation = 0,
      targetFrame = 0;
    const rasterWidth = Math.max(pin.clientWidth, pin.clientHeight * 1.6) * (window.devicePixelRatio || 1);
    const tier = rasterWidth > 1150 ? 'hi' : rasterWidth > 640 ? 'wide' : 'small';
    const cacheRadius = tier === 'hi' ? 4 : 9;
    const frames = new Map<number, HTMLImageElement>();
    const pending = new Set<number>();
    const failed = new Set<number>();
    const queue = () => {
      if (!disposed && !animation) animation = requestAnimationFrame(draw);
    };
    function still(url: string) {
      const image = new Image();
      image.onload = queue;
      image.src = url;
      return image;
    }
    const outline = still(MEDIA + '/trace.webp');
    const sky = still(MEDIA + (rasterWidth > 1200 ? '/vista-orion.webp' : '/vista-orion-small.webp'));
    function fetchFrame(i: number) {
      if (frames.has(i) || pending.has(i) || failed.has(i)) return;
      pending.add(i);
      const img = new Image();
      img.onload = () => {
        pending.delete(i);
        if (disposed) return;
        if (Math.abs(i - targetFrame) <= cacheRadius) frames.set(i, img);
        queue();
      };
      img.onerror = () => {
        pending.delete(i);
        failed.add(i);
        queue();
      };
      img.src = MEDIA + '/' + tier + '/' + String(i).padStart(2, '0') + '.webp';
    }
    function draw() {
      animation = 0;
      const bounds = rail!.getBoundingClientRect();
      const width = pin!.clientWidth,
        height = pin!.clientHeight;
      if (!width || !height || bounds.bottom < 0 || bounds.top > window.innerHeight) return;
      const compact = width <= 720;
      const p = clamp(-bounds.top / Math.max(1, bounds.height - height));
      pin!.style.setProperty('--journey', String(p));
      pin!.style.setProperty('--portrait', String(1 - ease(.035, .22, p)));
      pin!.style.setProperty('--opening-type', String(1 - ease(0.13, 0.42, p)));
      pin!.style.setProperty('--field-type', String(ease(0.77, 0.94, p)));
      pin!.style.setProperty('--title-shift', String(ease(0.06, 0.42, p) * -36) + 'px');
      pin!.dataset.progress = p.toFixed(3);
      targetFrame = Math.round(ease(0.12, 0.67, p) * LAST);
      for (const k of frames.keys()) if (Math.abs(k - targetFrame) > cacheRadius) frames.delete(k);
      for (const offset of [0, 1, -1, 2, -2, 3, -3]) {
        if (pending.size >= 5) break;
        fetchFrame(Math.max(0, Math.min(LAST, targetFrame + offset)));
      }
      const density = Math.min(window.devicePixelRatio || 1, 2.5, 2560 / width);
      const w = Math.round(width * density),
        h = Math.round(height * density);
      if (screen!.width !== w || screen!.height !== h) {
        screen!.width = w;
        screen!.height = h;
      }
      const ctx = g!;
      const cx = w * ((compact ? 0.56 : 0.64) - ease(0.38, 0.82, p) * (compact ? 0.06 : 0.14));
      const cy = h * ((compact ? 0.33 : 0.48) + ease(0.38, 0.82, p) * (compact ? 0.17 : 0.02));
      function cover(img: HTMLImageElement, zoom: number, x: number, y: number, fx: number, fy: number) {
        const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight) * zoom;
        const iw = img.naturalWidth * scale,
          ih = img.naturalHeight * scale;
        ctx.drawImage(
          img,
          Math.min(0, Math.max(w - iw, x - iw * fx)),
          Math.min(0, Math.max(h - ih, y - ih * fy)),
          iw,
          ih,
        );
      }
      const closest = [...frames.keys()].sort((a, b) => Math.abs(a - targetFrame) - Math.abs(b - targetFrame))[0];
      pin!.dataset.frameReady = String(closest === targetFrame && (p <= 0.54 || sky.naturalWidth > 0));
      const lens = closest === undefined ? null : frames.get(closest);
      const zoom = 1.16 + 0.09 * ease(0.12, 0.4, p) + 0.61 * ease(0.4, 0.83, p);
      if (lens) {
        cover(lens, zoom, cx, cy, 0.49, 0.48);
        if (p < 0.21 && outline.naturalWidth) {
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = 0.74 * (1 - ease(0.025, 0.21, p));
          cover(outline, zoom, cx, cy, 0.49, 0.48);
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = 'source-over';
        }
        screen!.style.opacity = '1';
      }
      if (sky.naturalWidth && p > 0.54) {
        const opening = ease(0.54, 0.91, p);
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, Math.hypot(w, h) * opening, 0, 2 * Math.PI);
        ctx.clip();
        cover(sky, 1 + 0.27 * (1 - opening), cx, cy, 0.49, 0.52);
        ctx.restore();
      }
    }
    const ro = new ResizeObserver(queue);
    ro.observe(rail);
    ro.observe(pin);
    window.addEventListener('scroll', queue, { passive: true });
    queue();
    return () => {
      disposed = true;
      cancelAnimationFrame(animation);
      ro.disconnect();
      window.removeEventListener('scroll', queue);
      frames.clear();
      pin.removeAttribute('style');
      screen.style.opacity = '0';
    };
  }, [reduced]);

  return (
    <section
      ref={track}
      className="optical-track"
      data-reduced={reduced || undefined}
      aria-label="Optical entrance"
    >
      <div ref={stage} className="optical-stage">
        <picture className="optical-poster">
          <img
            src={MEDIA + '/iris-portrait.webp'}
            srcSet={MEDIA + '/iris-portrait-small.webp 1080w, ' + MEDIA + '/iris-portrait.webp 2511w'}
            sizes="(max-width:650px) 100vh, 87vw"
            fetchPriority="high"
            alt="Macro photograph of seven iris blades inside a Canon lens, with a ring of reflected light on the glass."
          />
        </picture>
        <canvas ref={canvas} aria-hidden="true" />
        <div className="optical-shade" />
        <div className="optical-text">
          <div className="optical-title">
            <p className="optical-label">
              Optical study <span>/</span> Orion
            </p>
            <h1>
              Pull
              <br />
              focus.
            </h1>
            <p className="optical-deck">See what focus does to one star.</p>
          </div>
          <div className="optical-arrival" aria-hidden="true">
            <p className="optical-label">
              M42 <span>/</span> ESO · VISTA archive
            </p>
            <p className="optical-display">
              Orion
              <br />
              Nebula.
            </p>
          </div>
          <div className="optical-actions">
            <a className="optical-cta" href="#focus-study">
              Compare frames <span>↗</span>
            </a>
            <a href="#index">
              Browse instruments <span>↘</span>
            </a>
          </div>
        </div>
        <div className="optical-foot">
          <span className="optical-scroll">↓ Scroll to open the iris</span>
          <span className="optical-progress" aria-hidden="true">
            <i />
          </span>
          <a href="/media/credits.html">Film &amp; frame credits ↗</a>
        </div>
      </div>
    </section>
  );
}
