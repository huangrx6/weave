import { useId } from 'react';
import { Check } from 'lucide-react';
import './styles/decision-option.css';

// A conversation uses keyboard-navigable radios. An inbox choice can also be
// cleared by pressing it again, so expose that as a toggle button.
export function DecisionOption({ label, hint, selected, disabled, onChoose, toggle = false }: {
  label: string;
  hint?: string;
  selected: boolean;
  disabled: boolean;
  onChoose: () => void;
  toggle?: boolean;
}) {
  const hintId = useId();
  return <button type="button" className={toggle ? 'decision-option dialog-list-row' : 'decision-option'}
    {...(toggle ? { 'aria-pressed': selected } : { role: 'radio', 'aria-checked': selected })}
    aria-label={label} aria-describedby={hint ? hintId : undefined} disabled={disabled} onClick={onChoose}>
    <span className="decision-indicator" aria-hidden="true">{selected && <Check size={12} strokeWidth={3} />}</span>
    <span>{label}{hint && <small id={hintId}>{hint}</small>}</span>
  </button>;
}
