import type { TeamThread, TeamThreadDetail } from '../../types/team';
import type { BoardSession } from '../board/space/board-session';
import type { useDirectSubagents } from './DirectSubagents';
import { ThreadProcessDetail, ThreadProcesses } from './ThreadProcesses';
import type { TeamParticipants } from './member-identity';
import { collaborationMemberState, pendingDecisionLabel, type projectRounds } from './thread-rounds';
import type { ThreadTodoState } from './useThreadTodo';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import {
  Activity, Bot, ChevronRight, CircleAlert, FileCode2, FileDiff, Files, FileText, Folder, Image, ListChecks,
  MessageSquare, NotebookPen, Quote, Route, SquareTerminal, StickyNote,
} from 'lucide-react';
import { memo, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { SurfaceActiveContext, useSurfaceActive } from '../../shared/lib/surface-visibility';
import { PanelScopeContext, usePanelNavigation } from '../../shared/ui/PanelDock';
import { LoadingState } from '../../shared/ui/LoadingState';
import { BranchIcon, MemoryIcon, SummaryIcon } from '../../shared/ui/studio-icons';
import { useConfirmationInbox } from '../permissions/ConversationConfirmations';
import { duration, hasEnded, liveDuration } from '../subagents/subagent-display';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META } from './TeamEngineBadge';
import { ThreadSummaryChanges } from './ThreadSummaryChanges';
import { deliveryBoardLanes, deliveryGoalTitle } from './thread-task-board';
import { deliveryStageLabel } from './TeamDeliveryBatches';
import { threadIdentity } from './ThreadIdentity';
import { hasProjectMemory } from './thread-memory';
import { deliveryAgents, summaryCalls, summaryCards, summaryEdits, summaryReview, summaryTasks } from './thread-summary';
import { currentRoomReview, memberReviewLabel } from './room-review';
import { threadSources } from './thread-sources';
import { pendingTool } from './board-pending';
import { isRemoteThread } from './remote-member';
import { DISPLAY_STATE_LABEL, formatRelativeTime, roomIdleLabel, SUBSTATE_LABEL, workspaceLabel } from './team-display';
import './styles/thread-summary.css';

const pages = {
  summary: { label: '摘要', icon: SummaryIcon },
  agents: { label: '子智能体', icon: Bot },
  process: { label: '后台进程', icon: SquareTerminal },
  changes: { label: '变更', icon: FileDiff },
  sources: { label: '来源', icon: Files },
};

export type ThreadSummaryPage = keyof typeof pages;
type Runs = ReturnType<typeof useDirectSubagents>['items'];
export type ThreadSummaryProps = {
  page: ThreadSummaryPage;
  thread: TeamThread;
  threadName?: string;
  detail?: TeamThreadDetail | null;
  people: TeamParticipants;
  cwd: string;
  transcript: ReturnType<typeof projectRounds>;
  todo: ThreadTodoState;
  changedFiles?: number;
  runs?: Runs;
  workers?: TeamThread[];
  agentDetail?: ReactNode;
  processId?: string;
  readOnly?: boolean;
  onOpenProcess?: (id: string) => void;
  onInspectAgent?: (id: string) => void;
  onInspectTask?: (id: string) => void;
  onInspectDelivery?: (id: string) => void;
  scope?: 'tasks' | 'board';
  board?: BoardSession;
  onOpenCard?: (cardId: string) => void;
  onOpenFile?: (path: string, cwd?: string) => void;
  onOpen: (page: ThreadSummaryPage | 'todo' | 'calls' | 'memory' | 'team') => void;
  onMember?: (id: string, answerId?: string, taskId?: string) => void;
  onLocate: (eventId: string) => void;
  onPending?: () => void;
  onReview?: () => void;
  onDiscard?: () => void;
  onClose: () => void;
};

function Row({ icon, label, note, value, onClick, muted }: {
  icon: ReactNode; label: string; note?: string; value?: string; onClick?: () => void; muted?: boolean;
}) {
  const content = <>
    {icon}
    <span className="summary-text"><span data-hint-text="">{label}</span>
      {note && <span data-hint-text="">{note}</span>}
    </span>
    {value && <small data-hint-text="">{value}</small>}
    {onClick && <ChevronRight aria-hidden />}
  </>;
  return onClick ? <button type="button" className="summary-row" data-muted={muted || undefined} data-overflow-hint="fields"
    onClick={onClick}>{content}</button>
    : <div className="summary-row" data-overflow-hint="fields">{content}</div>;
}

