import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Globe, PanelsTopLeft, Plus, Search, Server, SlidersHorizontal, SquareTerminal, Star, ArrowUpRight, X } from 'lucide-react';
import { type ControlAction, type ControlState } from '../../../menubar/scripts/controls.mjs';
import { ExtensionSummaries, type ExtensionSummaryContext } from '../../features/extensions/ExtensionSummaries';
import { conversationExtensionPositions } from '../../features/extensions/extension-placement';
import { filterToolWidgets, resolveExtensionPanelTarget } from '../../features/extensions/extension-tray';
import { useExtensionDataView } from '../../features/extensions/use-extension-data-view';
import { RuntimeServicesStatus } from '../../features/runtime-services/RuntimeServicesStatus';
import { RemoteControlStatusChip } from '../../features/mobile/RemoteControlStatusChip';
import type { ExtensionPlacement } from '../../shared/lib/preferences';
import { createPortal } from 'react-dom';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { ExtensionViewPanel } from '../../features/extensions/ExtensionViewPanel';
import { controlCatalog, controlGroups, type ControlEntry } from './control-catalog';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { PluginMark } from '../../shared/ui/PluginMark';
import { errorText } from '../../shared/lib/error-text';
import type { Applications } from './ApplicationViews';
import { awakeSummary, awakeActions } from './control-state';
import '../styles/control-center.css';

declare const __WEAVE_MENU_ICONS__: [string, string][];
const menuBarIcons = new Map(__WEAVE_MENU_ICONS__);
const favorites = ['studio.task-board', 'studio.notes-library', 'studio.excalidraw', 'studio.ppt-studio'];
function priority(extensionId: string) {
  const index = favorites.findIndex(name => extensionId.endsWith(':' + name));
  return index < 0 ? favorites.length : index;
}

type Props = {
  toolsAllowed: boolean;
  pageKey: string;
  apps: Applications;
  extensions?: ExtensionSummaryContext;
  placements: Record<string, ExtensionPlacement>;
  cwd?: string;
  workspace?: string;
  onOpenPluginsHub?: () => void;
  onOpenRemoteControl?: () => void;
  open: boolean;
  setOpen: (open: boolean) => void;
};

export function ControlCenter({ apps, toolsAllowed, pageKey, placements, extensions, cwd, workspace, onOpenPluginsHub, onOpenRemoteControl, open, setOpen }: Props) {
  const [services, setServices] = useState<ControlState['services']>({ count: null, ports: [] });
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [serviceQuery, setServiceQuery] = useState('');
  const [selected, select] = useState('');

  const toast = useSettingsToast();
  const { snapshot } = apps;
  const widgets = useMemo(() => filterToolWidgets(
    conversationExtensionPositions(snapshot.items, placements, undefined, false).globalToolWidgets,
  ), [snapshot, placements]);
  const chip = widgets.find(item => item.extensionId === 'user:studio.keep-awake');
  const target = chip && resolveExtensionPanelTarget(chip, snapshot.items);
  const sourceId = target?.view?.scope === 'global' ? target.view.sourceId : '';
  const live = useExtensionDataView({ sourceId }, { keepAliveWhileHidden: true });
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const awake = useMemo(() => sourceId ? awakeSummary(live.owned?.snapshot.viewData,
    busy || live.loading || !live.owned?.subscriptionId, !!live.error) : undefined,
    [sourceId, busy, live.owned, live.loading, live.error]);
  const state = useMemo<ControlState>(() => ({
    awake, services,
    apps: [...apps.items].sort((a, b) => priority(a.extensionId) - priority(b.extensionId)).map(item => ({
      id: item.id, title: item.title, open: apps.windows.includes(item.id),
      icon: menuBarIcons.get(item.extensionId.split(':').at(-1)!) ?? item.iconDataUrl,
    })),
  }), [awake, services, apps.items, apps.windows]);

  function close() {
    setOpen(false);
  }
  function act({ kind, id }: ControlAction) {
    if (kind === 'refresh-services') return;
    if (kind === 'awake') {
      if (!awake || running.current || !Object.hasOwn(awakeActions, id)) return;
      if (id === 'retry' && live.error) { live.retry(); return; }
      if (awake.busy || !live.owned?.subscriptionId) return;
      const valid = awake.choices.some(option => option.action === id) || id === (awake.on ? 'stop' : 'start45');
      if (!valid) return;
      running.current = true;
      setBusy(true);
      void window.piApi.invokeExtensionView({ subscriptionId: live.owned.subscriptionId, ...awakeActions[id as keyof typeof awakeActions] })
        .catch(reason => toast(errorText(reason), 'error'))
        .finally(() => { running.current = false; setBusy(false); });
      return;
    }
    setOpen(false);
    if (kind === 'app') apps.launch(id);
    if (kind === 'settings' || kind === 'services') {
      select(kind === 'services' ? 'services' : target?.id ?? '');
      setOpen(true);
    }
  }

  useEffect(() => { window.piApi.publishControls(state); }, [state]);
  useEffect(() => window.piApi.onControlAction(act));
  useLayoutEffect(() => { setOpen(false); }, [pageKey, setOpen]);
  useEffect(() => {
    function show(event: Event) {
      select((event as CustomEvent<string>).detail || '');
      setOpen(true);
    }
    window.addEventListener('weave:control-center', show);
    return () => window.removeEventListener('weave:control-center', show);
  }, [setOpen]);
  const catalog = useMemo(() => controlCatalog(snapshot.items, toolsAllowed), [snapshot.items, toolsAllowed]);
  const otherWidgets = widgets.filter(item => !catalog.some(entry => entry.id === resolveExtensionPanelTarget(item, snapshot.items)?.id));
  return <>
    <RuntimeServicesStatus cwd={cwd} workspace={workspace} onSummary={setServices} host={host} query={serviceQuery} />
    {open && createPortal(<CenterDialog {...{ apps, state, catalog, selected, select, close, setHost, setServiceQuery, onOpenPluginsHub }}>
      <RemoteControlStatusChip onOpen={() => { close(); onOpenRemoteControl?.(); }} />
      {extensions && otherWidgets.length > 0 && <ExtensionSummaries {...extensions} surface={snapshot} slot="tool.widget"
        items={otherWidgets} onOpenPanel={id => { close(); if (!apps.launch(id)) extensions.onOpenPanel(id); }} />}
    </CenterDialog>, document.body)}
  </>;
}

