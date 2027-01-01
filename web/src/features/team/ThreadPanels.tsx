import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Folder } from 'lucide-react';
import { PanelScopeContext, usePanelNavigation } from '../../shared/ui/PanelDock';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { createPortal } from 'react-dom';
import { PopoverSurface } from '../../shared/ui/PopoverSurface';
import { usePopoverDismiss } from '../../shared/ui/usePopoverDismiss';
import { readPopoverSpacing } from '../../shared/ui/spacing';
import { SummaryContents, ThreadSummary, type ThreadSummaryPage, type ThreadSummaryProps } from './ThreadSummary';
import { TeamThreadTodoDrawer } from './TeamThreadTodoDrawer';
import { ThreadCalls } from './ThreadCalls';
import { RoleMemoryPanel } from './RoleMemoryPanel';
import { hasProjectMemory } from './thread-memory';
import { threadIdentity, useThreadIdentityActions } from './ThreadIdentity';
import { TeamTurnRequestsDrawer, type TeamTurnRequestTarget } from './TeamTurnRequestsDialog';
import { DirectSubagentView } from './DirectSubagents';
import type { BoardInspection } from './BoardInspection';
import { deliveryAgents } from './thread-summary';
import { type Inspection, nextInspection } from './thread-inspection';

type Page = ThreadSummaryPage | 'calls' | 'todo' | 'location' | 'turn' | 'inspection';
type OwnerTabs = {
  pages: Page[];
  history?: number;
  turn?: TeamTurnRequestTarget;
  agentId?: string;
  processId?: string;
  path?: Inspection[];
};
type Target = { owner: string; page: Page };
const initial: OwnerTabs = { pages: ['summary'] };

// Member panes stay mounted for scroll, filters and expanded details. Only
// their current owner's tabs participate in the workbench and its close menu.
export function useThreadPanels(owner: string) {
  const dock = usePanelNavigation();
  const [tabs, setTabs] = useState<Record<string, OwnerTabs>>({});
  const [anchor, setAnchor] = useState<HTMLElement>();
  const [memory, setMemory] = useState<string>();
  const [requested, setRequested] = useState<Target>();
  const remembered = useRef(new Map<string, string>());
  const current = dock.entries.find(entry => entry.id === dock.activeTabId);
  const previous = current?.scope;
  const summaryActive = dock.open && previous?.page === 'summary';
  const pages = (tabs[owner] ?? initial).pages;
  const canPreview = dock.open && !summaryActive && !dock.fullscreen && pages.includes('summary');
  useLayoutEffect(() => setAnchor(undefined), [owner, dock.activeTabId, canPreview]);
  const selected = requested?.owner === owner ? requested.page
    : previous?.owner === owner ? previous.page
    : previous || !dock.activeTabId ? remembered.current.get(owner) ?? pages[0] : undefined;
  useLayoutEffect(() => {
    if (memory && memory !== owner) setMemory(undefined);
    if (requested) {
      if (owner !== requested.owner) { setRequested(undefined); return; }
      const entry = dock.entries.find(item => item.scope?.owner === owner && item.scope.page === requested.page);
      if (!entry) return;
      dock.activateTab?.(entry.id);
      setRequested(undefined);
      return;
    }
    if (previous?.owner === owner) remembered.current.set(owner, previous.page);
  }, [owner, requested, memory, previous, dock.entries, dock.activateTab]);

  const open = useCallback((target: string, page: Page | 'memory', option?: 'history' | TeamTurnRequestTarget,
    selection?: { agentId?: string; processId?: string; inspect?: Inspection; nested?: boolean }) => {
    setAnchor(undefined);
    if (page === 'memory') { setMemory(target); return; }
    setTabs(all => {
      const prior = all[target] ?? initial;
      const pages = prior.pages.includes(page) ? prior.pages : [...prior.pages, page];
      return { ...all, [target]: { ...prior, pages,
        ...(page === 'agents' && { agentId: selection?.agentId }),
        ...(page === 'process' && { processId: selection?.processId }),
        ...(selection?.inspect && { path: nextInspection(prior.path, selection.inspect, selection.nested) }),
        ...(option === 'history' ? { history: (prior.history ?? 0) + 1 } : option ? { turn: option } : {}),
      } };
    });
    setRequested({ owner: target, page });
  }, []);
  const inspect = useCallback((target: string, item: Inspection, nested = false) => {
    open(target, 'inspection', undefined, { inspect: item, nested });
  }, [open]);
  const openAgent = useCallback((target: string, agentId?: string) => {
    open(target, 'agents', undefined, { agentId });
  }, [open]);
  const close = useCallback((target: string, page: Page) => {
    setTabs(all => {
      const prior = all[target] ?? initial;
      return { ...all, [target]: { ...prior, pages: prior.pages.filter(p => p !== page),
        ...(page === 'inspection' && { path: undefined }), ...(page === 'agents' && { agentId: undefined }),
        ...(page === 'process' && { processId: undefined }),
        ...(page === 'todo' && { history: undefined }), ...(page === 'turn' && { turn: undefined }) } };
    });
  }, []);
  const closePreview = useCallback(() => setAnchor(undefined), []);
  return {
    anchor, closePreview, owner, selected, tabs, open, close, inspect, openAgent, memory, closeMemory: () => setMemory(undefined),
    summaryActive, canPreview, toggle: (trigger: HTMLElement) => {
      if (summaryActive) dock.setOpen?.(false);
      else if (canPreview) setAnchor(anchor ? undefined : trigger);
      else open(owner, 'summary');
    },
  };
}

