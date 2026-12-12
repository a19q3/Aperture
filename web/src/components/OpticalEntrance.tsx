import { ArrowDown, ArrowUpRight, ScanLine } from 'lucide-react';
import { Icon } from '../design/Icon';
import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);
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
  const readout = useRef<HTMLSpanElement>(null);
  const reduced = useReducedMotion();
  const [nearby, setNearby] = useState(false);
  useEffect(() => {
    const rail = track.current;
    if (reduced || !rail) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setNearby(true);
      observer.disconnect();
    }, { rootMargin: '45% 0px' });
    observer.observe(rail);
    return () => observer.disconnect();
  }, [reduced]);

  useEffect(() => {
    const rail = track.current;
    const pin = stage.current;
    const screen = canvas.current;
    if (reduced || !nearby || !rail || !pin || !screen) return;
    const context = screen.getContext('2d', { alpha: false });
    if (!context) return;
    const density = Math.min(window.devicePixelRatio || 1, 2);
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
    const tier =
      Math.max(pin.clientWidth, pin.clientHeight * 1.6) * density > 1150 ? (memory <= 4 ? 'mid' : 'hi') : 'wide';
    const capacity = tier === 'hi' ? (pin.clientWidth <= 650 ? 8 : 20) : tier === 'mid' ? 16 : 32;
    pin.dataset.quality = tier;
    interface Frame {
      image: CanvasImageSource;
      width: number;
      height: number;
      close?: () => void;
    }
    const frames = new Map<number, Frame>();
    const loading = new Set<number>();
    const failed = new Set<number>();
    const playhead = { progress: 0 };
    let disposed = false;
    let animation = 0;
    let desired = 0;
    let velocity = 0;
    let lastPaint = '';
    let lastFrameLabel = '';
    let skyFrame: Frame | null = null;
    const jobs = new Map<number, { resolve: (frame: Frame) => void; reject: () => void }>();
    let nextJob = 0;
    let decoder: Worker | null = null;
    try {
      if (typeof Worker !== 'undefined' && typeof createImageBitmap === 'function')
        decoder = new Worker(new URL('../lib/frame-decoder.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      /* The native image path remains available. */
    }
    if (decoder) {
      decoder.onmessage = (event: MessageEvent<{ id: number; bitmap?: ImageBitmap; error?: boolean }>) => {
        const job = jobs.get(event.data.id);
        jobs.delete(event.data.id);
        const bitmap = event.data.bitmap;
        if (!job || disposed) {
          bitmap?.close();
          return;
        }
        if (!bitmap) {
          job.reject();
          return;
        }
        job.resolve({ image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() });
      };
      decoder.onerror = () => {
        for (const job of jobs.values()) job.reject();
        jobs.clear();
        decoder?.terminate();
        decoder = null;
      };
    }
    async function decode(url: string): Promise<Frame> {
      if (decoder) {
        try {
          return await new Promise<Frame>((resolve, reject) => {
            const id = ++nextJob;
            jobs.set(id, { resolve, reject });
            decoder!.postMessage({ id, url, maximumWidth: memory <= 4 ? 1280 : 1920 });
          });
        } catch {
          /* Unsupported decoders fall back to native images. */
        }
      }
      if (disposed) throw new Error('Entrance disposed.');
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      await img.decode();
      return { image: img, width: img.naturalWidth, height: img.naturalHeight };
    }

    function queue() {
      if (!disposed && !animation) animation = requestAnimationFrame(paint);
    }
    void decode(MEDIA + (pin.clientWidth * density > 1200 ? '/vista-orion.webp' : '/vista-orion-small.webp'))
      .then((frame) => {
        if (disposed) {
          frame.close?.();
          return;
        }
        skyFrame = frame;
        queue();
      })
      .catch(() => {});

    function loadFrame(index: number) {
      if (disposed || frames.has(index) || loading.has(index) || failed.has(index)) return;
      loading.add(index);
      void decode(MEDIA + '/' + tier + '/' + String(index).padStart(2, '0') + '.webp')
        .then((frame) => {
          if (disposed) {
            frame.close?.();
            return;
          }
          frames.set(index, frame);
          while (frames.size > capacity) {
            const farthest = [...frames.keys()].sort((a, b) => Math.abs(b - desired) - Math.abs(a - desired))[0]!;
            frames.get(farthest)?.close?.();
            frames.delete(farthest);
          }
        })
        .catch(() => failed.add(index))
        .finally(() => {
          loading.delete(index);
          if (!disposed) {
            preload();
            queue();
          }
        });
    }
    function preload() {
      const center = Math.floor(desired);
      const direction = velocity < 0 ? -1 : 1;
      const radius = Math.min(Math.floor(capacity / 2) - 1, 4 + Math.ceil(Math.abs(velocity) / 900));
      const order = [center, Math.min(LAST, center + 1)];
      for (let offset = 1; offset <= radius; offset++) {
        order.push(center + offset * direction, center - offset * direction);
      }
      for (const index of order) {
        if (loading.size >= (memory <= 4 ? 3 : 5)) break;
        if (index >= 0 && index <= LAST) loadFrame(index);
      }
    }
    function paint() {
      animation = 0;
      if (disposed || document.hidden) return;
      const width = pin!.clientWidth;
      const height = pin!.clientHeight;
      const bounds = rail!.getBoundingClientRect();
      if (!width || !height || bounds.bottom < 0 || bounds.top > innerHeight) return;
      const p = clamp(playhead.progress);
      pin!.dataset.scrub = Math.abs(p - Number(pin!.dataset.targetProgress ?? 0)) < 0.0001 ? 'settled' : 'tracking';
      desired = ease(0.09, 0.7, p) * LAST;
      preload();
      const lower = Math.floor(desired);
      const upper = Math.min(LAST, lower + 1);
      const ready = frames.has(lower) && frames.has(upper);
      pin!.dataset.progress = p.toFixed(4);
      pin!.dataset.frameReady = String(ready && (p <= 0.57 || skyFrame !== null));
      pin!.dataset.cachedFrames = String(frames.size);
      pin!.style.setProperty('--journey', String(p));
      pin!.style.setProperty('--portrait', String(frames.size ? 1 - ease(0.015, 0.2, p) : 1));
      const titleHandoff = skyFrame ? ease(0.62, 0.85, p) : 0;
      pin!.style.setProperty('--opening-type', String(1 - titleHandoff));
      pin!.style.setProperty('--field-type', String(titleHandoff));
      pin!.style.setProperty('--title-shift', `${-18 * titleHandoff}px`);
      const frameIndex = Math.round(desired);
      const frameLabel = p > 0.74 ? 'M42 · VISTA' : `IRIS ${String(frameIndex).padStart(2, '0')} / ${LAST}`;
      if (readout.current && frameLabel !== lastFrameLabel) {
        lastFrameLabel = frameLabel;
        readout.current.textContent = frameLabel;
      }
      const nearest = frames.has(lower)
        ? lower
        : [...frames.keys()].reduce<number | undefined>((best, frame) =>
            best === undefined || Math.abs(frame - desired) < Math.abs(best - desired) ? frame : best, undefined);
      const signature = p.toFixed(5) + ':' + nearest + ':' + ready + ':' + Boolean(skyFrame);
      if (lastPaint === signature) return;
      lastPaint = signature;
      const scale = Math.min(density, (memory <= 4 ? 1280 : 1920) / width);
      const w = Math.round(width * scale);
      const h = Math.round(height * scale);
      if (screen!.width !== w || screen!.height !== h) {
        screen!.width = w;
        screen!.height = h;
      }
      const ctx = context!;
      const compact = width <= 720;
      const cx = w * ((compact ? 0.56 : 0.64) - ease(0.38, 0.82, p) * (compact ? 0.06 : 0.14));
      const cy = h * ((compact ? 0.33 : 0.48) + ease(0.38, 0.82, p) * (compact ? 0.17 : 0.02));
      function cover(frame: Frame, zoom: number, fx: number, fy: number) {
        const fit = Math.max(w / frame.width, h / frame.height) * zoom;
        const x = Math.min(0, Math.max(w - frame.width * fit, cx - frame.width * fit * fx));
        const y = Math.min(0, Math.max(h - frame.height * fit, cy - frame.height * fit * fy));
        ctx.drawImage(frame.image, -x / fit, -y / fit, w / fit, h / fit, 0, 0, w, h);
      }
      if (nearest !== undefined) {
        const zoom = 1.12 + 0.65 * ease(0.34, 0.85, p);
        cover(frames.get(nearest)!, zoom, 0.49, 0.48);
        if (ready && upper !== lower) {
          ctx.globalAlpha = desired - lower;
          cover(frames.get(upper)!, zoom, 0.49, 0.48);
          ctx.globalAlpha = 1;
        }
        screen!.style.opacity = '1';
      }
      if (skyFrame && p > 0.57) {
        const opening = ease(0.57, 0.94, p);
        ctx.save();
        ctx.globalAlpha = opening;
        cover(skyFrame, 1 + 0.2 * (1 - opening), 0.49, 0.52);
        ctx.restore();
      }
    }
    pin.dataset.scrub = 'settled';
    const tween = gsap.to(playhead, {
      progress: 1,
      ease: 'none',
      onUpdate: queue,
      scrollTrigger: {
        trigger: rail,
        start: 'top top',
        end: () => '+=' + Math.max(1, rail.offsetHeight - pin.offsetHeight),
        scrub: 0.16,
        invalidateOnRefresh: true,
        onUpdate: (self) => {
          velocity = self.getVelocity();
          pin.dataset.scrub = 'tracking';
          pin.dataset.targetProgress = self.progress.toFixed(4);
          queue();
        },
        onScrubComplete: () => {
          pin.dataset.scrub = 'settled';
          queue();
        },
        onRefresh: queue,
      },
    });
    const observer = new ResizeObserver(() => {
      lastPaint = '';
      ScrollTrigger.refresh();
      queue();
    });
    observer.observe(pin);
    document.addEventListener('visibilitychange', queue);
    loadFrame(0);
    queue();
    return () => {
      disposed = true;
      tween.scrollTrigger?.kill();
      tween.kill();
      observer.disconnect();
      document.removeEventListener('visibilitychange', queue);
      cancelAnimationFrame(animation);
      decoder?.terminate();
      for (const job of jobs.values()) job.reject();
      jobs.clear();
      for (const frame of frames.values()) frame.close?.();
      frames.clear();
      skyFrame?.close?.();
      pin.removeAttribute('style');
      screen.style.opacity = '0';
    };
  }, [nearby, reduced]);

  return (
    <section ref={track} id="iris" className="optical-track" data-reduced={reduced || undefined} aria-label="Optical entrance">
      <div ref={stage} className="optical-stage">
        <picture className="optical-poster">
          <img
            src={MEDIA + '/iris-portrait.webp'}
            srcSet={MEDIA + '/iris-portrait-small.webp 1080w, ' + MEDIA + '/iris-portrait.webp 2511w'}
            sizes="(max-width:650px) 100vh, 87vw"
            loading="lazy" fetchPriority="low"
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
            <h2>Look<br />closer.</h2>
            <p className="optical-deck">Take control of a remote instrument. Tune the view and keep the frame you find.</p>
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
              <Icon glyph={ScanLine} /> Compare frames
            </a>
            <a href="#index">
              Browse instruments <Icon glyph={ArrowDown} />
            </a>
          </div>
        </div>
        <div className="optical-foot">
          <span className="optical-scroll"><Icon glyph={ArrowDown} size={14} /> Scroll to open the iris</span>
          <span className="optical-progress" aria-hidden="true">
            <i />
          </span>
          <span ref={readout} className="optical-frame-readout" aria-hidden="true">
            IRIS 00 / {LAST}
          </span>
          <a href="/media/credits.html">Film &amp; frame credits <Icon glyph={ArrowUpRight} size={14} /></a>
        </div>
      </div>
    </section>
  );
}
