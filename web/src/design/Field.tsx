import type { ReactNode } from 'react';
import { Label } from './Label';

export interface FieldProps {
  label: string;
  /** Shown under the control. One sentence, in the room's tertiary ink. */
  hint?: string;
  /** Shown instead of the hint, in vermilion, when the value is not acceptable. */
  error?: string;
  children: ReactNode;
  className?: string;
}

/**
 * A labelled control. The label wraps the input, so the association is implicit
 * and clicking the label focuses the control — no id plumbing at the call site.
 */
export function Field({ label, hint, error, children, className }: FieldProps) {
  return (
    <label className={['field', className].filter(Boolean).join(' ')}>
      <Label as="span" className="field__label">
        {label}
      </Label>
      {children}
      {error ? (
        <span className="field__error" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className="field__hint">{hint}</span>
      ) : null}
    </label>
  );
}
