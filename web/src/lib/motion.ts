import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);

/**
 * Choreography, with two rules the product already keeps.
 *
 * One: motion answers to state. Every timeline here is built from what the
 * server said — a machine's frame, its status — and is thrown away when the
 * page that owns it goes away.
 *
 * Two: a photograph is evidence. `data-motion` on <html> says whether a
 * choreography is in flight, so a screenshot can wait for it instead of
 * catching a page mid-entrance.
 */

let active = 0;

function begin(): void {
  active += 1;
  document.documentElement.dataset.motion = 'running';
}

function end(): void {
  active = Math.max(0, active - 1);
  if (active === 0) document.documentElement.dataset.motion = 'settled';
}

export function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Every tracked animation remembers how to say it stopped, so that a scope
 * which is thrown away mid-flight can settle the document. Reverting a context
 * kills its timelines without firing `onInterrupt`, and a timeline that is
 * killed while running would otherwise leave `data-motion` at `running` for
 * the rest of the session.
 */
const releases = new WeakMap<gsap.core.Animation, () => void>();

/** Only a tween that has started counts: one waiting on a scroll never does. */
export function track<T extends gsap.core.Animation>(animation: T): T {
  let started = false;
  let finished = false;
  animation.eventCallback('onStart', () => {
    if (started) return;
    started = true;
    begin();
  });
  const done = (): void => {
    if (!started || finished) return;
    finished = true;
    end();
  };
  animation.eventCallback('onComplete', done);
  animation.eventCallback('onInterrupt', done);
  releases.set(animation, done);
  return animation;
}

/** Settle whatever a scope was still running. Nothing that never started counts. */
function release(animations: gsap.core.Animation[]): void {
  for (const animation of animations) releases.get(animation)?.();
}

/** A one-shot entrance, built in a context so it reverts as a whole. */
export function entrance(scope: HTMLElement, build: (timeline: gsap.core.Timeline) => void): () => void {
  document.documentElement.dataset.motion = 'settled';
  if (reducedMotion()) return () => {};
  const tracked: gsap.core.Animation[] = [];
  const context = gsap.context(() => {
    const timeline = gsap.timeline({ defaults: { ease: 'expo.out', duration: 1.1 } });
    build(timeline);
    tracked.push(track(timeline));
  }, scope);
  return () => {
    context.revert();
    release(tracked);
  };
}

/** Reveal on scroll, once. Nothing is hidden that has not been reached. */
export function reveals(scope: HTMLElement, selector: string): () => void {
  if (reducedMotion()) return () => {};
  const tracked: gsap.core.Animation[] = [];
  const context = gsap.context(() => {
    for (const element of gsap.utils.toArray<HTMLElement>(selector)) {
      const tween = gsap.from(element, { opacity: 0, y: 36, duration: 0.9, ease: 'expo.out', paused: true });
      tracked.push(track(tween));
      ScrollTrigger.create({ trigger: element, start: 'top 92%', once: true, onEnter: () => tween.play() });
    }
  }, scope);
  return () => {
    context.revert();
    release(tracked);
  };
}

/** The hero frame moves a little slower than the page does. */
export function parallax(scope: HTMLElement, selector: string): () => void {
  if (reducedMotion()) return () => {};
  const context = gsap.context(() => {
    const element = scope.querySelector<HTMLElement>(selector);
    if (!element) return;
    gsap.to(element, {
      yPercent: 10,
      scale: 1.05,
      ease: 'none',
      scrollTrigger: { trigger: scope, start: 'top top', end: 'bottom top', scrub: true },
    });
  }, scope);
  return () => context.revert();
}

/**
 * One element that arrives with the state that brought it in: the machine's
 * card rises as the blades open on its frame, and again when the window steps
 * to the next machine. Nothing is hidden that is not about to be shown.
 */
export function arrive(scope: HTMLElement, selector: string): () => void {
  if (reducedMotion()) return () => {};
  const element = scope.querySelector<HTMLElement>(selector);
  if (!element) return () => {};
  const tracked: gsap.core.Animation[] = [];
  const context = gsap.context(() => {
    tracked.push(track(gsap.from(element, { opacity: 0, y: 34, duration: 1.1, ease: 'expo.out' })));
  }, scope);
  return () => {
    context.revert();
    release(tracked);
  };
}