export type ThreadPanelState = ReturnType<typeof useThreadPanels>;
type Props = Omit<ThreadSummaryProps, 'onOpen' | 'onClose' | 'page'> & {
  owner: string;
  panels: ThreadPanelState;
  onTeam?: () => void;
  renderWorker?: (id: string, onBack: () => void, batchId?: string) => ReactNode;
};
function ThreadLocation({ thread, detail, onClose }: Pick<ThreadSummaryProps, 'thread' | 'detail' | 'onClose'>) {
  const identity = threadIdentity(thread, detail?.runtimeLocation);
  const items = useThreadIdentityActions(identity);
  return <SideDrawer label="工作目录" layout="list" icon={Folder} onClose={onClose}>
    <div className="panel-body-scroll thread-location">
      <section className="panel-block panel-list">
        <h3 className="panel-block-title">{identity.hint}</h3>
        {items.map(({ label, description, run, icon: Icon }) =>
          <button type="button" key={label} onClick={run}>
            {Icon && <Icon aria-hidden />}<span>{label}<small>{description}</small></span>
          </button>)}
      </section>
    </div>
  </SideDrawer>;
}

function SummaryPreview({ anchor, ...props }: ThreadSummaryProps & { anchor: HTMLElement }) {
  const trigger = useRef(anchor);
  const preview = useRef<HTMLDivElement>(null);
  usePopoverDismiss(true, props.onClose, trigger, preview);
  useLayoutEffect(() => {
    const surface = preview.current!;
    const { gap, inset } = readPopoverSpacing();
    const rect = anchor.getBoundingClientRect();
    surface.style.top = rect.bottom + gap + 'px';
    surface.style.right = Math.max(inset, Math.min(innerWidth - rect.right, innerWidth - surface.offsetWidth - inset)) + 'px';
    surface.focus({ preventScroll: true });
    window.addEventListener('resize', props.onClose);
    return () => window.removeEventListener('resize', props.onClose);
  }, [anchor, props.onClose]);
  return createPortal(<PopoverSurface ref={preview} topLayer role="dialog" tabIndex={-1} aria-label="摘要速览"
    className="thread-summary-preview" onClick={event => {
      if ((event.target as Element).closest('button')) props.onClose();
    }}>
    <div className="thread-summary-scroll"><SummaryContents {...props} active /></div>
  </PopoverSurface>, document.body);
}

export function ThreadPanels({ owner, panels, onTeam, renderWorker, ...props }: Props) {
  const { thread, detail, people, todo } = props;
  const person = people.get(thread.id);
  const active = owner === panels.owner;
  const saved = panels.tabs[owner];
  const { pages, history, turn, processId, agentId } = saved ?? initial;
  const inspect = (item: BoardInspection) => panels.inspect(owner, item);
  const summary = {
    ...props, processId,
    onOpenProcess: (id: string) => panels.open(owner, 'process', undefined, { processId: id }),
    onInspectAgent: (id: string) => panels.openAgent(owner, id),
    onInspectTask: (taskId: string) => {
      const task = detail?.roomBoard?.tasks.find(t => t.id === taskId);
      if (task) inspect({ kind: 'task', taskId, memberId: task.memberId });
    },
    onInspectDelivery: (batchId: string) => inspect({ kind: 'delivery', batchId }),
  };
  function agentView(id: string) {
    const back = () => panels.openAgent(owner);
    const run = props.runs?.find(item => item.id === id);
    if (run) return <DirectSubagentView item={run} onBack={back} onOpenFile={props.onOpenFile} />;
    if (props.workers?.some(worker => worker.id === id)) return renderWorker?.(id, back);
    const task = deliveryAgents(thread.id, detail?.deliveryBatches).find(item => item.id === id);
    if (task) return renderWorker?.(id, back, task.batchId);
    return <div className="thread-summary-scroll" role="status">子智能体记录不可用
      <button className="text-button" type="button" onClick={back}>返回子智能体列表</button></div>;
  }
  const onOpen: ThreadSummaryProps['onOpen'] = next => next === 'team' ? onTeam?.() : panels.open(owner, next);
  return <>
    {active && panels.anchor && <SummaryPreview anchor={panels.anchor} {...summary} page="summary"
      onOpen={onOpen} onClose={panels.closePreview} />}
    {active && owner === panels.memory && hasProjectMemory(thread) && <RoleMemoryPanel
      threadId={thread.id} roleAvatarId={person?.avatarId} initialPending={!!detail?.memoryPending?.length}
      onClose={panels.closeMemory} onLocate={props.onLocate} />}
    {pages.map(page => {
      // Task and delivery ownership stays with the workspace, even in a member pane.
      if (page === 'inspection') return null;
      const onClose = () => panels.close(owner, page);
      return <PanelScopeContext.Provider key={page} value={{
        owner, page, visible: active, selected: panels.selected === page,
      }}>
        {page === 'todo' ? <TeamThreadTodoDrawer threadTitle={thread.title} member={person}
          todoState={todo} historyRequest={history} onClose={onClose} />
          : page === 'calls' ? <ThreadCalls thread={thread} events={detail?.events || []} people={people} onClose={onClose} />
          : page === 'turn' ? <TeamTurnRequestsDrawer key={turn?.eventId} target={turn ?? null} onClose={onClose} />
          : page === 'location' ? <ThreadLocation thread={thread} detail={detail} onClose={onClose} />
          : <ThreadSummary {...summary} page={page} onClose={onClose}
              agentDetail={page === 'agents' && agentId ? agentView(agentId) : undefined}
              onOpen={onOpen} />}
      </PanelScopeContext.Provider>;
    })}
  </>;
}
