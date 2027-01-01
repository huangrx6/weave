import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppWindow, Globe, Pin, Plus, SquareTerminal, X } from 'lucide-react';
import { ScrollableTabList } from '../../shared/ui/ScrollableTabList';
import { pluginPanelIcon } from '../../shared/ui/PluginMark';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { ActionConfirmDialog } from '../../shared/ui/ConfirmDialog';
import '../styles/application-bar.css';

type TabState = {
  tabs: { key: string; title: string; id: string; icon?: string }[];
  active?: string;
  pinned?: boolean;
  fullscreen?: boolean;
  overlay?: { type: 'menu'; key?: string; choices: { id: string; title: string; icon?: string }[] }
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
  const point = useRef({ x: 0, y: 0 });
  const overlay = state.overlay;
  const adding = overlay?.type === 'menu' && !overlay.key;
  return <><header className="app-strip" data-traffic-lights={location.search === '?bar=darwin' && !state.fullscreen}>
    <ScrollableTabList activeId={state.active} className="app-strip-rail" role="navigation" label="悬浮窗标签页">
      {state.tabs.map(tab => <div key={tab.key} className="workbench-tab" aria-current={tab.key === state.active}
        data-current-tab={tab.key === state.active || undefined}
        onContextMenu={event => {
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          point.current = { x: event.clientX || rect.left, y: event.clientY || rect.bottom };
          void command('context', tab.key);
        }}>
        <button className="workbench-tab-hit" title={tab.title} onClick={() => command('select', tab.key)}>
          <TabIcon tab={tab} />
          <span className="workbench-tab-label">{tab.title}</span>
        </button>
        <button className="tab-close" aria-label={'关闭 ' + tab.title} onClick={() => command('remove', tab.key)}><X aria-hidden="true" /></button>
      </div>)}
    </ScrollableTabList>
    <button ref={add} aria-haspopup="menu" aria-expanded={adding} aria-label="新建标签页" onClick={() => command(adding ? 'dismiss' : 'add')}><Plus aria-hidden="true" /></button>
    <button aria-pressed={state.pinned} aria-label="窗口置顶" title="窗口置顶" onClick={() => command('pin')}><Pin aria-hidden="true" fill={state.pinned ? 'currentColor' : 'none'} /></button>
  </header>
  {overlay?.type === 'menu' && <TabMenu menu={overlay} tabs={state.tabs} point={point.current} anchor={add.current!} />}
  {overlay?.type === 'confirm' && <ActionConfirmDialog title={overlay.title} tone="danger"
    description="关闭后，正在运行的任务可能中断，未保存的内容可能丢失。" confirmLabel="关闭"
    onCancel={() => command('dismiss')} onConfirm={() => command('confirm', overlay.token)} />}
  {overlay?.type === 'error' && <ActionConfirmDialog title="无法打开应用" description={overlay.message}
    cancelLabel="取消" confirmLabel="重新选择" onCancel={() => command('dismiss')} onConfirm={() => command('add')} />}
  </>;
}

function TabMenu({ menu, tabs, anchor, point }: {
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
  const items: MenuAction[] = tab ? [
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
    label={tab ? '标签页操作' : '新建标签页'} items={items}
    closeOnSelect={false} onClose={() => command('dismiss')} />;
}
