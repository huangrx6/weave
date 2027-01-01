import { controlCatalog, openControlCenter } from './control-catalog';
import { ControlCenter } from './ControlCenter';
import { useApplications, DestinationPicker } from './ApplicationViews';
import { appendThreadReference } from '../../features/team/thread-references';
import { openRemoteThreadTerminal } from '../../features/team/remote-terminal';
import { appendTemporaryReference } from '../../features/temporary-chat/temporary-chat-store';
import { canLeavePanels, PanelOutlet, usePanelNavigation } from '../../shared/ui/PanelDock';
import { MarkdownActions } from '../../shared/markdown/markdown-actions';
import { workspaceFileTab, type FileTab } from '../session/session-layout';
import { StudioFileContext, StudioStatus, type StudioTreeControl } from '../../features/dev-studio/StudioStatus';
import { MessageSquare, SlidersHorizontal, SquarePen } from 'lucide-react';
import { Suspense, lazy, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { PiWorkspace } from '../layout/app-types';
import { useFloatingWorkspacePrefs, useToolWindowHostState } from '../hooks/useToolHost';
import type { TeamBot, TeamRoute, TeamThread, TeamThreadCreateInput } from '../../types/team';
import type { SettingsTab, SidebarSection } from '../layout/app-shell-config';
import { hostsMenu, mobileMenu, pluginMenu, settingsPages } from '../layout/app-shell-config';
import type { ThemePreference } from '../../shared/lib/preferences';
import { SUBSTATE_LABEL } from '../../features/team/team-display';
import { buildCommandPaletteItems, type PaletteActionEntry, type PaletteCapabilityEntry } from './command-palette';
import { NeedsYouModal } from '../../features/team/NeedsYouModal';
import { useConfirmationInbox } from '../../features/permissions/ConversationConfirmations';
import { PageLoading, PageRegion } from '../../shared/ui/PageLoading';
import { toast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { formatShortcut, formatShortcutParts, matchesShortcut, resolvePlatform } from '../../shared/lib/shortcuts';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import {
  boardView,
  threadConversationRequest,
  threadDestination,
  pushSpatialHistory,
  spatialDestination,
  readLastBoardRoute,
  readSpatialRoute,
  sameSpatialLocation,
  stepSpatialHistory,
  threadForRoute,
  writeLastBoardRoute,
  writeSpatialRoute,
  type BoardRoute,
  type SpatialHistoryState,
  type SpatialLocation,
  type SpatialRoute,
} from './spatial-types';
import { attentionPreviews, groupProjects, shortPath, type ProjectFilter, type AttentionPreviews } from './boards';
import { cancelStudioPageTransition, changeStudioPage } from '../../shared/lib/studio-transition';
import { invalidateSubagentProfiles } from '../../features/subagents/useSubagentProfiles';
import { InboxButton, BoardViews, SpatialHeader, SpatialHeaderSlotsProvider, useSpatialHeaderSlots } from './SpatialHeader';
import { ProjectNavigation, StudioSidebar } from './StudioSidebar';
import { ActivityStage } from './ActivityStage';
import { ActivityStageProvider } from '../../shared/ui/ActivityStageSlot';
import { RightWorkbench } from './RightWorkbench';
import type { ExtensionSummaryContext } from '../../features/extensions/ExtensionSummaries';
import type { ExtensionPlacement } from '../../shared/lib/preferences';
import type { ProjectCover } from './project-covers';
import { DesktopFoldersView } from './DesktopFoldersView';
import { ProjectGalleryView } from './ProjectGalleryView';
import { SpatialQuickDrawer, type LocationLink, type SwitchMode } from './SpatialQuickDrawer';
import { CapabilitiesHub, CapabilitiesNavigation, capabilityNavigation, type CapabilityPages } from './CapabilitiesHub';
import '../styles/spatial.css';
import '../styles/project-desk.css';
import '../styles/project-gallery.css';
import '../styles/page-transition.css';

import { listenForExcerpt, type ChatHandoff } from '../../features/temporary-chat/chat-project-handoff';
import { ProjectDrafts } from '../../features/team/project-question';
import { ExcerptDialog } from './ExcerptDialog';

const DevStudio = lazy(() => import('../../features/dev-studio/DevStudio'));
const ProjectFiles = lazy(() => import('./ProjectFiles'));
const TeamCanvas = lazy(() => import('../../features/team/TeamCanvas').then(m => ({ default: m.TeamCanvas })));
type Page = Exclude<SpatialRoute, { level: 'scratchpad' }>;

type SpatialStudioShellProps = {
  workspaces: PiWorkspace[];
  loadingProjects?: boolean;
  onAddProject: () => void;
  covers: ReadonlyMap<string, ProjectCover>;
  onEditCover: (ws: PiWorkspace) => void;
  onDropFolder: (file: File) => void;
  onRemoveProject?: (cwd: string) => Promise<void>;
  onOpenSettings: (page?: SettingsTab) => void;
  section: SidebarSection;
  requestedProject: { cwd: string; threadId?: string } | null;
  settingsOpen: boolean;
  shortcuts: Record<string, string>;
  onWorkspaceChange: (cwd: string) => void;
  onSectionChange: (section: SidebarSection) => void;
  onTeamRoute: (route: TeamRoute) => void;
  onLocationChange?: (location: SpatialLocation) => void;
  onCloseSettings: (options?: { restoreFocus?: boolean; navigate?: () => void; transition?: 'workspace' }) => Promise<boolean>;
  onNewScratchpad: (prompt?: string) => void;
  theme?: ThemePreference;
  onThemeChange?: (theme: ThemePreference) => void;
  toolKey: string;
  onOpenUpdateDialog?: () => void;
  updateEntry: ReactNode;
  headerGlobalActions?: ReactNode;
  gitControls?: ReactNode;
  toolsExtensions?: ExtensionSummaryContext;
  placements: Record<string, ExtensionPlacement>;
  activeWorkspaceCwd?: string;
  activeSessionId?: string;
  onOpenRemoteControl?: () => void;
  onOpenPluginsHub?: () => void;
  settingsLinks: LocationLink[];
  renderSettingsNavigation: () => ReactNode;
  scratchHistoryList: ReactNode;
  scratchHistory: { active?: string | null; items: readonly { id: string; title?: string | null }[]; open: (id: string) => void };
  children: ReactNode;
  capabilityPages: CapabilityPages;
  renderPluginsHub: (launch: (id: string) => boolean) => ReactNode;
  renderPlans: () => ReactNode;
  renderHosts: () => ReactNode;
  renderMobile: () => ReactNode;
};

function pageSection(route: Page): SidebarSection {
  if (route.level === 'capabilities') return route.tab;
  return route.level === 'board' ? 'team' : 'conversations';
}

export function SpatialStudioShell(props: SpatialStudioShellProps) {
  return <SpatialHeaderSlotsProvider><WorkspaceShell {...props} /></SpatialHeaderSlotsProvider>;
}

function WorkspaceShell({
  workspaces, covers, onEditCover, loadingProjects, onAddProject, onDropFolder, onRemoveProject, onOpenSettings, section, requestedProject, settingsOpen, shortcuts,
  onWorkspaceChange, onSectionChange, onTeamRoute, onLocationChange, onCloseSettings, onNewScratchpad, activeSessionId,
  theme, onThemeChange, toolKey, onOpenUpdateDialog,
  updateEntry, headerGlobalActions, gitControls, toolsExtensions, placements, activeWorkspaceCwd, onOpenRemoteControl, onOpenPluginsHub, settingsLinks, renderSettingsNavigation, scratchHistory, scratchHistoryList, capabilityPages, renderPluginsHub, renderPlans, renderHosts, renderMobile, children,
}: SpatialStudioShellProps) {
  const [target, setTarget] = useState<Page>(() => {
    const saved = readSpatialRoute();
    return saved.level === 'scratchpad' ? { level: 'desktop' } : saved;
  });
  const route = useMemo(() => spatialDestination(target), [target]);
  const terminalRequest = 'terminalRequest' in target ? target.terminalRequest : undefined;
  const createRoom = target.level === 'project' && !!target.createRoom;
  const nextTerminalRequest = useRef(1);
  const consumeRequest = useCallback(() => {
    setTarget(current => current === target ? route : current);
  }, [target, route]);
  useEffect(() => {
    if (terminalRequest || createRoom) writeSpatialRoute(route);
  }, [terminalRequest, createRoom, route]);
  const [lastBoardRoute, setLastBoardRoute] = useState<BoardRoute | null>(() =>
    route.level === 'board' ? route : readLastBoardRoute());
  const [boardsReady, setBoardsReady] = useState(false);
  const [threads, setThreads] = useState<TeamThread[]>([]);
  const [conversationRequest, setConversationRequest] = useState<ReturnType<typeof threadConversationRequest>>();
  const destination = useMemo(() => boardsReady ? threadDestination(route, threads) : route, [boardsReady, route, threads]);
  const [projectFilter, setProjectFilter] = useState<ProjectFilter>('all');
  const [switcher, setSwitcher] = useState<SwitchMode | null>(null);
  const showProjects = route.level === 'desktop' || route.level === 'project' || switcher === 'search';
  const projectGroups = useMemo(() => showProjects
    ? groupProjects(workspaces, threads)
    : { all: [], needs_you: [], running: [] }, [showProjects, workspaces, threads]);
  const [botCatalog, setBotCatalog] = useState<{ cwd: string; bots: TeamBot[] }>();
  const bots = route.level === 'project' && route.cwd === botCatalog?.cwd ? botCatalog.bots : [];
  const [previews, setPreviews] = useState<AttentionPreviews>(() => new Map());
  const [teamCount, setTeamCount] = useState(0);
  const { requests, locate } = useConfirmationInbox();
  const confirmations = requests.filter(request => request.owner);
  const needsYouCount = teamCount + confirmations.length;
  const [threadDirectory, setThreadDirectory] = useState<string>();
  const [studioFile, setStudioFile] = useState<{cwd: string; path: string}>();
  const consumeStudioFile = useCallback(() => setStudioFile(undefined), []);
  const [fileRoot, setFileRoot] = useState<string>();
  const [fileRequest, setFileRequest] = useState<FileTab | 'tree'>();
  const {
    open: workbenchOpen,
    setOpen: setWorkbenchOpen,
    activeTabId, activateTab,
    activate: activatePanel,
    activeLabel,
    entries: panelEntries,
    dismissActive,
  } = usePanelNavigation();
  const [error, setError] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [botError, setBotError] = useState('');
  const [botReload, setBotReload] = useState(0);
  const [retryingBots, setRetryingBots] = useState(false);
  const loadingBoards = !boardsReady && !error;
  const unavailable = !boardsReady && !!error;
  const drafts = useRef(new ProjectDrafts());
  const excerpts = useRef(new Map<string, string>());
  const [focusChat, setFocusChat] = useState<string>();
  const [handoff, setHandoff] = useState<ChatHandoff>();
  useEffect(() => listenForExcerpt(setHandoff), []);
  const scratchpad = section === 'temporary' && !settingsOpen;
  const location: SpatialLocation = settingsOpen ? { level: 'settings' } : scratchpad ? { level: 'scratchpad' } : route;
  const apps = useApplications(toolKey);
  const prefs = useFloatingWorkspacePrefs();
  const inChat = location.level === 'board' || location.level === 'scratchpad';
  const [visibleThread, setVisibleThread] = useState<string>();
  const notificationId = settingsOpen ? '' : scratchpad ? 'temporary:' + scratchHistory.active
    : location.level === 'board' ? (visibleThread ? 'thread:' + visibleThread : '') : activeSessionId || '';
  useEffect(() => {
    window.piApi.setNotificationActiveContext?.({
      conversationId: notificationId, cwd: activeWorkspaceCwd || '', section: settingsOpen ? 'settings' : section,
    });
  }, [notificationId, section, settingsOpen, activeWorkspaceCwd]);
  const toolsAllowed = prefs.enabled && inChat;
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!toolsAllowed || !apps.launch(id, true)) return;
      event.preventDefault();
      if (toolsAllowed) activateTab?.('app:' + id);
    };
    window.addEventListener('weave:open-application', open);
    return () => window.removeEventListener('weave:open-application', open);
  }, [apps, toolsAllowed, activateTab]);
  const pageKey = location.level === 'board' ? 'board:' + location.threadId
    : scratchpad ? toolKey : location.level === 'project' ? 'project:' + location.cwd : location.level;
  const previousPage = useRef(pageKey);
  const remembered = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    if (pageKey === previousPage.current) return;
    if (workbenchOpen && activeTabId && /^(tool|app):/.test(activeTabId)) remembered.current.set(previousPage.current, activeTabId);
    else remembered.current.delete(previousPage.current);
    previousPage.current = pageKey;
    setFileRoot(undefined);
    setFileRequest(undefined);
    const resume = toolsAllowed && remembered.current.get(pageKey);
    if (resume) activateTab?.(resume);
    else setWorkbenchOpen?.(false);
  }, [pageKey, toolsAllowed, workbenchOpen, activeTabId, activateTab, setWorkbenchOpen]);
  const beforeLeave = useCallback(() => canLeavePanels(panelEntries), [panelEntries]);
  const toolHostState = useToolWindowHostState();
  const activeToolGroup = useMemo(() => {
    if (!toolHostState) return undefined;
    return toolHostState.groups.find(group => group.context.key === toolHostState.key);
  }, [toolHostState]);
  const toolsFallbackCwd = activeToolGroup?.context.cwd || ('cwd' in route ? route.cwd : '') || lastBoardRoute?.cwd || workspaces[0]?.cwd || '';
  const directory = location.level === 'board' ? threadDirectory : location.level === 'project' ? location.cwd : undefined;
  const filesOpen = Boolean(directory && fileRoot === directory && activeLabel === '项目文件');
  const showFiles = useCallback((root: string, request: FileTab | 'tree') => {
    setFileRoot(root);
    setFileRequest(request);
    if (fileRoot === root) activatePanel('项目文件');
    setWorkbenchOpen?.(true);
  }, [fileRoot, activatePanel, setWorkbenchOpen]);
  const openFiles = directory ? () => showFiles(directory, 'tree') : undefined;
  const toggleFiles = useCallback(() => {
    if (filesOpen) dismissActive?.();
    else if (directory) showFiles(directory, 'tree');
  }, [directory, filesOpen, showFiles, dismissActive]);
  const [needsYouOpen, setNeedsYouOpen] = useState(false);
  const needsYouActive = needsYouOpen;
  const toggleNeedsYou = useCallback(() => setNeedsYouOpen(value => !value), []);
  // Both current and legacy team notifications omit a thread ID. The inbox
  // resolves the original owner, even when a different room is in front.
  useEffect(() => window.piApi.onNotificationNavigate?.(route => {
    if (route?.kind === 'team') setNeedsYouOpen(true);
  }), []);
  const handleToggleWorkbench = useCallback(() => {
    if (!toolsAllowed) return;
    void changeStudioPage('panel', () => setWorkbenchOpen?.(!workbenchOpen));
  }, [toolsAllowed, workbenchOpen, setWorkbenchOpen]);
  const historyRef = useRef<SpatialHistoryState>({ entries: [location], index: 0 });
  const [historyNav, setHistoryNav] = useState({ canBack: false, canForward: false });
  const [controlCenterOpen, setControlCenterOpen] = useState(false);
  const inStudio = 'tab' in location && location.tab === 'code';
  const [treeControl, setTreeControl] = useState<StudioTreeControl | null>(null);
  const studioTree = inStudio ? treeControl : null;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem('studio.sidebar.v6.closed') === 'true';
    } catch {
      return false;
    }
  });
  const activeBoard = route.level === 'board' ? threadForRoute(route, threads) : undefined;
  const primary = useSpatialHeaderSlots()?.primary;
  const threadViews = location.level === 'board' && primary?.threadId === location.threadId ? primary : null;
  const nestedHistory = threadViews?.history;
  function openInboxThread(cwd: string, threadId: string, tab: 'chat' | 'board' | 'diff' = 'chat',
    target?: { eventId: string } | { requestId: string }) {
    void visit({ level: 'board', cwd, threadId, tab },
      target ? () => locate({ key: 'thread:' + threadId, ...target }) : undefined, threadId);
  }
  const toggleLeftSidebar = useCallback(() => {
    void changeStudioPage('rail', () => setSidebarCollapsed(closed => !closed));
  }, [setSidebarCollapsed]);
  const syncHistoryNav = useCallback((state: SpatialHistoryState) => {
    setHistoryNav({
      canBack: state.index > 0,
      canForward: state.index < state.entries.length - 1,
    });
  }, []);
  useEffect(() => {
    onLocationChange?.(location);
    historyRef.current = pushSpatialHistory(historyRef.current, location);
    syncHistoryNav(historyRef.current);
  }, [
    onLocationChange,
    syncHistoryNav,
    location.level,
    'cwd' in location ? location.cwd : '',
    'threadId' in location ? location.threadId : '',
    'tab' in location ? location.tab || '' : '',
  ]);
  useEffect(() => {
    if (route.level === 'board' && destination === route && boardsReady) {
      setLastBoardRoute(route);
      writeLastBoardRoute(route);
    }
  }, [route, destination, boardsReady]);
  useEffect(() => {
    if (!boardsReady || !lastBoardRoute) return;
    if (threadDestination(lastBoardRoute, threads).level === 'project') {
      setLastBoardRoute(null);
      writeLastBoardRoute(null);
    }
  }, [boardsReady, threads, lastBoardRoute]);
  const projectHidden = settingsOpen || scratchpad;
  const request = useRef(0);
  const navigationRevision = useRef(0);
  const currentRoute = useRef(route);
  currentRoute.current = route;
  const previousSection = useRef(section);

  const navigate = useCallback((next: SpatialRoute, focusId?: string, reason: 'visit' | 'restore' = 'visit') => {
    // Resolving the saved location must not cancel an explicit owner request
    // that was waiting for the same index to load.
    if (reason !== 'restore') navigationRevision.current++;
    if (next.level === 'scratchpad') {
      onSectionChange('temporary');
      return;
    }
    setConversationRequest(threadConversationRequest(next, focusId, threads));
    setTarget(next);
    writeSpatialRoute(next);
    if ('cwd' in next && (!('cwd' in currentRoute.current) || next.cwd !== currentRoute.current.cwd)) onWorkspaceChange(next.cwd);
    onSectionChange(pageSection(next));
    if (next.level === 'board') onTeamRoute({ view: 'thread', cwd: next.cwd, threadId: next.threadId, tab: next.tab });
  }, [onSectionChange, onTeamRoute, onWorkspaceChange, threads]);

  // Replace stale links before mounting a transcript. This also covers
  // destinations accepted before the thread index finished loading.
  useLayoutEffect(() => {
    if (projectHidden || destination === route || route.level !== 'board') return;
    const history = historyRef.current;
    if (sameSpatialLocation(history.entries[history.index], route)) history.entries[history.index] = destination;
    navigate(destination, route.threadId, 'restore');
  }, [projectHidden, route, destination, navigate]);

  // Global navigation remains available while settings has an unsaved draft.
  const visit = useCallback(async (requested: SpatialRoute, onAccepted?: (destination: SpatialRoute) => void, focusId?: string) => {
    const revision = ++navigationRevision.current;
    const next = boardsReady ? threadDestination(requested, threads) : requested;
    const sameBoard = next.level === 'board' && location.level === 'board' && next.threadId === location.threadId && next.cwd === location.cwd;
    if (!settingsOpen && !sameBoard && !await beforeLeave()) return;
    if (revision !== navigationRevision.current) return;
    const go = () => {
      if (revision !== navigationRevision.current) return;
      onAccepted?.(next);
      navigate(next, next !== requested && requested.level === 'board' ? requested.threadId : focusId);
    };
    if (settingsOpen) await onCloseSettings({ restoreFocus: false, navigate: go });
    else if (sameBoard) {
      // Switching tabs keeps the same workspace. Avoid capturing both long
      // views and invalidate any pending transition to a different route.
      cancelStudioPageTransition();
      go();
    } else await changeStudioPage('workspace', go);
  }, [settingsOpen, onCloseSettings, navigate, beforeLeave, pageKey, boardsReady, threads]);
  const visitSettings = useCallback(async (onAccepted?: () => void) => {
    const revision = ++navigationRevision.current;
    if (!await beforeLeave() || revision !== navigationRevision.current) return;
    onAccepted?.();
    onOpenSettings();
  }, [beforeLeave, onOpenSettings]);

  const applyLocation = useCallback((target: SpatialLocation) => {
    if (target.level === 'settings') {
      visitSettings();
      return;
    }
    void visit(target);
  }, [visit, visitSettings]);

  const stepHistory = useCallback((delta: -1 | 1) => {
    if (nestedHistory && (delta === -1 ? nestedHistory.canBack : nestedHistory.canForward)) {
      navigationRevision.current++;
      cancelStudioPageTransition();
      if (delta === -1) nestedHistory.onBack();
      else nestedHistory.onForward();
      return true;
    }
    const { next, state } = stepSpatialHistory(historyRef.current, delta);
    if (!next) return false;
    const accept = (resolved: SpatialLocation) => {
      // A deleted thread can resolve to the project already on screen. Save
      // that destination now, even if no location change effect will run.
      const entries = state.entries.slice();
      entries[state.index] = resolved;
      historyRef.current = { ...state, entries };
      syncHistoryNav(historyRef.current);
    };
    if (next.level === 'settings') {
      void visitSettings(() => accept(next));
    } else void visit(next, accept);
    return true;
  }, [nestedHistory, visitSettings, visit, syncHistoryNav]);

  const returnFromCapabilities = useCallback(() => {
    if (lastBoardRoute) {
      void visit(lastBoardRoute);
      return;
    }
    if (stepHistory(-1)) return;
    void visit({ level: 'desktop' });
  }, [lastBoardRoute, stepHistory, visit]);

  // Chat space is a top-level destination. The project route behind it must not handle Escape.
  const escapeBack = settingsOpen ? onCloseSettings
    : !scratchpad && route.level === 'capabilities' ? returnFromCapabilities : null;
  // Let search, popovers and child dialogs consume Escape before returning to the previous page.
  useEffect(() => {
    if (!escapeBack) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return;
      if (workbenchOpen || document.querySelector('dialog[open], [popover="auto"]:popover-open, [data-status-popover="open"]')) return;
      event.preventDefault();
      void escapeBack();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [escapeBack, workbenchOpen]);

  useEffect(() => {
    const manageAgents = () => {
      onOpenSettings('agent-roles');
    };
    window.addEventListener('pi:manage-agents', manageAgents);
    return () => window.removeEventListener('pi:manage-agents', manageAgents);
  }, [onOpenSettings]);

  const openedProject = useRef<typeof requestedProject>(null);
  const pendingOwner = useRef<{ request: typeof requestedProject; revision: number }>();
  useEffect(() => {
    if (!requestedProject || openedProject.current === requestedProject) return;
    const { threadId } = requestedProject;
    if (threadId && loadingBoards) {
      if (pendingOwner.current?.request !== requestedProject) {
        pendingOwner.current = { request: requestedProject, revision: ++navigationRevision.current };
      }
      return;
    }
    openedProject.current = requestedProject;
    if (pendingOwner.current?.request === requestedProject && pendingOwner.current.revision !== navigationRevision.current) return;
    pendingOwner.current = undefined;
    if (threadId) {
      const cwd = requestedProject.cwd || threads.find(t => t.id === threadId)?.workspace;
      if (cwd) void visit({ level: 'board', cwd, threadId, tab: 'chat' }, undefined, threadId);
      else toast.info('未找到对话，请从项目重新打开。');
    } else void visit({ level: 'project', cwd: requestedProject.cwd });
  }, [loadingBoards, requestedProject, threads, visit]);

  // Deep links from status bar, settings, plugins and notifications.
  useEffect(() => {
    if (section === previousSection.current) return;
    previousSection.current = section;
    if (section === 'plugins' || section === 'plans' || section === 'mobile' || section === 'hosts') {
      if (pageSection(route) !== section) navigate({ level: 'capabilities', tab: section });
    }
  }, [section, navigate, route]);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    try {
      const [allThreads, attention] = await Promise.all([
        window.piApi.teamThreadsList(undefined, { includeSettled: true }),
        window.piApi.teamAttention(),
      ]);
      if (id !== request.current) return;
      setThreads(allThreads);
      setBoardsReady(true);
      setPreviews(attentionPreviews(attention.needsYou ?? []));
      setTeamCount(attention.counts.total);
      setError('');
    } catch (cause) {
      if (id === request.current) setError(errorText(cause));
    } finally {
      if (id === request.current) setRetrying(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    let timer: number | undefined;
    const unsubscribe = window.piApi.onTeamStateChanged(event => {
      if (event?.kind === 'bot') invalidateSubagentProfiles();
      // The mounted feed consumes progress directly. Only state transitions
      // affect the project index or inbox previews.
      if (event?.streaming || event?.reviewProgress || timer != null) return;
      timer = window.setTimeout(() => { timer = undefined; void refresh(); }, 80);
    });
    const badges = window.piApi.onAttentionBadgeChanged(counts => setTeamCount(counts.total));
    return () => { window.clearTimeout(timer); unsubscribe(); badges(); };
  }, [refresh]);

  useEffect(() => {
    if (route.level !== 'project' || route.tab === 'code') {
      setBotError('');
      setRetryingBots(false);
      return;
    }
    let latest = 0;
    const loadBots = async () => {
      const id = ++latest;
      try {
        const list = await window.piApi.teamBotsList(route.cwd);
        if (id !== latest) return;
        setBotCatalog({ cwd: route.cwd, bots: list });
        setBotError('');
      } catch (cause) {
        if (id === latest) { setBotCatalog(undefined); setBotError(errorText(cause)); }
      } finally {
        if (id === latest) setRetryingBots(false);
      }
    };
    void loadBots();
    const offTeam = window.piApi.onTeamStateChanged(event => {
      if (event?.kind === 'bot') void loadBots();
    });
    return () => {
      latest++;
      offTeam();
    };
  }, [route.level, 'cwd' in route ? route.cwd : '', botReload, inStudio]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || isComposingKey(e)) return;
      if (document.querySelector('dialog[open]:not(.spatial-drawer)')) return;
      // The project shell otherwise consumes Ctrl+backtick before the dock can see it.
      if (inStudio && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
        && (e.code === 'Backquote' || e.key === '`')) return;
      if (!settingsOpen && matchesShortcut(e, shortcuts.settings)) {
        e.preventDefault();
        e.stopPropagation();
        void visitSettings();
        return;
      }
      const targetEl = e.target as HTMLElement | null;
      const inEditable = Boolean(targetEl?.closest?.('input, textarea, [contenteditable="true"], .xterm, .monaco-editor'));
      const historyBack = !inEditable && (
        (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === '[')
        || (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowLeft')
      );
      const historyForward = !inEditable && (
        (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === ']')
        || (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.key === 'ArrowRight')
      );
      if (historyBack || historyForward) {
        if (stepHistory(historyBack ? -1 : 1)) {
          e.preventDefault();
          e.stopPropagation();
          setSwitcher(null);
        }
        return;
      }
      const scratch = matchesShortcut(e, shortcuts.scratchpad);
      if (matchesShortcut(e, shortcuts.toggleLeftSidebar)) {
        if ((e.target as Element)?.closest?.('.xterm')) return;
        e.preventDefault();
        setSwitcher(null);
        toggleLeftSidebar();
        return;
      }
      if (!toolsAllowed && [shortcuts.newToolTerminal, shortcuts.openBrowser, shortcuts.openTerminal].some(key => key && matchesShortcut(e, key))) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (matchesShortcut(e, shortcuts.toggleToolWindow)) {
        if ((e.target as Element)?.closest?.('.xterm')) return;
        e.preventDefault();
        e.stopPropagation();
        setSwitcher(null);
        handleToggleWorkbench();
        return;
      }
      const search = matchesShortcut(e, shortcuts.palette);
      const create = !settingsOpen && matchesShortcut(e, shortcuts.newChat);
      if (!search && !scratch && !create) return;
      if (search && (e.target as Element)?.closest?.('.xterm')) return;
      e.preventDefault();
      if (search) {
        setSwitcher(previous => previous === 'search' ? null : 'search');
      } else if (scratch) {
        setSwitcher(null);
        void visit({ level: 'scratchpad' });
      } else if (scratchpad) {
        setSwitcher(null);
        onNewScratchpad();
      } else if (route.level === 'project' || route.level === 'board') {
        setSwitcher(null);
        void visit({ level: 'project', cwd: route.cwd }, () => setFocusChat(route.cwd));
      } else {
        setSwitcher(null);
        onNewScratchpad();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [settingsOpen, scratchpad, inStudio, route, workspaces.length, onAddProject, visit, onNewScratchpad, shortcuts, toggleLeftSidebar, handleToggleWorkbench, stepHistory, toolsAllowed, visitSettings]);

  const handleTeamRouteBridge = (next: TeamRoute) => {
    if (next.view === 'thread') {
      void visit({ level: 'board', cwd: next.cwd, threadId: next.threadId, ...boardView(next.tab) },
        undefined, next.focusManager ? next.threadId : undefined);
    } else if (next.view === 'members') {
      onOpenSettings(next.subview === 'templates' ? 'agent-templates' : 'agent-roles');
    } else if (next.cwd && workspaces.some(ws => ws.cwd === next.cwd)) {
      void visit({ level: 'project', cwd: next.cwd, ...(next.view === 'new' && { createRoom: true }) });
    } else void visit({ level: 'desktop' });
  };

  const projectName = 'cwd' in route ? workspaces.find(ws => ws.cwd === route.cwd)?.name : undefined;
  const navigation = route.level === 'capabilities' ? capabilityNavigation(
    route.tab, capabilityPages,
    tab => navigate({ level: 'capabilities', tab }),
    // An empty dock has nothing to confirm. Start navigation synchronously
    // so a second click or a rail toggle in the same frame can supersede it.
    panelEntries.length ? beforeLeave : undefined,
  ) : [];
  function locationLinks(): LocationLink[] {
    if (location.level === 'settings') return settingsLinks;
    if (location.level === 'scratchpad') return [
      { id: 'new', label: '新聊天', icon: SquarePen, select: () => onNewScratchpad() },
      ...scratchHistory.items.map(item => ({
        id: item.id, label: item.title || '未命名聊天', icon: MessageSquare, group: '历史记录',
        active: item.id === scratchHistory.active, select: () => scratchHistory.open(item.id),
      })),
    ];
    return navigation.flatMap(group => group.items);
  }
  const sourceTitle = location.level === 'board' ? activeBoard?.title || '对话'
    : location.level === 'project' ? projectName || shortPath(location.cwd)
    : location.level === 'desktop' ? '项目'
    : locationLinks().find(item => item.active)?.label || (location.level === 'scratchpad' ? '聊天空间' : '设置');

  function openProject(cwd: string) {
    if (route.level === 'project' && route.cwd === cwd && !route.tab) return;
    void visit({ level: 'project', cwd });
  }

  function sidebarContent(): Pick<ComponentProps<typeof StudioSidebar>, 'name' | 'children'> | null {
    switch (location.level) {
      case 'desktop':
      case 'project':
        return {
          name: 'projects',
          children: <ProjectNavigation groups={projectGroups} studioTree={studioTree} active={location.level === 'desktop' ? projectFilter : undefined}
            current={location.level === 'project' ? location.cwd : undefined} onOpenProject={openProject}
            onFilter={filter => {
              if (location.level === 'desktop' && filter === projectFilter) return;
              void changeStudioPage('project', () => {
                setProjectFilter(filter);
                if (location.level === 'project') navigate({ level: 'desktop' });
              });
            }}
            onAddProject={onAddProject} searching={switcher === 'railProjects'} onSearch={() => setSwitcher('railProjects')} />,
        };
      case 'board':
        return { name: 'thread', children: <BoardViews route={location} board={activeBoard} studioTree={studioTree}
          onNavigate={next => void visit(next)} /> };
      case 'scratchpad':
        return { name: 'scratch', children: scratchHistoryList };
      case 'capabilities':
        return { name: 'capabilities', children: <CapabilitiesNavigation navigation={navigation} /> };
      case 'settings':
        return {
          name: 'settings',
          children: <div className="spatial-settings-nav">{renderSettingsNavigation()}</div>,
        };
      default:
        return null;
    }
  }
  const sidebar = sidebarContent();

  const historyControls = useMemo(() => ({
    canBack: historyNav.canBack || !!nestedHistory?.canBack,
    canForward: historyNav.canForward || !!nestedHistory?.canForward,
    onBack: () => { stepHistory(-1); },
    onForward: () => { stepHistory(1); },
  }), [historyNav.canBack, historyNav.canForward, nestedHistory, stepHistory]);

  const openGlobalSearch = useCallback(() => {
    setSwitcher(previous => previous === 'search' ? null : 'search');
  }, []);

  const paletteItems = useMemo(() => {
    if (switcher !== 'search') return undefined;

    const openProjectFilter = (filter: ProjectFilter) => {
      setProjectFilter(filter);
      if (location.level === 'desktop') return;
      void visit({ level: 'desktop' });
    };

    const openScratchpadAction = (action: () => void) => {
      if (settingsOpen) {
        void onCloseSettings({ restoreFocus: false, navigate: action });
      } else {
        action();
      }
    };

    const contextActions: PaletteActionEntry[] = [];
    const cwd = 'cwd' in location ? location.cwd : undefined;
    const createAction: PaletteActionEntry = {
      id: 'context:new-board',
      group: cwd ? '当前项目' : '快捷操作',
      title: '新建工作空间',
      subtitle: cwd ? projectName || shortPath(cwd) : '选择所属项目',
      iconKey: 'new-scratchpad',
      keywords: ['新建', '对话', '房间', 'room', 'new', 'board', 'create'],
      select: () => cwd ? void visit({ level: 'project', cwd, createRoom: true }) : setSwitcher('createRoom'),
    };
    if (location.level === 'board' || location.level === 'project') {
      const remote = threadViews?.remoteThread;
      contextActions.push({
        id: 'context:studio-terminal',
        featured: false,
        group: location.level === 'board' ? '当前对话' : '当前项目',
        title: remote ? '打开远程终端' : '打开开发终端',
        subtitle: activeBoard?.title || projectName || shortPath(location.cwd),
        iconKey: 'view-terminal',
        keywords: ['终端', '控制台', '命令行', 'terminal', 'shell'],
        select: () => {
          if (remote) void openRemoteThreadTerminal(remote)
            .catch(cause => toast.error(errorText(cause)));
          else void visit({ ...location, tab: 'code', terminalRequest: ++nextTerminalRequest.current });
        },
      });
    }
    if (location.level === 'board') {
      contextActions.push(createAction);
      const currentTab = location.tab || 'chat';
      if (threadViews?.taskBoard) contextActions.push({
        id: 'context:task-board',
        group: '当前工作空间',
        title: '打开任务看板',
        subtitle: activeBoard?.title || projectName,
        current: currentTab === 'chat' && threadViews.selected,
        iconKey: 'view-board',
        keywords: ['任务看板', '分工', '任务', 'tasks'],
        select: () => void visit({ ...location, tab: 'chat' }, threadViews.open),
      });
      const boardTabEntries: Array<{ tab: NonNullable<BoardRoute['tab']>; label: string; iconKey: string; keywords: string[] }> = [
        { tab: 'board', label: '切换到画板视图', iconKey: 'view-board', keywords: ['画板', '视图', 'board', 'canvas'] },
        { tab: 'chat', label: '返回成员对话', iconKey: 'view-chat', keywords: ['对话', '消息', 'chat', 'conversation'] },
        { tab: 'code', label: '打开开发', iconKey: 'view-code', keywords: ['Dev Studio', '调试', '代码', 'debug', '运行'] },
        { tab: 'diff', label: '切换到变更', iconKey: 'view-diff', keywords: ['代码变更', '差异', 'diff', 'git', 'code'] },
      ];
      for (const entry of boardTabEntries) {
        if (entry.tab === 'board' && !threadViews?.openBoard) continue;
        if (threadViews?.remoteThread && entry.tab === 'diff') continue;
        if (entry.tab === 'chat' && currentTab === 'chat' && !(threadViews?.taskBoard && threadViews.selected)) continue;
        const current = currentTab === entry.tab && (entry.tab !== 'chat' || !threadViews?.taskBoard || !threadViews.selected);
        contextActions.push({
          id: `context:board-tab:${entry.tab}`,
          group: '当前对话',
          title: entry.label,
          subtitle: activeBoard?.title || projectName,
          current,
          featured: !current,
          iconKey: entry.iconKey,
          keywords: entry.keywords,
          select: () => void visit({ ...location, tab: entry.tab },
            entry.tab === 'board' ? threadViews?.openBoard : undefined, entry.tab === 'chat' ? '' : undefined),
        });
      }
      if (directory || studioTree) contextActions.push({
        id: 'context:files',
        group: '当前对话',
        title: (studioTree?.open ?? filesOpen) ? '收起项目文件面板' : '打开项目文件面板',
        subtitle: projectName || shortPath(location.cwd),
        iconKey: 'files',
        keywords: ['文件', '目录', '代码', '侧栏', 'files', 'explorer', 'tree'],
        select: studioTree?.toggle ?? toggleFiles,
      });
      contextActions.push({
        id: 'context:parent-project',
        group: '当前对话',
        title: `返回项目「${projectName || shortPath(location.cwd)}」`,
        subtitle: '查看该项目下的工作空间与对话',
        featured: false,
        iconKey: 'project',
        keywords: ['返回', '项目', '工作空间列表', '对话列表', 'back', 'project'],
        select: () => void visit({ level: 'project', cwd: location.cwd }),
      });
    } else if (location.level === 'project') {
      contextActions.push({
        id: 'context:studio',
        group: '当前项目',
        title: '打开开发',
        subtitle: projectName || shortPath(location.cwd),
        iconKey: 'view-code',
        current: location.tab === 'code',
        keywords: ['代码', '调试', '运行', 'dev studio', 'debug'],
        select: () => void visit({ ...location, tab: 'code' }),
      });
      contextActions.push(createAction);
      contextActions.push({
        id: 'context:files',
        group: '当前项目',
        title: (studioTree?.open ?? filesOpen) ? '收起项目文件面板' : '打开项目文件面板',
        subtitle: projectName || shortPath(location.cwd),
        iconKey: 'files',
        keywords: ['文件', '目录', 'files', 'tree'],
        select: studioTree?.toggle ?? toggleFiles,
      });
    }

    const globalActions: PaletteActionEntry[] = [
      {
        id: 'action:add-project',
        group: '快捷操作',
        title: '添加项目',
        subtitle: '选择本地文件夹或远程工作区',
        iconKey: 'add-project',
        featured: true,
        keywords: ['添加', '新增', '新建项目', '打开项目', '打开', '文件夹', '项目', '工作区', 'add', 'open', 'project', 'folder', 'workspace'],
        select: onAddProject,
      },
      {
        id: 'action:new-scratchpad',
        group: '快捷操作',
        title: '新聊天',
        subtitle: '无需选择项目，直接开始对话',
        shortcut: formatShortcutParts(shortcuts.newChat),
        iconKey: 'new-scratchpad',
        featured: true,
        keywords: ['新建', '聊天空间', '临时对话', '草稿', '快速对话', '问问 Weave', 'ask', 'scratchpad', 'temporary', 'chat'],
        ask: prompt => openScratchpadAction(() => onNewScratchpad(prompt)),
        select: () => openScratchpadAction(onNewScratchpad),
      },
    ];

    if (location.level === 'desktop' && workspaces.length) globalActions.push(createAction);
    globalActions.unshift({
      id: 'action:needs-you',
      group: '快捷操作',
      title: '打开收件箱',
      subtitle: '查看等待回复或审批的对话',
      badge: needsYouCount ? `${needsYouCount} 项待处理` : undefined,
      badgeTone: 'needs_you',
      featured: needsYouCount > 0,
      iconKey: 'inbox',
      keywords: ['待处理', '收件箱', '审批', '回复', '阻塞', 'inbox', 'attention', 'needs'],
      select: toggleNeedsYou,
    });

    globalActions.push({
      id: 'action:control-center', group: '快捷操作', title: '控制中心', subtitle: '内置工具、应用与服务',
      iconKey: 'plugins', featured: true, keywords: ['control center', '工具面板'], select: () => openControlCenter(),
    });
    for (const entry of controlCatalog(apps.snapshot.items, prefs.enabled)) globalActions.push({
      id: 'control:' + entry.id, group: '控制中心', title: entry.title,
      subtitle: entry.kind === 'service' ? '在控制中心管理' : apps.windows.includes(entry.id) ? '切换到窗口' : '独立打开',
      iconKey: entry.id === 'terminal' ? 'terminal' : entry.id === 'browser' ? 'browser' : 'plugins',
      keywords: entry.keywords,
      select: () => entry.kind === 'service' ? openControlCenter(entry.id) : apps.launch(entry.id),
    });

    if (toolsAllowed) globalActions.push({
      id: 'action:toggle-workbench',
      group: '快捷操作',
      title: workbenchOpen ? '收起右侧面板' : '展开右侧面板',
      subtitle: workbenchOpen ? '收起右侧多标签工作区（保留已开标签）' : '在右侧打开终端、浏览器、扩展应用与详情面板',
      shortcut: formatShortcutParts(shortcuts.toggleToolWindow),
      iconKey: 'tool-window',
      keywords: ['右侧面板', '右侧边栏', '工具面板', '工具分栏', '折叠', '展开', '收起', 'workbench', 'tool', 'panel', 'drawer'],
      select: handleToggleWorkbench,
    });

    if (sidebar) {
      globalActions.push({
        id: 'action:toggle-sidebar',
        group: '快捷操作',
        title: sidebarCollapsed ? '展开左侧边栏' : '收起左侧边栏',
      subtitle: sidebarCollapsed ? '查看项目和工作空间列表' : '为当前页面留出更多空间',
        shortcut: formatShortcutParts(shortcuts.toggleLeftSidebar),
        iconKey: 'sidebar',
        keywords: ['侧边栏', '左侧边栏', '折叠', '展开', '收起', 'sidebar', 'rail'],
        select: toggleLeftSidebar,
      });
    }

    if (onThemeChange) {
      const themeOptions: Array<{ value: ThemePreference; label: string; title: string; iconKey: string; keywords: string[] }> = [
        { value: 'light', label: '浅色', title: '切换到浅色模式', iconKey: 'theme-light', keywords: ['浅色', '亮色', '日间', 'light', 'theme', '外观'] },
        { value: 'dark', label: '深色', title: '切换到深色模式', iconKey: 'theme-dark', keywords: ['深色', '暗色', '夜间', 'dark', 'theme', '外观'] },
        { value: 'system', label: '跟随系统', title: '外观跟随系统', iconKey: 'theme-system', keywords: ['系统', '自动', '跟随系统', 'system', 'auto', 'theme', '外观'] },
      ];
      for (const opt of themeOptions) {
        globalActions.push({
          id: `action:theme:${opt.value}`,
          group: '外观切换',
          title: opt.title,
          current: theme === opt.value,
          themeLabel: opt.label,
          iconKey: opt.iconKey,
          keywords: [...opt.keywords, '主题', '切换主题', 'appearance'],
          select: () => onThemeChange(opt.value),
        });
      }
    }

    if (historyControls.canBack) {
      globalActions.push({
        id: 'action:history-back',
        group: '导航控制',
        title: '返回上一页',
        shortcut: resolvePlatform() === 'mac' ? ['⌘', '['] : ['Alt', '←'],
        iconKey: 'history-back',
        keywords: ['后退', '上一页', '返回', 'back', 'history'],
        select: () => { stepHistory(-1); },
      });
    }
    if (historyControls.canForward) {
      globalActions.push({
        id: 'action:history-forward',
        group: '导航控制',
        title: '前进到下一页',
        shortcut: resolvePlatform() === 'mac' ? ['⌘', ']'] : ['Alt', '→'],
        iconKey: 'history-forward',
        keywords: ['前进', '下一页', 'forward', 'history'],
        select: () => { stepHistory(1); },
      });
    }
    if (onOpenUpdateDialog) {
      globalActions.push({
        id: 'action:check-update',
        group: '快捷操作',
        title: '检查软件更新',
        subtitle: '查看版本状态与更新日志',
        iconKey: 'update',
        keywords: ['更新', '版本', '升级', 'update', 'version', 'release'],
        select: onOpenUpdateDialog,
      });
    }

    const spaceEntries: PaletteActionEntry[] = [
      {
        id: 'space:desktop:all',
        group: '工作台空间',
        title: '项目空间',
        subtitle: workspaces.length ? `${workspaces.length} 个项目` : '管理本地与远程项目',
        current: location.level === 'desktop' && projectFilter === 'all',
        featured: true,
        iconKey: 'projects-all',
        keywords: ['项目空间', '全部项目', '桌面', '首页', 'desktop', 'projects', 'home'],
        select: () => openProjectFilter('all'),
      },
      {
        id: 'space:desktop:needs_you',
        group: '工作台空间',
        title: '待处理项目',
        subtitle: '聚焦需要你介入的项目与对话',
        badge: projectGroups.needs_you.length > 0 ? `${projectGroups.needs_you.length}` : undefined,
        badgeTone: projectGroups.needs_you.length > 0 ? 'needs_you' : undefined,
        current: location.level === 'desktop' && projectFilter === 'needs_you',
        iconKey: 'projects-needs-you',
        keywords: ['待处理', '待处理项目', '审批', 'needs', 'pending', 'inbox'],
        select: () => openProjectFilter('needs_you'),
      },
      {
        id: 'space:desktop:running',
        group: '工作台空间',
        title: '运行中的项目',
        subtitle: '查看正在执行智能体任务的项目',
        badge: projectGroups.running.length > 0 ? `${projectGroups.running.length}` : undefined,
        badgeTone: projectGroups.running.length > 0 ? 'running' : undefined,
        current: location.level === 'desktop' && projectFilter === 'running',
        iconKey: 'projects-running',
        keywords: ['运行中', '进行中', '运行中的项目', 'running', 'active'],
        select: () => openProjectFilter('running'),
      },
      {
        id: 'space:scratchpad',
        group: '工作台空间',
        title: '聊天空间',
        subtitle: scratchHistory.items.length ? `${scratchHistory.items.length} 段聊天` : '普通聊天和我的 Bot',
        current: location.level === 'scratchpad',
        featured: scratchHistory.items.length > 0,
        iconKey: 'scratchpad',
        keywords: ['聊天空间', '临时对话', '草稿纸', 'scratchpad', 'temporary'],
        select: () => void visit({ level: 'scratchpad' }),
      },
      {
        id: 'space:capabilities',
        group: '工作台空间',
        title: '能力中心',
        subtitle: '管理插件、计划任务、远程主机和移动端',
        current: location.level === 'capabilities',
        featured: true,
        iconKey: 'capabilities',
        keywords: ['能力中心', 'capabilities'],
        select: () => void visit({ level: 'capabilities', tab: 'plugins' }),
      },
      {
        id: 'space:settings',
        group: '工作台空间',
        title: '系统设置',
        subtitle: '管理应用偏好',
        shortcut: formatShortcutParts(shortcuts.settings),
        current: location.level === 'settings',
        featured: true,
        iconKey: 'settings',
        keywords: ['设置', '系统设置', '偏好', 'settings', 'preferences'],
        select: visitSettings,
      },
    ];

    const capabilityInfo: Record<string, { description: string; keywords: string[] }> = {
      plugins: { description: '浏览和安装插件', keywords: ['插件', '插件市场', '安装', 'plugins', 'marketplace'] },
      mcp: { description: '连接外部工具服务', keywords: ['MCP', '工具服务', '模型上下文协议', 'server', 'tools'] },
      skills: { description: '安装和管理智能体技能', keywords: ['技能', '技能仓库', 'skills'] },
      extensions: { description: '管理已安装的扩展', keywords: ['扩展', '扩展管理', 'extensions'] },
      schedule: { description: '按日期查看计划的执行时间', keywords: ['日程', '定时', '日历', '计划任务', 'schedule', 'cron'] },
      plans: { description: '创建定时任务，管理自动化计划', keywords: ['计划', '自动化', '全部计划', 'plans', 'automation'] },
      runs: { description: '查看计划的执行结果和日志', keywords: ['运行记录', '执行历史', '计划日志', 'runs', 'history'] },
      list: { description: '通过 SSH 连接到服务器', keywords: ['远程主机', 'SSH', '服务器', '主机管理', 'hosts', 'remote'] },
      workspaces: { description: '浏览远程主机上的文件和工作区', keywords: ['远程文件', '远程工作区', 'remote files', 'workspaces'] },
      tunnels: { description: '在本机访问远程服务', keywords: ['端口映射', '隧道', '转发', 'tunnels', 'port', 'forward'] },
      placements: { description: '查看远程主机上运行的任务', keywords: ['后台任务', '远程任务', 'placements', 'jobs'] },
      pairing: { description: '用手机扫描二维码连接这台电脑', keywords: ['扫码配对', '二维码', '手机配对', '远程控制', 'pairing', 'qr', 'mobile'] },
      devices: { description: '查看和管理已配对的手机', keywords: ['设备管理', '已配对设备', '手机端', 'devices', 'mobile'] },
    };

    const capabilityDefs: Array<{
      tab: 'plugins' | 'plans' | 'hosts' | 'mobile';
      groupLabel: string;
      items: readonly { id: string; label: string }[];
      iconMap: Record<string, string>;
    }> = [
      {
        tab: 'plugins',
        groupLabel: '能力扩展',
        items: pluginMenu,
        iconMap: { plugins: 'studio:plugins', mcp: 'studio:mcp', skills: 'studio:skills', extensions: 'studio:extensions' },
      },
      {
        tab: 'plans',
        groupLabel: '计划任务',
        items: [
          { id: 'schedule', label: '执行日程' },
          { id: 'plans', label: '全部计划' },
          { id: 'runs', label: '运行记录' },
        ],
        iconMap: { schedule: 'studio:schedule', plans: 'studio:plans', runs: 'studio:runs' },
      },
      {
        tab: 'hosts',
        groupLabel: '远程主机',
        items: hostsMenu,
        iconMap: { list: 'studio:hosts', workspaces: 'studio:files', tunnels: 'studio:ports', placements: 'studio:jobs' },
      },
      {
        tab: 'mobile',
        groupLabel: '移动端',
        items: mobileMenu,
        iconMap: { pairing: 'studio:pairing', devices: 'studio:devices' },
      },
    ];

    const capabilities: PaletteCapabilityEntry[] = capabilityDefs.flatMap(group => {
      const controller = capabilityPages[group.tab];
      return group.items.map(item => ({
        tab: group.tab,
        pageId: item.id,
        groupLabel: group.groupLabel,
        label: item.label,
        iconKey: group.iconMap[item.id] || 'capabilities',
        active: location.level === 'capabilities' && location.tab === group.tab && controller.value === item.id,
        ...(capabilityInfo[item.id] ?? { description: group.groupLabel, keywords: [] }),
        select: () => {
          void visit({ level: 'capabilities', tab: group.tab }, () => (controller.select as (value: string) => void)(item.id));
        },
      }));
    });

    const scratchDrafts = scratchHistory.items.map(item => ({
      id: item.id,
      title: item.title,
      active: location.level === 'scratchpad' && item.id === scratchHistory.active,
      select: () => openScratchpadAction(() => {
        scratchHistory.open(item.id);
        if (location.level !== 'scratchpad') void visit({ level: 'scratchpad' });
      }),
    }));

    const activeSettingsId = location.level === 'settings'
      ? settingsLinks.find(link => link.active)?.id
      : undefined;
    const settingsEntries = settingsPages.filter(page => page.id !== 'floating-workspace').map(page => ({
      id: page.id,
      group: page.group,
      label: page.label,
      description: page.description,
      keywords: page.keywords,
      active: activeSettingsId === page.id,
      select: async () => { if (await beforeLeave()) { onOpenSettings(page.id); } },
    }));

    return buildCommandPaletteItems({
      route: location,
      workspaces,
      threads,
      substateLabels: SUBSTATE_LABEL,
      recentBoardId: lastBoardRoute?.threadId,
      contextActions,
      globalActions,
      spaceEntries,
      capabilities,
      scratchDrafts,
      settings: settingsEntries,
      onOpenBoard: (cwd, threadId) => void visit({ level: 'board', cwd, threadId, tab: 'chat' }),
      onOpenProject: cwd => void visit({ level: 'project', cwd }),
    });
  }, [
    switcher,
    location,
    workspaces,
    threads,
    lastBoardRoute,
    needsYouCount,
    activeBoard,
    projectName,
    directory,
    filesOpen,
    studioTree,
    shortcuts,
    sidebar,
    sidebarCollapsed,
    theme,
    onThemeChange,
    onOpenUpdateDialog,
    historyControls,
    threadViews,
    stepHistory,
    projectFilter,
    projectGroups,
    scratchHistory,
    capabilityPages,
    settingsLinks,
    settingsOpen,
    onCloseSettings,
    onAddProject,
    onNewScratchpad,
    onOpenSettings,
    toggleFiles,
    toggleLeftSidebar,
    apps.snapshot.items, apps.windows, prefs.enabled, toolsAllowed, handleToggleWorkbench,
    workbenchOpen,
    toggleNeedsYou,
    visit,
    visitSettings,
  ]);

  const sidebarOpen = Boolean(sidebar) && !sidebarCollapsed;
  const studioFiles = useMemo(() => ({
    file: studioFile, consume: consumeStudioFile, setTreeControl, setThreadDirectory,
  }), [studioFile, consumeStudioFile]);
  const openProjectFile = useCallback((path: string, cwd?: string, source: 'workspace' | 'external' = 'workspace') => {
    if (route.level !== 'board' || route !== currentRoute.current) return;
    const root = cwd || route.cwd;
    // Markdown targets must still pass the main process's user-file checks, even inside the project.
    showFiles(root, source === 'workspace' ? workspaceFileTab(root, path) : {
      kind: 'file', source, cwd: root, path, title: path.split(/[\\/]/).pop() || path,
      id: JSON.stringify(['file', root, source, path]),
    });
  }, [route, showFiles]);
  const markdown = useContext(MarkdownActions);
  const boardMarkdown = useMemo(() => ({
    ...markdown,
    cwd: route.level === 'board' ? route.cwd : undefined,
    openFile: openProjectFile,
    openLocalFile: (path: string, cwd?: string) => openProjectFile(path, cwd, 'external'),
  }), [markdown, route, openProjectFile]);
  const inbox = <InboxButton needsYouCount={needsYouCount}
    needsYouActive={needsYouActive} onToggleNeedsYou={toggleNeedsYou} />;
  const controlCenterButton = (
    <button type="button" className="window-nav-btn cc-launcher" aria-label="控制中心" title="控制中心" data-control-toggle
      aria-haspopup="dialog" aria-expanded={controlCenterOpen} onClick={() => setControlCenterOpen(true)}>
      <SlidersHorizontal aria-hidden="true" />
    </button>
  );

  return (
    <div
      className="spatial-shell" data-tools={toolsAllowed || undefined}
      data-has-sidebar={sidebar ? 'true' : undefined}
      data-sidebar-closed={Boolean(sidebar) && sidebarCollapsed ? 'true' : undefined}
    >
      {handoff && <ExcerptDialog draft={handoff} workspaces={workspaces} excerpts={excerpts.current}
        onAddProject={onAddProject} onClose={() => setHandoff(undefined)} onStage={(cwd, text) => {
          if (handoff.target === 'chat') {
            setHandoff(undefined);
            onNewScratchpad(text);
          } else {
            void visit({ level: 'project', cwd }, () => {
              excerpts.current.set(cwd, text);
              setFocusChat(cwd);
              setHandoff(undefined);
            });
          }
        }} />}
      {sidebar && <StudioSidebar {...sidebar} collapsed={sidebarCollapsed} onCollapsedChange={closed => { void changeStudioPage('rail', () => setSidebarCollapsed(closed)); }}
        controlCenterButton={sidebarOpen && controlCenterButton}
        history={historyControls} toggleShortcut={shortcuts.toggleLeftSidebar} searchShortcut={shortcuts.palette} onOpenSearch={openGlobalSearch}
        onSelectSpace={target => {
          if (sameSpatialLocation(target, location)) cancelStudioPageTransition();
          else applyLocation(target);
        }} />}
      <div className="spatial-stage">
        <SpatialHeader sourceTitle={sourceTitle} route={location} projectName={projectName}
          switcher={switcher}
          onSwitch={setSwitcher}
          onBackToProjects={() => void visit({ level: 'desktop' })}
          inbox={inChat && workbenchOpen ? null : inbox}
          workbenchOpen={workbenchOpen}
          workbenchShortcut={formatShortcut(shortcuts.toggleToolWindow)}
          onToggleWorkbench={toolsAllowed ? handleToggleWorkbench : undefined}
          board={activeBoard}
          gitControls={threadViews?.remoteThread ? undefined : gitControls}
          showBrand={!sidebar}
          collapsedSidebar={Boolean(sidebar) && sidebarCollapsed}
          history={historyControls}
          actions={<>
            <StudioStatus onOpen={target => void visit(target)} active={inStudio} />
            {updateEntry}
          </>}
          globalActions={<>{!sidebarOpen && controlCenterButton}{headerGlobalActions}</>} />
        <ActivityStageProvider>
        <div className="spatial-workspace" data-page={location.level}>
          {/* Preserve terminal, board and editor state while the content area shows another page. */}
          <div className="spatial-base" hidden={projectHidden}>
            <div className="spatial-body" data-page={route.level}>
              <PageRegion>
                {(route.level === 'desktop' || route.level === 'project') && error && <div role="alert" className="spatial-error">
                  <span>{boardsReady ? '刷新失败，仍显示上次的内容' : '工作空间读取失败'} · {error}</span>
                  <button className="secondary-button" disabled={retrying} onClick={() => { setRetrying(true); void refresh(); }}>
                    {retrying ? '正在重试…' : '重试'}
                  </button>
                </div>}
                {route.level === 'project' && botError && <div role="alert" className="spatial-error">
                  <span>Bot 读取失败 · {botError}</span>
                  <button className="secondary-button" disabled={retryingBots}
                    onClick={() => { setRetryingBots(true); setBotReload(n => n + 1); }}>
                    {retryingBots ? '正在重试…' : '重试'}
                  </button>
                </div>}
                {route.level === 'desktop' && (
                  <DesktopFoldersView unavailable={unavailable} previews={previews} onDropFolder={onDropFolder} groups={projectGroups} art={covers} onEditCover={onEditCover} filter={projectFilter}
                    loading={loadingProjects} loadingBoards={loadingBoards}
                    onOpenProject={openProject}
                    onOpenBoard={(cwd, threadId) => void visit({ level: 'board', cwd, threadId, tab: 'chat' })}
                    onAddProject={onAddProject}
                    onDeleteProject={onRemoveProject ? async (ws) => {
                      await onRemoveProject(ws.cwd);
                      drafts.current.delete(ws.cwd);
                      excerpts.current.delete(ws.cwd);
                      if (lastBoardRoute?.cwd === ws.cwd) {
                        setLastBoardRoute(null);
                        writeLastBoardRoute(null);
                      }
                      if ('cwd' in currentRoute.current && currentRoute.current.cwd === ws.cwd) {
                        navigate({ level: 'desktop' });
                      }
                      await refresh();
                    } : undefined} />
                )}
                {route.level === 'project' && route.tab === 'code' && (
                  <Suspense fallback={<PageLoading>正在打开开发…</PageLoading>}>
                    <StudioFileContext.Provider value={studioFiles}>
                      <DevStudio key={route.cwd} cwd={route.cwd} project={route.cwd}
                        terminalRequest={terminalRequest} onTerminalRequestHandled={consumeRequest}
                        onBack={() => openProject(route.cwd)}
                        onDraft={text => {
                          const draft = drafts.current.get(route.cwd);
                          drafts.current.set(route.cwd, draft ? draft + '\n\n' + text : text);
                          void visit({ level: 'project', cwd: route.cwd }, () => setFocusChat(route.cwd));
                        }} />
                    </StudioFileContext.Provider>
                  </Suspense>
                )}
                {route.level === 'project' && !route.tab && !unavailable && (
                  <ProjectGalleryView key={route.cwd} previews={previews} parent={projectGroups.all.find(row => row.ws.cwd === route.cwd)?.parent} cover={covers.get(route.cwd)?.src} cwd={route.cwd} projectName={projectName || shortPath(route.cwd)}
                    threads={threads} bots={bots} loadingBoards={loadingBoards} drafts={drafts.current}
                    excerpts={excerpts.current} requestChat={focusChat === route.cwd} onChatFocused={() => setFocusChat(undefined)}
                    requestRoom={createRoom} onRequestHandled={consumeRequest}
                    onOpenBoard={threadId => void visit({ level: 'board', cwd: route.cwd, threadId, tab: 'chat' })}
                    onDeleteBoard={async (thread) => {
                      await window.piApi.teamThreadDelete(thread.id);
                      if (lastBoardRoute?.threadId === thread.id) {
                        setLastBoardRoute(null);
                        writeLastBoardRoute(null);
                      }
                      await refresh();
                    }}
                    onQuickCreate={async (input: TeamThreadCreateInput) => {
                      const revision = ++navigationRevision.current;
                      const created = await window.piApi.teamThreadCreate(route.cwd, input);
                      const board = 'thread' in created ? created.thread : created;
                      setThreads(all => all.some(item => item.id === board.id) ? all : [board, ...all]);
                      const draft = drafts.current.get(route.cwd);
                      if (!input.prompt && draft) {
                        appendThreadReference(board.id, draft);
                        drafts.current.delete(route.cwd);
                      }
                      void refresh();
                      if (currentRoute.current !== route || revision !== navigationRevision.current) return;
                      navigate({ level: 'board', cwd: route.cwd, threadId: board.id, tab: 'chat' }, board.id);
                    }} />
                )}
                {route.level === 'board' && (loadingBoards || destination !== route ? <PageLoading>正在打开记录…</PageLoading>
                  : !activeBoard ? <div role="alert" className="spatial-error">
                    <span>{error || '当前项目未找到这条记录。'}</span>
                    <button type="button" className="secondary-button" disabled={retrying}
                      onClick={() => { setRetrying(true); void refresh(); }}>重新读取</button>
                    <button type="button" className="secondary-button" onClick={() => openProject(route.cwd)}>返回项目</button>
                  </div>
                  : <Suspense fallback={<PageLoading>正在打开对话…</PageLoading>}>
                  <StudioFileContext.Provider value={studioFiles}>
                  <MarkdownActions.Provider value={boardMarkdown}>
                    <TeamCanvas key={route.threadId}
                      onNavigate={handleTeamRouteBridge} onOpenSettings={onOpenSettings}
                      conversationRequest={conversationRequest}
                      onVisibleThread={setVisibleThread}
                      terminalRequest={terminalRequest} onTerminalRequestHandled={consumeRequest}
                      onOpenFile={openProjectFile}
                      route={{ view: 'thread', cwd: route.cwd, threadId: route.threadId, tab: route.tab || 'chat' }} />
                  </MarkdownActions.Provider>
                  </StudioFileContext.Provider>
                </Suspense>)}
                {route.level === 'capabilities' && (
                  <CapabilitiesHub navigation={navigation}>
                    <Suspense fallback={<PageLoading>正在打开能力中心…</PageLoading>}>
                      {route.tab === 'plugins' && renderPluginsHub(id => apps.launch(id))}
                      {route.tab === 'plans' && renderPlans()}
                      {route.tab === 'hosts' && renderHosts()}
                      {route.tab === 'mobile' && renderMobile()}
                    </Suspense>
                  </CapabilitiesHub>
                )}
              </PageRegion>
            </div>
            {fileRoot && !threadViews?.remoteThread && previousPage.current === pageKey && 'cwd' in location && 'cwd' in route && <Suspense fallback={null}>
              <ProjectFiles key={fileRoot} cwd={fileRoot} request={fileRequest} consume={setFileRequest}
                onStudio={path => {
                  void visit({ ...route, tab: 'code' }, () => {
                    setStudioFile({ cwd: fileRoot, path });
                    setFileRoot(undefined);
                    setWorkbenchOpen?.(false);
                  });
                }}
                onClose={() => setFileRoot(undefined)} />
            </Suspense>}
          </div>
          {children}
          <ActivityStage ownerKey={inChat ? toolKey : undefined} state={toolsAllowed ? toolHostState : null} />
        </div>
        </ActivityStageProvider>
        <PanelOutlet source={sourceTitle} railOpen={Boolean(sidebar) && !sidebarCollapsed}>
          <RightWorkbench inbox={inChat && workbenchOpen ? inbox : null} apps={apps} inChat={inChat} toolsAllowed={toolsAllowed} ownerKey={toolKey}
            cwd={toolsFallbackCwd} onOpenFiles={location.level === 'board' ? openFiles : undefined}
          />
        </PanelOutlet>
      </div>
      <ControlCenter open={controlCenterOpen} setOpen={setControlCenterOpen}
        apps={apps} toolsAllowed={prefs.enabled} placements={placements} extensions={toolsExtensions}
        cwd={'cwd' in location ? location.cwd : undefined} workspace={activeWorkspaceCwd}
        onOpenRemoteControl={onOpenRemoteControl} onOpenPluginsHub={onOpenPluginsHub} pageKey={pageKey} />
      {switcher && <SpatialQuickDrawer key={switcher} mode={switcher} route={location} workspaces={workspaces} threads={threads}
        paletteItems={paletteItems}
        onClose={() => setSwitcher(null)} onNavigate={visit} />}
      {apps.transfer && <DestinationPicker threads={threads.filter(t => !t.deliveryOrigin)} transfer={apps.transfer}
        cancel={() => apps.setTransfer(undefined)} select={next => {
          const { text } = apps.transfer!;
          apps.setTransfer(undefined);
          void visit(next, () => {
            if (text && next.level === 'board') appendThreadReference(next.threadId, text);
            if (text && next.level === 'scratchpad' && scratchHistory.active) appendTemporaryReference(scratchHistory.active, text);
          }, next.level === 'board' ? next.threadId : undefined);
        }} />}
      {needsYouOpen && <NeedsYouModal onClose={() => setNeedsYouOpen(false)} confirmations={confirmations}
        onOpenConfirmation={request => {
          const owner = request.owner;
          if (!owner) return;
          if (owner.key.startsWith('temporary:')) {
            void visit({ level: 'scratchpad' }, () => {
              scratchHistory.open(owner.key.slice('temporary:'.length));
              locate({ key: owner.key, requestId: request.id });
            });
          } else if (owner.key.startsWith('thread:') && owner.cwd) {
            openInboxThread(owner.cwd, owner.key.slice('thread:'.length), 'chat', { requestId: request.id });
          }
        }}
        onOpenBoard={(cwd, threadId, tab, eventId) => openInboxThread(cwd, threadId, tab, eventId ? { eventId } : undefined)}
        onChanged={refresh} />}
    </div>
  );
}
