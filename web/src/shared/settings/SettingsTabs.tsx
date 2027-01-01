import { TabIndicator } from '../ui/TabIndicator';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { isComposingKey, menuFocusIndex } from '../lib/keyboard-navigation';
import { changePanelSelection } from '../lib/studio-transition';
import '../styles/settings-tabs.css';

export function SettingsTabs<T extends string>({
  id, label, tabs, value, onChange, panel, className,
}: {
  panel?: boolean;
  className?: string;
  id: string;
  label: string;
  tabs: readonly { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const [focused, setFocused] = useState<T>();
  const selectedIndex = tabs.findIndex(tab => tab.value === value);

  return <div
    className={[panel ? 'panel-tabs' : 'settings-tabs', className].filter(Boolean).join(' ')}
    role="tablist"
    aria-label={label}
    style={panel ? undefined : { '--tab-count': tabs.length, '--active-tab': selectedIndex } as CSSProperties}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined); }}
    onKeyDown={(event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || isComposingKey(event.nativeEvent)) return;
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > button[role="tab"]')];
      const key = event.key === 'ArrowLeft' ? 'ArrowUp' : event.key === 'ArrowRight' ? 'ArrowDown' : event.key;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') return;
      const next = menuFocusIndex(key, buttons.indexOf(document.activeElement as HTMLButtonElement), buttons.length, true);
      if (next !== null) {
        event.preventDefault();
        event.stopPropagation();
        buttons[next]?.focus();
        // Detail panels switch immediately. Full settings pages wait for Enter or Space.
        if (panel) changePanelSelection(value, tabs[next].value, onChange);
      }
    }}
  >
    {tabs.map(tab => <button
      id={`${id}-${tab.value}`}
      key={tab.value}
      type="button"
      role="tab"
      aria-selected={tab.value === value}
      aria-controls={`${id}-panel`}
      tabIndex={tab.value === (focused ?? value) ? 0 : -1}
      onFocus={() => setFocused(tab.value)}
      onClick={() => panel ? changePanelSelection(value, tab.value, onChange) : onChange(tab.value)}
    >{tab.label}</button>)}
    {panel && <TabIndicator />}
  </div>;
}
