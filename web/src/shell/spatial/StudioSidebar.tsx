import { readPopoverSpacing } from '../../shared/ui/spacing';
import { Activity, Check, ChevronDown, ChevronLeft, ChevronRight, CodeXml, Folder, FolderOpen, Folders, Grid2x2, Inbox, LayoutDashboard, PanelLeft, Plus, Search, Settings2, MessageCircle } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type SetStateAction } from 'react';
import { WindowBrand } from '../../shared/ui/WindowBrand';
import { formatShortcut } from '../../shared/lib/shortcuts';
import type { StudioTreeControl } from '../../features/dev-studio/StudioStatus';
import type { ProjectFilter, ProjectGroups } from './boards';
import { projectHint } from './preview-hints';
import type { SpatialLocation } from './spatial-types';
import { preloadSpace } from './spaceLoaders';

const MODULE_META = {
  projects: { label: '项目空间', railLabel: '项目', icon: LayoutDashboard },
  thread: { label: '项目空间', railLabel: '对话', icon: LayoutDashboard },
  settings: { label: '系统设置', railLabel: '设置', icon: Settings2 },
  capabilities: { label: '能力中心', railLabel: '能力中心', icon: Grid2x2 },
  scratch: { label: '聊天空间', railLabel: '聊天', icon: MessageCircle },
};

const SPACE_ITEMS = [
  { id: 'scratch', target: { level: 'scratchpad' } },
  { id: 'projects', target: { level: 'desktop' } },
  { id: 'capabilities', target: { level: 'capabilities', tab: 'plugins' } },
  { id: 'settings', target: { level: 'settings' } },
] as const;

const projectFilters = [
  { id: 'all', label: '全部项目', icon: Folders },
  { id: 'needs_you', label: '待处理', icon: Inbox },
  { id: 'running', label: '运行中', icon: Activity },
] as const;

export type SidebarHistoryControls = {
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
};

export function ProjectNavigation({ groups, active, current, studioTree, onOpenProject, onFilter, onAddProject, onSearch, searching }: {
  groups: ProjectGroups;
  active?: ProjectFilter;
  current?: string;
  studioTree?: StudioTreeControl | null;
  onOpenProject: (cwd: string) => void;
  onFilter: (filter: ProjectFilter) => void;
  onAddProject: () => void;
  onSearch: () => void;
  searching: boolean;
}) {
  const selected = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  return <nav className="spatial-subnav project-nav" aria-label="项目导航">
    <section aria-label="概览">
      <h2>概览</h2>
      {projectFilters.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" aria-label={label} aria-description={`${groups[id].length} 个项目`}
          aria-current={active === id ? 'page' : undefined}
          onClick={() => onFilter(id)}>
          <Icon size={16} aria-hidden="true" /><span>{label}</span>
          {groups[id].length > 0 && <span className="project-filter-count">{groups[id].length}</span>}
        </button>
      ))}
      {studioTree && <button type="button" aria-label="开发" aria-expanded={studioTree.open}
        title={studioTree.open ? '收起项目文件' : '展开项目文件'} onClick={studioTree.toggle}>
        <CodeXml aria-hidden="true" /><span>开发</span>
        <PanelLeft className="studio-tree-toggle-icon" aria-hidden="true" />
      </button>}
    </section>
    <section aria-label="项目列表">
      <div className="project-nav-head">
        <h2>项目</h2>
        <button type="button" aria-label="搜索项目" title="搜索项目" aria-haspopup="dialog" aria-expanded={searching}
          onClick={onSearch}><Search aria-hidden="true" /></button>
        <button type="button" aria-label="添加项目" title="添加项目" onClick={onAddProject}><Plus /></button>
      </div>
      {groups.all.map(project => {
        const { ws, parent, needsYou, running } = project;
        const isCurrent = current === ws.cwd;
        const Icon = isCurrent ? FolderOpen : Folder;
        return <button key={ws.cwd} type="button" ref={isCurrent ? selected : undefined}
          aria-current={isCurrent ? 'page' : undefined} {...projectHint(project)} onClick={() => onOpenProject(ws.cwd)}>
          <Icon aria-hidden="true" />
          <span>{ws.name}</span>{parent && <small>{parent}</small>}
          {(needsYou || running) > 0 && <i className="spatial-state-dot" data-state={needsYou ? 'needs_you' : 'running'}
            role="img" aria-label={needsYou ? '待处理' : '运行中'} />}
        </button>;
      })}
    </section>
  </nav>;
}