function ViewAll({ count, onClick }: { count: number; onClick: () => void }) {
  return <Row muted icon={<Route aria-hidden />} label="查看全部" value={count + ' 项'} onClick={onClick} />;
}

type Source = ReturnType<typeof threadSources>[number];
const sourceIcons = { image: Image, attachment: FileText, file: FileCode2, folder: Folder, quote: Quote };

function SourceMark({ threadId, source, preview }: { threadId: string; source: Source; preview: boolean }) {
  const { image } = source;
  const visible = useSurfaceActive();
  const [src, setSrc] = useState<string | null>();
  useEffect(() => {
    if (!visible || !preview || !image || src !== undefined) return;
    let live = true;
    void window.piApi.teamThreadImage(threadId, image).catch(() => null).then(url => { if (live) setSrc(url); });
    return () => { live = false; };
  }, [visible, preview, threadId, image?.assetId, image?.eventId, src]);
  const Icon = sourceIcons[source.kind];
  return src ? <img className="summary-thumbnail" src={src} alt="" /> : <Icon aria-hidden />;
}

function Sources({ thread, transcript, cwd, onLocate, onOpen, page }: ThreadSummaryProps) {
  const sources = useMemo(() => threadSources(transcript, cwd), [transcript, cwd]);
  const preview = page === 'summary';
  if (!sources.length) return preview ? null : <p role="status">暂无来源</p>;
  return <section className="panel-block panel-list">
    <h3 className="panel-block-title">{preview ? '来源' : '对话来源 · ' + sources.length}</h3>
    {(preview ? sources.slice(0, 3) : sources).map((source, index) => {
      const id = JSON.stringify([thread.id, source.eventId, source.image, index]);
      return <Row key={id} icon={<SourceMark threadId={thread.id} source={source} preview={index < 3} />}
        label={source.label} muted={preview} note={preview ? undefined : source.directory} value={preview ? undefined : '第 ' + source.round + ' 轮'}
        onClick={() => onLocate(source.eventId)} />;
    })}
    {preview && <ViewAll count={sources.length} onClick={() => onOpen('sources')} />}
  </section>;
}

const paused = () => () => {};

function BoardOverview({ board, page, onOpenCard, onOpen }: ThreadSummaryProps & { board: BoardSession }) {
  const visible = useSurfaceActive();
  const { doc } = useSyncExternalStore(visible ? board.subscribe : paused, board.snapshot);
  const { selected, cards, total } = summaryCards(doc);
  const preview = page === 'summary';
  if (!total) return <p role="status">画板上还没有卡片</p>;
  const kinds = { source: '来源', answer: '问答', note: '笔记', draft: '草稿' };
  const icons = { source: Files, answer: MessageSquare, note: StickyNote, draft: NotebookPen };
  const items = (rows: typeof cards) => rows.map(card => {
    const Icon = icons[card.kind];
    return <Row key={card.id} icon={<Icon aria-hidden />} label={card.title || card.source?.title || kinds[card.kind]}
      value={kinds[card.kind]} onClick={onOpenCard && (() => onOpenCard(card.id))} />;
  });
  return <>
    {!!selected.length && <section className="panel-block panel-list"><h3 className="panel-block-title">已选中 · {selected.length}</h3>{items(preview ? selected.slice(0, 3) : selected)}</section>}
    {!!cards.length && <section className="panel-block panel-list"><h3 className="panel-block-title">{selected.length ? '其他卡片' : '画板卡片'} · {cards.length}</h3>
      {items(preview ? cards.slice(0, 5) : cards)}
    </section>}
    {preview && (cards.length > 5 || selected.length > 3) && <ViewAll count={total} onClick={() => onOpen('sources')} />}
  </>;
}

function stateLabel(member: TeamThread) {
  return roomIdleLabel(member) || SUBSTATE_LABEL[member.internalSubstate] || DISPLAY_STATE_LABEL[member.displayState];
}

