import { useEffect, useRef } from 'react';

// Sample the actual decoded image, with the same centre crop as object-fit:cover.
// No new request, thumbnail upscale, DOM snapshot or readback from the stream.
export function Loupe({ split = false }: { split?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const glass = ref.current!;
    const parent = glass.parentElement!;
    const surface = split ? parent.querySelector<HTMLElement>('.disc')! : parent;
    const canvas = glass.querySelector('canvas')!;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let frame = 0;
    let timer = 0;
    let contact: PointerEvent | undefined;
    const hide = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      contact = undefined;
      delete surface.dataset.inspected;
      glass.removeAttribute('data-open');
    };
    const inspect = (e: Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerType'>) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = surface.getBoundingClientRect();
        if (r.width === 0 || surface.closest('[inert]') || Math.abs(r.width - surface.offsetWidth) > 1)
          return hide();
        const x = e.clientX - r.x,
          y = e.clientY - r.y;
        if (x < 0 || y < 0 || x > r.width || y > r.height) return hide();
        const size = glass.offsetWidth;
        const zoom = 2;
        const radius = size / (2 * zoom);
        const draw = (src: HTMLCanvasElement | HTMLImageElement) => {
          const w = src instanceof HTMLImageElement ? src.naturalWidth : src.width;
          const h = src instanceof HTMLImageElement ? src.naturalHeight : src.height;
          if (w <= 1 || h <= 1) return;
          const ratio = Math.min(w / r.width, h / r.height);
          const sx = w / 2 + (x - r.width / 2 - radius) * ratio;
          const sy = h / 2 + (y - r.height / 2 - radius) * ratio;
          ctx.drawImage(src, sx, sy, 2 * radius * ratio, 2 * radius * ratio, 0, 0, canvas.width, canvas.height);
        };
        const sources = surface.querySelectorAll<HTMLCanvasElement | HTMLImageElement>(
          split ? '.disc-image > :is(img, canvas)' : ':scope > :is(canvas[data-ready=true],img)',
        );
        if (
          sources.length !== (split ? 2 : 1) ||
          [...sources].some((src) =>
            src instanceof HTMLImageElement ? !src.naturalWidth : src.dataset.ready !== 'true',
          )
        )
          return hide();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        draw(sources[0]!);
        if (split) {
          const cut = (parent.querySelector('input')!.valueAsNumber * r.width) / 100;
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, 0, canvas.width * (0.5 + (cut - x) / (radius * 2)), canvas.height);
          ctx.clip();
          draw(sources[1]!);
          ctx.restore();
        }
        // Keep the glass inside the viewport. Touch gets an offset above the finger.
        const clamp = (n: number, extent: number) => Math.max(6, Math.min(n - size / 2, extent - size - 6));
        const px = clamp(e.clientX, innerWidth) - r.x;
        const localY = y - (e.pointerType === 'touch' ? size * 0.72 : 0);
        const py = surface.classList.contains('trial-field')
          ? clamp(localY, r.height)
          : clamp(r.y + localY, innerHeight) - r.y;
        glass.style.transform = 'translate3d(' + px + 'px,' + py + 'px,0)';
        surface.dataset.inspected = 'true';
        glass.setAttribute('data-open', '');
      });
    };
    const move = (e: PointerEvent) => {
      // WebKit can send a compatibility mousemove at the old tap location
      // when the trial slides under a finger that has already lifted.
      if (e.pointerType === 'mouse' && !matchMedia('(any-hover: hover)').matches) return hide();
      if (!e.isPrimary || (e.target as Element).closest('a,button,input')) return hide();
      if (e.pointerType === 'touch') {
        if (surface.dataset.inspected) inspect(e);
        else if (contact && Math.hypot(e.clientX - contact.clientX, e.clientY - contact.clientY) > 4) hide();
        return;
      }
      if (e.buttons && split) return hide();
      inspect(e);
    };
    const down = (e: PointerEvent) => {
      hide();
      if (!e.isPrimary || (e.target as Element).closest('a,button,input')) return;
      if (e.pointerType === 'touch') {
        contact = e;
        timer = window.setTimeout(() => inspect(e), 340);
      }
    };
    // Let the split control consume a completed long press before clearing it.
    const up = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      timer = window.setTimeout(hide, 0);
    };
    surface.addEventListener('pointermove', move);
    surface.addEventListener('pointerdown', down);
    surface.addEventListener('pointerleave', hide);
    surface.addEventListener('pointercancel', hide);
    surface.addEventListener('pointerup', up);
    window.addEventListener('scroll', hide, { passive: true, capture: true });
    window.addEventListener('blur', hide);
    return () => {
      hide();
      surface.removeEventListener('pointermove', move);
      surface.removeEventListener('pointerdown', down);
      surface.removeEventListener('pointerleave', hide);
      surface.removeEventListener('pointercancel', hide);
      surface.removeEventListener('pointerup', up);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, [split]);
  return (
    <div className="loupe" ref={ref} aria-hidden="true">
      <canvas width="440" height="440" />
      <span>2×</span>
    </div>
  );
}
