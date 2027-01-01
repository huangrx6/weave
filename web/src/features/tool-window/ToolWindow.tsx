import { LoadingState } from '../../shared/ui/LoadingState';
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Plus } from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { readPopoverSpacing } from '../../shared/ui/spacing';
import { tabCloseActions } from '../../shared/lib/tab-close-actions';
import { formatShortcut, matchesShortcut, normalizeShortcuts } from '../../shared/lib/shortcuts';
import { isComposingKey, trackDismissFocus } from '../../shared/lib/keyboard-navigation';
import { installTextareaResize } from '../../shared/lib/textarea-resize';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { SurfaceActiveContext } from '../../shared/lib/surface-visibility';
import { applyWindowAppearance, loadPreferences, PREFERENCES_STORAGE_KEY, resolveTheme, savePreferences, setActivePreferences, type Preferences } from '../../shared/lib/preferences';
import { resolveEffectiveTerminalThemeId } from '../terminal/terminal-themes';
import { isLocalBrowserUrl } from '../browser/browser-target';
import type { AgentTabStateProjection, ToolTab, ToolWindowCommand, ToolWindowGroup, ToolWindowHostMode, ToolWindowNativeMenuItem, ToolWindowState } from '../../types/tool-window';
import type { ExtensionUiSnapshot } from '../../types/extension-types';
import { useExtensionUiSnapshot } from '../extensions/use-extension-ui';
import type { ExtensionNotice } from '../extensions/ExtensionSlot';
import { createToolStateReceiver } from './tool-content-transition';
import { ToolWindowFrame } from './ToolWindowFrame';
import { ToolTabList } from './ToolTabList';
import { partitionSidebarItems } from './tool-sidebar-model';
import { isToolViewOverlayPresent } from './tool-view-overlay';

import './styles/tool-window.css';

const loadTerminalPanel = () => import('../terminal/TerminalPanel').then(module => ({ default: module.TerminalPanel }));
const TerminalPanel = lazy(loadTerminalPanel);
const BrowserPanel = lazy(() => import('../browser/BrowserPanel').then(module => ({ default: module.BrowserPanel })));
const ExtensionSlot = lazy(() => import('../extensions/ExtensionSlot').then(module => ({ default: module.ExtensionSlot })));
const ExtensionViewPanel = lazy(() => import('../extensions/ExtensionViewPanel').then(module => ({ default: module.ExtensionViewPanel })));

function canJumpToOwner(ownerKey?: string): boolean {
  return typeof ownerKey === 'string' && /^(?:conversation|temporary|room):.+$/.test(ownerKey);
}

function workspaceShortName(cwd?: string, workspaces?: Array<{ name: string; path: string }>): string {
  const clean = typeof cwd === 'string' ? cwd.trim() : '';
  if (!clean) return '';
  const matched = workspaces?.find(item => item.path === clean && item.name?.trim());
  if (matched) return matched.name.trim();
  const normalized = clean.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || normalized;
}

type WindowPreferences = {
  preferences: Preferences;
  onFontSizeChange: (size: number) => void;
};
type ToolMenu = { anchor: HTMLButtonElement; tabId: string };

