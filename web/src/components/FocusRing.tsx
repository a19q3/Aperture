import { cue } from '../lib/sound';
import type { CSSProperties } from 'react';

export function FocusRing({
  value,
  onChange,
  disabled,
  actual,
  pending,
  label = 'Focus',
}: {
  value: number;
  onChange: (n: number) => void;
  disabled?: boolean;
  actual?: number;
  pending?: boolean;
  label?: string;
}) {
  return (
    <label className="focus-ring" data-pending={pending || undefined}>
      <span>
        {label} <b>{value} µm</b>
        {pending && <small> · Sending</small>}
      </span>
      <span className="scale" style={{ '--mark': (value - 40) * 5 + '%' } as CSSProperties}>
        <i className="engraving" />
        {actual !== undefined && actual !== value && (
          <i className="dial-return" style={{ left: (actual - 40) * 5 + '%' }} />
        )}
        <i className="needle" />
        <input
          aria-label={label}
          type="range"
          min={40}
          max={60}
          step={0.5}
          value={value}
          disabled={disabled}
          aria-valuetext={value + ' micrometres'}
          onChange={(e) => {
            const next = e.currentTarget.valueAsNumber;
            if (actual === undefined && pending === undefined)
              cue(next === 50 ? 'centre' : 'detent', (next - 50) / 10);
            onChange(next);
          }}
        />
        {[40, 45, 50, 55, 60].map((n) => (
          <small key={n} style={{ left: (n - 40) * 5 + '%' }}>
            {n}
          </small>
        ))}
      </span>
    </label>
  );
}
