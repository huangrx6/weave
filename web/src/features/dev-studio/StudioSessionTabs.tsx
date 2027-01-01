import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { isComposingKey, menuFocusIndex } from '../../shared/lib/keyboard-navigation';
import { ScrollableTabList } from '../../shared/ui/ScrollableTabList';
import { ActionMenu } from '../../shared/ui/ActionMenu';

export type SessionTab = {
  id: string;
  name: string;
  detail: string;
  icon?: ReactNode;
  suffix?: string;
  panel: string;
};

type Props = {
  label: string;
  tabs: SessionTab[];
  history?: { label: string; records: SessionTab[] };
  selected: string;
  select: (id: string) => void;
  close?: { label: string; run: (id: string) => void };
};

// File, service and terminal tabs all keep their close action outside tab navigation.
export function handleStudioTabKey(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || isComposingKey(event.nativeEvent)) return;
  const key = event.key === 'ArrowLeft' ? 'ArrowUp' : event.key === 'ArrowRight' ? 'ArrowDown' : event.key;
  if (key === event.key && key !== 'Home' && key !== 'End') return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]'));
  const index = tabs.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const next = menuFocusIndex(key, index, tabs.length, true);
  if (next === null) return;
  event.preventDefault();
  event.stopPropagation();
  tabs[next].focus({ preventScroll: true });
  if (next !== index) tabs[next].click();
}

// Only run logs have history beyond the sessions shown in the tab strip.
export function StudioSessionTabs({ label, tabs, history, selected, select, close }: Props) {
  const [menu, showMenu] = useState<HTMLButtonElement>();
  return <div className="ds-sessions">
    <ScrollableTabList className="ds-session-list" activeId={selected} label={label} onKeyDown={handleStudioTabKey}>
      {tabs.map(({ id, name, icon, panel, detail, suffix }) => (
        <div key={id} className="ds-session workbench-tab" data-active={id === selected} data-current-tab={id === selected || undefined} role="presentation">
          <button type="button" className="workbench-tab-hit" role="tab" aria-label={name} title={name + ' · ' + detail} aria-description={detail}
            id={panel + '-tab-' + id} aria-controls={panel} aria-selected={id === selected} tabIndex={id === selected ? 0 : -1}
            onClick={() => select(id)}>
            {icon}<span className="workbench-tab-label">{name}</span>{suffix && <small>{suffix}</small>}
          </button>
          {close && <button type="button" className="tab-close" title={close.label}
            aria-label={id === selected ? close.label : close.label + ' ' + name}
            onClick={() => close.run(id)}><X aria-hidden /></button>}
        </div>
      ))}
    </ScrollableTabList>
    {history && history.records.length > 1 && <>
      <button type="button" className="icon-button ds-session-menu" aria-label={history.label}
        title={history.label} aria-haspopup="menu" aria-expanded={!!menu} onClick={e => showMenu(e.currentTarget)}>
        <ChevronDown aria-hidden />
      </button>
      {menu && <ActionMenu anchor={menu} placement="above" align="start" onClose={() => showMenu(undefined)}
        initialFocus={selected} maxHeight={360} items={history.records.map(tab => ({
          id:tab.id, label:tab.name, description:tab.detail, checked:tab.id === selected, run:() => select(tab.id),
        }))} />}
    </>}
  </div>;
}
