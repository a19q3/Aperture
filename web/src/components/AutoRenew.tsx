import { useEffect, useState } from 'react';
import { ckbToShannons, shannonsToCkb } from '@aperture/shared';
import { Field } from '../design';

export interface AutoRenewProps {
  checked: boolean;
  /** Cap on everything the lease may ever spend, in shannons. Null is uncapped. */
  budgetShannons: string | null;
  /** Used the first time the switch is turned on. */
  defaultBudgetShannons: string;
  onChange: (checked: boolean, budgetShannons: string | null) => void;
  disabled?: boolean;
  /** One sentence shown while the switch is off. */
  hint?: string;
}

/**
 * "Keep me in control": the lease buys another block by itself when the time
 * runs low, up to a cap the renter sets. The cap is the whole point — an
 * automatic payment without a ceiling is not a feature, it is a trap.
 */
export function AutoRenew({
  checked,
  budgetShannons,
  defaultBudgetShannons,
  onChange,
  disabled,
  hint,
}: AutoRenewProps) {
  const [text, setText] = useState(() => (budgetShannons ? shannonsToCkb(budgetShannons, 2) : ''));

  useEffect(() => {
    if (budgetShannons) setText(shannonsToCkb(budgetShannons, 2));
  }, [budgetShannons]);

  const commit = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) {
      onChange(checked, null);
      return;
    }
    const amount = Number(trimmed);
    if (!Number.isFinite(amount) || amount <= 0) return;
    onChange(checked, ckbToShannons(amount));
  };

  return (
    <div className="renew">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        className="switch switch--labelled"
        disabled={disabled}
        onClick={() => onChange(!checked, checked ? budgetShannons : (budgetShannons ?? defaultBudgetShannons))}
      >
        <span className="switch__track" aria-hidden="true">
          <span className="switch__thumb" />
        </span>
        <span className="switch__label">Keep me in control</span>
        <span className="switch__state t-mono">{checked ? 'on' : 'off'}</span>
      </button>

      {checked ? (
        <Field label="Stop renewing at" hint="A ceiling on everything this lease may ever spend, in CKB.">
          <input
            className="field__input field__mono"
            type="number"
            min="0"
            step="0.1"
            inputMode="decimal"
            value={text}
            disabled={disabled}
            onChange={(event) => setText(event.target.value)}
            onBlur={(event) => commit(event.target.value)}
          />
        </Field>
      ) : hint ? (
        <p className="renew__hint t-small">{hint}</p>
      ) : null}
    </div>
  );
}
