import { useRef, useState, type KeyboardEvent } from 'react';
import { Check, Search, X } from 'lucide-react';
import { effortLabels, modelDirectory, type PickerProps } from '../../../client-ui/model-picker.ts';
import { ModalSheet } from './ModalSheet.tsx';

export function ModelPickerSheet({ mode, current, models, onApply, onClose }: PickerProps) {
  const [draft, setDraft] = useState(current);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const { directory, selected, levels, canApply } = modelDirectory(models, query, current, draft, mode);
  const title = mode === 'model' ? '切换模型' : '思考强度';

  async function confirm() {
    if (!canApply || saving) return;
    setSaving(true);
    try {
      await onApply(draft);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试。');
      setSaving(false);
    }
  }

  function clearSearch() {
    setQuery('');
    search.current?.focus();
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    const { key, target } = event;
    if (saving || event.nativeEvent.isComposing) return;
    if (key === 'Escape' && query) {
      event.preventDefault();
      clearSearch();
      return;
    }
    if (key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!event.repeat) void confirm();
      return;
    }
    if (key === 'Enter' && target === search.current) {
      const first = event.currentTarget.querySelector<HTMLButtonElement>('.rc-model-option');
      if (!first) return;
      event.preventDefault();
      first.focus();
      first.click();
      return;
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
    if (target !== search.current && !(target as Element).closest('.rc-model-option')) return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.rc-model-option')];
    if (!rows.length) return;
    event.preventDefault();
    const index = rows.indexOf(target as HTMLButtonElement);
    const next = key === 'ArrowDown' ? (index + 1) % rows.length : index <= 0 ? rows.length - 1 : index - 1;
    rows[next].focus();
  }

  return <ModalSheet label={title} onClose={() => { if (!saving) onClose(); }}>
    <div className="rc-sheet rc-model-picker" onKeyDown={handleKeys}>
      <div className="rc-sheet-handle" />
      <div className="rc-sheet-header">
        <h2>{title}</h2>
        <button type="button" className="rc-icon-btn" onClick={onClose} disabled={saving} aria-label="关闭"><X size={18} /></button>
      </div>
      {mode === 'model' && <>
        <div className="rc-search-box">
          <Search className="rc-search-icon" size={16} aria-hidden />
          <input ref={search} type="text" aria-label="搜索模型" placeholder="搜索模型、来源或 ID…" autoComplete="off"
            disabled={saving} spellCheck={false} value={query} onChange={event => setQuery(event.target.value)} />
          {query && <button type="button" className="rc-search-clear" aria-label="清空搜索" disabled={saving} onClick={clearSearch}><X size={14} /></button>}
        </div>
        <div className="rc-sheet-scroll rc-model-list">
          {directory.map(([source, items]) => <section aria-label={source} key={source}>
            <div className="rc-section-label"><span>{source}</span><span>{items.length}</span></div>
            {items.map(model => {
              const checked = selected === model;
              return <button key={model.ref} type="button" className="rc-model-option" aria-pressed={checked}
                title={model.ref} disabled={saving} onClick={() => {
                  if (checked) return;
                  setError('');
                  setDraft(model.ref === current.modelRef ? current : { modelRef: model.ref, thinkingLevel: '' });
                }}>
                <span>{model.name}</span>
                {model.ref === current.modelRef && <small>当前</small>}
                {checked && <Check size={16} aria-hidden />}
              </button>;
            })}
          </section>)}
          {!directory.length && <div className="rc-sheet-empty" role="status">未找到匹配的模型</div>}
        </div>
      </>}
      {selected && <div className="rc-model-id" title={selected.ref}>{selected.ref}</div>}
      {levels.length ? <>
        {mode === 'model' && <div className="rc-section-label">思考强度</div>}
        <div className="rc-model-levels" role="group" aria-label="思考强度">
          {levels.map(level => <button type="button" key={level}
            className="rc-segment-item" aria-pressed={draft.thinkingLevel === level}
            disabled={saving} onClick={() => { setError(''); setDraft({ ...draft, thinkingLevel: level }); }}>
            {effortLabels[level]}
          </button>)}
        </div>
      </> : selected && <div className="rc-model-id">此模型暂无可调档位</div>}
      {error && <div role="alert" className="rc-alert rc-alert-error">{error}</div>}
      <div className="rc-model-actions">
        <button type="button" className="rc-btn-secondary" onClick={onClose} disabled={saving}>取消</button>
        <button type="button" className="rc-btn-primary" onClick={confirm} disabled={!canApply || saving}>{saving ? '保存中…' : '确定'}</button>
      </div>
    </div>
  </ModalSheet>;
}
