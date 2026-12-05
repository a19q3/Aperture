import { shannonsToCkb } from '@aperture/shared';
import { motion, useReducedMotion } from 'motion/react';

export interface MoneyProps {
  /** Shannons as a decimal string, exactly as the protocol carries them. */
  shannons: string | bigint;
  decimals?: number;
  /** Unit shown beside the figure in label type. Pass null for a bare number. */
  unit?: string | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * Money in the main flow: CKB with four decimals, never raw shannons. The unit
 * is set in 11px label type beside the figure, as the art direction asks, so
 * the numeral carries the hierarchy.
 */
export function Money({ shannons, decimals = 4, unit = 'CKB', size = 'md', className }: MoneyProps) {
  const reduced = useReducedMotion();
  const value = shannonsToCkb(shannons, decimals);
  return (
    <span className={['money', `money--${size}`, className].filter(Boolean).join(' ')}>
      <motion.span key={value} className="money__value t-mono" initial={reduced ? false : {opacity:.6}} animate={{opacity:1}} transition={{duration:.14}}>{value}</motion.span>
      {unit ? <span className="money__unit">{unit}</span> : null}
    </span>
  );
}

export interface ShannonsProps {
  shannons: string | bigint;
  className?: string;
}

/**
 * Raw shannons, grouped. Only ever used inside the receipt drawer, where the
 * point is to let a sceptic check the arithmetic against the payment hash.
 */
export function Shannons({ shannons, className }: ShannonsProps) {
  const value = typeof shannons === 'string' ? shannons : shannons.toString();
  const negative = value.startsWith('-');
  const digits = negative ? value.slice(1) : value;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return (
    <span className={['shannons', 't-mono', className].filter(Boolean).join(' ')}>
      {negative ? '−' : ''}
      {grouped}
      <span className="shannons__unit">shannons</span>
    </span>
  );
}
