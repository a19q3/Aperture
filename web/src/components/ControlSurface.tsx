import { SelectionIndicator } from '../lib/interaction';
import { useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { clamp, type ControlSpec, type ControlValue } from '@aperture/shared';
import { Label } from '../design';
import { formatScalar, formatValue, initialControlValue } from '../lib/format';

export interface ControlSurfaceProps {
  controls: ControlSpec[];
  values: Record<string, ControlValue>;
  onChange: (id: string, value: ControlValue) => void;
  /** Round trip of the last acknowledgement, per control, in milliseconds. */
  ackRtt?: Record<string, number>;
  pending?: Record<string, number>;
  /** The control whose command was acknowledged a moment ago. */
  flashId?: string | null;
  disabled?: boolean;
  className?: string;
}

/**
 * The control surface, generated from the device's `ControlSpec[]`.
 *
 * The adapter advertises only what the hardware can do, so this shows no more
 * and no less: a range is a slider with an exact readout, a toggle is a switch,
 * an enum is a segmented control, an xy is a pad with two keyboard-operable
 * axes, and an action is a button. Nothing here knows what a telescope is.
 */
export function ControlSurface({
  controls,
  values,
  onChange,
  ackRtt,
  pending,
  flashId,
  disabled,
  className,
}: ControlSurfaceProps) {
  const groups = new Map<string, ControlSpec[]>();
  for (const spec of controls) {
    const bucket = groups.get(spec.group);
    if (bucket) bucket.push(spec);
    else groups.set(spec.group, [spec]);
  }

  return (
    <div className={['surface', className].filter(Boolean).join(' ')}>
      {[...groups.entries()].map(([group, specs]) => (
        <section className="surface__group" key={group}>
          <Label as="h3" className="surface__group-name">
            {group}
          </Label>
          <div className="surface__items">
            {specs.map((spec) => (
              <Control
                key={spec.id}
                spec={spec}
                value={values[spec.id] ?? initialControlValue(spec)}
                onChange={onChange}
                disabled={disabled || spec.readonly === true}
                rttMs={ackRtt?.[spec.id]}
                pending={Boolean(pending?.[spec.id])}
                flash={flashId === spec.id}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

interface ControlProps {
  spec: ControlSpec;
  value: ControlValue;
  onChange: (id: string, value: ControlValue) => void;
  disabled: boolean;
  rttMs?: number;
  flash: boolean;
  pending: boolean;
}

function Control({ spec, value, onChange, disabled, rttMs, pending, flash }: ControlProps) {
  const classes = [
    'control',
    `control--${spec.type}`,
    spec.critical ? 'control--critical' : '',
    flash ? 'control--flash' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (spec.type === 'action') {
    return (
      <div className={classes}>
        <button
          type="button"
          className="btn btn--quiet btn--sm control__action"
          disabled={disabled}
          onClick={() => onChange(spec.id, null)}
        >
          {spec.label}
        </button>
        {spec.hint ? <p className="control__hint">{spec.hint}</p> : null}
      </div>
    );
  }

  return (
    <div className={classes}>
      <div className="control__head">
        <span className="control__label">
          {spec.label}
          {spec.critical ? <span className="control__critical t-label">Safety-critical</span> : null}
          {spec.readonly ? <span className="control__critical t-label">Read-only</span> : null}
        </span>
        <span className="control__read t-mono">{formatValue(spec, value)}</span>
      </div>

      {spec.type === 'range' ? (
        <input
          className="control__range"
          type="range"
          min={spec.min ?? 0}
          max={spec.max ?? 1}
          step={spec.step ?? 1}
          value={typeof value === 'number' ? value : (spec.min ?? 0)}
          style={
            {
              '--range-pct': `${(
                (((typeof value === 'number' ? value : (spec.min ?? 0)) - (spec.min ?? 0)) /
                  ((spec.max ?? 1) - (spec.min ?? 0) || 1)) *
                100
              ).toFixed(2)}%`,
            } as CSSProperties
          }
          disabled={disabled}
          aria-label={spec.label}
          aria-valuetext={formatValue(spec, value)}
          onChange={(event) => onChange(spec.id, Number(event.target.value))}
        />
      ) : null}

      {spec.type === 'toggle' ? (
        <button
          type="button"
          role="switch"
          aria-checked={value === true}
          aria-label={spec.label}
          className="switch"
          disabled={disabled}
          onClick={() => onChange(spec.id, value !== true)}
        >
          <span className="switch__track" aria-hidden="true">
            <span className="switch__thumb" />
          </span>
          <span className="switch__state t-mono">{value === true ? 'on' : 'off'}</span>
        </button>
      ) : null}

      {spec.type === 'enum' ? (
        <div
          className="segmented"
          role="radiogroup"
          aria-label={spec.label}
          onKeyDown={(event) => {
            const options = spec.options ?? [];
            if (options.length === 0) return;
            const index = options.findIndex((option) => option.value === value);
            const delta =
              event.key === 'ArrowRight' || event.key === 'ArrowDown'
                ? 1
                : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                  ? -1
                  : 0;
            if (delta === 0) return;
            event.preventDefault();
            const next = options[(index + delta + options.length) % options.length];
            if (next) onChange(spec.id, next.value);
          }}
        >
          {(spec.options ?? []).map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={value === option.value}
              className="segmented__option"
              disabled={disabled}
              onClick={() => onChange(spec.id, option.value)}
            >
              {option.label}
              {value === option.value && <SelectionIndicator group={'control-' + spec.id} />}
            </button>
          ))}
        </div>
      ) : null}

      {spec.type === 'xy' ? <XyPad spec={spec} value={value} onChange={onChange} disabled={disabled} /> : null}

      {spec.hint ? <p className="control__hint">{spec.hint}</p> : null}

      {pending ? (
        <p className="control__ack t-mono" role="status">
          Waiting for instrument…
        </p>
      ) : rttMs != null ? (
        <p className="control__ack t-mono" aria-live="polite">
          Answered in {Math.round(rttMs)} ms
        </p>
      ) : null}
    </div>
  );
}

interface XyPadProps {
  spec: ControlSpec;
  value: ControlValue;
  onChange: (id: string, value: ControlValue) => void;
  disabled: boolean;
}

function isXY(value: ControlValue): value is { x: number; y: number } {
  return typeof value === 'object' && value !== null && 'x' in value && 'y' in value;
}

/**
 * A two-axis control: a pad for the pointer, and one range per axis for the
 * keyboard. Both write the same `{ x, y }`, so nothing is only reachable by
 * dragging.
 */
function XyPad({ spec, value, onChange, disabled }: XyPadProps) {
  const min = spec.min ?? -1;
  const max = spec.max ?? 1;
  const step = spec.step ?? (max - min) / 100;
  const current = isXY(value) ? value : { x: 0, y: 0 };
  const pad = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const snap = (raw: number) => clamp(Math.round((raw - min) / step) * step + min, min, max);

  const emit = (clientX: number, clientY: number) => {
    const rect = pad.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const nx = clamp((clientX - rect.left) / rect.width, 0, 1);
    const ny = clamp((clientY - rect.top) / rect.height, 0, 1);
    // Up is positive on the vertical axis, as on any instrument.
    onChange(spec.id, { x: snap(min + nx * (max - min)), y: snap(max - ny * (max - min)) });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    emit(event.clientX, event.clientY);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging.current) emit(event.clientX, event.clientY);
  };

  const stop = () => {
    dragging.current = false;
  };

  const toPercent = (v: number) => ((v - min) / (max - min || 1)) * 100;
  const axes: Array<{ key: 'x' | 'y'; label: string }> = [
    { key: 'x', label: spec.axes?.[0]?.label ?? 'x' },
    { key: 'y', label: spec.axes?.[1]?.label ?? 'y' },
  ];

  return (
    <div className="pad">
      <div
        className="pad__field"
        ref={pad}
        aria-hidden="true"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stop}
        onPointerCancel={stop}
      >
        <span className="pad__ring pad__ring--outer" />
        <span className="pad__ring pad__ring--inner" />
        <span className="pad__cross pad__cross--h" />
        <span className="pad__cross pad__cross--v" />
        <span className="pad__axis-tag pad__axis-tag--x t-mono">{axes[0]?.label}</span>
        <span className="pad__axis-tag pad__axis-tag--y t-mono">{axes[1]?.label}</span>
        <span
          className="pad__mark"
          style={{ left: `${toPercent(current.x).toFixed(2)}%`, top: `${(100 - toPercent(current.y)).toFixed(2)}%` }}
        />
      </div>

      <div className="pad__axes">
        {axes.map((axis) => (
          <label className="pad__axis" key={axis.key}>
            <Label as="span" className="pad__axis-name">
              {axis.label}
            </Label>
            <input
              className="control__range"
              type="range"
              min={min}
              max={max}
              step={step}
              value={current[axis.key]}
              style={{ '--range-pct': `${toPercent(current[axis.key]).toFixed(2)}%` } as CSSProperties}
              disabled={disabled}
              aria-label={`${spec.label} ${axis.label}`}
              onChange={(event) => onChange(spec.id, { ...current, [axis.key]: Number(event.target.value) })}
            />
            <span className="pad__axis-value t-mono">{formatScalar(spec, current[axis.key])}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
