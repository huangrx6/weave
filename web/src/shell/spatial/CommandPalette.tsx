import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Blocks,
  Check,
  ChevronRight,
  CodeXml,
  Contrast,
  CornerDownLeft,
  Download,
  FileCode2,
  Folder,
  FolderPlus,
  FolderTree,
  Folders,
  Globe,
  Grid2x2,
  Inbox,
  LayoutDashboard,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Search,
  Settings2,
  SquarePen,
  Sun,
  Terminal,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { flushSync } from 'react-dom';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { studioIcons } from '../../shared/ui/studio-icons';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import {
  PALETTE_SCOPES,
  commandPaletteRows,
  splitMatchSegments,
  type PaletteItem,
  type PaletteRow,
  type PaletteScope,
} from './command-palette';
import '../styles/command-palette.css';

type StudioIconKey = keyof typeof studioIcons;

const ICON_MAP: Record<string, LucideIcon> = {
  board: MessageSquare,
  theme: Contrast,
  project: Folder,
  'projects-all': Folders,
  'projects-needs-you': Inbox,
  'projects-running': Activity,
  'add-project': FolderPlus,
  scratchpad: Zap,
  'new-scratchpad': SquarePen,
  'scratch-history': MessageSquare,
  capabilities: Grid2x2,
  settings: Settings2,
  inbox: Inbox,
  'view-board': LayoutDashboard,
  'view-chat': MessageSquare,
  'view-code': CodeXml,
  'view-diff': FileCode2,
  'view-terminal': Terminal,
  files: FolderTree,
  sidebar: PanelLeft,
  'tool-window': PanelRight,
  terminal: Terminal,
  browser: Globe,
  'theme-light': Sun,
  'theme-dark': Moon,
  'theme-system': Monitor,
  'history-back': ArrowLeft,
  'history-forward': ArrowRight,
  update: Download,
  plugins: Blocks,
};

function resolveItemIcon(iconKey: string): LucideIcon {
  if (iconKey.startsWith('settings:')) {
    const key = iconKey.slice('settings:'.length) as StudioIconKey;
    return studioIcons[key] ?? Settings2;
  }
  if (iconKey.startsWith('studio:')) {
    const key = iconKey.slice('studio:'.length) as StudioIconKey;
    return studioIcons[key] ?? Grid2x2;
  }
  return ICON_MAP[iconKey] ?? LayoutDashboard;
}

function HighlightText({ text, query }: { text: string; query: string }) {
  const segments = splitMatchSegments(text, query);
  if (segments.length === 1 && !segments[0].match) return <>{text}</>;
  return (
    <>
      {segments.map((seg, i) => (
        seg.match ? <mark key={i} className="command-palette-mark">{seg.text}</mark> : <span key={i}>{seg.text}</span>
      ))}
    </>
  );
}

function itemContext(item: PaletteRow, searching: boolean) {
  if (item.scope === 'boards') return [item.subtitle, item.seqNo != null && `#${item.seqNo}`].filter(Boolean).join(' · ');
  if (item.scope === 'projects' || (searching && item.group === '控制中心')) return item.subtitle;
}

function selectionHint(item: PaletteRow) {
  if (item.id === 'ask') return '放入新的聊天草稿，确认后再发送';
  if (item.ask) return '无需选择项目，直接开始聊天';
  if ('openThemes' in item) return '选择浅色、深色或跟随系统';
  if (item.scope === 'boards' || item.scope === 'projects') return 'Tab 切换分类';
  return item.subtitle || item.group;
}

function section(item: PaletteRow, scope: PaletteScope) {
  if (scope !== 'all') {
    if (item.group === '控制中心') return '工具与服务';
    return item.group.split(' · ').at(-1)!;
  }
  if (item.scope === 'projects' || item.scope === 'boards') return '继续工作';
  return 'openThemes' in item ? '外观' : '推荐';
}

// Groups can end with an unpaired cell. Use the rendered rows so arrow keys also
// work after the directory collapses to one column in a narrow window.
function directoryMove(list: HTMLElement, index: number, key: string) {
  const cells = [...list.querySelectorAll<HTMLElement>('[role=option]')];
  const current = cells[index];
  const direction = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1;
  const next = (i: number) => (i + direction + cells.length) % cells.length;
  let target = next(index);
  if (key === 'ArrowLeft' || key === 'ArrowRight') return target;
  if (cells[target].offsetTop === current.offsetTop) target = next(target);
  const adjacent = next(target);
  if (cells[adjacent].offsetTop === cells[target].offsetTop && cells[adjacent].offsetLeft === current.offsetLeft) {
    return adjacent;
  }
  return target;
}

export type CommandPaletteProps = {
  items: readonly PaletteItem[];
  onClose: () => void;
};

