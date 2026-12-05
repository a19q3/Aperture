import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router-dom';

export type ButtonVariant = 'primary' | 'quiet' | 'text';

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  /** Renders a router link that looks like a button. */
  to?: string;
  className?: string;
  children: ReactNode;
}

/**
 * Quiet by default: a 1px hairline, no fill, no radius. Only the primary action
 * on a screen is filled, and it is filled with the room's ink.
 */
export function Button({ variant = 'quiet', size = 'md', to, className, children, type, ...rest }: ButtonProps) {
  const classes = ['btn', `btn--${variant}`, `btn--${size}`, className].filter(Boolean).join(' ');
  if (to) {
    return (
      <Link viewTransition className={classes} to={to}>
        {children}
      </Link>
    );
  }
  return (
    <button className={classes} type={type ?? 'button'} {...rest}>
      {children}
    </button>
  );
}
