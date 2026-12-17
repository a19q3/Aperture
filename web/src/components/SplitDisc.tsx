import { cue } from '../lib/sound';
import { ChevronsLeftRight } from 'lucide-react';
import { useRef, type PointerEvent, type ReactNode } from 'react';
import { OpticalRim, indexAngle } from './OpticalRim';
import { Loupe } from './Loupe';
import { Icon } from '../design/Icon';

function rim(x: number) {
  return 50 - Math.sqrt(Math.max(0, x * (100 - x))) + '%';
}

/** The same optical boundary introduces the two fields and reveals a finished pair. */
export function SplitDisc({
  left,
  right,
  label,
  initial = 50,
  onSelect,
  onRest,
}: {
  left: ReactNode;
  right: ReactNode;
  label: string;
  initial?: number;
  onSelect?: (side: 'left' | 'right') => void;
  onRest?: (value: number) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const cover = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const drag = useRef<{ id: number; x: number; start: number; width: number; active: boolean } | null>(null);
  const previous = useRef(initial);
  function paint(value: number, audible = true) {
    if (!cover.current || !line.current || !slider.current) return;
    const x = Math.max(0, Math.min(100, value));
    const old = previous.current;
    if (audible) {
      if ((old < 50 && x >= 50) || (old > 50 && x <= 50)) cue('centre');
      else if (Math.round(old / 2.5) !== Math.round(x / 2.5)) cue('detent', x / 50 - 1);
    }
    previous.current = x;
    track.current?.style.setProperty('--bearing', indexAngle(x));
    line.current.style.top = rim(x);
    cover.current.style.clipPath = 'inset(0 ' + (100 - x) + '% 0 0)';
    line.current.style.left = x + '%';
    slider.current.value = String(x);
    slider.current.setAttribute('aria-valuetext', Math.round(x) + '% left, ' + Math.round(100 - x) + '% right');
  }
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || !track.current || !slider.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      id: e.pointerId,
      x: e.clientX,
      start: slider.current.valueAsNumber,
      width: track.current.clientWidth,
      active: false,
    };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    if (e.pointerType === 'touch' && e.currentTarget.dataset.inspected) return;
    const delta = e.clientX - d.x;
    if (!d.active && Math.abs(delta) < 4) return;
    d.active = true;
    paint(d.start + (delta / d.width) * 100);
  }
  function finish(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId || !slider.current || !track.current) return;
    drag.current = null;
    if (e.pointerType === 'touch' && e.currentTarget.dataset.inspected) return;
    if (e.type === 'pointercancel') {
      paint(d.start, false);
      return;
    }
    if (d.active) {
      onRest?.(slider.current.valueAsNumber);
      return;
    }
    const x = ((e.clientX - track.current.getBoundingClientRect().left) / d.width) * 100;
    if (onSelect && Math.abs(x - d.start) > 2) onSelect(x < d.start ? 'left' : 'right');
    else {
      paint(x);
      onRest?.(slider.current.valueAsNumber);
    }
  }
  return (
    <div className="disc-axis" ref={track} style={{ '--bearing': indexAngle(initial) } as React.CSSProperties}>
      <OpticalRim />
      <div
        className="disc"
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
      >
        <div className="disc-image">{right}</div>
        <div
          className="disc-image disc-left"
          ref={cover}
          style={{ clipPath: 'inset(0 ' + (100 - initial) + '% 0 0)' }}
        >
          {left}
        </div>
      </div>
      <div className="disc-rule" ref={line} style={{ left: initial + '%', top: rim(initial) }} aria-hidden="true">
        <span>
          <Icon glyph={ChevronsLeftRight} size={23} />
        </span>
      </div>
      <Loupe split />
      <div className="split-scale">
        <i className="engraving" />
        <input
          ref={slider}
          type="range"
          min="0"
          max="100"
          step="1"
          defaultValue={initial}
          aria-valuetext={initial + '% left, ' + (100 - initial) + '% right'}
          aria-label={label}
          onChange={(e) => {
            paint(e.currentTarget.valueAsNumber);
            onRest?.(e.currentTarget.valueAsNumber);
          }}
        />
        <span>
          Drag to reveal <b className="inspect-hint"> · Hold for 2×</b>
        </span>
      </div>
    </div>
  );
}