export function CommandPalette({ items, onClose }: CommandPaletteProps) {
  const { dialogRef, onKeyDown } = useModalDialog();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pointer = useRef(false);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<PaletteScope>('all');
  const [selectedId, setSelectedId] = useState<string>();

  const [page, setPage] = useState<'themes'>();
  const [motion, setMotion] = useState<'forward' | 'back' | 'confirm'>();
  const searching = Boolean(query.trim());
  const overview = !page && !searching && scope === 'all';
  const grouped = !page && !searching && scope !== 'boards' && scope !== 'projects';
  const directory = grouped && scope === 'features';
  const scopeName = PALETTE_SCOPES.find(tab => tab.id === scope)!.label;
  const searchTarget = page ? '切换主题' : scope === 'all' ? '' : scopeName;

  const results = useMemo(() => commandPaletteRows(items, query, scope, page), [items, query, scope, page]);
  const activeIndex = selectedId ? Math.max(0, results.findIndex(item => item.id === selectedId)) : 0;
  const active = results[activeIndex];

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || pointer.current) return;
    if (!activeIndex) list.scrollTop = 0;
    else list.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, query, scope, page]);

  function resetSelection() {
    pointer.current = false;
    setSelectedId(undefined);
    inputRef.current?.focus({ preventScroll: true });
    if (listRef.current) listRef.current.scrollTop = 0;
  }

  function clearSearch() {
    setQuery('');
    resetSelection();
  }

  function selectScope(nextScope: PaletteScope) {
    setMotion(undefined);
    setScope(nextScope);
    resetSelection();
  }

  function leaveThemes(transition: 'back' | 'confirm') {
    setMotion(transition);
    setPage(undefined);
    clearSearch();
    setSelectedId('themes');
  }

  function back() {
    if (page) leaveThemes('back');
    else selectScope('all');
  }

  function runItem(item: PaletteRow) {
    if ('openThemes' in item) {
      setPage('themes');
      setMotion('forward');
      clearSearch();
      setSelectedId(items.find(item => item.current && item.themeLabel)?.id);
      return;
    }
    if (page === 'themes') {
      if (!item.current) item.select();
      leaveThemes('confirm');
      return;
    }
    if (item.themeLabel) {
      // A direct search hit also needs the dialog's local transition policy
      // until the appearance layout effect has applied the new theme.
      if (!item.current) flushSync(item.select);
      onClose();
      return;
    }
    // Release the modal focus trap before the destination tries to focus an editor.
    flushSync(onClose);
    item.select();
  }

  const action = !active ? (page || scope === 'all' ? '清空' : '搜索全部')
    : active.id === 'ask' ? '转到草稿'
    : active.scope === 'actions' && !('openThemes' in active) ? '确认' : '打开';

  return (
    <dialog ref={dialogRef} aria-label="全局命令与搜索" className="spatial-drawer command-palette" data-theme-transition="local"
      onKeyDown={onKeyDown} onCancel={e => {
        if (!page) return onClose();
        e.preventDefault();
        back();
      }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="command-palette-shell">
        <div className="command-palette-search">
          <Search aria-hidden="true" />
          {page && <button className="command-palette-chip" type="button" tabIndex={-1}
            aria-label="返回上一级" onClick={back}>{searchTarget}<X /></button>}
          <input className="field-inner" ref={inputRef} autoFocus role="combobox" aria-label={searchTarget ? '搜索 · ' + searchTarget : '搜索项目、对话或命令'}
            aria-controls="command-palette-results" aria-expanded="true" aria-autocomplete="list"
            aria-activedescendant={active ? `command-palette-option-${activeIndex}` : undefined}
            placeholder={searchTarget ? '搜索…' : '搜索或问问 Weave…'} value={query}
            onChange={e => { setQuery(e.target.value); resetSelection(); }}
            onKeyDown={e => {
              if (isComposingKey(e.nativeEvent)) return;
              if (searchTarget && e.key === 'Backspace' && !query && !e.repeat) {
                e.preventDefault();
                back();
                return;
              }
              if (page && e.key === 'Tab') {
                e.preventDefault();
                if (active) {
                  pointer.current = false;
                  const next = (activeIndex + (e.shiftKey ? -1 : 1) + results.length) % results.length;
                  setSelectedId(results[next].id);
                }
                return;
              }
              if (e.key === 'Tab') {
                e.preventDefault();
                const i = PALETTE_SCOPES.findIndex(tab => tab.id === scope);
                selectScope(PALETTE_SCOPES[(i + (e.shiftKey ? -1 : 1) + PALETTE_SCOPES.length) % PALETTE_SCOPES.length].id);
                return;
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                if (e.repeat) return;
                if (active) runItem(active);
                else if (page || scope === 'all') clearSearch();
                else selectScope('all');
                return;
              }
              if (!active || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
              const total = results.length;
              const jump = () => {
                const list = listRef.current!;
                const row = list.querySelector<HTMLElement>('[role="option"]')!;
                return Math.max(1, Math.floor(list.clientHeight / row.offsetHeight) - 1);
              };
              let index: number;
              if (directory && !query && e.key.startsWith('Arrow')) {
                index = directoryMove(listRef.current!, activeIndex, e.key);
              } else switch (e.key) {
                case 'ArrowDown': index = (activeIndex + 1) % total; break;
                case 'ArrowUp': index = (activeIndex + total - 1) % total; break;
                case 'PageDown': index = Math.min(total - 1, activeIndex + jump()); break;
                case 'PageUp': index = Math.max(0, activeIndex - jump()); break;
                case 'Home': index = 0; break;
                case 'End': index = total - 1; break;
                default: return;
              }
              e.preventDefault();
              pointer.current = false;
              setSelectedId(results[index].id);
              if (index === activeIndex) listRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
            }}
          />
          {query && <button type="button" className="icon-button" aria-label="清空搜索"
            onClick={clearSearch}><X /></button>}
          <button type="button" className="command-palette-esc" aria-label={page ? '返回' : '关闭命令面板'}
            onClick={page ? back : onClose}>Esc</button>
        </div>
        {!page && <div className="command-palette-scopes" role="group" aria-label="按类别筛选">
          {PALETTE_SCOPES.map(tab => (
            <button key={tab.id} type="button" tabIndex={-1} aria-pressed={tab.id === scope}
              aria-controls="command-palette-results" data-scope={tab.id}
              title={tab.id === 'boards' ? '工作空间与对话' : undefined}
              onMouseDown={e => e.preventDefault()} onClick={() => selectScope(tab.id)}>
              {tab.label}
            </button>
          ))}
        </div>}
        <div ref={listRef} key={page || scope} data-motion={motion} data-directory={directory || undefined} className="command-palette-list"
          id="command-palette-results" role="listbox" aria-label={searchTarget || '切换目标'}>
          {results.map((item, index) => {
            const Icon = resolveItemIcon(item.iconKey);
            const context = itemContext(item, searching);
            const heading = grouped && section(item, scope);
            const startsGroup = heading && (!index || heading !== section(results[index - 1], scope));
            const divider = scope === 'actions' || (overview && heading !== '继续工作');
            const selected = index === activeIndex;
            return (
              <div key={item.id} role="presentation">
                {startsGroup && (divider
                  ? index > 0 && <div className="command-palette-divider" />
                  : <div className="command-palette-heading">{heading}</div>)}
                <button id={`command-palette-option-${index}`} type="button" role="option" tabIndex={-1}
                  aria-selected={selected} className="command-palette-row dialog-list-row" data-overflow-hint=""
                  aria-describedby={selected ? 'command-palette-hint' : undefined}
                  onMouseDown={e => e.preventDefault()}
                  onPointerMove={e => {
                    if (e.pointerType !== 'mouse' || (!e.movementX && !e.movementY)) return;
                    pointer.current = true;
                    setSelectedId(item.id);
                  }}
                  onClick={() => runItem(item)}>
                  {item.ask && (overview || item.id === 'ask') ? <i className="command-palette-orb" aria-hidden="true" /> : <Icon aria-hidden="true" />}
                  <span className="command-palette-title dialog-row-title" data-hint-text=""><HighlightText text={item.title} query={query} /></span>
                  {context && <small className="dialog-row-meta" data-hint-text=""><HighlightText text={context} query={query} /></small>}
                  <span className="command-palette-meta">
                    {item.current && <Check aria-label={page ? '当前选择' : '当前位置'} />}
                    {item.badge && (!overview || item.scope !== 'projects') &&
                      <span data-tone={item.scope === 'actions' ? item.badgeTone : undefined}>{item.badge}</span>}
                    {'openThemes' in item && <ChevronRight />}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
        {!active && <div className="command-palette-empty" role="status">
          <span>{searching ? '没有匹配的结果' : '这里暂时没有内容'}</span>
          {page || scope === 'all' ?
            <button className="dialog-text-action" onClick={clearSearch}>清空搜索</button> :
            <button className="dialog-text-action" onClick={() => selectScope('all')}>在全部分类中查找</button>}
        </div>}
        <footer className="command-palette-footer dialog-frame-footer">
          <div className="dialog-footer-start" data-overflow-hint="">
            <span id="command-palette-hint" data-hint-text="">{active ? selectionHint(active) : 'Tab 切换分类'}</span>
          </div>
          {page ? <button className="dialog-text-action" type="button" onClick={back}><ArrowLeft />返回</button>
            : active?.shortcut?.length ? <kbd>{active.shortcut.join(' ')}</kbd>
            : <span className="command-palette-action"><CornerDownLeft aria-hidden="true" />{action}</span>}
        </footer>
      </div>
    </dialog>
  );
}
