import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { motion } from 'motion/react';
import gsap from 'gsap';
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
export function useDialogMotion(ref: RefObject<HTMLDialogElement | null>, onClose: () => void) {
  const reduced = useReducedMotion();
  const closeCallback = useRef(onClose);
  closeCallback.current = onClose;
  const closing = useRef(false);
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    closing.current = false;
    dialog?.showModal();
    if (dialog && !reduced)
      gsap.fromTo(
        dialog,
        { opacity: 0, y: 18, scale: 0.985 },
        { opacity: 1, y: 0, scale: 1, duration: 0.28, ease: 'power3.out', clearProps: 'transform,opacity' },
      );
    return () => {
      if (dialog) gsap.killTweensOf(dialog);
      dialog?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [ref, reduced]);
  return useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    if (!ref.current || reduced) {
      closeCallback.current();
      return;
    }
    gsap.to(ref.current, {
      opacity: 0,
      y: 9,
      duration: 0.16,
      ease: 'power2.in',
      onComplete: () => closeCallback.current(),
    });
  }, [ref, reduced]);
}