function TasksOverview(props: ThreadSummaryProps & { detail: TeamThreadDetail }) {
  const { detail, people, onOpen, onMember, onLocate, onInspectTask, onInspectDelivery } = props;
  const { members, tasks, done } = summaryTasks(detail);
  const review = currentRoomReview(detail.roomBoard);
  const pendingReview = summaryReview(detail.roomBoard);
  const deliveries = Object.values(deliveryBoardLanes(detail.deliveryBatches ?? [])).flat();
  const status = { queued: '排队中', assigned: '已分配', running: '运行中', blocked: '受阻', done: '已完成', cancelled: '已取消' };
  return <>
    {pendingReview && <section className="panel-block panel-list summary-pending">
      <h3 className="panel-block-title">待处理</h3>
      <Row icon={<ListChecks aria-hidden />} label={pendingReview.label} value="待验收" onClick={() => onLocate(pendingReview.eventId)} />
    </section>}
    {!!tasks.length && <section className="panel-block panel-list">
      <h3 className="panel-block-title">本批任务 {!pendingReview && <span>{review?.state === 'ended' ? '未通过' : done + ' / ' + tasks.length + ' 已完成'}</span>}</h3>
      {tasks.map(({ task, result, target }) => <Row key={task.id} icon={<ListChecks aria-hidden />} label={task.title}
        note={people.get(task.memberId)?.name} value={result || status[task.status]}
        onClick={onInspectTask ? () => onInspectTask(task.id)
          : target && onMember && (() => onMember(target.memberId, target.answerId, target.taskId))} />)}
    </section>}
    {!!deliveries.length && <section className="panel-block panel-list">
      <h3 className="panel-block-title">自动交付</h3>
      {deliveries.map(batch => <Row key={batch.batchId} icon={<Route aria-hidden />} label={deliveryGoalTitle(batch.goal)}
        value={deliveryStageLabel(batch)} onClick={onInspectDelivery && (() => onInspectDelivery(batch.batchId))} />)}
    </section>}
    <Subagents {...props} />
    <ProcessGroup {...props} />
    <section className="panel-block panel-list">
      <h3 className="panel-block-title">团队 · {members.length + 1} 人</h3>
      {[detail.thread, ...members].map(member => {
        const person = people.get(member.id);
        return <Row key={member.id} icon={<TeamBotAvatar id={person?.avatarId} name={person?.name} engineId={member.engineId} />}
          label={person?.name || member.title} value={member.displayState === 'ready' &&
            memberReviewLabel(member.id, detail.thread.id, detail.roomBoard) || stateLabel(member)} onClick={onMember && (() => onMember(member.id))} />;
      })}
    </section>
    <CallRow thread={detail.thread} detail={detail} team onOpen={onOpen} />
  </>;
}

function CallRow({ thread, detail, team, onOpen }: Pick<ThreadSummaryProps, 'thread' | 'detail' | 'onOpen'> & { team?: boolean }) {
  const visible = useSurfaceActive();
  const [counts, setCounts] = useState<string>();
  const revision = useMemo(() => JSON.stringify([
    detail?.events.filter(event => event.kind === 'agent_turn' && event.resolved).map(event => event.id),
    team && detail?.children.map(child => [child.id, child.displayState, child.settledAt]),
  ]), [detail, team]);
  useEffect(() => {
    if (!visible) return;
    let seq = 0;
    let timer: number | undefined;
    const reload = () => {
      const request = ++seq;
      void window.piApi.usageRequestEvents({
        conversationId: 'thread:' + thread.id, includeThreadMembers: !!team, includeExternalTurns: true, limit: 1,
      }).then(page => { if (request === seq) setCounts(summaryCalls(page)); })
        .catch(() => { if (request === seq) setCounts(undefined); });
    };
    reload();
    const off = window.piApi.onRequestEventRecorded(({ conversationPublicId: id }) => {
      if (!id || (!team && id !== thread.durableConversationId && id !== 'team-task-' + thread.id &&
        !id.startsWith('team-task-' + thread.id + '-'))) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(reload, 300);
    });
    return () => { seq++; window.clearTimeout(timer); off(); };
  }, [visible, thread.id, thread.durableConversationId, revision, team]);
  if (!counts) return null;
  const row = <Row icon={<Activity aria-hidden />} label={team ? '团队调用记录' : '调用记录'} value={counts}
    onClick={() => onOpen(team ? 'team' : 'calls')} />;
  return team ? <section className="panel-block panel-list"><h3 className="panel-block-title">会话信息</h3>{row}</section> : row;
}

