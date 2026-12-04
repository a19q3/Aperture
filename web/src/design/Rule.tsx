export interface RuleProps {
  /** `hair` is the 14% rule; `ink` is full strength, for the line under a table head. */
  weight?: 'hair' | 'ink';
  className?: string;
}

/** A 1px hairline. Structure in this product is drawn with these and whitespace. */
export function Rule({ weight = 'hair', className }: RuleProps) {
  return <hr className={['rule', `rule--${weight}`, className].filter(Boolean).join(' ')} />;
}
