import { memo, type RefObject } from 'react';
import { Search, X } from 'lucide-react';
import { isComposingKey, menuFocusIndex } from '../../shared/lib/keyboard-navigation';
import { ChoiceGroup } from '../../shared/ui/ChoiceGroup';
import { formatRelativeTime } from './team-display';
import { inboxGroups, type InboxGroup, type InboxRow } from './inbox-rows';
import type { Draft } from './InboxDetails';

const filters = Object.keys(inboxGroups) as InboxGroup[];

const InboxListRow = memo(function InboxListRow({ row, current, checked, locked, onOpen }: {
  row: InboxRow; current: boolean; checked: boolean; locked: boolean; onOpen: (id: string) => void;
}) {
  const time = formatRelativeTime(row.time);
  return <button type="button" className="ny-row" data-kind={row.kind} data-overflow-hint="fields"
    aria-description={row.member !== row.title ? row.member : undefined}
    tabIndex={current ? 0 : -1} aria-current={current} disabled={locked}
    onClick={() => onOpen(row.id)}>
    <span className="ny-row-line">
      <strong className="dialog-row-title" data-hint-text="">{row.title}</strong>
      {checked ? <span className="ny-chosen">已选</span> : time && <small>{time}</small>}
    </span>
    <span className="ny-row-line">
      <span className="ny-state">{row.label}</span>
      {row.project !== row.title && <span className="ny-project" data-hint-text="">{row.project}</span>}
      {row.seq != null && <span>#{row.seq}</span>}
    </span>
  </button>;
});

type Props = {
  list: RefObject<HTMLDivElement>;
  search: RefObject<HTMLInputElement>;
  rows: InboxRow[];
  current?: string;
  group: InboxGroup;
  showGroups: boolean;
  query: string;
  drafts: Record<string, Draft>;
  locked: boolean;
  onQuery: (value: string) => void;
  onGroup: (value: InboxGroup) => void;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onReset: () => void;
};

export function InboxList({ list, search, rows, current, group, showGroups, query, drafts, locked,
  onQuery, onGroup, onSelect, onOpen, onReset }: Props) {
  function focusRow(index: number) {
    const row = rows[index];
    if (!row) return;
    onSelect(row.id);
    (list.current?.children[index] as HTMLButtonElement | undefined)?.focus();
  }
  return <>
    <div className="search-field ny-search"><Search size={14} aria-hidden />
      <input ref={search} type="search" value={query} disabled={locked} aria-label="搜索收件箱" placeholder="搜索事项、项目或成员…"
        name="inbox-filter" autoComplete="off" spellCheck={false} onChange={event => onQuery(event.target.value)}
        onKeyDown={event => {
          if (isComposingKey(event.nativeEvent) || event.altKey || event.metaKey || event.ctrlKey || locked || !rows.length) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            focusRow(event.key === 'ArrowDown' ? 0 : rows.length - 1);
          } else if (event.key === 'Enter' && !event.repeat) {
            event.preventDefault();
            const index = Math.max(0, rows.findIndex(row => row.id === current));
            focusRow(index);
            onOpen(rows[index].id);
          }
        }} />
      {query && <button type="button" className="icon-button" disabled={locked} aria-label="清除搜索"
        onClick={() => { onQuery(''); search.current?.focus(); }}><X aria-hidden /></button>}
    </div>
    {showGroups && <ChoiceGroup role="radiogroup" aria-label="按处理方式筛选" className="settings-segments ny-filters">
      {filters.map(value => <button key={value} type="button" role="radio" aria-checked={value === group}
        disabled={locked} onClick={() => onGroup(value)}>{inboxGroups[value]}</button>)}
    </ChoiceGroup>}
    <div className="ny-list" ref={list} onKeyDown={event => {
      if (locked || isComposingKey(event.nativeEvent) || event.altKey || event.metaKey || event.ctrlKey) return;
      const next = menuFocusIndex(event.key, rows.findIndex(row => row.id === current), rows.length);
      if (next === null) return;
      event.preventDefault();
      focusRow(next);
    }}>
      {rows.map(row => <InboxListRow key={row.id} row={row} current={current === row.id}
        checked={'threadTitle' in row.item && !!drafts[row.item.id]?.choice} locked={locked} onOpen={onOpen} />)}
      {!rows.length && <div className="ny-no-match">
        <p role="status">没有匹配的事项</p>
        <button type="button" className="ny-link dialog-text-action" onClick={onReset}>显示全部事项</button>
      </div>}
    </div>
  </>;
}
