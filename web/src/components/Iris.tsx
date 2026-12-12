import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import gsap from 'gsap';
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
  const animation = useRef<gsap.core.Timeline | null>(null);
  const destination = useRef('');

  useEffect(
    () => () => {
      animation.current?.kill();
    },
    [],
  );

  const transition = useCallback(
    (to: string, tone: IrisTone) => {
      if (reduced) {
        animation.current?.kill();
        animation.current = null;
        setState(null);
        navigate(to);
        return;
      }
      destination.current = to;
      if (animation.current?.isActive() && animation.current.time() < 0.17) return;
      animation.current?.kill();
      setState({ tone, open: 1 });
      animation.current = gsap.timeline()
        .call(() => setState({ tone, open: 0 }), [], 0.034)
        .call(() => navigate(destination.current), [], 0.17)
        .call(() => setState({ tone, open: 1 }), [], 0.185)
        .call(() => { setState(null); animation.current = null; }, [], 0.32);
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