function EntryIcon({ entry }: { entry: ControlEntry }) {
  const Icon = entry.id === 'services' ? Server : entry.id === 'terminal' ? SquareTerminal : entry.id === 'browser' ? Globe : PanelsTopLeft;
  return entry.panel
    ? <PluginMark id={entry.panel.extensionId.split(':').at(-1)} icon={entry.panel.iconDataUrl} name={entry.title} />
    : <Icon aria-hidden />;
}

const pinsKey = 'weave.control-center.pins';
function readPins(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(pinsKey) || '[]');
    if (Array.isArray(ids)) return ids.filter(value => typeof value === 'string');
  } catch { /* Nonessential preference. */ }
  return [];
}

function CenterDialog({ apps, state, catalog, selected, select, close, setHost, setServiceQuery, children, onOpenPluginsHub }: {
  apps: Applications; state: ControlState; catalog: ControlEntry[]; selected: string;
  select: (id: string) => void; close: () => void; setHost: (node: HTMLElement | null) => void;
  setServiceQuery: (term: string) => void; children: ReactNode; onOpenPluginsHub?: () => void;
}) {
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const [query, search] = useState('');
  const [pins, pin] = useState(readPins);
  const toast = useSettingsToast();
  const exit = () => void dismiss(close);
  const term = query.trim().toLowerCase();
  const port = /^(?:localhost:|:)?(\d{1,5})$/.exec(term)?.[1] || '';
  useLayoutEffect(() => { setServiceQuery(port); }, [port, setServiceQuery]);
  const matches = catalog.map(entry => {
    const awake = entry.panel?.extensionId === 'user:studio.keep-awake' ? state.awake : undefined;
    const local = entry.id === 'services';
    const running = apps.windows.includes(entry.id) || apps.tabs.includes(entry.id) || !!awake?.on || (local && !!state.services.count);
    const alert = awake?.status === 'error' || awake?.status === 'paused';
    const hint = awake?.detail ?? (local ? state.services.count == null ? '本机监听端口' : state.services.count + ' 项相关服务'
      : apps.windows.includes(entry.id) ? '已在悬浮窗打开' : apps.tabs.includes(entry.id) ? '已在右侧工作区打开' :
        entry.id === 'terminal' ? '使用默认目录启动本地终端' : entry.id === 'browser' ? '浏览网页与预览本地页面' : entry.panel?.description);
    return { entry, running, alert, hint, short: awake?.short, pinned: pins.includes(entry.id) };
  });
  const groups = controlGroups.map(({ kind, title }) => ({
    kind, title,
    rows: matches.filter(({ entry }) => entry.kind === kind && (
      title.includes(term) || (port && entry.id === 'services') ||
      [entry.title, ...entry.keywords, ...(entry.id === 'services' ? state.services.ports : [])]
        .join(' ').toLowerCase().includes(term)
    )).sort((a, b) => Number(b.pinned) - Number(a.pinned)),
  })).filter(group => group.rows.length);
  const rows = groups.flatMap(group => group.rows);
  const current = rows.find(row => row.entry.id === selected) ?? rows[0];
  const entry = current?.entry;
  useLayoutEffect(() => {
    dialogRef.current?.querySelector('.cc-list [aria-current=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [entry?.id, pins, term, dialogRef]);
  function togglePin(id: string) {
    const next = pins.includes(id) ? pins.filter(key => key !== id) : [...pins, id];
    pin(next);
    select(id);
    try { localStorage.setItem(pinsKey, JSON.stringify(next)); } catch { toast('无法保存固定项', 'error'); }
  }
  function launch(options?: { itemId?: string; title?: string; newTab?: boolean }) {
    if (entry && apps.launch(entry.id, false, options)) close();
  }
  const floating = apps.floatingTabs.filter(tab => tab.id === entry?.id);
  async function focusTab(tabId: string) {
    try {
      await window.piApi.applicationCommand('focus', tabId);
      close();
    } catch (reason) { toast(errorText(reason), 'error'); }
  }
  return <dialog className="native-dialog-motion modal-surface cc-dialog" data-dialog-size="lg" aria-label="控制中心" ref={dialogRef} onKeyDown={onKeyDown}
    onCancel={event => { event.preventDefault(); exit(); }} onClick={event => { if (event.target === event.currentTarget) exit(); }}>
    <div className="cc-inner">
      <header className="dialog-frame-header"><SlidersHorizontal /><h2>控制中心</h2><button className="window-nav-btn" aria-label="关闭控制中心" onClick={exit}><X /></button></header>
      <div className="cc-body">
        <aside>
          <label className="search-field"><Search aria-hidden="true" /><input type="search" autoFocus aria-label="搜索控制中心" placeholder="搜索工具、应用、服务或端口" value={query} onChange={e => search(e.target.value)}
            onKeyDown={event => {
              if (isComposingKey(event.nativeEvent) || !entry) return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const index = rows.indexOf(current);
                select(rows[(index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].entry.id);
              } else if (event.key === 'Enter' && term && entry.kind !== 'service') launch();
            }} /></label>
          <div className="cc-list">
            {groups.map(group => (
              <section key={group.kind} aria-label={group.title}>
                <h3>{group.title}</h3>
                {group.rows.map(row => <button key={row.entry.id} className="dialog-list-row" title={row.hint || row.entry.title} aria-current={row === current}
                  onClick={() => select(row.entry.id)}><EntryIcon entry={row.entry} /><span className="dialog-row-title" title={row.entry.title}>{row.entry.title}</span>
                  {row.pinned && <Star className="cc-pin" aria-label="已固定" fill="currentColor" />}
                  {row.short && <small className="dialog-row-meta">{row.short.replace(/m$/, ' 分钟')}</small>}
                  {(row.alert || row.running) && <i aria-label={row.alert ? '需处理' : '运行中'} data-alert={row.alert} />}</button>)}
              </section>
            ))}
            {!term && children}
          </div>
          {onOpenPluginsHub && <button className="cc-more dialog-text-action" onClick={() => { close(); onOpenPluginsHub(); }}>管理插件 <ArrowUpRight /></button>}
        </aside>
        {entry ? <section className="cc-detail" key={entry.id}>
          <div className="cc-hero">
            <EntryIcon entry={entry} />
            <h2 title={entry.title}>{entry.title}</h2>
            <button className="window-nav-btn" aria-label={current.pinned ? '取消固定' : '固定'}
              aria-pressed={current.pinned} onClick={() => togglePin(entry.id)}><Star fill={current.pinned ? 'currentColor' : 'none'} /></button>
            {current.hint && <small title={current.hint}>{current.hint}</small>}
            {entry.kind !== 'service' && <button className="primary-button cc-open" onClick={() => launch()}>
              {apps.windows.includes(entry.id) ? '切换到应用' : apps.tabs.includes(entry.id) ? '移至悬浮窗' : '打开应用'}<ArrowUpRight /></button>}
          </div>
          {entry.id === 'services' ? <div className="cc-services" ref={setHost} /> :
            entry.kind === 'service' && entry.panel?.view ? <ExtensionViewPanel title={entry.title} view={entry.panel.view} generation={0}
              workspaces={[]} onNotify={notice => toast(notice.message, notice.tone === 'error' ? 'error' : 'info')} onClose={exit} /> :
            <>
              <div className="cc-recent cc-sessions">
                <h3>悬浮窗标签页</h3>
                {floating.map((tab, index) => <button key={tab.tabId} className="dialog-list-row" onClick={() => focusTab(tab.tabId)}>
                  <small className="dialog-row-meta">{index + 1}</small><span className="dialog-row-title" title={tab.title}>{tab.title}</span>
                  {tab.active && <small className="dialog-row-meta">当前标签</small>}<ArrowUpRight />
                </button>)}
                <button className="dialog-list-row" onClick={() => launch({ newTab: true })}><Plus />
                  {entry.id === 'browser' ? '新建浏览器标签页' : entry.id === 'terminal' ? '新建终端' : '在新标签页打开'}
                </button>
              </div>
              {entry.panel?.view?.controlCenter === 'app'
                ? <Recent sourceId={entry.panel.view.sourceId} launch={launch} entry={entry} />
                : <Guide entry={entry} />}
            </>}
        </section> : <div className="cc-empty">没有匹配的工具、应用或服务
          <button className="dialog-text-action" onClick={() => search('')}>清空搜索</button></div>}
      </div>
    </div>
  </dialog>;
}

const guides: Record<string, string> = {
  'studio.task-board': '在看板中添加任务，安排优先级和截止时间。',
  'studio.notes-library': '打开本地笔记文件夹，浏览、搜索和编辑文档。',
  'studio.excalidraw': '在白板上绘制草图、流程图和架构图。',
  'studio.ppt-studio': '创建或导入演示文稿，编辑幻灯片并导出。',
};

function Guide({ entry }: { entry: ControlEntry }) {
  const plugin = entry.panel?.extensionId.split(':').at(-1) ?? '';
  const copy = entry.id === 'terminal' ? '每个新终端都有独立的会话。切换标签页时，正在运行的命令会继续执行。'
    : entry.id === 'browser' ? '在不同标签页中浏览网页或预览本机服务。切换后可以从这里返回原页面。'
    : guides[plugin] || entry.panel?.description || '在悬浮窗中使用应用，切换标签页时保留工作内容。';
  return <div className="cc-guide">
    <p>{copy}</p>
  </div>;
}

function Recent({ entry, sourceId, launch }: { entry: ControlEntry; sourceId: string; launch: (options: { itemId: string; title: string }) => void }) {
  const { owned, loading, error, retry } = useExtensionDataView({ sourceId, viewParams: { surface: 'control-center' } });
  const data = owned?.snapshot.viewData as { heading?: string; summary?: string; items?: { id: string; title: string; detail?: string }[] } | undefined;
  const items = Array.isArray(data?.items) ? data.items.filter(row => typeof row?.id === 'string' && row.id.length > 0
    && row.id.length <= 256 && typeof row.title === 'string').slice(0, 12) : [];
  return <div className="cc-recent">
    <h3>{typeof data?.heading === 'string' ? data.heading : '最近使用'}</h3>
    {typeof data?.summary === 'string' && <p>{data.summary}</p>}
    {error ? <button className="dialog-text-action" onClick={retry}>读取失败，点击重试</button> : items.length ? items.map(row =>
      <button key={row.id} className="dialog-list-row" data-overflow-hint="" onClick={() => launch({ itemId: row.id, title: row.title })}>
        <span className="dialog-row-title" data-hint-text="">{row.title}</span>
        {typeof row.detail === 'string' && <small className="dialog-row-meta" data-hint-text="">{row.detail}</small>}<ArrowUpRight /></button>) :
      loading ? <p>正在读取…</p> : <Guide entry={entry} />}
  </div>;
}
