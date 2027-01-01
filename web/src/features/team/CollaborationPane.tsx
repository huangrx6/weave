import { ActivityStageSlot } from '../../shared/ui/ActivityStageSlot';
import { revealConfirmation, useConversationConfirmation } from '../permissions/ConversationConfirmations';
import { ConversationReply } from '../conversation/transcript/ConversationReply';
import { nestedScrollableConsumesWheel, resolveLiveFollow, scrollLiveToLatest } from '../conversation/transcript/chat-scroll';
import { useThreadDirectory } from '../dev-studio/StudioStatus';
import { ReplyMarkdown } from '../conversation/transcript/ReplyMarkdown';
import { Clock3, CornerUpLeft, Logs, Play, RefreshCw, X } from 'lucide-react';
import { BranchIcon } from '../../shared/ui/studio-icons';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { useStableCallback } from '../../shared/lib/use-stable-callback';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { MarkdownActions, MarkdownImageRenderer } from '../../shared/markdown/markdown-actions';
import { JumpToLatestButton } from '../../shared/ui/JumpToLatestButton';
import { Accordion } from '../../shared/ui/Accordion';
import { LoadingState } from '../../shared/ui/LoadingState';
import { ReplyCard, ReplyCardHeader } from '../../shared/ui/ReplyCard';
import { Select } from '../../shared/ui/Select';
import { isDisclosureResizing } from '../../shared/ui/useDisclosure';
import { BoardContinuation, ThreadInput, handleThreadDisclosure, ThreadMessageAuthor, useThreadMarkdown } from './ThreadMessages';
import { ThreadMemoryScope } from './ThreadMemory';
import { memoryDraftScope } from './thread-memory';
import { useThreadTodo } from './useThreadTodo';
import { useThreadReferences } from './thread-references';
import { messageHandoff, useWorkspaceHandoff } from './WorkspaceHandoff';
import { ThreadConversationGuide } from './ThreadConversationGuide';
import { useToast } from '../../shared/ui/Toast';
import type { TeamThread, TeamThreadDetail, TeamThreadDiffFile, TeamThreadEvent } from '../../types/team';
import { assignmentInput, peerInput, roomAssignmentInput, userSender } from './thread-input';
import { ThreadAnswerActions } from './ThreadAnswerActions';
import { useThreadRoundDeletion } from './useThreadRoundDeletion';
import { ConversationMarkdownImage } from '../conversation/transcript/ConversationMarkdownImage';
import { ThreadReplyProgress } from './ThreadReplyProgress';
import { liveThreadReplies, threadToolCalls } from './thread-reply-progress';
import { createPaneUpdates, editPaneDraft, memberHandoffSummary, memberMessageTarget, memberTaskAnchor, memberTaskSession,
  mergePaneSnapshot, paneRetry, paneRetryTarget, paneRouting, patchPaneTurn, type PaneDraft } from './collaboration-stream';
import { visibleRoomTraceSteps } from './room-trace-text';
import { answerParts, roundTitle } from './round-index';
import { DISPLAY_STATE_LABEL, SUBSTATE_LABEL } from './team-display';
import type { TeamParticipants } from './member-identity';
import { RemoteMemberComposer } from './RemoteMemberComposer';
import { isRemoteThread, remoteMaterials, remoteReceipt, remoteStateLabels, remoteTaskRetry, type RemoteDraft } from './remote-member';
import { TeamRichComposer, type TeamComposerSubmitPayload, type TeamRichComposerHandle } from './TeamRichComposer';
import { isCliRole } from './engine-selection';
import { TeamWorkstreamBlock } from './TeamTraceBlocks';
import { answerStatus, pendingDecisionLabel, projectRounds } from './thread-rounds';
import { ThreadErrorNotice } from './ThreadErrorNotice';
import { duplicateThreadError } from './thread-error';
import { memberTodoConversationId, todoDetailsFromPayload } from './thread-todo';
import { threadStudioLocation } from './thread-studio-location';
import { ThreadPermissionDecision, ThreadQuestionDecision, type QuestionDraft } from './ThreadDecisions';
import { ThreadTurnChanges } from './ThreadTurnChanges';
import { ThreadPanels, type ThreadPanelState } from './ThreadPanels';
import { useDirectSubagents } from './DirectSubagents';
import { DirectSubagentScope } from './DirectSubagentRun';
import { threadSubagentSessions } from './direct-subagents';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META } from './TeamEngineBadge';
import './styles/collaboration-pane.css';

export type CollaborationPaneProps = {
  thread: TeamThread;
  deliveryActive?: boolean;
  active?: boolean;
  taskId?: string;
  taskAnswerId?: string;
  onTaskLocated?: (node?: HTMLElement) => void;
  people: TeamParticipants;
  panels: ThreadPanelState;
  waitingFor?: string[];
  onOpenHistory?: () => void;
  onInspectRequests: (event: TeamThreadEvent, thread: TeamThread) => void;
  onOpenDiff: (file?: string) => void;
  onOpenFile?: (path: string, cwd?: string) => void;
  onLeader: () => void;
  onChanged?: () => void;
};

const emptyEvents: TeamThreadEvent[] = [];

function taskSelector(anchor: ReturnType<typeof memberTaskAnchor>) {
  return anchor && (anchor.kind === 'answer'
    ? '#' + CSS.escape('member-answer-' + anchor.id)
    : '[data-message-id="' + CSS.escape(anchor.id) + '"]');
}

