import { createElement, type ReactNode } from 'react';

type LabelTag = 'span' | 'div' | 'dt' | 'label' | 'figcaption' | 'p' | 'h1' | 'h2' | 'h3' | 'h4';

export interface LabelProps {
  /** Which element to render. `label` accepts `htmlFor`. */
  as?: LabelTag;
  children: ReactNode;
  className?: string;
  htmlFor?: string;
}

/**
 * The 11px uppercase label the art direction uses for every caption, column
 * head and field name. It is a type treatment, not a badge: no border, no fill.
 */
export function Label({ as = 'span', children, className, htmlFor }: LabelProps) {
  return createElement(as, {
    className: ['t-label', className].filter(Boolean).join(' '),
    ...(as === 'label' && htmlFor ? { htmlFor } : null),
    children,
  });
}