function Subagents({ runs: direct = [], workers = [], thread, detail, people, page, onOpen, onInspectAgent }: ThreadSummaryProps) {
  const { requests } = useConfirmationInbox();
  const deliveries = deliveryAgents(thread.id, detail?.deliveryBatches);
  if (!direct.length && !workers.length && !deliveries.length) return page === 'summary' ? null : <p role="status">暂无子智能体</p>;
  const children = [
    ...deliveries.map(item => ({ ...item, avatarId: undefined, engineId: undefined })),
    ...workers.map(worker => {
      const person = people.get(worker.id);
      const request = pendingTool(worker, requests);
      const state = request ? 'blocked' : collaborationMemberState(worker);
      return {
        id: worker.id, name: person?.name || worker.title, avatarId: person?.avatarId, engineId: worker.engineId,
        state, worker, request,
      };
    }),
    ...direct.map(run => ({
      id: run.id, name: run.name, avatarId: run.avatarId, engineId: run.engineId, run,
      state: run.child.status === 'completed' ? 'done'
        : ['waiting', 'failed', 'paused'].includes(run.child.status) ? 'blocked' : hasEnded(run.child.status) ? 'ended' : 'waiting',
    })),
  ];
  const active = children.filter(item => item.state === 'waiting' || item.state === 'idle');
  const blocked = children.filter(item => item.state === 'blocked');
  const ended = children.filter(item => item.state === 'done' || item.state === 'ended');
  const face = (item: typeof children[number]) =>
    <TeamBotAvatar key={item.id} id={item.avatarId} name={item.name} engineId={item.engineId} />;
  if (page === 'summary') {
    return <section className="panel-block panel-list">
      <h3 className="panel-block-title">子智能体</h3>
      <button type="button" className="summary-row" onClick={() => onOpen('agents')}>
        <span className="summary-avatars" aria-hidden>{[...blocked, ...active, ...ended].slice(0, 3).map(face)}</span>
        <span className="summary-agent-counts">
          {!!blocked.length && <span>{blocked.length} 个需关注</span>}
          {!!active.length && <span>{active.length} 个活跃</span>}
          {!!ended.length && <span>{ended.length} 个{ended.every(item => item.state === 'done') ? '已完成' : '已结束'}</span>}
        </span>
        <ChevronRight aria-hidden />
      </button>
    </section>;
  }
  const group = (label: string, list: typeof children) => !!list.length && <section className="panel-block panel-list">
    <h3 className="panel-block-title">{label} · {list.length}</h3>
    {list.map(item => {
      if ('batchId' in item) {
        return <Row key={item.id} icon={face(item)} label={item.name} note={item.title} value={'第 ' + item.number + ' 批'}
          onClick={onInspectAgent && (() => onInspectAgent(item.id))} />;
      }
      if ('worker' in item) {
        const { worker, request } = item;
        const status = request ? '待授权' : stateLabel(worker);
        return <Row key={item.id} icon={face(item)} label={item.name}
          note={worker.title && worker.title !== item.name ? status + ' · ' + worker.title : status}
          value={formatRelativeTime(worker.updatedAt)} onClick={onInspectAgent && (() => onInspectAgent(item.id))} />;
      }
      const { child } = item.run;
      const ended = hasEnded(child.status);
      const content = ended ? child.error || child.preview : child.currentTool || child.task;
      return <Row key={item.id} icon={face(item)} label={item.name} note={[item.run.label, content].filter(Boolean).join(' · ')}
        value={ended && child.updatedAt ? formatRelativeTime(child.updatedAt) : duration(liveDuration(child, Date.now()))}
        onClick={onInspectAgent && (() => onInspectAgent(item.id))} />;
    })}
  </section>;
  return <>{group('需关注', blocked)}{group('活跃', active)}{group('已结束', ended)}</>;
}

function canInspectProcesses(thread: TeamThread) {
  return thread.executionHostId === 'local' && thread.internalSubstate !== 'removed';
}

function ProcessGroup({ thread, onOpenProcess }: ThreadSummaryProps) {
  if (!onOpenProcess || !canInspectProcesses(thread)) return null;
  return <ThreadProcesses key={thread.id} threadId={thread.id} onOpen={onOpenProcess} />;
}

