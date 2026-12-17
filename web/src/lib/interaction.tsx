import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { motion } from 'motion/react';
import gsap from 'gsap';
import { cue } from './sound';
import { useReducedMotion } from './hooks';

export function SelectionIndicator({ group }: { group: string }) {
  return (
    <motion.span
      className="selection-indicator"
      layoutId={'selection-' + group}
      aria-hidden="true"
      transition={{ type: 'spring', stiffness: 450, damping: 36 }}
    />
  );
}

/** Native modal semantics, with interruption-safe entrance and exit. */
export function useDialogMotion(ref: RefObject<HTMLDialogElement | null>, onClose: () => void, variant: 'modal' | 'sheet' = 'modal') {
  const reduced = useReducedMotion();
  const closeCallback = useRef(onClose);
  closeCallback.current = onClose;
  const closing = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    closing.current = false;
    dialog?.showModal();
    if (dialog && !dialog.querySelector('video')) cue('sheet', variant === 'sheet' ? .5 : 0);
    const context = dialog && !reduced ? gsap.context(() => {
      gsap.fromTo(dialog, dialogOffset(variant), {
        opacity: 1, x: 0, y: 0, scale: 1,
        duration: variant === 'sheet' ? 0.26 : 0.2,
        ease: 'power3.out', clearProps: 'transform,opacity',
      });
    }, dialog) : undefined;
    return () => {
      if (dialog) gsap.killTweensOf(dialog);
      context?.revert();
      dialog?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [ref, reduced, variant]);
  return useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    cue('back');
    if (!ref.current || reduced) {
      closeCallback.current();
      return;
    }
    gsap.to(ref.current, {
      ...dialogOffset(variant),
      overwrite: true,
      duration: 0.14,
      ease: 'power2.out',
      onComplete: () => closeCallback.current(),
    });
  }, [ref, reduced, variant]);
}

function dialogOffset(variant: 'modal' | 'sheet') {
  if (variant === 'modal') return { opacity: 0, x: 0, y: 9, scale: 0.985 };
  const bottomSheet = window.matchMedia('(max-width: 650px)').matches;
  return { opacity: 0, x: bottomSheet ? 0 : 36, y: bottomSheet ? 36 : 0, scale: 1 };
}