const closedKey = 'studio.sidebar.v6.closed';
const widthKey = 'studio.sidebar.v6.width';
const initialWidth = 260;
const minimum = 208;
const maximum = 380;
const viewportShare = 38;
const viewportLimit = () => Math.max(minimum, Math.min(maximum, Math.round(window.innerWidth * viewportShare / 100)));
const clamp = (value: number) => Math.min(maximum, Math.max(minimum, Math.round(value)));

export function StudioSidebar({ name, collapsed, onCollapsedChange, history, controlCenterButton, toggleShortcut, searchShortcut, onOpenSearch, onSelectSpace, children }: {
  name: keyof typeof MODULE_META;
  collapsed: boolean;
  onCollapsedChange: (closed: SetStateAction<boolean>) => void;
  history: SidebarHistoryControls;
  controlCenterButton: ReactNode;
  toggleShortcut?: string;
  searchShortcut: string;
  onOpenSearch: () => void;
  onSelectSpace: (target: SpatialLocation) => void;
  children: ReactNode | ((closed: boolean, toggle: (closed: boolean) => void) => ReactNode);
}) {
  const moduleMeta = MODULE_META[name];
  const label = moduleMeta.railLabel;
  const [width, setWidth] = useState(() => clamp(Number(localStorage.getItem(widthKey)) || initialWidth));
  // Preserve the chosen width while the viewport temporarily constrains the rail.
  const [limit, setLimit] = useState(viewportLimit);
  const visibleWidth = Math.min(width, limit);
  useLayoutEffect(() => {
    const measure = () => setLimit(viewportLimit());
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  useLayoutEffect(() => { localStorage.setItem(closedKey, String(collapsed)); }, [collapsed]);
  const drag = useRef<{ origin: number; width: number; frame: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const rail = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const brandBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; width: number } | null>(null);

  useLayoutEffect(() => {
    setMenuOpen(false);
  }, [name, collapsed]);

  const positionMenu = useCallback(() => {
    const btn = brandBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuWidth = Math.max(204, Math.min(240, width - 24));
    const { edge: margin, menuGap } = readPopoverSpacing();
    const left = Math.max(margin, Math.min(window.innerWidth - menuWidth - margin, rect.left));
    const top = Math.min(window.innerHeight - 180, rect.bottom + menuGap);
    setMenuPos({ left, top, width: menuWidth });
  }, [width]);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    positionMenu();
    const onResize = () => positionMenu();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [menuOpen, positionMenu]);

  useEffect(() => {
    if (!menuOpen) return;
    const focusTimer = requestAnimationFrame(() => {
      const menu = menuRef.current;
      if (!menu) return;
      const target = menu.querySelector<HTMLButtonElement>('[aria-checked="true"]')
        || menu.querySelector<HTMLButtonElement>('button');
      target?.focus({ preventScroll: true });
    });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current?.contains(target) || brandBtnRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
        brandBtnRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      cancelAnimationFrame(focusTimer);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen]);

  const toggle = (closed: SetStateAction<boolean>) => {
    setMenuOpen(false);
    onCollapsedChange(closed);
  };
  const resize = useCallback((size: number) => {
    const next = clamp(size);
    setWidth(next);
    localStorage.setItem(widthKey, String(next));
  }, []);
  const finishResize = useCallback(() => {
    const pending = drag.current;
    if (!pending) return;
    cancelAnimationFrame(pending.frame);
    drag.current = null;
    setDragging(false);
    resize(pending.width);
  }, [resize]);
  // Keyboard collapse can remove the grip before it receives lostpointercapture.
  useLayoutEffect(() => {
    if (collapsed) finishResize();
    return () => { if (drag.current) cancelAnimationFrame(drag.current.frame); };
  }, [collapsed, finishResize]);
  const selectSpace = (target: SpatialLocation) => {
    setMenuOpen(false);
    brandBtnRef.current?.focus({ preventScroll: true });
    onSelectSpace(target);
  };

  const action = (collapsed ? '展开' : '收起') + '侧边栏';
  const toggleTitle = toggleShortcut ? `${action} ${formatShortcut(toggleShortcut)}` : action;
  const activeSpaceId = name === 'thread' ? 'projects' : name;

  return <aside ref={rail} className="studio-sidebar" data-hint-rail="" data-rail={name} data-closed={collapsed} data-dragging={dragging || undefined}
    data-space-index={SPACE_ITEMS.findIndex(item => item.id === activeSpaceId)}
    aria-label={label} style={{ '--rail-width': `${width}px`, '--rail-limit': `${viewportShare}vw` } as CSSProperties}>
    <div className="studio-sidebar-header">
      <button ref={toggleRef} type="button" className="window-nav-btn studio-sidebar-toggle" aria-label={action} title={toggleTitle}
        aria-expanded={!collapsed} onClick={() => toggle(previous => !previous)}>
        <PanelLeft aria-hidden="true" />
      </button>
      <div className="studio-sidebar-history">
        <button type="button" className="window-nav-btn studio-sidebar-nav-btn" aria-label="后退" title="后退"
          disabled={!history.canBack} onClick={history.onBack}>
          <ChevronLeft aria-hidden="true" />
        </button>
        <button type="button" className="window-nav-btn studio-sidebar-nav-btn" aria-label="前进" title="前进"
          disabled={!history.canForward} onClick={history.onForward}>
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
    </div>
    <div className="studio-sidebar-inner" {...(collapsed && { inert: '' })}>
      <div className="studio-sidebar-brand">
        <button
          ref={brandBtnRef}
          type="button"
          className="studio-sidebar-brand-btn"
          aria-label="切换空间，Weave"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(prev => !prev)}
          onKeyDown={event => {
            if (event.key !== 'ArrowDown') return;
            event.preventDefault();
            setMenuOpen(true);
          }}
        >
          <WindowBrand decorative />
          <ChevronDown size={14} className="studio-sidebar-brand-caret" aria-hidden="true" />
        </button>
        <div className="studio-sidebar-actions">
          {controlCenterButton}
          <button
            type="button"
            className="window-nav-btn studio-sidebar-search-btn"
            aria-label="全局搜索"
            title={'搜索 ' + formatShortcut(searchShortcut)}
            onClick={onOpenSearch}
          >
            <Search aria-hidden="true" />
          </button>
        </div>
      </div>
      <div key={name} className="studio-sidebar-content">
        {typeof children === 'function' ? children(false, toggle) : children}
      </div>
    </div>
    {menuPos && createPortal(
      <div
        ref={menuRef}
        hidden={!menuOpen}
        {...(!menuOpen && { inert: '' })}
        role={menuOpen ? 'menu' : undefined}
        aria-label={menuOpen ? '切换空间' : undefined}
        className="studio-sidebar-space-menu"
        style={{ left: menuPos.left, top: menuPos.top, width: menuPos.width }}
        onKeyDown={event => {
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]'));
          const idx = items.indexOf(document.activeElement as HTMLButtonElement);
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            items[(idx + step + items.length) % items.length]?.focus();
          } else if (event.key === 'Home') {
            event.preventDefault();
            items[0]?.focus();
          } else if (event.key === 'End') {
            event.preventDefault();
            items[items.length - 1]?.focus();
          } else if (event.key === 'Tab') {
            // The portal sits after the stage. Continue from the opener in the rail.
            brandBtnRef.current?.focus({ preventScroll: true });
            setMenuOpen(false);
          }
        }}
      >
        {SPACE_ITEMS.map(({ id, target }) => {
          const { label: itemLabel, icon: Icon } = MODULE_META[id];
          const active = id === activeSpaceId;
          return (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              className={`studio-sidebar-space-option${active ? ' is-active' : ''}`}
              onPointerEnter={() => { if (!active) preloadSpace(target); }}
              onFocus={() => { if (!active) preloadSpace(target); }}
              onClick={() => selectSpace(target)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{itemLabel}</span>
              {active && <Check size={14} className="studio-sidebar-space-check" aria-hidden="true" />}
            </button>
          );
        })}
      </div>,
      rail.current?.closest('.spatial-shell') ?? document.body,
    )}
    {!collapsed && <div role="separator" tabIndex={0} className="studio-sidebar-grip resize-handle" aria-label={label + '侧边栏宽度'}
      data-dragging={dragging}
      aria-orientation="vertical" aria-valuemin={minimum} aria-valuemax={limit} aria-valuenow={visibleWidth}
      onDoubleClick={() => resize(initialWidth)}
      onPointerDown={e => {
        if (e.button !== 0 || drag.current) return;
        e.preventDefault();
        setDragging(true);
        const origin = e.clientX - (rail.current?.getBoundingClientRect().width ?? width);
        drag.current = { origin, width, frame: 0 };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        const pending = drag.current;
        if (!pending || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        pending.width = Math.min(limit, clamp(e.clientX - pending.origin));
        if (!pending.frame) pending.frame = requestAnimationFrame(() => {
          pending.frame = 0;
          setWidth(pending.width);
        });
      }}
      onLostPointerCapture={finishResize}
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Enter') return;
        e.preventDefault();
        if (e.key === 'Enter' || (e.key === 'ArrowLeft' && visibleWidth <= minimum)) {
          toggleRef.current?.focus({ preventScroll: true });
          toggle(true);
        } else if (e.key === 'ArrowLeft') resize(visibleWidth - 16);
        else if (visibleWidth < limit) resize(Math.min(limit, visibleWidth + 16));
      }}
    />}
  </aside>;
}
