import { photographicField, projectField, type Subject } from '@aperture/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

// Reuse decoded plates while the zoom and trial views overlap.
const sources = new Map<string, Promise<HTMLCanvasElement>>();
function getSource(subject: Subject, detail: boolean, thumbnail: boolean) {
  const small = !detail && (thumbnail || innerWidth * devicePixelRatio < 1150);
  const key = subject + (subject === 'moon' && detail ? '-tycho' : small ? '-sm' : '');
  if (!sources.has(key)) {
    sources.set(
      key,
      photographicField(subject, detail, small, import.meta.env.BASE_URL).catch((error) => {
        sources.delete(key);
        throw error;
      }),
    );
  }
  return sources.get(key)!;
}

export function OpticalField({
  subject,
  focus,
  thumbnail = false,
}: {
  subject: Subject;
  focus?: number;
  thumbnail?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [field, setField] = useState<{ image: HTMLCanvasElement; subject: Subject }>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const detail = focus !== undefined;
  useEffect(() => {
    let active = true;
    setFailed(false);
    void getSource(subject, detail, thumbnail).then(
      (image) => {
        if (active) setField({ image, subject });
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [subject, detail, retry, thumbnail]);
  useLayoutEffect(() => {
    const surface = canvas.current;
    if (!field || !surface || field.subject !== subject) return;
    const previous = surface.dataset.subject;
    surface.dataset.subject = subject;
    if (previous && previous !== subject && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      surface.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 225, easing: 'ease-out' });
    }
    const ctx = surface.getContext('2d')!;
    if (focus === undefined) {
      surface.width = surface.height = thumbnail ? 128 : field.image.width;
      ctx.drawImage(field.image, 0, 0, surface.width, surface.height);
    } else {
      projectField(ctx, field.image, subject, focus);
    }
  }, [field, focus, subject, thumbnail]);
  if (failed && thumbnail) return null;
  if (failed)
    return (
      <button className="field-retry" onClick={() => setRetry((n) => n + 1)}>
        Reload photograph
      </button>
    );
  return (
    <canvas
      ref={canvas}
      width={detail ? 1920 : 1}
      height={detail ? 1080 : 1}
      role="img"
      data-ready={field?.subject === subject}
      aria-label={
        subject === 'diatom'
          ? 'False-colour micrograph of Arachnoidiscus'
          : detail
            ? 'Lunar orbital mosaic of Tycho crater'
            : 'The full Moon photographed from Earth'
      }
    />
  );
}
