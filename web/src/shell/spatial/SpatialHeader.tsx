import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePanelNavigation } from '../../shared/ui/PanelDock';
import { ChevronLeft, ChevronRight, CodeXml, FileCode2, Inbox, LayoutDashboard, PanelLeft, PanelRight, SquareKanban } from 'lucide-react';
import type { StudioTreeControl } from '../../features/dev-studio/StudioStatus';
import type { SwitchMode } from './SpatialQuickDrawer';
import type { SidebarHistoryControls } from './StudioSidebar';
import { ChatSpaceHeader } from '../../features/temporary-chat/ChatSpace';
import { WindowBrand } from '../../shared/ui/WindowBrand';
import type { TeamThread } from '../../types/team';
import { boardTabIndex, type BoardRoute, type SpatialLocation, type SpatialRoute } from './spatial-types';

type ThreadPrimary = {
  threadId: string;
  remoteThread?: TeamThread;
  taskBoard: boolean;
  taskCount: number;
  selected: boolean;
  open: () => void;
  openBoard?: () => void;
  history?: SidebarHistoryControls;
};

type SpatialHeaderSlots = {
  primary: ThreadPrimary | null;
  setPrimary: (primary: ThreadPrimary | null) => void;
  titleEditor: HTMLElement | null;
  setTitleEditor: (node: HTMLElement | null) => void;
  left: HTMLElement | null;
  right: HTMLElement | null;
  teamRail: HTMLElement | null;
  setTeamRail: (node: HTMLElement | null) => void;
  setLeft: (node: HTMLElement | null) => void;
  setRight: (node: HTMLElement | null) => void;
};

const SpatialHeaderSlotsContext = createContext<SpatialHeaderSlots | null>(null);

export function SpatialHeaderSlotsProvider({ children }: { children: ReactNode }) {
  const [titleEditor, setTitleEditor] = useState<HTMLElement | null>(null);
  const [left, setLeft] = useState<HTMLElement | null>(null);
  const [right, setRight] = useState<HTMLElement | null>(null);
  const [teamRail, setTeamRail] = useState<HTMLElement | null>(null);
  const [primary, setPrimary] = useState<ThreadPrimary | null>(null);
  const value = useMemo(() => ({ titleEditor, setTitleEditor, left, right, setLeft, setRight, teamRail, setTeamRail, primary, setPrimary }),
    [titleEditor, left, right, teamRail, primary]);
  return (
    <SpatialHeaderSlotsContext.Provider value={value}>
      {children}
    </SpatialHeaderSlotsContext.Provider>
  );
}

export function useSpatialHeaderSlots() {
  return useContext(SpatialHeaderSlotsContext);
}

type SpatialHeaderProps = {
  route: SpatialLocation;
  sourceTitle?: string;
  projectName?: string;
  inbox: ReactNode;
  switcher: SwitchMode | null;
  onSwitch: (mode: SwitchMode) => void;
  onBackToProjects: () => void;
  workbenchOpen?: boolean;
  workbenchShortcut?: string;
  onToggleWorkbench?: () => void;
  board?: TeamThread;
  gitControls?: ReactNode;
  showBrand?: boolean;
  collapsedSidebar?: boolean;
  history?: SidebarHistoryControls;
  actions?: ReactNode;
  globalActions?: ReactNode;
};

const views = [
  ['chat', '任务看板', SquareKanban],
  ['board', '画板', LayoutDashboard],
  ['code', '开发', CodeXml],
  ['diff', '变更', FileCode2],
] as const;

export function InboxButton({ needsYouCount, needsYouActive, onToggleNeedsYou }:
  { needsYouCount: number; needsYouActive: boolean; onToggleNeedsYou: () => void }) {
  return <button
    type="button"
    className={'window-nav-btn spatial-inbox-btn' + (needsYouCount ? ' is-attention' : '')}
    aria-expanded={needsYouActive}
    onClick={onToggleNeedsYou}
    title={needsYouCount ? `待处理事项（${needsYouCount}）` : '待处理事项'}
    aria-label={needsYouCount ? `待处理事项 ${needsYouCount}` : '待处理事项'}
  >
    <Inbox size={16} aria-hidden="true" />
    {needsYouCount > 0 && <b aria-hidden="true">{needsYouCount > 99 ? '99+' : needsYouCount}</b>}
  </button>;
}

