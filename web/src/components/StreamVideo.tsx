import { useEffect, useRef } from 'react';

export interface StreamVideoProps {
  stream: MediaStream | null;
  className?: string;
  testId?: string;
  /** Shown by assistive technology instead of the picture. */
  label?: string;
}

/**
 * A <video> bound to a MediaStream. Attaching the same stream to two elements
 * is allowed by the spec, which is how the lease meter's aperture can show the
 * live image through its blades while the stage shows it at full size.
 */
export function StreamVideo({ stream, className, testId, label }: StreamVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (element.srcObject !== stream) element.srcObject = stream;
    if (stream) void element.play().catch(() => undefined);
  }, [stream]);

  return <video ref={ref} className={className} data-testid={testId} aria-label={label} autoPlay playsInline muted />;
}
