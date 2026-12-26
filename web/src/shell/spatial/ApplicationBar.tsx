import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AppWindow, ArrowDownWideNarrow, ChevronDown, ChevronLeft, ChevronRight, Globe, Grid2X2, LayoutDashboard,
  List, ListTree, Maximize2, Minimize2, PanelLeft, Pin, Plus, SlidersHorizontal, SquareTerminal, SunMoon, X,
} from 'lucide-react';
import { getActivePreferences, RADIUS_PRESETS } from '../../shared/lib/preferences';
import { pluginPanelIcon } from '../../shared/ui/PluginMark';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { ActionConfirmDialog } from '../../shared/ui/ConfirmDialog';
import '../styles/application-bar.css';

type TabState = {
  tabs: { key: string; title: string; id: string; icon?: string }[];
  active?: string;
  pinned?: boolean;
  fullscreen?: boolean;
  toolbar?: { sidebar: boolean } & (
    | { kind: 'assets'; title: string; count: number; mode: string; filters: number; pending: number }
    | { kind: 'notes'; editable: boolean; outline: boolean; focus: boolean }
  );
  overlay?: { type: 'menu'; key?: string; choices: { id: string; title: string; icon?: string }[] }
    | { type: 'appearance' }
    | { type: 'confirm'; title: string; token: string }
    | { type: 'error'; message: string } | null;
};
declare global {
  interface Window {
    applicationBar: {
      subscribe(handler: (state: TabState) => void): () => void;
      command(action: string, key?: string): Promise<void>;
    };
  }
}

function tabIcon(tab: { id: string; icon?: string }) {
  if (tab.id === 'terminal') return { icon: SquareTerminal, iconUrl: undefined };
  if (tab.id === 'browser') return { icon: Globe, iconUrl: undefined };
  return pluginPanelIcon(tab.id, tab.icon, AppWindow);
}

function TabIcon({ tab }: { tab: TabState['tabs'][number] }) {
  const { icon: Icon, iconUrl } = tabIcon(tab);
  return iconUrl ? <img src={iconUrl} alt="" /> : <Icon aria-hidden="true" />;
}

