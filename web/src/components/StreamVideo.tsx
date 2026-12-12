import { useEffect, useRef } from 'react';

export interface StreamVideoProps {
  stream: MediaStream | null;
  className?: string;
  testId?: string;
  /** Shown by assistive technology instead of the picture. */
  label?: string;
  onFirstFrame?: (stream: MediaStream) => void;
}

/**
 * A <video> bound to a MediaStream. Attaching the same stream to two elements
 * is allowed by the spec, which is how the lease meter's aperture can show the
 * live image through its blades while the stage shows it at full size.
 */
export function StreamVideo({ stream, className, testId, label, onFirstFrame }: StreamVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (element.srcObject !== stream) element.srcObject = stream;
    if (!stream) return;
    void element.play().catch(() => undefined);
    if (!onFirstFrame) return;
    const ready = () => onFirstFrame(stream);
    if (typeof element.requestVideoFrameCallback === 'function') {
      const frame = element.requestVideoFrameCallback(ready);
      return () => element.cancelVideoFrameCallback(frame);
    }
    if (element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) ready();
    else element.addEventListener('loadeddata', ready, {once:true});
    return () => element.removeEventListener('loadeddata', ready);
  }, [stream, onFirstFrame]);

  return <video ref={ref} className={className} data-testid={testId} aria-label={label} autoPlay playsInline muted />;
}
