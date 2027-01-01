import { useState } from 'react';
import { Select, type SelectOption } from '../../shared/ui/Select';
import './styles/subagent-profiles.css';

type Option = { id: string; name: string };
export type SelectionMode = 'inherit' | 'picked' | 'none';
export function selectionMode(value: string[] | null): SelectionMode {
  return value === null ? 'inherit' : value.length ? 'picked' : 'none';
}

export function selectOptions(options: Option[], current: string, inheritedLabel: string): SelectOption[] {
  return [
    { value: '', label: inheritedLabel },
    ...(current && !options.some(row => row.id === current)
      ? [{ value: current, label: current + '（当前不可用）', disabled: true }] : []),
    ...options.map(row => ({ value: row.id, label: row.name })),
  ];
}

export function ResourceField({ title, defaultLabel, description, mode, value, options, onMode, onChange, disabled = false, readOnly = false }: {
  title: string; defaultLabel: string; description?: string; mode: SelectionMode; value: string[] | null; options: Option[];
  onMode: (mode: SelectionMode) => void; onChange: (values: string[]) => void; disabled?: boolean; readOnly?: boolean;
}) {
  const [search, setSearch] = useState('');
  const selected = value ?? [];
  const available = new Set(options.map(row => row.id));
  const rows = [...selected.filter(id => !available.has(id)).map(id => ({
    id, name: (id.split('#')[0] || id) + '（当前不可用）',
  })), ...options];
  const filtered = rows.filter(row => row.name.toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="role-editor-block" data-empty-choice={!disabled && mode === 'picked' && !selected.length || undefined}>
    <div className="role-editor-row"><h3>{title}</h3>
      <Select label={title + '范围'} value={disabled ? 'restricted' : mode} disabled={disabled || readOnly} onChange={next => onMode(next as SelectionMode)}
        options={disabled ? [{ value: 'restricted', label: '已关闭（仅文件工具）' }] : [{ value: 'inherit', label: defaultLabel }, { value: 'picked', label: '仅使用所选' }, { value: 'none', label: '不使用' }]} />
    </div>
    {description && <p>{description}</p>}
    {!disabled && mode === 'picked' && <div className="role-resource-choices">
      {rows.length > 8 && <input aria-label={'搜索' + title} type="search" autoComplete="off" placeholder={'搜索' + title + '…'}
        value={search} onChange={event => setSearch(event.target.value)} />}
      <div className="role-resource-list">
        {filtered.map(row => <label key={row.id}><input type="checkbox" disabled={readOnly} checked={selected.includes(row.id)}
          onChange={event => onChange(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
          <span>{row.name}</span></label>)}
        {!filtered.length && <p>{search ? '没有匹配项' : '当前工作区没有可选资源'}</p>}
      </div>
    </div>}
  </section>;
}