export function ApplicationBar() {
  const [state, update] = useState<TabState>({ tabs: [] });
  const { command, subscribe } = window.applicationBar;
  useEffect(() => {
    const unsubscribe = subscribe(update);
    void command('read');
    return unsubscribe;
  }, [command, subscribe]);
  const add = useRef<HTMLButtonElement>(null);
  const appearance = useRef<HTMLButtonElement>(null);
  const point = useRef({ x: 0, y: 0 });
  const rail = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({ overflow: false, left: false, right: false });
  useLayoutEffect(() => {
    const list = rail.current!;
    const holder = list.parentElement!;
    function measure() {
      const overflow = list.scrollWidth > holder.clientWidth + 1;
      const left = list.scrollLeft > 1;
      const right = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
      setEdges(prev => prev.overflow === overflow && prev.left === left && prev.right === right
        ? prev : { overflow, left, right });
    }
    function reveal() {
      list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      measure();
    }
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)
        || list.scrollWidth <= list.clientWidth) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientWidth : 1;
      list.scrollLeft += event.deltaY * unit;
    }
    const observer = new ResizeObserver(reveal);
    observer.observe(holder);
    observer.observe(list);
    // Renaming a tab can change the scroll range without resizing the viewport.
    const labels = new ResizeObserver(measure);
    for (const tab of list.children) labels.observe(tab);
    list.addEventListener('wheel', wheel, { passive: false });
    list.addEventListener('scroll', measure);
    reveal();
    return () => {
      observer.disconnect();
      labels.disconnect();
      list.removeEventListener('wheel', wheel);
      list.removeEventListener('scroll', measure);
    };
  }, [state.active, state.tabs.length]);
  function scroll(direction: number) {
    const list = rail.current!;
    list.scrollBy({ left: direction * Math.max(100, list.clientWidth * .75) });
  }
  const overlay = state.overlay;
  const adding = overlay?.type === 'menu' && !overlay.key;
  const tools = state.toolbar;
  const tool = (name: string) => void command('library:' + name, state.active);
  const sidebarLabel = tools?.sidebar ? '收起侧栏' : '展开侧栏';
  return <><header className="app-strip" data-traffic-lights={location.search === '?bar=darwin' && !state.fullscreen}>
    {tools && <button className="strip-sidebar" aria-pressed={tools.sidebar} aria-label={sidebarLabel}
      title={sidebarLabel} onClick={() => tool('sidebar')}><PanelLeft /></button>}
    <div className="app-strip-rail">
    {edges.overflow && <button aria-label="向左滚动标签页" disabled={!edges.left} onClick={() => scroll(-1)}><ChevronLeft /></button>}
    <nav ref={rail} aria-label="悬浮窗标签页">{state.tabs.map(tab => <div key={tab.key} aria-current={tab.key === state.active}
      onContextMenu={event => {
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        point.current = { x: event.clientX || rect.left, y: event.clientY || rect.bottom };
        void command('context', tab.key);
      }}>
      <button title={tab.title} onClick={() => command('select', tab.key)}>
        <TabIcon tab={tab} />
        <span>{tab.title}</span>
      </button>
      <button aria-label={'关闭 ' + tab.title} onClick={() => command('remove', tab.key)}><X /></button>
    </div>)}</nav>
    {edges.overflow && <button aria-label="向右滚动标签页" disabled={!edges.right} onClick={() => scroll(1)}><ChevronRight /></button>}
    </div>
    <button ref={add} aria-haspopup="menu" aria-expanded={adding} aria-label="新建标签页" onClick={() => command(adding ? 'dismiss' : 'add')}><Plus /></button>
    <div className="strip-actions">
      {tools?.kind === 'assets' && <>
        <span className="strip-category" title={tools.title}>{tools.title}</span><small>{tools.count}</small>
        <button aria-label="筛选" title="筛选" aria-pressed={!!tools.filters} onClick={() => tool('filters')}>
          <SlidersHorizontal /><span>筛选</span>{tools.filters || null}
        </button>
        <button aria-label="排序" title="排序" onClick={() => tool('sort')}><ArrowDownWideNarrow /></button>
        <div role="group" aria-label="显示方式">
          {([['gallery','画廊',LayoutDashboard], ['grid','网格',Grid2X2], ['list','列表',List]] as const).map(([id,label,Icon]) =>
            <button key={id} aria-pressed={tools.mode === id} aria-label={label} title={label} onClick={() => tool(id)}><Icon /></button>)}
        </div>
        <button className="strip-import" aria-label="导入图片" title="导入图片" onClick={() => tool('import')}>
          <Plus /><span>导入</span>{tools.pending || null}
        </button>
      </>}
      {tools?.kind === 'notes' && <>
        {tools.editable && <button aria-label="大纲与反向链接" title="大纲与反向链接" aria-pressed={tools.outline}
          onClick={() => tool('outline')}><ListTree /></button>}
        <button aria-label={tools.focus ? '退出专注阅读' : '专注阅读'} title={tools.focus ? '退出专注阅读 (Esc)' : '专注阅读'}
          aria-pressed={tools.focus} onClick={() => tool('focus')}>{tools.focus ? <Minimize2 /> : <Maximize2 />}</button>
      </>}
      {tools && <i aria-hidden="true" />}
      <button ref={appearance} aria-label="外观与全局圆角" title="外观与全局圆角" aria-expanded={overlay?.type === 'appearance'}
        aria-haspopup="menu" onClick={() => command(overlay?.type === 'appearance' ? 'dismiss' : 'appearance')}>
        <SunMoon /><span>外观</span><ChevronDown className="strip-chevron" />
      </button>
      <button aria-pressed={state.pinned} aria-label="窗口置顶" title="窗口置顶" onClick={() => command('pin')}><Pin fill={state.pinned ? 'currentColor' : 'none'} /></button>
    </div>
  </header>
  {overlay?.type === 'menu' && <TabMenu menu={overlay} tabs={state.tabs} point={point.current} anchor={add.current!} />}
  {overlay?.type === 'appearance' && <TabMenu menu={{ type: 'menu', choices: [] }} tabs={state.tabs} point={point.current} anchor={appearance.current!} appearance />}
  {overlay?.type === 'confirm' && <ActionConfirmDialog title={overlay.title} tone="danger"
    description="关闭后，正在运行的任务可能中断，未保存的内容可能丢失。" confirmLabel="关闭"
    onCancel={() => command('dismiss')} onConfirm={() => command('confirm', overlay.token)} />}
  {overlay?.type === 'error' && <ActionConfirmDialog title="无法打开应用" description={overlay.message}
    cancelLabel="取消" confirmLabel="重新选择" onCancel={() => command('dismiss')} onConfirm={() => command('add')} />}
  </>;
}