export function ToolWindow() {
  const [state, setState] = useState<ToolWindowState>();
  const [preferences, setPreferences] = useState(loadPreferences);
  const toast = useSettingsToast();
  useEffect(trackDismissFocus, []);
  useEffect(installTextareaResize, []);
  useLayoutEffect(() => {
    document.documentElement.dataset.windowFullscreen = String(state?.detachedTitleBar === 'fullscreen');
  }, [state?.detachedTitleBar]);
  useEffect(() => {
    let live = true;
    let received = false;
    let visible = false;
    const { receive, cancel } = createToolStateReceiver(setState);
    // Focus, visibility and panel state often change together. Preserve the
    // current theme objects when reopening without a settings change.
    const refresh = () => {
      const next = loadPreferences();
      setPreferences(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === PREFERENCES_STORAGE_KEY) refresh();
    };
    const onVisibility = () => { if (!document.hidden) refresh(); };
    const off = window.toolWindowApi.onState(next => {
      received = true;
      if (next.visible && !visible) refresh();
      visible = next.visible;
      receive(next);
    });
    void window.toolWindowApi.state().then(next => {
      if (!live || received) return;
      visible = next.visible;
      receive(next);
    })
      .catch(error => { if (live) toast(errorText(error), 'error'); });
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      live = false;
      cancel();
      off();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [toast]);
  useEffect(() => {
    setActivePreferences(preferences);
    const apply = () => applyWindowAppearance(preferences);
    apply();
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [preferences]);
  const onFontSizeChange = useCallback((size: number) => {
    const next = { ...loadPreferences(), terminalFontSize: size };
    if (!savePreferences(next)) toast('终端字号保存失败', 'error');
    setPreferences(next);
  }, [toast]);
  if (state?.browserStage) {
    return <ToolWindowFrame detached visible={state.visible} closing={state.closing} bare={state.stageInPanel}>
      <AgentBrowserStage state={state} />
    </ToolWindowFrame>;
  }
  const hostMode: ToolWindowHostMode = 'space';
  return <ToolWindowFrame detached={false} hostMode={hostMode} visible={Boolean(state?.visible)} closing={state?.closing}
    titlebar={false}>{state?.groups.map(group =>
    <ToolGroup key={group.mountId} group={group} selected={group.context.key === state.key}
      visible={state.visible} globalPaused={Boolean(state.globalPaused)}
      agentTabStates={state.agentTabStates}
      preferences={preferences} onFontSizeChange={onFontSizeChange} />
  )}</ToolWindowFrame>;
}

function AgentBrowserStage({ state }: { state: ToolWindowState }) {
  const { visible } = state;
  const group = state.groups[0];
  const tab = group.tabs[0];
  const { context } = group;
  const toast = useSettingsToast();
  const command = useCallback((value: ToolWindowCommand) => {
    void window.toolWindowApi.command(context.key, value).catch(error => toast(errorText(error), 'error'));
  }, [context.key, toast]);
  const title = useCallback((title: string) => command({ kind: 'update', id: tab.id, title }), [command, tab.id]);
  const url = useCallback((url: string) => command({ kind: 'update', id: tab.id, url }), [command, tab.id]);
  const inPanel = Boolean(state.stageInPanel);
  return <section className="tool-group" aria-label="AI 浏览器">
    <div className="tool-content" data-stage-active={inPanel && visible || undefined}>
      <Suspense fallback={<LoadingState className="tool-message" variant="section">正在打开浏览器…</LoadingState>}>
        <BrowserPanel id={tab.id} url={tab.url || 'about:blank'} visible={visible} autoFocusAddress={false} loadRequest={tab.loadRequest}
          ownerKey={context.key} onTitleChange={title} onUrlChange={url}
          onNewTab={url => command({ kind: 'open', request: { kind: 'browser', url, newTab: !url } })}
          onOpenSettings={() => command({ kind: 'action', action: { kind: 'settings', page: 'browser' } })}
          onClose={() => command({ kind: 'close', id: tab.id })} />
      </Suspense>
    </div>
  </section>;
}

function ToolGroup({ group, selected, visible, globalPaused, agentTabStates, ...appearance }: WindowPreferences & {
  group: ToolWindowGroup; selected: boolean; visible: boolean; globalPaused: boolean;
  agentTabStates?: Record<string, AgentTabStateProjection>;
}) {
  const { tabs, active, context } = group;
  const [menu, setMenu] = useState<ToolMenu | null>(null);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null);
  const [lastBrowserTabId, setLastBrowserTabId] = useState<string>('');
  const [lastTerminalTabId, setLastTerminalTabId] = useState<string>('');
  const [terminalHeaderSlot, setTerminalHeaderSlot] = useState<HTMLDivElement | null>(null);
  const shortcuts = normalizeShortcuts(appearance.preferences.shortcuts);
  const menuId = useId();
  const focusTerminal = useRef<() => void>(() => {});
  const toast = useSettingsToast();
  const shown = selected && visible;
  const isGlobalGroup = context.key === 'studio';
  const currentWorkspaceName = workspaceShortName(context.cwd, context.workspaces);
  const activeTab = tabs.find(tab => tab.id === active);
  useEffect(() => {
    if (activeTab?.kind === 'browser') setLastBrowserTabId(activeTab.id);
    if (activeTab?.kind === 'terminal') setLastTerminalTabId(activeTab.id);
  }, [activeTab?.id, activeTab?.kind]);
  const extensionSnapshotCwd = context.cwd
    || activeTab?.originCwd
    || tabs.find(tab => tab.kind === 'extension' && tab.originCwd)?.originCwd
    || '';
  const { snapshot } = useExtensionUiSnapshot(extensionSnapshotCwd, shown || tabs.some(tab => tab.kind === 'extension'));
  const distinctOriginCwds = useMemo(() => {
    const set = new Set<string>();
    for (const tab of tabs) {
      if (tab.originCwd) set.add(tab.originCwd);
    }
    return set;
  }, [tabs]);
  const showOriginBadges = isGlobalGroup || distinctOriginCwds.size > 1;
  const command = useCallback((value: ToolWindowCommand) => {
    void window.toolWindowApi.command(context.key, value).catch(error => toast(errorText(error), 'error'));
  }, [context.key, toast]);
  // The active agent tab is covered by its native stage view: report the slot rect (rAF-coalesced) and hide the
  // stage while any tool-view overlay is open, since the native view sits above every portal (tool-view-overlay.ts).
  const activeIsAgentStage = Boolean(activeTab?.agentOwnerKey);
  const stageSlot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = stageSlot.current;
    const report = window.toolWindowApi?.stageAnchor;
    if (!el || !activeIsAgentStage || !shown || !report) return;
    let frame = 0;
    let last = '';
    const send = () => {
      frame = 0;
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const signature = [rect.x, rect.y, rect.width, rect.height].join(',');
      if (signature === last) return;
      last = signature;
      void report({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }).catch(() => {});
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(send); };
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    window.addEventListener('resize', schedule);
    el.closest('.tool-group')?.addEventListener('transitionend', schedule);
    schedule();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      el.closest('.tool-group')?.removeEventListener('transitionend', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [activeIsAgentStage, shown, active]);
  const menuOpen = menu !== null;
  const [portalOverlayOpen, setPortalOverlayOpen] = useState(false);
  useEffect(() => {
    const update = () => setPortalOverlayOpen(isToolViewOverlayPresent());
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] });
    update();
    return () => observer.disconnect();
  }, []);
  const overlayOpen = menuOpen || portalOverlayOpen;
  useEffect(() => {
    if (!selected) return;
    if (!activeIsAgentStage && !overlayOpen) return;
    void window.toolWindowApi.command(context.key, { kind: 'overlay', open: overlayOpen }).catch(() => {});
  }, [selected, active, activeIsAgentStage, overlayOpen, context.key]);
  // Freeze frame: the main process sends the last painted frame right before the native view hides.
  const [stageFreeze, setStageFreeze] = useState<string | null>(null);
  useEffect(() => {
    if (!selected) return;
    let raf1 = 0;
    let raf2 = 0;
    const off = window.toolWindowApi?.onStageFreeze?.((dataUrl: string | null) => {
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      setStageFreeze(dataUrl);
      if (dataUrl) {
        raf1 = requestAnimationFrame(() => {
          raf1 = 0;
          raf2 = requestAnimationFrame(() => {
            raf2 = 0;
            window.toolWindowApi.stageFrozen().catch(() => {});
          });
        });
      }
    });
    return () => {
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      off?.();
    };
  }, [selected]);
  useEffect(() => { setStageFreeze(null); }, [active, activeIsAgentStage, shown]);
  useEffect(() => { setMenu(null); }, [active, shown]);
  useEffect(() => {
    if (editingTabId && (!shown || !tabs.some(tab => tab.id === editingTabId))) setEditingTabId(null);
  }, [shown, tabs, editingTabId]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('blur', close);
    return () => window.removeEventListener('blur', close);
  }, [menu]);
  useEffect(() => {
    if (!selected) return;
    document.title = context.title + ' · 工具面板';
  }, [context.title, selected]);
  useEffect(() => {
    if (!selected || !visible) return;
    const handle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || editingTabId || document.querySelector('dialog[open]')) return;
      if (matchesShortcut(event, shortcuts.toggleToolWindow)) {
        event.preventDefault();
        command({ kind: 'action', action: { kind: 'toggle-workbench' } });
        return;
      }
      const reuse = matchesShortcut(event, shortcuts.openTerminal);
      if (reuse || matchesShortcut(event, shortcuts.newToolTerminal)) {
        event.preventDefault();
        command({ kind: 'open', request: { kind: 'terminal', reuse } });
        return;
      }
      if (matchesShortcut(event, shortcuts.openBrowser)) {
        event.preventDefault();
        command({ kind: 'open', request: { kind: 'browser' } });
        return;
      }
      if (event.key !== 'Escape') return;
      if (pendingCloseTabId) {
        setPendingCloseTabId(null);
        event.preventDefault();
        return;
      }
      if (active && event.target instanceof Element &&
        (event.target.closest('.xterm, input, textarea, [contenteditable="true"]') || document.querySelector('.tool-content:not([hidden]) .browser-popover'))) return;
      command({ kind: 'hide' });
      event.preventDefault();
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [active, command, editingTabId, pendingCloseTabId, selected, shortcuts, visible]);

  const requestCloseTab = useCallback((tabId: string) => {
    const target = tabs.find(item => item.id === tabId);
    const status = target?.agentOwnerKey ? agentTabStates?.[tabId] : undefined;
    if (target?.agentOwnerKey && (status?.state === 'running' || status?.takingOver)) {
      setPendingCloseTabId(tabId);
      return;
    }
    setPendingCloseTabId(current => (current === tabId ? null : current));
    command({ kind: 'close', id: tabId });
  }, [agentTabStates, command, tabs]);

  const confirmCloseRunningAgentTab = useCallback(() => {
    if (!pendingCloseTabId) return;
    const id = pendingCloseTabId;
    setPendingCloseTabId(null);
    void window.piApi.browserControlPause({ paused: true, tabId: id })
      .then(() => command({ kind: 'close', id })).catch(error => toast(errorText(error), 'error'));
  }, [command, pendingCloseTabId, toast]);

  useEffect(() => {
    if (pendingCloseTabId && !tabs.some(item => item.id === pendingCloseTabId)) {
      setPendingCloseTabId(null);
    }
  }, [pendingCloseTabId, tabs]);

  const buildTabActionsFor = useCallback((targetTabId: string): MenuAction[] => {
    const target = tabs.find(tab => tab.id === targetTabId);
    const lockLabel = target?.originWorkspaceName || currentWorkspaceName;
    const canLock = Boolean(target?.kind === 'extension' && (target.contextLocked || target.originCwd || context.cwd));
    const ownerKey = target?.originKey || target?.agentOwnerKey;
    const canJump = Boolean(target && canJumpToOwner(ownerKey));
    return [
      ...(target ? [{
        id: 'rename',
        label: '重命名标签页',
        run: () => setEditingTabId(target.id),
      }] : []),
      ...(target?.customTitle ? [{
        id: 'reset-title',
        label: '恢复默认名称',
        run: () => command({ kind: 'rename', id: target.id, title: '' }),
      }] : []),
      ...(canJump && ownerKey ? [{
        id: 'jump-owner',
        label: target?.originTitle ? `跳转到「${target.originTitle}」` : '跳转到所属会话',
        run: () => command({
          kind: 'action',
          action: { kind: 'focus-owner', targetOwnerKey: ownerKey, cwd: target?.originCwd },
        }),
      }] : []),
      ...(canLock && target ? [{
        id: 'toggle-context-lock',
        label: target.contextLocked
          ? '解除项目锁定（跟随当前项目）'
          : `锁定到项目「${lockLabel || '当前项目'}」`,
        run: () => command({ kind: 'toggle-context-lock', id: target.id }),
      }] : []),
      ...tabCloseActions(tabs, targetTabId, (ids, keepId) => {
        if (ids.length === 1 && keepId === undefined) {
          requestCloseTab(ids[0]);
          return;
        }
        const pauses = [];
        for (const closeId of ids) {
          if (closeId === keepId) continue;
          const candidate = tabs.find(item => item.id === closeId);
          const status = agentTabStates?.[closeId];
          if (candidate?.agentOwnerKey && (status?.state === 'running' || status?.takingOver)) {
            pauses.push(window.piApi.browserControlPause({ paused: true, tabId: closeId }));
          }
        }
        void Promise.all(pauses).then(() => command({ kind: 'close-tabs', ids, keepId }))
          .catch(error => toast(errorText(error), 'error'));
      }),
    ];
  }, [agentTabStates, command, context.cwd, currentWorkspaceName, requestCloseTab, tabs, toast]);

  const tabActions: MenuAction[] = menu ? buildTabActionsFor(menu.tabId) : [];

  const pendingCloseTab = pendingCloseTabId ? tabs.find(tab => tab.id === pendingCloseTabId) : undefined;

  const sidebarPartition = useMemo(
    () => partitionSidebarItems(tabs, active, lastBrowserTabId, agentTabStates),
    [tabs, active, lastBrowserTabId, agentTabStates],
  );

  const commitTabRename = useCallback((id: string, nextTitle: string) => {
    setEditingTabId(null);
    const trimmed = nextTitle.trim();
    const currentTab = tabs.find(item => item.id === id);
    if (!currentTab) return;
    if (trimmed === (currentTab.customTitle || currentTab.title)) return;
    command({ kind: 'rename', id, title: trimmed === currentTab.title ? '' : trimmed });
  }, [command, tabs]);

  const selectToolTab = useCallback((tab: ToolTab) => {
    if (tab.kind === 'terminal' && active === tab.id) focusTerminal.current?.();
    command({ kind: 'activate', id: tab.id });
  }, [active, command]);

  const openTabMenu = useCallback((tabId: string, anchor: HTMLButtonElement) => {
    const actionItems = buildTabActionsFor(tabId);
    // An agent browser occupies a native view above the renderer.
    const popup = activeIsAgentStage ? window.toolWindowApi?.popupMenu : undefined;
    if (popup && actionItems.length > 0) {
      const rect = anchor.getBoundingClientRect();
      const nativeItems: ToolWindowNativeMenuItem[] = actionItems.map(item => ({
        id: item.id,
        label: item.label,
        dividerBefore: item.dividerBefore,
        disabled: item.disabled,
      }));
      void popup({ x: rect.left, y: rect.bottom + readPopoverSpacing().menuGap, items: nativeItems }).then((res) => {
        if (!res?.clickedId) return;
        actionItems.find(item => item.id === res.clickedId)?.run();
      }).catch(() => {});
      return;
    }
    setMenu({ tabId, anchor });
  }, [activeIsAgentStage, buildTabActionsFor]);

  const newBrowserHint = formatShortcut(shortcuts.openBrowser);

  const showStageHeader = (sidebarPartition.isBrowserActive && !context.key.startsWith('independent:')) || activeTab?.kind === 'terminal';

  return <section className="tool-group" hidden={!selected} {...(!selected && { inert: '' })} aria-label={context.title} data-menu-open={menu ? true : undefined}>
    <div className="tool-stage">
      {showStageHeader && <header
        className="tool-tabs tool-stage-header"
        data-mode={sidebarPartition.isBrowserActive ? 'browser' : activeTab?.kind === 'terminal' ? 'terminal' : 'tool'}
      >
        {sidebarPartition.isBrowserActive ? (
          <div className="tool-browser-tabstrip">
            <ToolTabList
              tabs={sidebarPartition.browserTabs}
              active={active}
              visible={shown}
              editingId={editingTabId}
              showOriginBadges={showOriginBadges}
              currentCwd={context.cwd}
              agentTabStates={agentTabStates}
              onClose={requestCloseTab}
              onMenu={openTabMenu}
              onStartRename={id => setEditingTabId(id)}
              onCommitRename={commitTabRename}
              onCancelRename={() => setEditingTabId(null)}
              onSelect={selectToolTab}
            />
            <button
              type="button"
              className="icon-button tool-browser-new-tab"
              title={`新建浏览器标签页 (${newBrowserHint})`}
              aria-label="新建浏览器标签页"
              onClick={() => command({ kind: 'open', request: { kind: 'browser' } })}
            >
              <Plus aria-hidden="true" />
            </button>
          </div>
        ) : null}
        <div
          className="tool-stage-terminal-slot"
          ref={setTerminalHeaderSlot}
          hidden={activeTab?.kind !== 'terminal'}
        />
      </header>}
      {shown && menu && <ActionMenu id={menuId} className="tool-tabs-menu tab-close-menu" placement="below" anchor={menu.anchor}
        label="标签页操作" onClose={() => setMenu(null)} items={tabActions} />}
      {pendingCloseTab && (
        <div className="tool-inline-confirm-bar" role="alertdialog" aria-label="关闭运行中的 AI 标签">
          <span className="tool-inline-confirm-text">
            关闭运行中的 AI 标签「{pendingCloseTab.customTitle || pendingCloseTab.title}」？关闭将停止当前任务。
          </span>
          <div className="tool-inline-confirm-actions">
            <button type="button" className="tool-bar-btn is-danger" onClick={confirmCloseRunningAgentTab}>关闭</button>
            <button type="button" className="tool-bar-btn" onClick={() => setPendingCloseTabId(null)}>取消</button>
          </div>
        </div>
      )}
      {selected && <div id="pi-tool-toast-bar" className="tool-top-toast-bar" />}
      <div className="tool-stage-body">
      {activeIsAgentStage && <div className="tool-content tool-agent-stage-slot" ref={stageSlot} aria-hidden="true">
        {stageFreeze && <img className="tool-agent-stage-freeze" src={stageFreeze} alt="" />}
      </div>}
      {tabs.filter(tab => !tab.agentOwnerKey).map(tab => <ToolContent key={tab.id} tab={tab} context={context} snapshot={snapshot}
        selected={active === tab.id}
        keepRenderer={selected && (active === tab.id || (tab.kind === 'terminal' && tab.id === lastTerminalTabId))}
        active={shown && active === tab.id}
        terminalHeaderSlot={active === tab.id && tab.kind === 'terminal' ? terminalHeaderSlot : null}
        command={command} focusTerminal={focusTerminal} {...appearance}/>)}
      </div>
    </div>
  </section>;
}

