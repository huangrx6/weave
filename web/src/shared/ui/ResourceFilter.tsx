import { TabIndicator } from './TabIndicator';
import { Search } from 'lucide-react';
import { useRef, useState } from 'react';

type Group<T> = { label: string; matches: (item: T) => boolean };

export function ResourceNoResults({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <div className="resource-no-results">
      <strong role="status">没有匹配的{label}</strong>
      <button type="button" className="secondary-button" onClick={onClear}>清除筛选</button>
    </div>
  );
}

/** Keep the full collection for diagnostics, counts and operations such as reordering. */
export function useResourceFilter<T>(items: readonly T[], label: string, groups: Group<T>[],
  keywords: (item: T) => (string | undefined)[]) {
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const selected = groups.find(option => option.label === group);
  const term = query.trim().toLowerCase();
  const active = Boolean(selected || term);
  const visible = active ? items.filter(item =>
    (!selected || selected.matches(item)) &&
    (!term || keywords(item).some(value => value?.toLowerCase().includes(term)))
  ) : items;
  const toolbar = items.length > 0 && (
    <div className="resource-filters" role="group" aria-label={label + '筛选'}>
      <div className="resource-categories">
        <button type="button" aria-pressed={!selected} onClick={() => setGroup('')}>全部 {items.length}</button>
        {groups.map(option => (
          <button key={option.label} type="button" aria-pressed={selected === option}
            onClick={() => setGroup(option.label)}>{option.label} {items.filter(option.matches).length}</button>
        ))}
        <TabIndicator />
      </div>
      <label className="resource-search search-field">
        <Search aria-hidden="true" />
        <input ref={search} type="search" autoComplete="off" spellCheck={false} value={query} aria-label={'搜索' + label}
          placeholder={'搜索' + label + '…'} onChange={event => setQuery(event.target.value)} />
      </label>
    </div>
  );
  const noResults = items.length > 0 && active && !visible.length && (
    <ResourceNoResults label={label} onClear={() => {
      setQuery('');
      setGroup('');
      search.current?.focus();
    }} />
  );
  return { visible, toolbar, noResults, active, group };
}
