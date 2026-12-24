import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Blocks,
  Check,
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
  filterCommandPaletteItems,
  splitMatchSegments,
  type PaletteItem,
  type PaletteScope,
} from './command-palette';
import allArt from './assets/palette/all.webp';
import boardsArt from './assets/palette/boards.webp';
import projectsArt from './assets/palette/projects.webp';
import actionsArt from './assets/palette/actions.webp';
import spacesArt from './assets/palette/spaces.webp';
import settingsArt from './assets/palette/settings.webp';
import '../styles/command-palette.css';

type StudioIconKey = keyof typeof studioIcons;

const EMPTY_ART: Record<PaletteScope, string> = {
  all: allArt,
  boards: boardsArt,
  projects: projectsArt,
  actions: actionsArt,
  spaces: spacesArt,
  settings: settingsArt,
};

const ICON_MAP: Record<string, LucideIcon> = {
  board: LayoutDashboard,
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

function itemDetail(item: PaletteItem, searching: boolean) {
  if (item.scope === 'boards') return [item.subtitle, item.seqNo != null && `#${item.seqNo}`].filter(Boolean).join(' · ');
  if (item.scope === 'projects' || item.group === '控制中心' || item.id === 'action:control-center') return item.subtitle;
  if (item.scope === 'settings' || item.scope === 'spaces') {
    return item.group === '工作台空间' ? (searching ? '空间' : '') : item.subtitle;
  }
  return searching && !item.shortcut ? item.group : '';
}

function section(item: PaletteItem) {
  return item.scope === 'projects' || item.scope === 'boards' ? '继续工作' : '快捷操作';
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

  const searching = Boolean(query.trim());
  const overview = !searching && scope === 'all';
  const results = useMemo(() => filterCommandPaletteItems(items, query, scope), [items, query, scope]);
  const activeIndex = selectedId ? Math.max(0, results.findIndex(item => item.id === selectedId)) : 0;
  const active = results[activeIndex];

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || pointer.current) return;
    if (!activeIndex) list.scrollTop = 0;
    else list.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, query, scope]);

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
    setScope(nextScope);
    resetSelection();
  }

  function runItem(item: PaletteItem) {
    // Release the modal focus trap before the destination tries to focus an editor.
    flushSync(onClose);
    item.select();
  }

  return (
    <dialog ref={dialogRef} aria-label="全局命令与搜索" className="spatial-drawer command-palette"
      onKeyDown={onKeyDown} onCancel={onClose}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="command-palette-shell">
        <div className="command-palette-search">
          <Search size={17} aria-hidden="true" />
          <input ref={inputRef} autoFocus role="combobox" aria-label="搜索项目或对话"
            aria-controls="command-palette-results" aria-expanded="true" aria-autocomplete="list"
            aria-activedescendant={active ? `command-palette-option-${activeIndex}` : undefined}
            placeholder="搜索项目、对话或命令…" value={query}
            onChange={e => { setQuery(e.target.value); resetSelection(); }}
            onKeyDown={e => {
              if (isComposingKey(e.nativeEvent)) return;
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
                else if (scope !== 'all') selectScope('all');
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
              switch (e.key) {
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
          <button type="button" className="command-palette-esc" aria-label="关闭命令面板" onClick={onClose}>Esc</button>
        </div>
        <div className="command-palette-scopes" role="group" aria-label="按类别筛选">
          {PALETTE_SCOPES.map(tab => (
            <button key={tab.id} type="button" tabIndex={-1} aria-pressed={tab.id === scope}
              onMouseDown={e => e.preventDefault()} onClick={() => selectScope(tab.id)}>
              {tab.label}
            </button>
          ))}
        </div>
        <div ref={listRef} className="command-palette-list" id="command-palette-results" role="listbox" aria-label="切换目标">
          {results.map((item, index) => {
            const Icon = resolveItemIcon(item.iconKey);
            const detail = itemDetail(item, searching);
            const heading = overview && (!index || section(results[index - 1]) !== section(item));
            return (
              <div key={item.id} role="presentation">
                {heading && <div className="command-palette-heading">{section(item)}</div>}
                <button id={`command-palette-option-${index}`} type="button" role="option" tabIndex={-1}
                  aria-selected={index === activeIndex} className="command-palette-row"
                  title={item.subtitle ? `${item.title} · ${item.subtitle}` : item.title}
                  onMouseDown={e => e.preventDefault()}
                  onPointerMove={e => {
                    if (e.pointerType !== 'mouse' || (!e.movementX && !e.movementY)) return;
                    pointer.current = true;
                    setSelectedId(item.id);
                  }}
                  onClick={() => runItem(item)}>
                  <Icon size={16} aria-hidden="true" />
                  <span className="command-palette-title"><HighlightText text={item.title} query={query} /></span>
                  {detail && <small><HighlightText text={detail} query={query} /></small>}
                  <span className="command-palette-meta">
                    {item.current && <Check size={14} aria-label="当前位置" />}
                    {item.badge && (!overview || item.scope !== 'projects') &&
                      <span data-tone={item.scope === 'actions' ? item.badgeTone : undefined}>{item.badge}</span>}
                    {item.shortcut && <kbd>{item.shortcut}</kbd>}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
        {!active && <div className="command-palette-empty" role="status">
          <img src={EMPTY_ART[scope]} alt="" draggable={false} />
          <div>
            <strong>{searching ? '没有匹配的结果' : '这里暂时没有内容'}</strong>
            {scope !== 'all' ?
              <button onClick={() => selectScope('all')}>在全部分类中查找</button> :
              <button onClick={clearSearch}>清空搜索</button>}
          </div>
        </div>}
        <footer className="command-palette-footer">
          <span><ArrowUp /><ArrowDown /> 选择</span>
          <span><kbd>Tab</kbd> 切换分类</span>
          {(active || scope !== 'all') && <span><CornerDownLeft />{!active ? '搜索全部' : active.scope === 'actions' ? '执行' : '打开'}</span>}
        </footer>
      </div>
    </dialog>
  );
}
