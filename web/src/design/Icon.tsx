import type { LucideIcon } from 'lucide-react';

/** Decorative glyph. The surrounding text or control provides its name. */
export function Icon({ glyph: Glyph, size = 16, className }: { glyph: LucideIcon; size?: number; className?: string }) {
  return <Glyph className={['ui-icon', className].filter(Boolean).join(' ')} aria-hidden="true" focusable="false" size={size} strokeWidth={1.65} />;
}