// One subscription per visible pane. Coalesce structural notifications while
// reading a snapshot. Streaming updates only replace the affected turn.
export function usePaneDetail(id: string, workspace: string, active: boolean, roomId?: string) {
  const [detail, setDetail] = useState<TeamThreadDetail | null>(null);
  const [failure, setFailure] = useState('');
  const [synced, setSynced] = useState(false);
  const [diffFiles, setDiffFiles] = useState<TeamThreadDiffFile[]>();
  const refresh = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    setSynced(false);
    if (!active) return;
    let alive = true;
    let diffVersion = 0;
    let diffTimer: number | undefined;
    const updates = createPaneUpdates(async () => {
      try {
        const next = await window.piApi.teamThreadGet(id);
        if (!alive) return;
        if (!next || next.thread.id !== id || next.thread.workspace !== workspace || next.thread.roomId !== roomId) {
          setDetail(null);
          setFailure('找不到此线程');
          return;
        }
        const snapshot = updates.snapshot(next);
        setDetail(previous => mergePaneSnapshot(previous, snapshot));
        setFailure('');
        setSynced(!updates.pending);
        const version = ++diffVersion;
        window.clearTimeout(diffTimer);
        if (!isRemoteThread(next.thread) && next.thread.changedFiles > 0 && next.thread.worktreeId) {
          diffTimer = window.setTimeout(async () => {
            const diff = await window.piApi.teamThreadDiff(id, { summaryOnly: true }).catch(() => null);
            if (alive && diffVersion === version) {
              setDiffFiles(diff?.threadId === id && diff.worktreeId === next.thread.worktreeId ? diff.files : undefined);
            }
          }, 350);
        } else {
          setDiffFiles(undefined);
        }
      } catch (cause) {
        if (alive) setFailure(errorText(cause));
      }
    });
    const read = updates.refresh;
    refresh.current = () => { setSynced(false); void read(); };
    const off = window.piApi.onTeamStateChanged(event => {
      if (event.workspace && event.workspace !== workspace) return;
      if (event.kind === 'bot' || event.kind === 'settings') { void read(); return; }
      if (event.kind === 'memory') {
        if (!event.id || event.id === id) void read();
        return;
      }
      // An idle member receives no event when a teammate finishes the batch.
      // The lead broadcasts that board update to every visible member pane.
      if (event.id && event.id !== id && (event.id !== roomId || !event.meta || event.streaming)) return;
      if (event.kind && event.kind !== 'thread') return;
      const patch = event.streamEvent;
      if (event.streaming && patch) {
        if (event.id !== id) return;
        if (!updates.bufferIfUnknown(patch)) setDetail(previous => patchPaneTurn(previous, id, patch));
        return;
      }
      if (!event.reviewProgress) void read();
    });
    void read();
    return () => {
      alive = false;
      updates.dispose();
      refresh.current = () => {};
      window.clearTimeout(diffTimer);
      off();
    };
  }, [active, id, workspace, roomId]);
  return { detail, diffFiles, failure, refresh, synced: active && synced && !!detail && !failure };
}

export const PaneAnswer = memo(function PaneAnswer({ event, engineId, running, task, deliveryRecord, cwd, active, waiting, recovery, owner, targeted, controls, diffFiles, onOpenFile, onOpenDiff, name, avatarId,
  onBranch, onRequests, onDelete, onOpenHistory, approval }: {
  approval?: ReactNode;
  running?: boolean;
  event: TeamThreadEvent;
  controls?: ReactNode;
  name: string;
  avatarId?: string;
  engineId: string;
  task?: NonNullable<TeamThreadDetail['roomBoard']>['tasks'][number];
  deliveryRecord?: boolean;
  cwd: string;
  active: boolean;
  waiting: boolean;
  recovery?: { message: string; substate: string; actions: ReactNode };
  owner?: string;
  targeted: boolean;
  diffFiles?: TeamThreadDiffFile[];
  onBranch?: (answerId: string) => void;
  onRequests: (event: TeamThreadEvent) => void;
  onDelete?: (event: TeamThreadEvent) => void;
} & Pick<CollaborationPaneProps, 'onOpenFile' | 'onOpenDiff' | 'onOpenHistory'>) {
  const { processSteps, trailingText } = answerParts(event);
  const { thinking, toolCalls, streaming, stopped, interrupted, error } = event.payload;
  // Hiding a member stops its timer, but doesn't finish the turn. Finishing
  // would reparse the whole message and highlight code on every switch.
  const inProgress = Boolean(streaming && !waiting);
  const live = active && inProgress;
  const failed = !!(stopped || interrupted || error || recovery);
  const conclusion = event.resolved && !failed && !streaming && !waiting && memberHandoffSummary(task, event.id, trailingText);
  const complete = event.resolved && !waiting && answerStatus(event, trailingText) === 'answered';
  const showText = !!trailingText.trim() && !((failed || waiting) && event.payload.hasAnswer === false);
  const todo = todoDetailsFromPayload(event.payload.todos);
  const thought = typeof thinking === 'string' ? thinking : '';
  const tools = threadToolCalls(toolCalls);
  const activity = visibleRoomTraceSteps(processSteps, thought, tools, inProgress, showText, !!todo);
  const id = 'member-answer-' + event.id;
  const noticeOnly = failed && !streaming && !waiting && !showText && !activity.length && !todo && !approval;
  const notice = failed && <ThreadErrorNotice id={noticeOnly ? id : undefined} role={recovery ? 'alert' : undefined}
    substate={recovery?.substate || (error ? 'failed' : stopped ? 'stopped' : 'interrupted')}
    message={recovery?.message || (error && !showText ? trailingText : undefined)}
    actions={noticeOnly ? <>
      <button type="button" className="reply-card-icon-action" aria-label="查看本轮网络与模型调用"
        title="查看本轮网络与模型调用" onClick={() => onRequests(event)}><Logs aria-hidden /></button>
      {recovery?.actions}
    </> : recovery?.actions} />;
  if (noticeOnly) return notice;
  const engine = ENGINE_META[engineId]?.shortName;
  const receipt = remoteReceipt(event);
  const context = [engine === name ? '' : engine, receipt?.host, task?.title].filter(Boolean).join(' · ');
  return <ConversationReply id={id} className="t2-msg t2-msg-agent" bodyClassName="t2-msg-agent-body"
    author={<div className="collab-answer-author">
      <ThreadMessageAuthor engineId={engineId} name={name} avatarId={avatarId} time={streaming ? undefined : event.createdAt} />
      {context && <span className="collab-answer-context" title={[context, receipt?.workdir].filter(Boolean).join(' · ')}>{context}</span>}
    </div>}
    live={live} todo={todo} onOpenHistory={onOpenHistory}
    process={<>
      {owner && <div className="collab-pane-owner" aria-current={targeted || undefined}>
        <span>{targeted && '已选中 · '}{owner}</span>
        {controls}
      </div>}
      {!!activity.length && <TeamWorkstreamBlock steps={processSteps} thinking={thought} toolCalls={tools}
        stageOwner={active && streaming && !receipt ? { ownerKey: 'thread:' + event.threadId, turnId: event.id } : undefined}
        durationMs={typeof event.payload.durationMs === 'number' ? event.payload.durationMs : undefined}
        summarize={complete} isStreaming={inProgress} hasText={showText} hasTaskSummary={!!todo} cwd={cwd} />}
    </>}
    changes={!receipt && !!cwd && <ThreadTurnChanges event={event} cwd={cwd} diffFiles={diffFiles}
        onOpenFile={onOpenFile} onOpenDiff={onOpenDiff} />}
    footer={<>
      {approval}
      {event.resolved && !streaming && !waiting && <ThreadAnswerActions running={running} payload={event.payload} engineId={engineId}
        event={event}
        answer={complete ? trailingText : undefined}
        durationInHistory={activity.length > 0}
        onBranch={onBranch && (() => onBranch(event.id))}
        onRequests={() => onRequests(event)}
        onDelete={onDelete && (() => onDelete(event))} />}
    </>}>
    {conclusion && <div className="markdown markdown-plain">{conclusion}</div>}
    {showText && <div className="t2-msg-markdown" data-event-id={event.id}>
      <ReplyMarkdown streaming={inProgress} deliveryRecord={deliveryRecord && !conclusion}>{trailingText}</ReplyMarkdown>
    </div>}
    {notice}
  </ConversationReply>;
});

