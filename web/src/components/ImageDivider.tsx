import { ChevronsLeftRight } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { Icon } from '../design/Icon';

interface DividerImage {
  src: string;
  alt: string;
  label: string;
}

export function ImageDivider({
  before,
  after,
  division,
  onChange,
  label,
  children,
}: {
  before: DividerImage;
  after: DividerImage;
  division: number;
  onChange?: (division: number) => void;
  label: string;
  children?: ReactNode;
}) {
  return (
    <div
      className="focus-frame"
      data-draggable={Boolean(onChange)}
      style={{ '--division': division + '%' } as CSSProperties}
    >
      <img src={after.src} alt={after.alt} />
      <img className="focus-before" src={before.src} alt={before.alt} />
      {children}
      <i className="split-rule" aria-hidden="true" />
      {onChange && (
        <>
          <span className="focus-hud focus-hud--left" aria-hidden="true">{before.label}</span>
          <span className="focus-hud focus-hud--right" aria-hidden="true">{after.label}</span>
          <span className="split-handle" aria-hidden="true">
            <Icon glyph={ChevronsLeftRight} size={19} />
          </span>
          <input
            className="focus-swipe"
            type="range"
            min="0"
            max="100"
            value={division}
            aria-label={label}
            aria-valuetext={division + '% ' + before.label + ', ' + (100 - division) + '% ' + after.label}
            onChange={(event) => onChange(Number(event.target.value))}
          />
        </>
      )}
    </div>
  );
}
