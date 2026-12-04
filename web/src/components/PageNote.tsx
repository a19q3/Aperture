import type { ReactNode } from 'react';
import { Label } from '../design';

export interface PageNoteProps {
  /** The short label above the sentence, e.g. "Index". */
  label: string;
  children: ReactNode;
  action?: ReactNode;
}

/**
 * A quiet, honest statement about the state of a page: what happened, in a
 * sentence, with the one action that helps. Never a spinner, never "Oops".
 */
export function PageNote({ label, children, action }: PageNoteProps) {
  return (
    <div className="note">
      <Label as="p">{label}</Label>
      <p className="note__body t-lead">{children}</p>
      {action ? <div className="note__action">{action}</div> : null}
    </div>
  );
}