// Keep an inactive member mounted with its draft and open cards. A manager
// update need not render every visited transcript. Always refresh on return.
export const CollaborationPane = memo(function CollaborationPane(props: CollaborationPaneProps) {
  return <ThreadPane key={JSON.stringify([props.thread.workspace, props.thread.id])} {...props} />;
}, (prev, next) => prev.active === false && next.active === false
  && prev.thread.id === next.thread.id && prev.thread.workspace === next.thread.workspace);

// A full thread view temporarily unmounts the grid. Retain only a bounded
// number of unsent texts in memory. Never persist them or duplicate attachments.
type MemberDraft = PaneDraft & RemoteDraft;
const drafts = new Map<string, MemberDraft>();
function storeDraft(key: string, draft: MemberDraft) {
  drafts.delete(key);
  if (draft.text || draft.excerpts?.length) drafts.set(key, draft);
  if (drafts.size > 32) drafts.delete(drafts.keys().next().value!);
}

function ThreadPane(props: CollaborationPaneProps) {
  const { thread, active = true } = props;
  const snapshot = usePaneDetail(thread.id, thread.workspace, active, thread.roomId);
  return <MemberTranscript {...props} snapshot={snapshot} />;
}

export function MemberTranscript({ thread: summary, people, panels, waitingFor, active = true, onOpenHistory, onOpenDiff, onOpenFile,
  onLeader, onChanged, onInspectRequests, taskId, taskAnswerId, onTaskLocated, snapshot, inspecting = false, deliveryActive }: CollaborationPaneProps & {
  snapshot: ReturnType<typeof usePaneDetail>;
  inspecting?: boolean;
}) {
  const { id, workspace } = summary;
  const approval = useConversationConfirmation('thread:' + id);
  const { detail, diffFiles, failure, refresh, synced } = snapshot;
  const thread = detail?.thread ?? summary;
  const executionRecord = inspecting || !!detail?.deliveryOrigin;
  const agentSessions = useMemo(() => active && !inspecting && detail ? threadSubagentSessions(detail) : [], [detail, active, inspecting]);
  const { items: runs } = useDirectSubagents(agentSessions, thread.displayState === 'running');
  const inspectAgent = useCallback((agentId: string) => panels.openAgent(id, agentId), [id, panels.openAgent]);
  const remoteMember = !!thread.roomId && !!thread.parentThreadId && isRemoteThread(thread);
  const remote = detail?.remote ?? thread.remote;
  const events = detail?.events ?? emptyEvents;
  const session = useMemo(() => memberTaskSession(thread, detail?.roomBoard, taskId), [thread, detail?.roomBoard, taskId]);
  const memberTasks = useMemo(() => new Map(detail?.roomBoard?.tasks.filter(task => task.memberId === id)
    .map(task => [task.id, task])), [id, detail?.roomBoard]);
  const assignment = detail ? assignmentInput(thread, events[0]) : undefined;
  const person = people.get(id);
  const name = person?.name || '团队成员';
  const draftKey = JSON.stringify([workspace, id]);
  const [draft, setDraft] = useState<MemberDraft>(() => drafts.get(draftKey) || { text: '', target: '' });
  const hasDraft = !!draft.text;
  const running = thread.displayState === 'running';
  const transcript = useMemo(() => projectRounds(events), [events]);
  const route = useMemo(() => paneRouting(thread, events, transcript, draft.target, hasDraft, draft.branch, detail?.roomBoard, draft.taskId, deliveryActive),
    [thread, events, transcript, draft.target, hasDraft, draft.branch, detail?.roomBoard, draft.taskId, deliveryActive]);
  const { pending, live } = route;
  const requestedTurn = approval.request?.owner?.answerEventId;
  const approvalTurn = requestedTurn && events.some(ev => ev.id === requestedTurn && ev.kind === 'agent_turn')
    ? requestedTurn : undefined;
  const { turn: latestTurn, taskId: retryTaskId } = paneRetryTarget(thread, events, detail?.roomBoard);
  const assignmentRetry = remoteMember && remoteTaskRetry(detail, retryTaskId, latestTurn);
  const retry = !executionRecord && !route.roomChat && (!remoteMember || !!assignmentRetry) &&
    !session?.preview && !pending.length && !live.length && paneRetry(thread, latestTurn, detail?.roomBoard);
  const location = threadStudioLocation(thread, workspace, detail?.runtimeLocation);
  const cwd = 'cwd' in location ? location.cwd : '';
  useThreadDirectory(!inspecting && active && synced ? cwd : undefined);
  const markdown = useThreadMarkdown(cwd, onOpenFile);
  const [questions, setQuestions] = useState<Record<string, QuestionDraft>>({});
  const [busy, setBusy] = useState('');
  const submitting = useRef(false);
  const composer = useRef<TeamRichComposerHandle>(null);
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const inspectRequests = useStableCallback((event: TeamThreadEvent) => onInspectRequests(event, thread));
  const deleteRound = useThreadRoundDeletion(thread, transcript, confirmation.confirm, () => {
    refresh.current();
    onChanged?.();
  });

  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastScrollTop = useRef(0);
  const [showJump, setShowJump] = useState(false);
  const setPinned = useCallback((value: boolean) => {
    if (pinned.current === value) return;
    pinned.current = value;
    setShowJump(!value);
  }, []);
  const latest = useCallback((smooth = false) => {
    setPinned(true);
    const el = viewport.current;
    if (!el) return;
    scrollLiveToLatest(el, smooth);
    lastScrollTop.current = el.scrollTop;
  }, [setPinned]);
  useLayoutEffect(() => {
    if (!active || !viewport.current || !content.current) return;
    const follow = () => { if (pinned.current && !isDisclosureResizing(viewport.current)) latest(); };
    const observer = new ResizeObserver(follow);
    observer.observe(viewport.current);
    observer.observe(content.current, { box: 'border-box' });
    follow();
    return () => observer.disconnect();
  }, [active, latest]);

  const reveal = useCallback((selector?: string) => {
    const el = viewport.current;
    if (!selector || !el) return;
    const target = revealConfirmation(el, selector);
    if (!target) return;
    lastScrollTop.current = el.scrollTop;
    setPinned(target.atBottom);
    return target.card;
  }, [setPinned]);
  const retriedDestination = useRef<typeof approval.destination>();
  useLayoutEffect(() => {
    const target = approval.destination;
    if (!active || !synced || !target) return;
    const selector = target.requestId ? '#confirm-' + CSS.escape(target.requestId)
      : target.eventId ? '.collab-pane-decision[data-message-id="' + CSS.escape(target.eventId) + '"]'
        : '.collab-pane-decision';
    if (!reveal(selector) && retriedDestination.current !== target) {
      retriedDestination.current = target;
      refresh.current();
      return;
    }
    approval.handled(target);
  }, [active, synced, approval.destination, approval.handled, refresh, reveal]);

  // A board jump only changes the reading position. Keep drafts, branch
  // selection and the message recipient intact. Inbox navigation takes priority.
  const revealedQueue = useRef<string>();
  useLayoutEffect(() => {
    if (!active || taskId !== revealedQueue.current) revealedQueue.current = undefined;
    if (!active || !synced || (!taskId && !taskAnswerId)) return;
    if (approval.destination) {
      onTaskLocated?.();
      return;
    }
    // Reveal the in-feed preview once. Streaming events for the preceding task
    // must not steal focus again if the reader scrolls back through history.
    if (session?.target?.status === 'queued') {
      if (revealedQueue.current !== taskId && reveal('.collab-member-task[data-queued]')) {
        revealedQueue.current = taskId;
      }
      return;
    }
    if (taskId && !session?.target) {
      toast.info('未找到这项任务，已保留成员对话的位置。');
      onTaskLocated?.();
      return;
    }
    const anchor = memberTaskAnchor(thread, events, session?.target, taskAnswerId);
    const target = reveal(taskSelector(anchor));
    if (!target && taskAnswerId && !session?.current) {
      toast.info('未找到这条任务回复，已打开成员对话。');
    }
    onTaskLocated?.(target);
  }, [active, synced, taskId, taskAnswerId, session, thread, events, approval.destination, onTaskLocated, toast, reveal]);

  async function run(key: string, action: () => Promise<unknown>) {
    if (!synced || submitting.current) return false;
    submitting.current = true;
    setBusy(key);
    try {
      await action();
    } catch (cause) {
      toast.error(errorText(cause));
      return false;
    } finally {
      // A rejected decision may already have been resolved elsewhere.
      refresh.current();
      submitting.current = false;
      setBusy('');
    }
    if (key !== 'check' && key !== 'rebind') latest();
    onChanged?.();
    return true;
  }

  function changeDraft(next: MemberDraft) {
    setDraft(next);
    // A send resolving after a pane was remounted must not clear a newer draft.
    if (next.text || next.excerpts?.length || drafts.get(draftKey) === draft) storeDraft(draftKey, next);
  }
  const appendReference = useStableCallback((change: (previous: string) => string) => {
    // Multiple transfers can arrive before React commits the first draft.
    const current = drafts.get(draftKey) ?? draft;
    changeDraft(editPaneDraft(current, change(current.text), route));
  });
  // Wait for the visible member's snapshot and for any submitted draft to clear.
  useThreadReferences(!executionRecord && !remoteMember && synced && !busy ? id : undefined, appendReference);
  const recordHandoff = useWorkspaceHandoff(id, draft.text, appendReference,
    !executionRecord && !remoteMember && synced && !busy && !session?.preview && !thread.groupMerged);
  function chooseTarget(target: string) {
    changeDraft({ text: draft.text, target, taskId: route.taskId });
    composer.current?.focus();
  }
  const chooseBranch = useStableCallback((branch: string) => {
    changeDraft({ text: draft.text, target: '', branch });
    composer.current?.focus();
  });
  function stop(answerEventId?: string) {
    if (answerEventId) void run('stop', () => window.piApi.teamThreadStop(id, { answerEventId }));
  }
  const canSend = !executionRecord && synced && route.ready && !session?.preview;
  function send({ text, images, referencedFiles, skipProjectMemory, cliMemory }: TeamComposerSubmitPayload) {
    if (!canSend || !text.trim()) return false;
    return run('send', async () => {
      const result = await window.piApi.teamThreadSend(id, {
        ...memberMessageTarget(thread, route.taskId),
        ...(route.roomChat && { roomChat: true }),
        ...messageHandoff(id),
        content: text.trim(), requestId: crypto.randomUUID(), ...(route.steer && { steerAnswerEventId: route.steer }),
        ...(skipProjectMemory && { skipProjectMemory }),
        ...(cliMemory && { cliMemory }),
        ...(route.from && { from: route.from }),
        ...(images.length && { images }), ...(referencedFiles.length && { referencedFiles }),
      });
      recordHandoff(result?.event?.id);
    });
  }

  async function resume() {
    if (!retry) return;
    if (remoteMember && (!remote || !assignmentRetry || !await confirmation.confirm({
      title: '重新执行远程分工', kind: 'risk', confirmLabel: '确认重试',
      description: remoteMaterials(remote.target, assignmentRetry, ENGINE_META[remote.target.engineId]?.shortName || remote.target.engineId, true),
    }))) return;
    void run('retry', async () => {
      const current = await window.piApi.teamThreadGet(id);
      const target = current && paneRetryTarget(current.thread, current.events, current.roomBoard);
      const action = current && paneRetry(current.thread, target?.turn, current.roomBoard);
      if (!current || current.thread.id !== id || current.thread.workspace !== workspace ||
          target?.taskId !== retryTaskId || target?.turn?.id !== latestTurn?.id ||
          current.thread.internalSubstate !== thread.internalSubstate ||
          current.events.some(ev => pendingDecisionLabel(ev) || (ev.kind === 'agent_turn' && !ev.resolved)) ||
          !action) throw new Error('线程已更新，请确认最新状态后再试。');
      if (remoteMember) {
        const approved = remoteTaskRetry(current, retryTaskId, target?.turn);
        if (!retryTaskId || !approved || !assignmentRetry || current.thread.roomId !== thread.roomId ||
            approved.targetVersion !== assignmentRetry.targetVersion || approved.text !== assignmentRetry.text) {
          throw new Error('请先核对远程任务状态。');
        }
        return window.piApi.teamThreadDispatch(id, { expectedRoomTaskId: retryTaskId });
      }
      await window.piApi.teamThreadDispatch(id, thread.roomId && thread.parentThreadId
        ? { ...action.options, ...memberMessageTarget(thread, retryTaskId) } : action.options);
    });
  }

  function waitingForDecision(event: TeamThreadEvent) {
    return route.waiting.has(event.id) || approvalTurn === event.id ||
      (remote?.pending?.answerEventId === event.id && remote.pending.state !== 'running');
  }

  function turnLabel(event: TeamThreadEvent) {
    const owner = transcript.byId.get(event.id);
    const label = owner?.prompt.trim() ? roundTitle(owner.prompt) : name;
    return '第 ' + (owner ? transcript.rounds.indexOf(owner) + 1 : event.turnNo) + ' 轮 · ' + label;
  }

  function decision(event: TeamThreadEvent) {
    const busyAction = busy || (!synced || session?.preview ? 'disabled' : '');
    if (event.kind === 'permission_request') {
      return <ThreadPermissionDecision key={event.id} event={event} busyAction={busyAction}
        onResolve={(eventId, answer) => void run(eventId, () =>
          window.piApi.teamThreadResolvePermission(id, eventId, answer))} />;
    }
    if (event.kind === 'escalation') {
      if (detail?.deliveryOrigin && !event.resolved) {
        return <div key={event.id} className="collab-pane-notice">{event.content || '请在原工作空间查看本批交付。'}</div>;
      }
      return <ThreadQuestionDecision key={event.id} event={event} busyAction={busyAction}
        draft={questions[event.id]} onDraftChange={value => setQuestions(prev => ({ ...prev, [event.id]: value }))}
        onReply={(eventId, text) => void run(eventId, () =>
          window.piApi.teamThreadReplyEscalation(id, eventId, { reply: text.trim(), resume: true }))} />;
    }
    return <button key={event.id} type="button" className="secondary-button" onClick={onLeader}>在项目经理对话中查看计划</button>;
  }

  function message(event: TeamThreadEvent) {
    if (pendingDecisionLabel(event)) {
      const cancel = executionRecord ? undefined : route.permissionTargets.get(event.id);
      return <div key={event.id} className="collab-pane-decision" data-message-id={event.id}>
        {(pending.length > 1 || multiple || (cancel && !headerStop)) && <div className="collab-pane-owner">
          <span>{turnLabel(event)}</span>
          {cancel && cancel !== headerStop && !session?.preview && <button type="button" className="secondary-button t2-btn t2-btn-sm"
            disabled={!!busy || !synced} onClick={() => stop(cancel)}>停止这条回答</button>}
        </div>}
        {decision(event)}
      </div>;
    }
    if (event.id === duplicateErrorId) return null;
    if (event.kind === 'agent_turn') {
      const round = transcript.byId.get(event.id);
      const editable = !executionRecord && !remoteMember && synced && !busy && !session?.preview && !thread.groupMerged;
      const concurrent = !executionRecord && !remoteMember && multiple && live.includes(event);
      const { engineId, roomTaskId } = event.payload;
      return <DirectSubagentScope key={event.id} items={runs} onSelect={inspectAgent}
        sessionId={typeof event.payload.engineSessionId === 'string' && event.payload.engineSessionId ||
          (agentSessions.length === 1 ? agentSessions[0] : undefined)}>
        <PaneAnswer event={event} running={running} cwd={cwd} active={active} deliveryRecord={!!detail?.deliveryOrigin}
        engineId={typeof engineId === 'string' && engineId ? engineId : thread.engineId}
        task={typeof roomTaskId === 'string' ? memberTasks.get(roomTaskId) : undefined}
        name={name} avatarId={person?.avatarId}
        onRequests={inspectRequests} onOpenHistory={onOpenHistory}
        onBranch={editable && route.canBranch && round?.canContinue && round.turnId === event.id ? chooseBranch : undefined}
        onDelete={editable && !running && !live.length ? deleteRound : undefined}
        waiting={waitingForDecision(event)}
        approval={active && approvalTurn === event.id ? approval.card : undefined} recovery={event === recoveryTurn ? recovery : undefined}
        owner={concurrent ? turnLabel(event) : undefined} targeted={route.steer === event.id}
        controls={concurrent && running && !pending.length && !session?.preview && <>
          <button type="button" className="secondary-button t2-btn t2-btn-sm" disabled={!editable || !!route.disabledReason}
            onClick={() => chooseTarget(event.id)}>补充本轮</button>
          <button type="button" className="secondary-button t2-btn t2-btn-sm" disabled={!editable}
            onClick={() => stop(event.id)}>停止本轮</button>
        </>}
        diffFiles={diffFiles} onOpenFile={cwd ? onOpenFile : undefined} onOpenDiff={onOpenDiff} />
      </DirectSubagentScope>;
    }
    const delegated = roomAssignmentInput(thread, event, people);
    const input = delegated ?? peerInput(event, people);
    if (event.kind === 'user_message' || input) {
      const receipt = remoteReceipt(event);
      const excerpts = receipt && event.payload.remoteExcerpts;
      const supplement = event.payload.steeredIntoAnswerEventId || event.payload.queuedAfterAnswerEventId;
      return <div key={event.id} data-message-id={event.id} data-event-id={event.id} className="collab-pane-prompt t2-msg t2-msg-user">
        {receipt && <small>{[receipt.host, receipt.workdir, receipt.attempt && '第 ' + receipt.attempt + ' 次尝试',
          remoteStateLabels[receipt.state]].filter(Boolean).join(' · ')}</small>}
        {!!supplement && <small>{event.payload.steeredIntoAnswerEventId ? '本轮补充' : '已排队的补充'}</small>}
        {!!event.payload.boardCardId && <BoardContinuation event={event} transcript={transcript} onLocate={locateMessage} />}
        <ThreadInput thread={thread} event={event} cwd={cwd} onOpenFile={markdown.openFile}
          requirements={delegated?.requirements ?? (assignment?.messageId === event.id ? assignment.requirements : undefined)}
          text={input?.text ?? (assignment?.messageId === event.id ? assignment.text : event.content)}
          sender={input?.sender ?? userSender(event)} />
        {Array.isArray(excerpts) && !!excerpts.length && <Accordion compact longContent summary="本次选取的摘录" badge={excerpts.length}>
          {excerpts.map((item, index) => <p key={index} className="remote-member-preview">{item.text}</p>)}
        </Accordion>}
      </div>;
    }
    if (event.kind === 'permission_request' || event.kind === 'escalation') return decision(event);
    return event.content && <div key={event.id} className="collab-pane-notice">{event.content}</div>;
  }

  const todoState = useThreadTodo({
    active: active && !inspecting, conversationId: memberTodoConversationId(thread, latestTurn),
    isRunning: active && running, events, drawerOpen: active && !!panels.tabs[id]?.pages.includes('todo'),
  });
  const parked = session?.task?.status === 'queued' || (pending.length === 1 && pending[0].kind === 'escalation') ||
    ['pending', 'settled'].includes(thread.displayState);
  const multiple = live.length > 1;
  const idleMember = !!thread.roomId && thread.displayState === 'ready' && thread.internalSubstate === 'waiting_task' && !events.length;
  // Stopping an automated member would cancel the whole batch. Confirm that in the room.
  const headerStop = executionRecord || session?.preview || multiple ? undefined : route.stop;
  const stopAll = !executionRecord && multiple && running && !session?.preview;
  const error = retry && thread.internalSubstate === 'failed'
    ? (thread.lastError || (latestTurn?.payload.hasAnswer === false ? latestTurn.content : '')).trim() : '';
  const showError = !retry && !remote?.pending && !session?.preview && !running && !pending.length
    && !!thread.lastError?.trim() && thread.lastError.trim() !== latestTurn?.content.trim();
  const duplicateErrorId = error || showError ? duplicateThreadError(thread, events) : undefined;
  const recoveryTurn = retry ? latestTurn : undefined;
  const recovery = retry ? {
    message: error, substate: thread.internalSubstate,
    actions: <button type="button" className="reply-card-action is-primary"
      disabled={!synced || !!busy} aria-busy={busy === 'retry' || undefined} onClick={resume}>
      {retry.options ? <Play aria-hidden /> : <RefreshCw aria-hidden />}
      {busy === 'retry' ? '正在启动…' : remoteMember ? '重试已批准的任务' : retry.label}
    </button>,
  } : undefined;
  useEffect(() => {
    if (!active || parked) composer.current?.blur();
  }, [active, parked]);
  function returnToCurrent() {
    const anchor = memberTaskAnchor(thread, events, session?.current);
    const target = reveal(taskSelector(anchor));
    if (!target) latest();
    onTaskLocated?.(target);
  }
  const queued = session?.task?.status === 'queued';
  const queueReason = session?.status === '排队中' ? '' : session?.status;
  const taskHint = session?.task && (queued ? <ReplyCard className="collab-member-task" role="status" data-queued>
    <ReplyCardHeader icon={<Clock3 />} meta="已排队">{session.task.title}</ReplyCardHeader>
    {(queueReason || session.preview) && <div className="collab-queue-detail">
      {queueReason && <span>{queueReason}</span>}
      {session.preview && <button type="button" title={session.current?.title} onClick={returnToCurrent}>
        <CornerUpLeft size={14} aria-hidden />回到当前任务
      </button>}
    </div>}
  </ReplyCard> : <div className="collab-member-task" role="status">
    <strong title={session.task.title}>
      {!executionRecord && !remoteMember && route.taskId === session.task.id && !route.stale && '补充给' + name + ' · '}
      {session.task.title}
    </strong>
    <span title={session.status}>{session.status}</span>
    {session.queued > 0 && <small>另有 {session.queued} 项排队</small>}
  </div>);
  const progress = active && !executionRecord && (!parked || remote?.pending) && <ThreadReplyProgress
    turns={liveThreadReplies(live, id, waitingForDecision)} cwd={cwd} remote={remoteMember}
    preparing={synced && !remote?.pending && !session?.preview && !pending.length && !live.length && !approval.card && running} />;
  const waitingForTask = !!taskHint && !events.length && parked;
  function locateMessage(messageId: string) {
    const target = reveal('[data-message-id="' + CSS.escape(messageId) + '"] .t2-msg-user-bubble');
    if (!target) return toast.info('原消息已不可用。');
    onTaskLocated?.(target);
  }
  return <ThreadMemoryScope thread={thread} active={!inspecting && active && !!detail && !failure}
    pending={detail?.memoryPending} roleAvatarId={person?.avatarId} onLocate={locateMessage}>
  <section className="collab-pane" aria-label={name} data-state={thread.displayState} hidden={!active}>
    {confirmation.dialog}
    {!inspecting && <ThreadPanels owner={id} panels={panels} thread={thread} people={people} detail={detail}
      runs={runs} readOnly={executionRecord}
      cwd={cwd} transcript={transcript} todo={todoState} changedFiles={diffFiles?.length}
      onLocate={locateMessage} onOpenFile={onOpenFile} onReview={onOpenDiff}
      onPending={() => {
        const target = reveal(approval.request ? '#confirm-' + CSS.escape(approval.request.id) : '.collab-pane-decision');
        if (target) onTaskLocated?.(target);
        else latest();
      }} />}
    <MarkdownActions.Provider value={markdown}>
      <MarkdownImageRenderer.Provider value={ConversationMarkdownImage}>
        <div className="collab-pane-body">
          <div className="collab-pane-scroll" ref={viewport} data-scroll data-thread-feed={id}
            onClickCapture={e => handleThreadDisclosure(e.target, e.currentTarget, setPinned)}
            onWheel={e => {
              if (pinned.current && e.deltaY < 0 && e.currentTarget.scrollTop > 0.5 &&
                !nestedScrollableConsumesWheel(e.target, e.currentTarget, e.deltaY)) setPinned(false);
            }}
            onScroll={e => {
              const el = e.currentTarget;
              if (!active || !el.clientHeight) return;
              if (!isDisclosureResizing(el)) setPinned(resolveLiveFollow(pinned.current, lastScrollTop.current, el));
              lastScrollTop.current = el.scrollTop;
            }}>
            <div className="collab-pane-feed" ref={content}>
              {assignment && !assignment.messageId && <div className="t2-msg t2-msg-user">
                <ThreadInput thread={thread} cwd={cwd} {...assignment} onOpenFile={markdown.openFile}
                  sender={people.get(thread.parentThreadId)} />
              </div>}
              {!detail && !failure && <LoadingState variant="section">读取线程</LoadingState>}
              {events.map(message)}
              {active && !remoteMember && <ActivityStageSlot ownerKey={'thread:' + id} />}
              {/* Wait for the owning reply before mounting a fallback at the end.
                  Reparenting a live card would discard focus and scope selection. */}
              {active && !approvalTurn && (!requestedTurn || synced || failure) && approval.card}
              {synced && !taskHint && thread.displayState === 'pending' && <div className="collab-pane-notice" role="status">
                {thread.internalSubstate === 'waiting_deps' && waitingFor?.length
                  ? '等待前置任务 · ' + waitingFor.join('、') : thread.internalSubstate === 'queued'
                    ? '正在排队，有空闲的执行名额时会自动开始。' : SUBSTATE_LABEL[thread.internalSubstate] || DISPLAY_STATE_LABEL[thread.displayState]}
              </div>}
              {synced && !queued && !events.length && (waitingForTask || thread.displayState === 'ready') && (idleMember || waitingForTask
                ? <div className="collab-member-empty">
                  <TeamBotAvatar id={person?.avatarId} name={name} engineId={thread.engineId} />
                  <strong>{name}</strong>
                  {taskHint ?? <span>{remoteMember ? '发送前可核对远程目录、模型和材料。' : route.disabledReason || '可直接向我提问，也可以在任务看板分配工作。'}</span>}
                </div>
                : <div className="collab-pane-notice">{thread.resultEnvelope?.summary || '此线程没有返回正文。'}</div>)}
              {recovery && !recoveryTurn && <ThreadErrorNotice role="alert" {...recovery} />}
              {showError && <ThreadErrorNotice message={thread.lastError} substate={thread.internalSubstate} />}
              {queued && taskHint}
            </div>
          </div>
          <ThreadConversationGuide thread={thread} active={active && !!detail && !failure} member
            events={events} transcript={transcript} people={people} roomBoard={detail?.roomBoard}
            cwd={cwd} feedRef={viewport} setPinned={setPinned} />
          {showJump && <JumpToLatestButton onClick={() => latest(true)} />}
        </div>
      </MarkdownImageRenderer.Provider>
    </MarkdownActions.Provider>
    {failure && <div className="collab-pane-action" role="alert">
      <span title={failure}>{failure}</span><button type="button" className="secondary-button" onClick={() => refresh.current()}>重试</button>
    </div>}
    {!waitingForTask && !queued && taskHint}
    {!executionRecord && <div className="collab-pane-compose" hidden={parked && !remote?.pending}>
      {remoteMember ? remote ? <RemoteMemberComposer progress={progress} scope={'remote:' + draftKey}
        thread={thread} remote={remote} name={name} people={people} active={active} synced={synced} busy={busy}
        events={events} latestTurn={latestTurn} task={!!session?.task} draft={draft}
        changeDraft={next => changeDraft({ ...next, target: '' })} run={run} refresh={() => refresh.current()} />
        : synced && <div className="collab-pane-target" role="alert">无法确认远程执行位置。
          <button type="button" className="secondary-button is-compact" onClick={() => refresh.current()}>重新检查</button>
        </div> : <>
      {draft.branch ? <div className="collab-pane-target" role="status">
        <BranchIcon size={14} aria-hidden />
        <span>{route.disabledReason || (route.from ? '从第 ' + (transcript.rounds.findIndex(round => round.turnId === draft.branch) + 1) + ' 轮继续'
          : '原回答已变化，请重新选择要继续的回答')}</span>
        <button type="button" className="icon-button" aria-label="取消从这里继续" title="取消从这里继续"
          disabled={!!busy} onClick={() => chooseTarget('')}><X size={14} /></button>
      </div> : route.disabledReason ? hasDraft && !idleMember && <div className="collab-pane-target" role="status">
        <span>{route.disabledReason}，草稿已保留</span>
      </div> : !pending.length && (multiple || route.stale) && <div className="collab-pane-target">
        <span>{route.stale ? (hasDraft ? '草稿已保留，请确认发送目标' : '原回答已结束') : '补充到'}</span>
        {live.length ? <Select value={route.steer || ''} label="选择要补充的回答" placeholder="选择回答"
          disabled={!synced || !!busy} onChange={chooseTarget}
          options={live.map(turn => ({ value: turn.id, label: turnLabel(turn) }))} /> :
          <button type="button" className="secondary-button" disabled={!synced || !!busy}
            onClick={() => chooseTarget('')}>{route.taskId ? '补充到当前任务' : '转为追问'}</button>}
      </div>}
      {progress}
      <TeamRichComposer ref={composer} scope={'collaboration:' + draftKey} cwd={cwd} value={draft.text}
        memoryScope={running || session?.task ? undefined : memoryDraftScope(thread)}
        cliMemoryThreadId={thread.engineId !== 'pi-studio' && !route.from ? thread.id : undefined}
        cliRole={isCliRole(thread)}
        onChange={(text, reason) => changeDraft(reason === 'sent' ? { text: '', target: '' } : editPaneDraft(draft, text, route))}
        ariaLabel={'给' + name + '发消息'} placeholder={route.disabledReason || (running && !draft.branch ? '补充要求…'
          : route.roomChat ? '给' + name + '发消息，本批执行期间仅讨论…' : idleMember ? '给' + name + '发消息…' : '继续追问…')}
        canSubmit={canSend} disabled={!synced || !!busy || !!route.disabledReason} submitting={busy === 'send'} running={active && running && !draft.branch}
        onStop={!executionRecord && synced && !busy && (stopAll || headerStop)
          ? () => stopAll ? void run('stop', () => window.piApi.teamThreadStop(id)) : stop(headerStop) : undefined}
        streaming={active && running && !!route.steer} showDictation={false} onSubmit={send} />
      </>}
    </div>}
  </section>
  </ThreadMemoryScope>;
}