export function SpatialHeader({ route, sourceTitle, projectName, inbox, switcher,
  onSwitch, onBackToProjects, workbenchOpen = false, workbenchShortcut, onToggleWorkbench,
  board, gitControls, showBrand = true, collapsedSidebar = false, history, actions, globalActions }: SpatialHeaderProps) {
  const { sourceActions } = usePanelNavigation();
  const headerSlots = useSpatialHeaderSlots();
  const [chatActions, setChatActions] = useState<HTMLDivElement | null>(null);
  const inBoard = route.level === 'board';
  const inProject = route.level === 'project' || inBoard;
  const workbenchAction = '展开右侧面板';
  const workbenchToggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!workbenchOpen && document.activeElement?.closest('.rw-frame[hidden]')) {
      const trigger = workbenchToggle.current ?? headerSlots?.right?.querySelector<HTMLButtonElement>('.t2-summary-trigger');
      trigger?.focus({ preventScroll: true });
    }
  }, [workbenchOpen, headerSlots?.right]);
  const workbenchTitle = workbenchShortcut ? `${workbenchAction} ${workbenchShortcut}` : workbenchAction;
  const tools = (
    <div className="spatial-header-right">
      {route.level === 'scratchpad' && <div className="spatial-header-slot is-right" ref={setChatActions} />}
      {inBoard && headerSlots && <div className="spatial-header-slot is-right" ref={headerSlots.setRight} />}
      {actions && <div className="spatial-header-page-actions">{actions}</div>}
      <div className="spatial-header-global">
        {globalActions}
        {inbox}
        {!workbenchOpen && onToggleWorkbench && (
          <button
            type="button"
            ref={workbenchToggle}
            className="window-nav-btn spatial-workbench-btn"
            aria-expanded={workbenchOpen}
            onClick={onToggleWorkbench}
            title={workbenchTitle}
            aria-label={workbenchAction}
          >
            <PanelRight size={16} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
  const project = 'cwd' in route ? projectName || route.cwd.split(/[/\\]/).filter(Boolean).pop() || route.cwd : '';
  return (
    <header className="spatial-header" data-collapsed-sidebar={collapsedSidebar ? 'true' : undefined}>
      <nav className="spatial-header-left" aria-label="空间导航">
        {showBrand && history && (
          <div className="spatial-header-history">
            <button
              type="button"
              className="window-nav-btn spatial-header-nav-btn"
              aria-label="后退"
              title="后退"
              disabled={!history.canBack}
              onClick={history.onBack}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <button
              type="button"
              className="window-nav-btn spatial-header-nav-btn"
              aria-label="前进"
              title="前进"
              disabled={!history.canForward}
              onClick={history.onForward}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        )}
        {showBrand && <WindowBrand compact={inProject} />}

        {!inProject && (route.level === 'scratchpad' ? <ChatSpaceHeader actionsTarget={chatActions} /> : <strong className="studio-panel-source-title">{sourceTitle}</strong>)}
        {inProject && (
          <>
            {(showBrand || collapsedSidebar) && <span className="spatial-header-divider" aria-hidden="true" />}
            {route.level === 'project' && (
              <>
                <button type="button" className="spatial-crumb spatial-projects-home"
                  aria-label="返回项目空间" onClick={onBackToProjects}>
                  项目空间
                </button>
                <span className="spatial-header-slash" aria-hidden="true">/</span>
              </>
            )}
            <button
              type="button"
              className="spatial-crumb spatial-projects-switch"
              aria-current={inBoard ? undefined : 'page'}
              title={'切换项目 · ' + project}
              aria-expanded={switcher === 'projects'}
              aria-haspopup="dialog"
              onClick={() => onSwitch('projects')}
            >
              <span>{project}</span>
            </button>

            {inBoard && (
              <>
                <span className="spatial-header-slash" aria-hidden="true">/</span>
                <div className="spatial-board-title" ref={headerSlots?.setTitleEditor}>
                  <button
                    type="button"
                    title={board?.title ? '切换工作空间 · ' + board.title : '切换工作空间'}
                    className="spatial-crumb spatial-boards-switch"
                    aria-current="page"
                    aria-expanded={switcher === 'boards'}
                    aria-haspopup="dialog"
                    onClick={() => onSwitch('boards')}
                  >
                    <span>{board ? board.title : '工作空间'}</span>
                  </button>
                </div>
              </>
            )}
            {gitControls}
            {inBoard && headerSlots && <div className="spatial-header-slot is-left" ref={headerSlots.setLeft} />}
          </>
        )}
      </nav>
      {sourceActions ? createPortal(tools, sourceActions) : tools}
    </header>
  );
}

export function BoardViews({ route, board, studioTree, onNavigate }: {
  route: BoardRoute;
  studioTree?: StudioTreeControl | null;
  board?: TeamThread;
  onNavigate: (route: SpatialRoute) => void;
}) {
  const hasChanges = board && board.changedFiles > 0;
  const slots = useSpatialHeaderSlots();
  const primary = slots?.primary?.threadId === route.threadId ? slots.primary : null;
  const taskBoard = primary?.taskBoard ?? board?.roomId === route.threadId;
  const sharedBoard = primary ? !!primary.openBoard : board?.roomId === route.threadId;
  const active = route.tab || 'chat';
  // The member list owns conversation selection. The historical "chat" tab
  // is only a view button when this thread also has a task board.
  const visible = views.filter(([tab]) => {
    if (tab === 'chat') return taskBoard;
    if (tab === 'board') return sharedBoard;
    return tab !== 'diff' || !primary?.remoteThread;
  });
  const tabStop = visible.some(([tab]) => tab === active && (tab !== 'chat' || primary)) ? active : 'code';
  return <>
    <div className="t2-thread-tabs" role="tablist" aria-orientation="vertical" aria-label="工作空间视图"
    data-view={active} onKeyDown={event => {
      const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const index = tabs.indexOf(event.target as HTMLButtonElement);
      const next = boardTabIndex(event.nativeEvent, index, tabs.length);
      if (next === null) return;
      event.preventDefault();
      tabs[next].focus();
      tabs[next].click();
    }}>
    {visible.map(([tab, label, Icon]) => {
      const isTasks = tab === 'chat';
      const count = isTasks ? primary?.taskCount : 0;
      const current = tab === active;
      const selected = current && (!isTasks || !!primary?.selected);
      const changed = tab === 'diff' && hasChanges;
      const tree = selected && tab === 'code' ? studioTree : null;
      return <button type="button" key={tab} role="tab" aria-selected={selected} aria-label={label}
        aria-description={count ? count + ' 项未结束' : undefined}
        aria-expanded={tree?.open}
        title={tree ? (tree.open ? '收起项目文件' : '展开项目文件')
          : changed ? label + '  +' + board.addedLines + ' −' + board.removedLines : undefined}
        tabIndex={tab === tabStop ? 0 : -1} data-changed={changed || undefined}
        disabled={isTasks && !primary}
        onClick={() => {
          if (tree) return tree.toggle();
          if (tab === 'chat') primary?.open();
          if (tab === 'board') primary?.openBoard?.();
          if (!current) onNavigate({ ...route, tab });
        }}>
        <Icon size={15} /><span>{label}</span>
        {!!count && <span className="thread-task-count" aria-hidden="true">{count}</span>}
        {tree && <PanelLeft className="studio-tree-toggle-icon" aria-hidden="true" />}
      </button>;
    })}
  </div><div className="team-rail-host" ref={slots?.setTeamRail} /></>;
}
