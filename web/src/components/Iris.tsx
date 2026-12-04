import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Aperture } from '../design';
import { useReducedMotion } from '../lib/hooks';

export type IrisTone = 'darkroom' | 'paper';

interface IrisApi {
  /** Close the iris over the current room, travel, and open it on the next one. */
  transition: (to: string, tone: IrisTone) => void;
}

const IrisContext = createContext<IrisApi>({ transition: () => undefined });

export function useIris(): IrisApi {
  return useContext(IrisContext);
}

interface IrisState {
  tone: IrisTone;
  /** 1 = blades retracted (nothing visible), 0 = the room is fully covered. */
  open: number;
}

/**
 * The move between the two rooms, as an aperture.
 *
 * Taking control: dark blades close over the paper page, the route changes
 * underneath, and the blades retract to reveal the darkroom. Letting go runs it
 * the other way with paper blades. Under reduced motion the cut is instant —
 * the page simply changes, which is what the preference asks for.
 */
export function IrisProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const reduced = useReducedMotion();
  const [state, setState] = useState<IrisState | null>(null);
  const timers = useRef<number[]>([]);

  useEffect(
    () => () => {
      for (const id of timers.current) window.clearTimeout(id);
    },
    [],
  );

  const transition = useCallback(
    (to: string, tone: IrisTone) => {
      if (reduced) {
        navigate(to);
        return;
      }
      for (const id of timers.current) window.clearTimeout(id);
      timers.current = [];

      setState({ tone, open: 1 });
      // Two frames, so the browser paints the retracted blades before they move.
      window.requestAnimationFrame(() =>
        window.requestAnimationFrame(() => setState((current) => (current ? { ...current, open: 0 } : current))),
      );

      timers.current.push(
        window.setTimeout(() => {
          navigate(to);
          // Give the new room a moment to paint, then let the blades retract.
          timers.current.push(window.setTimeout(() => setState((current) => (current ? { ...current, open: 1 } : current)), 180));
          timers.current.push(window.setTimeout(() => setState(null), 180 + 460));
        }, 440),
      );
    },
    [navigate, reduced],
  );

  return (
    <IrisContext.Provider value={{ transition }}>
      {children}
      {state ? (
        <div className="iris" data-tone={state.tone} aria-hidden="true">
          <Aperture
            open={state.open}
            size="200vmax"
            fill={state.tone === 'darkroom' ? 'var(--darkroom)' : 'var(--paper)'}
          />
        </div>
      ) : null}
    </IrisContext.Provider>
  );
}
