import { useId, useLayoutEffect, useRef } from 'react';
import { Check, X } from 'lucide-react';
import { isComposingKey } from '../lib/keyboard-navigation';
import '../styles/inline-rename.css';

export function InlineRename({ label, value, maxLength, busy, error, onChange, onSave, onCancel }: {
  label: string;
  value: string;
  maxLength: number;
  busy: boolean;
  error: string | null;
  onChange: (value: string) => void;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { input.current?.select(); }, []);
  useLayoutEffect(() => { if (error && !busy) input.current?.focus(); }, [busy, error]);
  const submit = () => { if (!busy && value.trim()) onSave(value.trim()); };
  return <div className="field-frame inline-rename" onClick={e => e.stopPropagation()} onKeyDown={e => {
    e.stopPropagation();
    if (isComposingKey(e.nativeEvent) || busy) return;
    if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
    if (e.key === 'Enter' && e.target === input.current) { e.preventDefault(); submit(); }
  }}>
    <input ref={input} type="text" name="inline-rename" autoComplete="off" aria-label={label} autoFocus maxLength={maxLength}
      readOnly={busy} value={value} onChange={e => onChange(e.target.value)}
      aria-invalid={!!error} aria-describedby={error ? id : undefined} />
    <button type="button" className="icon-button is-compact" disabled={busy || !value.trim()} onClick={submit}
      aria-label="保存名称" title="保存名称"><Check aria-hidden="true" /></button>
    <button type="button" className="icon-button is-compact" disabled={busy} onClick={onCancel}
      aria-label="取消重命名" title="取消"><X aria-hidden="true" /></button>
    {error && <span id={id} role="alert">{error}</span>}
  </div>;
}
