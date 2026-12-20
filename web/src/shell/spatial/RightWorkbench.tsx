import { ApplicationAnchor, type Applications } from './ApplicationViews';
import {
  AppWindow,
  Blocks,
  Bot,
  ChevronRight,
  Globe,
  Maximize,
  Minimize,
  Plus,
  PanelRightClose,
  SquareTerminal,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { canLeavePanels, usePanelDock } from '../../shared/ui/PanelDock';
import { MIN_PANEL_WIDTH } from '../../shared/ui/panel-width';
import { usePanelWidth } from '../../shared/ui/usePanelWidth';
import { RightPanelGrip } from '../../shared/ui/RightPanelGrip';
import { changeStudioPage } from '../../shared/lib/studio-transition';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { tabCloseActions } from '../../shared/lib/tab-close-actions';
import { useExtensionUiSnapshot } from '../../features/extensions/use-extension-ui';
import { partitionSidebarItems, type SidebarAiStatus } from '../../features/tool-window/tool-sidebar-model';
import { useToolWindowHostState, useToolWindowVisibility } from '../hooks/useToolHost';
import type { RemoteHost } from '../../types/remote-hosts';
import type { ToolTab, ToolWindowCommand, ToolWindowNativeMenuItem, ToolWindowRequest } from '../../types/tool-window';
import { WorkbenchStart } from './WorkbenchStart';
import { workbenchCatalog } from './control-catalog';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';

function useModalBlocker() {
  const [blocked, setBlocked] = useState(false);
  useLayoutEffect(() => {
    const modal = 'dialog[open], [data-status-popover]';
    // A native child view draws above DOM overlays. Only detach it if an
    // overlay actually reaches it, or a modal makes the entire window inert.
    const measure = () => {
      if (document.querySelector('dialog[open]')) return setBlocked(true);
      const popovers = document.querySelectorAll('[data-status-popover]');
      const panel = popovers.length && document.querySelector('.rw-body')?.getBoundingClientRect();
      setBlocked(!!panel && [...popovers].some(node => {
        const rect = node.getBoundingClientRect();
        return rect.right > panel.left && rect.bottom > panel.top && rect.left < panel.right && rect.top < panel.bottom;
      }));
    };
    const resize = new ResizeObserver(measure);
    const update = () => {
      resize.disconnect();
      if (document.querySelector('[data-status-popover]')) {
        document.querySelectorAll('.rw-body, [data-status-popover]').forEach(node => resize.observe(node));
      }
      measure();
    };
    const observer = new MutationObserver(records => {
      if (records.some(record => record.type === 'attributes' ||
        [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element &&
          (node.matches(modal) || node.querySelector(modal))))) update();
    });
    observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['open'] });
    update();
    return () => { observer.disconnect(); resize.disconnect(); };
  }, []);
  return blocked;
}

type WorkbenchTab =
  | {
      kind: 'panel';
      id: string;
      label: string;
      icon?: LucideIcon;
      iconUrl?: string;
      closeDisabled?: boolean;
    }
  | {
      kind: 'browser-group';
      id: 'tool:browser-group';
      label: string;
      icon: LucideIcon;
      tabs: ToolTab[];
      targetTab: ToolTab;
      aiStatus?: SidebarAiStatus;
    }
  | {
      kind: 'tool';
      id: string;
      label: string;
      icon: LucideIcon;
      iconUrl?: string;
      tab: ToolTab;
    };

function runToolCommand(command: ToolWindowCommand) {
  return window.piApi.toolWindowCommand?.(command);
}