function ConversationOverview(props: ThreadSummaryProps & { detail: TeamThreadDetail }) {
  const { thread, people, detail, todo, cwd, onPending, onOpen } = props;
  const { requests, locate } = useConfirmationInbox();
  const tool = pendingTool(thread, requests);
  const decision = detail.events.find(event => event.threadId === thread.id && pendingDecisionLabel(event));
  const review = thread.id === thread.roomId ? summaryReview(detail.roomBoard) : undefined;
  const pending = tool ? '待授权' : decision ? pendingDecisionLabel(decision)
    : thread.displayState === 'needs_you' && thread.internalSubstate.startsWith('awaiting_') ? stateLabel(thread) : '';
  const memory = hasProjectMemory(thread) ? detail.memoryPending?.length : 0;
  const person = people.get(thread.id);
  const name = props.threadName || person?.name || ENGINE_META[thread.engineId]?.shortName || thread.title;
  const badge = todo.badge;
  const progress = badge.total ? badge.done + ' / ' + badge.total + ' 已完成' : badge.historyCount + ' 份历史';
  const edits = useMemo(() => summaryEdits(thread, cwd, detail.events), [thread, cwd, detail.events]);
  const changed = thread.worktreeId ? props.changedFiles ?? thread.changedFiles : edits.count;
  const branch = threadIdentity(thread, detail.runtimeLocation).branch;
  return <>
    {(pending || !!memory || review) && <section className="panel-block panel-list summary-pending">
      <h3 className="panel-block-title">待处理</h3>
      {pending && <Row icon={<CircleAlert aria-hidden />} label={pending} onClick={tool
        ? () => locate({ key: 'thread:' + thread.id, requestId: tool.id })
        : onPending ?? (decision ? () => locate({ key: 'thread:' + thread.id, eventId: decision.id }) : undefined)} />}
      {review && <Row icon={<ListChecks aria-hidden />} label={review.label} value="待验收" onClick={() => props.onLocate(review.eventId)} />}
      {!!memory && <Row icon={<MemoryIcon aria-hidden />} label="记忆建议" value={memory + ' 条待确认'} onClick={() => onOpen('memory')} />}
    </section>}
    {(badge.total > 0 || badge.historyCount > 0) && <section className="panel-block panel-list">
      <h3 className="panel-block-title">任务</h3>
      <Row icon={<ListChecks aria-hidden />} label="任务清单" value={progress} onClick={() => onOpen('todo')} />
    </section>}
    {!isRemoteThread(thread) && changed > 0 && <section className="panel-block panel-list">
      <h3 className="panel-block-title">变更</h3>
      <Row icon={<BranchIcon aria-hidden />} label={[workspaceLabel(thread.workspace), branch].filter(Boolean).join(' · ')}
        value={changed.toLocaleString() + ' 个文件'} onClick={() => onOpen('changes')} />
    </section>}
    <Subagents {...props} />
    <ProcessGroup {...props} />
    <Sources {...props} />
    <section className="panel-block panel-list">
      <h3 className="panel-block-title">会话信息</h3>
      <Row icon={<TeamBotAvatar name={name} id={person?.avatarId} engineId={thread.engineId} />} label={name} value={stateLabel(thread)} />
      <CallRow {...props} />
    </section>
  </>;
}

// Keep an opened tab's selection and scroll while inactive, without projecting
// every streamed turn. SurfaceActiveContext separately pauses subscriptions.
export const SummaryContents = memo(function SummaryContents(props: ThreadSummaryProps & { active: boolean }) {
  if (!props.active) return null;
  const { thread, scope, page, board, detail } = props;
  if (scope === 'board') return board && board.scope.roomId === thread.id
    ? <BoardOverview {...props} board={board} /> : <LoadingState variant="panel">读取画板</LoadingState>;
  if (!detail || detail.thread.id !== thread.id) return <LoadingState variant="panel">读取摘要</LoadingState>;
  if (page === 'sources') return <Sources {...props} />;
  if (page === 'agents') return <Subagents {...props} />;
  if (scope === 'tasks') return <TasksOverview {...props} detail={detail} />;
  return <ConversationOverview {...props} detail={detail} />;
}, (previous, next) => !next.active && previous.thread.id === next.thread.id && previous.page === next.page);

export function ThreadSummary(props: ThreadSummaryProps) {
  const { page, onClose, thread } = props;
  const processId = canInspectProcesses(thread) ? props.processId : undefined;
  const { label, icon } = props.scope === 'board' && page === 'sources'
    ? { label: '画板卡片', icon: Files } : pages[page];
  const scope = useContext(PanelScopeContext);
  const { activeLabel } = usePanelNavigation();
  const active = useSurfaceActive() && scope?.visible !== false && activeLabel === label;
  const inspecting = page === 'agents' && !!props.agentDetail;
  return <SideDrawer label={label} icon={icon} onClose={onClose} closeLabel={'关闭' + label}
    layout={page === 'changes' || page === 'process' || inspecting ? 'workspace' : 'list'} className={'thread-summary is-' + page}>
    <SurfaceActiveContext.Provider value={active}>
      {inspecting ? props.agentDetail
        : page === 'process' ? <ThreadProcessDetail key={thread.id + ':' + processId}
          threadId={thread.id} processId={processId}
          owner={props.threadName || props.people.get(thread.id)?.name || thread.title}
          readOnly={props.readOnly || thread.groupMerged || thread.displayState === 'settled'}
          onBack={() => props.onOpen('summary')} />
        : page === 'changes' ? <ThreadSummaryChanges {...props} active={active} />
        : <div className="thread-summary-scroll" data-panel-content="">
          <SummaryContents {...props} active={active} />
        </div>}
    </SurfaceActiveContext.Provider>
  </SideDrawer>;
}