function appearanceItems(): MenuAction[] {
  const { theme, radiusStyle } = getActivePreferences();
  const choose = (value: string) => () => void window.applicationBar.command('preference', value);
  const radii = { square: '直角', compact: '紧凑', standard: '标准', soft: '柔和', rounded: '圆润' };
  return [
    ...Object.entries({ system: '跟随系统', light: '浅色', dark: '深色' }).map(([key,label], i) => ({
      label, checked: theme === key, sectionLabel: i === 0 ? '全局主题' : undefined, run: choose(key),
    })),
    ...(Object.keys(radii) as (keyof typeof radii)[]).map((key,i) => ({
      label: radii[key], description: RADIUS_PRESETS[key].panel + ' px', checked: radiusStyle === key,
      dividerBefore: i === 0, sectionLabel: i === 0 ? '全局圆角' : undefined, run: choose(key),
    })),
  ];
}

function TabMenu({ menu, tabs, anchor, point, appearance }: {
  appearance?: boolean;
  menu: Extract<TabState['overlay'], { type: 'menu' }>;
  tabs: TabState['tabs']; anchor: HTMLElement; point: { x: number; y: number };
}) {
  // Electron delivers the new view bounds asynchronously. Mount after the opening resize.
  const [ready, setReady] = useState(false);
  const { command } = window.applicationBar;
  const index = tabs.findIndex(tab => tab.key === menu.key);
  useLayoutEffect(() => {
    if (menu.key && index < 0) { void command('dismiss'); return; }
    let frame = requestAnimationFrame(function waitForBounds() {
      if (innerHeight > anchor.closest('header')!.offsetHeight) frame = requestAnimationFrame(() => setReady(true));
      else frame = requestAnimationFrame(waitForBounds);
    });
    return () => cancelAnimationFrame(frame);
  }, [anchor, menu.key, index, command]);
  if (!ready || (menu.key && index < 0)) return null;

  // The host switches directly from the menu to a confirmation without collapsing the view.
  const run = (action: string, key = menu.key) => () => void command(action, key);
  const tab = tabs[index];
  const items: MenuAction[] = appearance ? appearanceItems() : tab ? [
    { label: '新建同类标签页', disabled: !menu.choices.some(c => c.id === tab.id), run: run('launch', tab.id) },
    { label: '关闭标签页', dividerBefore: true, run: run('remove') },
    { label: '关闭其他标签页', disabled: tabs.length < 2, run: run('others') },
    { label: '关闭右侧标签页', disabled: index === tabs.length - 1, run: run('right') },
    { label: '关闭全部标签页', dividerBefore: true, destructive: true, run: run('all') },
  ] : menu.choices.map(choice => ({
    id: choice.id, label: choice.title, ...tabIcon(choice),
    run: run('launch', choice.id),
  }));
  if (!items.length) items.push({ label: '暂无可用工具或应用', disabled: true, run: run('dismiss') });
  return <ActionMenu {...(tab ? point : { anchor, placement: 'below' as const })}
    align={appearance ? 'end' : 'start'} label={appearance ? '窗口外观' : tab ? '标签页操作' : '新建标签页'} items={items}
    closeOnSelect={false} onClose={() => command('dismiss')} />;
}