function ToolContent({ context, tab, snapshot, selected, keepRenderer, active, terminalHeaderSlot, command, preferences: p, onFontSizeChange, focusTerminal }: WindowPreferences & {
  context: ToolWindowGroup['context']; tab: ToolTab; snapshot: ExtensionUiSnapshot; focusTerminal: Ref<() => void>;
  selected: boolean; keepRenderer: boolean; active: boolean; terminalHeaderSlot?: HTMLElement | null; command: (value: ToolWindowCommand) => void;
}) {
  const visited = useRef(false);
  useEffect(() => {
    if (!tab.suspended && (active || tab.loadGuest)) visited.current = true;
  }, [active, tab.loadGuest, tab.suspended]);
  const toast = useSettingsToast();
  const title = useCallback((title: string) => command({ kind: 'update', id: tab.id, title }), [command, tab.id]);
  const url = useCallback((url: string) => command({ kind: 'update', id: tab.id, url }), [command, tab.id]);
  const acknowledged = useCallback((requestId: string) => command({ kind: 'update', id: tab.id, acknowledged: requestId }), [command, tab.id]);
  const close = () => command({ kind: 'close', id: tab.id });
  const browser = (url?: string) => command({ kind: 'open', request: { kind: 'browser', url, newTab: !url } });
  const openTerminalUrl = (nextUrl: string) => {
    void (async () => {
      const raw = String(nextUrl || '').trim();
      if (!raw) return;
      try {
        const settings = await window.piApi.browserAdvancedSettings?.();
        const local = isLocalBrowserUrl(raw);
        const target = (local ? settings?.localLinkOpenTarget : settings?.webLinkOpenTarget) === 'system'
          ? 'system'
          : 'workbench';
        if (target === 'system') {
          await (window.piApi.openLink?.(raw, 'external') ?? window.piApi.openExternal?.(raw));
          return;
        }
        command({
          kind: 'open',
          request: { kind: 'browser', url: raw, background: Boolean(settings?.openLinksInBackground) },
        });
      } catch {
        command({ kind: 'open', request: { kind: 'browser', url: raw } });
      }
    })();
  };
  const notify = (notice: ExtensionNotice) => toast(notice.message, notice.tone === 'error' ? 'error' : notice.tone === 'success' ? 'success' : 'info');
  const prompt = (text: string, submit: boolean) => command({ kind: 'action', action: { kind: 'prompt', text, submit } });
  const panel = tab.kind === 'extension' ? snapshot.items.find(item => item.slot === 'tool.view' && item.id === tab.panelId) : undefined;
  useEffect(() => { if (!tab.suspended && panel?.title) title(panel.title); }, [panel?.title, tab.suspended, title]);
  if (tab.suspended) return active ? <div className="tool-content">
    <div className="tool-message">
      <button type="button" className="settings-outline" onClick={() => command({ kind: 'activate', id: tab.id })}>打开此标签页</button>
    </div>
  </div> : null;
  if (!visited.current && !active && !tab.loadGuest) return null;
  const effectiveTerminalThemeId = resolveEffectiveTerminalThemeId({
    themeMode: p.terminalThemeMode,
    darkTheme: p.terminalDarkTheme,
    lightTheme: p.terminalLightTheme,
    legacyTheme: p.terminalTheme,
    appTone: resolveTheme(p.theme),
  });
  const terminalCwd = tab.originCwd || context.cwd || '';
  const extensionCwd = tab.contextLocked ? (tab.originCwd || context.cwd) : (context.cwd || tab.originCwd);
  const extensionSessionId = tab.contextLocked ? (tab.originSessionId || context.sessionId) : (context.sessionId || tab.originSessionId);
  return <div className="tool-content" hidden={!selected} {...(!selected && { inert: '' })} data-browser-live={tab.kind === 'browser' || undefined}>
    <SurfaceActiveContext.Provider value={active}><Suspense fallback={<LoadingState className="tool-message" variant="section">正在打开工具…</LoadingState>}>
      {tab.kind === 'terminal' && <TerminalPanel id={tab.id} cwd={terminalCwd} remoteHostId={tab.remoteHostId} active={active} keepRenderer={keepRenderer} focusRef={active ? focusTerminal : undefined} headerPortalTarget={terminalHeaderSlot} suppressInlineToolbar onTitle={title}
        appearance={{
          fontSize: p.terminalFontSize,
          fontFamily: p.terminalFontFamily,
          lineHeight: p.terminalLineHeight,
          letterSpacing: p.terminalLetterSpacing,
          cursorStyle: p.terminalCursorStyle,
          cursorBlink: p.terminalCursorBlink,
          padding: p.terminalPadding,
          themeId: effectiveTerminalThemeId,
          customThemes: p.terminalCustomThemes,
          backgroundMode: p.terminalBackgroundMode,
          customBackground: p.terminalCustomBackground,
          gpuAcceleration: p.terminalGpuAcceleration,
          contrastMode: p.terminalContrastMode,
          contrastRatio: p.terminalContrastRatio,
          fontLigatures: p.terminalFontLigatures,
        }}
        behavior={{
          copyOnSelect: p.terminalCopyOnSelect,
          rightClickBehavior: p.terminalRightClickBehavior,
          macOptionIsMeta: p.terminalMacOptionIsMeta,
          macOptionMode: p.terminalMacOptionMode,
          confirmMultiLinePaste: p.terminalConfirmMultiLinePaste,
          scrollback: p.terminalScrollback,
          scrollSensitivity: p.terminalScrollSensitivity,
          fastScrollSensitivity: p.terminalFastScrollSensitivity,
          smoothScrollDuration: p.terminalSmoothScrollDuration,
          scrollOnUserInput: p.terminalScrollOnUserInput,
          focusFollowsMouse: p.terminalFocusFollowsMouse,
          allowOsc52Clipboard: p.terminalAllowOsc52Clipboard,
          wordSeparator: p.terminalWordSeparator,
          bellStyle: p.terminalBellStyle,
          shellPath: p.terminalShellPath,
          shellArgs: p.terminalShellArgs,
          envVars: p.terminalEnvVars,
        }}
        shellIntegration={p.terminalShellIntegration} onFontSizeChange={onFontSizeChange}
        newTerminalShortcut={normalizeShortcuts(p.shortcuts).newToolTerminal}
        onNewTerminal={() => command({ kind: 'open', request: { kind: 'terminal' } })}
        onRestartTerminal={() => command({ kind: 'restart', id: tab.id })}
        onSendToChat={prompt}
        onOpenSettings={() => command({ kind: 'action', action: { kind: 'settings', page: 'terminal' } })}
        onOpenFile={path => command({ kind: 'action', action: { kind: 'file', path } })} onOpenUrl={openTerminalUrl}/>}
      {tab.kind === 'browser' && <BrowserPanel id={tab.id} url={tab.url || 'about:blank'} visible={active}
        ownerKey={tab.originKey || context.key}
        onTitleChange={title} onUrlChange={url} onNewTab={browser} onClose={close}
        onOpenSettings={() => command({ kind: 'action', action: { kind: 'settings', page: 'browser' } })}
        libraryRequest={tab.libraryRequest} onLibraryOpened={acknowledged}/>}
      {tab.kind === 'extension' && (panel?.view ? <ExtensionViewPanel view={panel.view} title={panel.title}
        cwd={extensionCwd} sessionId={extensionSessionId} workspaces={context.workspaces || []} generation={snapshot.syncedAt}
        onSendPrompt={prompt} onNotify={notify} onClose={close}
        onOpenTemporaryChat={options => command({ kind: 'action', action: { kind: 'temporary', options: options || {} } })}/>
        : panel ? <ExtensionSlot slot="tool.view" snapshot={snapshot} selectedItemId={panel.id} cwd={extensionCwd}
          sessionId={extensionSessionId} presentation="page" onSendPrompt={prompt} onNotify={notify}
          onOpenSettings={page => command({ kind: 'action', action: { kind: 'settings', page: page || 'extensions' } })}
          onOpenPanel={panelId => {
            const detail = snapshot.items.find(item => item.id === panelId
              && (item.slot === 'session.detail' || item.view?.scope === 'global'));
            command(detail ? { kind: 'status-detail', panelId } : { kind: 'open', request: { kind: 'extension', panelId } });
          }}/>
          : snapshot.syncedAt ? <div className="tool-message" role="status">此插件在当前会话中不可用</div>
            : <LoadingState className="tool-message" variant="section">正在读取插件…</LoadingState>)}
    </Suspense></SurfaceActiveContext.Provider>
  </div>;
}