export function RightWorkbench({
  apps, toolsAllowed, inChat, ownerKey, cwd,
}: {
  apps: Applications;
  toolsAllowed: boolean;
  inChat: boolean;
  ownerKey: string;
  cwd: string;
}) {
  const dock = usePanelDock();
  const confirmation = useActionConfirmation();
  const toast = useSettingsToast();
  const blocked = useModalBlocker();
  const toolHostState = useToolWindowHostState();
  const toolVisibility = useToolWindowVisibility();
  const [lastBrowserTabId, setLastBrowserTabId] = useState('');
  const [editingToolId, setEditingToolId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [contextMenu, setContextMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [remoteHosts, setRemoteHosts] = useState<RemoteHost[]>([]);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameCommittedRef = useRef(false);
  const toolAnchorRef = useRef<HTMLSpanElement>(null);
  const tabsScrollRef = useRef<HTMLDivElement>(null);
  const previousActiveToolRef = useRef<string>('');
  const previousToolVisRef = useRef(toolVisibility);
  const suppressNextToolRevealRef = useRef(false);


  const activeGroup = useMemo(() => {
    if (!toolHostState) return undefined;
    return toolHostState.groups.find(g => g.context.key === toolHostState.key);
  }, [toolHostState]);
  const toolTabs = useMemo(() => activeGroup?.tabs.filter(tab =>
    !tab.agentOwnerKey || (tab.agentOwnerKey === ownerKey && tab.presented)) ?? [], [activeGroup, ownerKey]);
  const activeToolId = activeGroup?.active ?? '';
  const recent = useRef(new Map<string, string[]>());
  const previousTab = useRef<string | null>(null);
  const startSelected = dock?.activeTabId === 'workbench:start';
  const { snapshot: surface } = useExtensionUiSnapshot(cwd, toolsAllowed && Boolean(dock?.open));

  useEffect(() => {
    const activeTab = toolTabs.find(tab => tab.id === activeToolId);
    if (activeTab?.kind === 'browser') setLastBrowserTabId(activeTab.id);
  }, [activeToolId, toolTabs]);

  useEffect(() => {
    if (!dock?.open || !toolsAllowed) return;
    let alive = true;
    void window.piApi.remoteHostsList?.()
      .then(res => { if (alive && Array.isArray(res?.hosts)) setRemoteHosts(res.hosts); })
      .catch(() => {});
    return () => { alive = false; };
  }, [dock?.open, toolsAllowed]);

  const panelIconUrls = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of surface.items) {
      if ((item.slot === 'tool.view' || item.slot === 'tool.widget') && item.iconDataUrl) {
        map.set(item.id, item.iconDataUrl);
      }
    }
    return map;
  }, [surface.items]);

  const toolPartition = useMemo(
    () => partitionSidebarItems(toolTabs, activeToolId, lastBrowserTabId, toolHostState?.agentTabStates),
    [toolTabs, activeToolId, lastBrowserTabId, toolHostState?.agentTabStates],
  );

  const unifiedTabs: WorkbenchTab[] = useMemo(() => {
    const panelItems: WorkbenchTab[] = (dock?.entries ?? []).map(entry => ({
      kind: 'panel',
      id: entry.id,
      label: entry.title || entry.label,
      icon: entry.icon,
      closeDisabled: entry.closeDisabled,
    }));
    if (!toolsAllowed) return panelItems;
    for (const id of apps.tabs) {
      const app = apps.items.find(item => item.id === id);
      if (app) panelItems.push({ kind: 'panel', id: 'app:' + id, label: app.title, icon: AppWindow, iconUrl: app.iconDataUrl });
    }
    const terminals = toolTabs.filter(tab => tab.kind === 'terminal');
    const toolItems: WorkbenchTab[] = toolPartition.entries.map(entry => {
      if (entry.kind === 'browser-group') {
        return {
          kind: 'browser-group',
          id: 'tool:browser-group',
          label: entry.label,
          icon: entry.hasAgentTabs ? Bot : Globe,
          tabs: entry.tabs,
          targetTab: entry.targetTab,
          aiStatus: entry.aiStatus,
        };
      }
      const tab = entry.tab;
      const iconUrl = tab.kind === 'extension' && tab.panelId ? panelIconUrls.get(tab.panelId) : undefined;
      return {
        kind: 'tool',
        id: `tool:${tab.id}`,
        label: tab.customTitle || (tab.kind === 'terminal' && terminals.filter(t => t.title === tab.title).length > 1
          ? tab.title + ' · ' + (terminals.indexOf(tab) + 1) : tab.title),
        icon: tab.kind === 'terminal' ? SquareTerminal : Blocks,
        iconUrl,
        tab,
      };
    });
    return [...panelItems, ...toolItems];
  }, [dock?.entries, panelIconUrls, toolPartition.entries, toolsAllowed, toolTabs, apps.tabs, apps.items]);

  const workbenchIdForToolTab = useCallback((tabId: string): string | null => {
    if (!tabId) return null;
    const found = toolTabs.find(t => t.id === tabId);
    if (!found) return null;
    return found.kind === 'browser' ? 'tool:browser-group' : `tool:${found.id}`;
  }, [toolTabs]);

  // When an external trigger (⌘T, ⌘⇧B, plugin directory "打开", AI browser) opens/switches a tool tab,
  // open the RightWorkbench and focus that tool tab.
  useEffect(() => {
    if (!dock) return;
    const prevActive = previousActiveToolRef.current;
    const prevVis = previousToolVisRef.current;
    previousActiveToolRef.current = activeToolId;
    previousToolVisRef.current = toolVisibility;

    const visBecameEmbedded = prevVis !== 'embedded' && toolVisibility === 'embedded';
    const activeToolChanged = Boolean(activeToolId) && activeToolId !== prevActive;

    if (suppressNextToolRevealRef.current) {
      suppressNextToolRevealRef.current = false;
      if (!activeToolChanged) return;
    }

    if (!toolsAllowed || blocked || document.querySelector('dialog[open]')) return;
    if (visBecameEmbedded || (activeToolChanged && toolVisibility === 'embedded')) {
      const targetId = workbenchIdForToolTab(activeToolId);
      if (!targetId) return;
      dock.activateTab(targetId, { open: true });
    }
  }, [activeToolId, dock, toolVisibility, workbenchIdForToolTab, toolsAllowed, blocked]);

  // Listen for ⌘\ pressed while focus is inside the native toolView.
  useEffect(() => {
    if (!toolsAllowed || !dock || !window.piApi?.onToolWindowAction) return;
    return window.piApi.onToolWindowAction(action => {
      if (action?.kind === 'toggle-workbench') {
        dock.toggleOpen();
      }
    });
  }, [dock, toolsAllowed]);

  const activeTabId = dock?.activeTabId ?? null;
  const open = Boolean(dock?.open);
  const fullscreen = Boolean(dock?.fullscreen);
  useLayoutEffect(() => {
    if (open) tabsScrollRef.current?.querySelector('.rw-tab.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId, open, unifiedTabs.length]);

  // Keep activeTabId valid when tabs are added/removed.
  useEffect(() => {
    if (!dock || !open || (toolsAllowed && startSelected)) return;
    const stillExists = activeTabId ? unifiedTabs.some(tab => tab.id === activeTabId) : false;
    if (stillExists) return;
    if (unifiedTabs.length > 0) {
      const fallback = unifiedTabs[unifiedTabs.length - 1];
      dock.activateTab(fallback.id, { open: true });
      if (fallback.kind === 'tool') {
        void runToolCommand({ kind: 'activate', id: fallback.tab.id })?.catch(() => {});
      } else if (fallback.kind === 'browser-group') {
        void runToolCommand({ kind: 'activate', id: fallback.targetTab.id })?.catch(() => {});
      }
    } else if (!toolsAllowed) {
      dock.setOpen(false);
    } else {
      dock.activateTab('workbench:start');
    }
  }, [activeTabId, dock, open, unifiedTabs, toolsAllowed, startSelected]);

  const activeTab = useMemo(
    () => (activeTabId ? unifiedTabs.find(t => t.id === activeTabId) : undefined),
    [activeTabId, unifiedTabs],
  );
  // Sync Electron native toolView visibility & exact content bounds below the shared tabbar.
  const host = dock?.host ?? null;
  const workspaceEl = host?.parentElement ?? null;
  const width = usePanelWidth(workspaceEl, dock?.layout.railOpen);
  const expanded = fullscreen || width.compact || !workspaceEl;
  const showSource = expanded && Boolean(dock?.showSource);
  useLayoutEffect(() => {
    if (!expanded && dock?.showSource) dock.setShowSource(false);
  }, [expanded, dock]);
  const showingToolContent = open && toolsAllowed && !blocked && !showSource &&
    (activeTab?.kind === 'tool' || activeTab?.kind === 'browser-group');
  const showingApp = open && toolsAllowed && !blocked && !showSource && activeTab?.id.startsWith('app:');
  const mode = !expanded ? 'split' : showSource && workspaceEl ? 'source' : 'detail';
  const resizable = !expanded && width.panelMaxWidth > MIN_PANEL_WIDTH;

  useLayoutEffect(() => {
    if (!showingToolContent) {
      if (toolVisibility === 'embedded') {
        void window.piApi.hideToolWindow?.({ overlayOnly: true }).catch(() => {});
      }
      // Pre-report predicted content rect below the tabbar so the first frame of reveal() never flashes over the tabbar.
      if (workspaceEl && window.piApi?.setToolWindowAnchor) {
        const rect = workspaceEl.getBoundingClientRect();
        const headerH = workspaceEl.querySelector<HTMLElement>('.spatial-header')?.getBoundingClientRect().height || 40;
        if (rect.width > 0 && rect.height > headerH) {
          const inset = expanded ? 0 : 2;
          const w = expanded ? rect.width : Math.max(1, width.panelWidth - inset);
          const x = expanded ? rect.left : rect.right - width.panelWidth + inset;
          void window.piApi.setToolWindowAnchor({
            x,
            y: rect.top + headerH,
            width: w,
            height: Math.max(1, rect.height - headerH),
          }).catch(() => {});
        }
      }
      return;
    }
    const element = toolAnchorRef.current;
    if (!element || !window.piApi?.setToolWindowAnchor) return;
    let disposed = false;
    const syncBoundsAndShow = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      void window.piApi.setToolWindowAnchor({
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      }).then(() => {
        if (disposed || document.querySelector('dialog[open]')) return;
        if (toolVisibility !== 'embedded') {
          suppressNextToolRevealRef.current = true;
          void window.piApi.openToolWindow?.().catch(() => {});
        }
      }).catch(() => {});
    };
    syncBoundsAndShow();
    const observer = new ResizeObserver(syncBoundsAndShow);
    observer.observe(element);
    window.addEventListener('resize', syncBoundsAndShow);
    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener('resize', syncBoundsAndShow);
    };
  }, [showingToolContent, toolVisibility, width.panelWidth, expanded, dock?.layout.railOpen]);

  // Inline rename for tool tabs
  const toolTabsRef = useRef(toolTabs);
  toolTabsRef.current = toolTabs;
  useEffect(() => {
    if (!editingToolId) return;
    const target = toolTabsRef.current.find(tab => tab.id === editingToolId);
    if (!target) {
      setEditingToolId(null);
      return;
    }
    renameCommittedRef.current = false;
    setRenameDraft(target.customTitle || target.title);
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [editingToolId]);

  const commitRename = useCallback((tabId: string, value: string) => {
    if (renameCommittedRef.current) return;
    renameCommittedRef.current = true;
    setEditingToolId(null);
    void runToolCommand({ kind: 'rename', id: tabId, title: value })?.catch(() => {});
  }, []);

  const abortRename = useCallback(() => {
    if (renameCommittedRef.current) return;
    renameCommittedRef.current = true;
    setEditingToolId(null);
  }, []);

  const selectWorkbenchTab = useCallback((tab: WorkbenchTab) => {
    if (!dock) return;
    setContextMenu(null);
    dock.activateTab(tab.id, { open: true });
    if (tab.kind === 'tool') {
      void runToolCommand({ kind: 'activate', id: tab.tab.id })?.catch(() => {});
    } else if (tab.kind === 'browser-group') {
      void runToolCommand({ kind: 'activate', id: tab.targetTab.id })?.catch(() => {});
    }
  }, [dock]);

  const closing = useRef(false);
  const closeWorkbenchTabs = useCallback(async (targets: WorkbenchTab[]) => {
    if (!dock || closing.current || !targets.length) return;
    closing.current = true;
    try {
      const panels = dock.entries.filter(entry => targets.some(tab => tab.id === entry.id));
      const tools = targets.flatMap(tab => tab.kind === 'browser-group' ? tab.tabs : tab.kind === 'tool' ? [tab.tab] : []);
      if (!await canLeavePanels(panels)) return;
      const appTabs = targets.filter(tab => tab.id.startsWith('app:'));
      if (tools.some(tab => !tab.agentOwnerKey) && !await confirmation.confirm({
        title: '关闭所选标签？',
        description: targets.map(item => item.label).join('、') + '。未保存的内容可能丢失，所选终端的进程将结束。',
        kind: 'discard', tone: 'danger', confirmLabel: '关闭标签',
      })) return;
      if (tools.length) await runToolCommand({ kind: 'close-tabs', ids: tools.map(tab => tab.id), parkAgent: true });
      for (const tab of appTabs) await apps.remove(tab.id.slice(4));
      for (const panel of panels) panel.commitClose?.();
    } catch (error) {
      toast('关闭失败，已保留标签。' + errorText(error), 'error');
    } finally {
      closing.current = false;
    }
  }, [dock, confirmation.confirm, toast, apps]);
  useEffect(() => {
    if (!toolsAllowed || !open || blocked) return;
    return window.piApi.onToolWindowAction?.(action => {
      if (action.kind !== 'close-tool-tab') return;
      const tab = toolTabs.find(item => item.id === action.id);
      if (tab) void closeWorkbenchTabs([{ kind: 'tool', tab, id: 'tool:' + tab.id, label: tab.title, icon: AppWindow }]);
    });
  }, [toolsAllowed, open, blocked, toolTabs, closeWorkbenchTabs]);
  const closeWorkbenchTab = (tab: WorkbenchTab) => void closeWorkbenchTabs([tab]);

  const buildTabContextActions = useCallback((targetId: string): MenuAction[] => {
    const target = unifiedTabs.find(t => t.id === targetId);
    if (!target) return [];
    const actions: MenuAction[] = [];
    if (target.kind === 'tool') {
      actions.push({
        id: 'rename',
        label: '重命名标签页',
        run: () => setEditingToolId(target.tab.id),
      });
      if (target.tab.customTitle) {
        actions.push({
          id: 'reset-title',
          label: '恢复默认名称',
          run: () => { void runToolCommand({ kind: 'rename', id: target.tab.id, title: '' })?.catch(() => {}); },
        });
      }
    }
    const closeActions = tabCloseActions(unifiedTabs, target.id, (ids) => {
      const set = new Set(ids);
      closeWorkbenchTabs(unifiedTabs.filter(t => set.has(t.id)));
    });
    return [...actions, ...closeActions];
  }, [closeWorkbenchTabs, unifiedTabs]);

  const openTabContextMenu = useCallback((tabId: string, x: number, y: number) => {
    const actions = buildTabContextActions(tabId);
    if (actions.length === 0) return;
    // Use native OS popup menu whenever WebContentsView (toolView) is visible below the tabbar so it is never clipped.
    if ((showingToolContent || showingApp) && window.piApi?.popupToolMenu) {
      const nativeItems: ToolWindowNativeMenuItem[] = actions.map(item => ({
        id: item.id || item.label,
        label: item.label,
        dividerBefore: item.dividerBefore,
        disabled: item.disabled,
      }));
      void window.piApi.popupToolMenu({ x, y, items: nativeItems }).then(res => {
        if (!res?.clickedId) return;
        actions.find(item => (item.id || item.label) === res.clickedId)?.run();
      }).catch(() => {});
      return;
    }
    setContextMenu({ tabId, x, y });
  }, [buildTabContextActions, showingToolContent, showingApp]);

  const openToolRequest = useCallback((request: ToolWindowRequest) => {
    if (!dock) return;
    if (request.kind === 'extension' && apps.launch(request.panelId, true)) {
      dock.activateTab('app:' + request.panelId);
      return;
    }
    void runToolCommand({ kind: 'open', request })?.catch(error => toast(errorText(error), 'error'));
  }, [dock, apps, toast]);

  const toggleFullscreen = useCallback(() => {
    if (!dock) return;
    changeStudioPage('panel', () => {
      dock.setShowSource(false);
      dock.setFullscreen(prev => !prev);
    });
  }, [dock]);

  const collapseWorkbench = useCallback(() => {
    if (!dock) return;
    setContextMenu(null);
    changeStudioPage('panel', () => dock.setOpen(false));
  }, [dock]);

  const switchSourcePage = useCallback((source: boolean) => {
    if (!dock) return;
    changeStudioPage('panel', () => dock.setShowSource(source));
  }, [dock]);

  const extensionApps = useMemo(() => workbenchCatalog([
    ...apps.items, ...surface.items.filter(item => item.view?.scope !== 'global'),
  ], activeGroup?.context.sessionId), [apps.items, surface.items, activeGroup?.context.sessionId]);

  const currentApp = activeTab?.id.startsWith('app:') ? activeTab.id.slice(4)
    : activeTab?.kind === 'tool' ? activeTab.tab.panelId : undefined;
  useEffect(() => {
    if (!open || !toolsAllowed || !currentApp) return;
    const ids = recent.current.get(ownerKey) || [];
    recent.current.set(ownerKey, [currentApp, ...ids.filter(id => id !== currentApp)].slice(0, 4));
  }, [open, toolsAllowed, currentApp, ownerKey]);

  const starting = toolsAllowed && (startSelected || !unifiedTabs.length);
  const dismissStart = useCallback(() => {
    const tab = unifiedTabs.find(item => item.id === previousTab.current) || unifiedTabs.at(-1);
    if (tab) selectWorkbenchTab(tab);
    else collapseWorkbench();
  }, [unifiedTabs, selectWorkbenchTab, collapseWorkbench]);

  // Escape exits fullscreen first, or closes active React panel / collapses workbench.
  useLayoutEffect(() => {
    if (!open || !dock) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return;
      if (document.querySelector('[popover]:popover-open:not([role="tooltip"]), [role="menu"], [data-status-popover="open"], dialog:modal')) return;
      if (editingToolId) return;
      event.preventDefault();
      if (fullscreen && !width.compact) {
        changeStudioPage('panel', () => {
          dock.setShowSource(false);
          dock.setFullscreen(false);
        });
        return;
      }
      if (startSelected && toolsAllowed) { dismissStart(); return; }
      if (!inChat && activeTabId) { dock.closeEntry(activeTabId); return; }
      changeStudioPage('panel', () => dock.setOpen(false));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, dock, fullscreen, width.compact, editingToolId, activeTabId, inChat, startSelected, toolsAllowed, dismissStart]);

  const sourceTitle = dock?.layout.source || '工作区';
  const toggleLabel = expanded ? '退出全屏视图' : '铺满主区';

  if (!dock || !host) return null;

  // Keep the portal host mounted even while collapsed so React SideDrawer tabs preserve live DOM state (hidden).
  const panelStyle = { '--panel-width': width.panelWidth + 'px' } as CSSProperties;

  const shown = open;
  return createPortal(<>
    {confirmation.dialog}
    <div
      className="studio-panel-frame rw-frame"
      hidden={!shown}
      {...(!shown && { inert: '' })}
      data-mode={shown ? mode : undefined}
      data-expanded={shown && expanded ? 'true' : undefined}
      style={panelStyle}
    >
      {open && resizable && <RightPanelGrip label="调整右侧面板宽度" {...width} />}
      <div className="rw-shell">
        <header className="rw-tabbar" role="toolbar" aria-label="右侧工作台标签栏">
          {expanded && workspaceEl && (
            <>
              <button
                type="button"
                className="studio-panel-tab is-source"
                title={sourceTitle}
                aria-pressed={mode === 'source'}
                onClick={() => { if (!showSource) switchSourcePage(true); }}
              >
                {sourceTitle}
              </button>
              <ChevronRight className="studio-panel-separator" aria-hidden="true" />
            </>
          )}
          {!inChat ? <strong className="rw-detail-title" title={activeTab?.label}>{activeTab?.label}</strong> :
          <div className="rw-tabs"  role="tablist" aria-label="已打开标签页" ref={tabsScrollRef}>
            {unifiedTabs.map(tab => {
              const isSelected = !showSource && activeTabId === tab.id;
              const isEditing = tab.kind === 'tool' && editingToolId === tab.tab.id;
              const Icon = tab.icon;
              if (isEditing && tab.kind === 'tool') {
                return (
                  <div key={tab.id} className="rw-tab is-editing is-active">
                    {tab.iconUrl ? (
                      <img className="rw-tab-img" src={tab.iconUrl} alt="" aria-hidden="true" />
                    ) : Icon ? (
                      <Icon size={14} aria-hidden="true" />
                    ) : null}
                    <input
                      ref={renameInputRef}
                      type="text"
                      className="rw-tab-rename-input"
                      aria-label="重命名标签页"
                      maxLength={80}
                      value={renameDraft}
                      placeholder={tab.tab.title}
                      onChange={e => setRenameDraft(e.target.value)}
                      onBlur={() => commitRename(tab.tab.id, renameDraft)}
                      onKeyDown={e => {
                        e.stopPropagation();
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitRename(tab.tab.id, renameDraft);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          abortRename();
                        }
                      }}
                    />
                  </div>
                );
              }
              return (
                <div
                  key={tab.id}
                  className={`rw-tab${isSelected ? ' is-active' : ''}`}
                  onMouseDown={e => { if (e.button === 1) e.preventDefault(); }}
                  onAuxClick={e => {
                    if (e.button === 1) {
                      e.preventDefault();
                      closeWorkbenchTab(tab);
                    }
                  }}
                  onContextMenu={e => {
                    e.preventDefault();
                    openTabContextMenu(tab.id, e.clientX, e.clientY);
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    className="rw-tab-hit"
                    aria-selected={isSelected}
                    title={tab.label}
                    onClick={() => selectWorkbenchTab(tab)}
                    onDoubleClick={e => {
                      if (tab.kind !== 'tool') return;
                      e.stopPropagation();
                      setEditingToolId(tab.tab.id);
                    }}
                  >
                    {tab.kind !== 'browser-group' && tab.iconUrl ? (
                      <img className="rw-tab-img" src={tab.iconUrl} alt="" aria-hidden="true" />
                    ) : Icon ? (
                      <Icon size={14} aria-hidden="true" />
                    ) : null}
                    <span className="rw-tab-label">{tab.label}</span>
                    {tab.kind === 'browser-group' && tab.tabs.length > 1 && (
                      <span className="rw-tab-count" aria-hidden="true">{tab.tabs.length}</span>
                    )}
                  </button>
                  {!(tab.kind === 'panel' && tab.closeDisabled) && (
                    <button
                      type="button"
                      className="rw-tab-close"
                      aria-label={`关闭 ${tab.label}`}
                      title={`关闭 ${tab.label}`}
                      onClick={e => {
                        e.stopPropagation();
                        closeWorkbenchTab(tab);
                      }}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
            {starting && <div className="rw-tab is-active">
              <button type="button" className="rw-tab-hit" role="tab" aria-selected={!showSource} onClick={() => switchSourcePage(false)}>
                <Plus size={14} aria-hidden="true" />新标签页
              </button>
              <button type="button" className="rw-tab-close" aria-label="关闭新标签页" onClick={dismissStart}>
                <X size={12} aria-hidden="true" />
              </button>
            </div>}
          </div>}
          {toolsAllowed && !starting && <button type="button" className="rw-tab-add" title="添加工具" aria-label="添加工具"
            onClick={() => { previousTab.current = activeTabId; dock.activateTab('workbench:start'); }}>
            <Plus size={14} aria-hidden="true" />
          </button>}
          <div className="rw-actions">
            {mode === 'source' && <div className="studio-source-actions" ref={dock.setSourceActions} />}
            {workspaceEl && !width.compact && (
              <button
                type="button"
                className="window-nav-btn"
                title={toggleLabel}
                aria-label={toggleLabel}
                onClick={toggleFullscreen}
              >
                {expanded ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
              </button>
            )}
            <button
              type="button"
              className="window-nav-btn"
              title={inChat ? '收起右侧面板' : '关闭详情'}
              aria-label={inChat ? '收起右侧面板' : '关闭详情'}
              onClick={inChat ? collapseWorkbench : () => activeTabId && dock.closeEntry(activeTabId)}
            >
              {inChat ? <PanelRightClose aria-hidden="true" /> : <X aria-hidden="true" />}
            </button>
          </div>
        </header>

        <div className="rw-body" hidden={mode === 'source'} ref={dock.setBodyHost}>
          {open && starting && !showSource && <WorkbenchStart key={ownerKey}
            apps={extensionApps} recent={recent.current.get(ownerKey) || []} hosts={remoteHosts}
            pages={toolHostState?.agentPages?.filter(page => page.agentOwnerKey === ownerKey) || []}
            onOpen={openToolRequest} />}
          {showingApp && activeTab && !contextMenu && (
            <ApplicationAnchor id={activeTab.id.slice(4)} />
          )}
          {showingToolContent && (
            <span ref={toolAnchorRef} className="tool-panel-anchor rw-tool-anchor" aria-hidden="true" />
          )}

        </div>
      </div>
    </div>
      {contextMenu && (
        <ActionMenu
          x={contextMenu.x}
          y={contextMenu.y}
          label="标签页操作"
          items={buildTabContextActions(contextMenu.tabId)}
          onClose={() => setContextMenu(null)}
        />
      )}
    </>,
    host,
  );
}
