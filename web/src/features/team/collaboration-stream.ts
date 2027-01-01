import type { TeamRoomBoard, TeamStateChangedEvent, TeamThread, TeamThreadDetail, TeamThreadEvent } from '../../types/team';
import { cancelledRoomTurn, pendingDecisionLabel, replyTarget, type projectRounds } from './thread-rounds.ts';
import { roomTaskWait } from './thread-task-board.ts';
import { SUBSTATE_LABEL } from './team-display.ts';
import { isRemoteThread } from './remote-member.ts';

type StreamPatch = NonNullable<TeamStateChangedEvent['streamEvent']>;

// The stream and the initial snapshot travel separately. A late IPC response
// must not replace a newer fragment or reopen an already settled turn.
export function mergePaneSnapshot(previous: TeamThreadDetail | null, next: TeamThreadDetail) {
  if (!previous || previous.thread.id !== next.thread.id || previous.thread.workspace !== next.thread.workspace) return next;
  const known = new Map(previous.events.map(event => [event.id, event]));
  return {
    ...next,
    events: next.events.map(event => {
      const local = known.get(event.id);
      if (!local || local.threadId !== event.threadId || local.kind !== 'agent_turn' || event.kind !== 'agent_turn'
          || event.resolved || !event.payload.streaming) return event;
      if (!local.resolved && Number(local.payload.streamSeq ?? 0) <= Number(event.payload.streamSeq ?? 0)) return event;
      return {
        ...local,
        payload: { ...local.payload, readingLog: event.payload.readingLog ?? local.payload.readingLog },
      };
    }),
  };
}

export function patchPaneTurn(detail: TeamThreadDetail | null, threadId: string, patch: StreamPatch) {
  if (!detail || detail.thread.id !== threadId) return detail;
  const index = detail.events.findIndex(event => event.id === patch.id && event.threadId === threadId);
  if (index < 0) return detail;
  const target = detail.events[index];
  const seq = patch.payload.streamSeq;
  if (target.kind !== 'agent_turn' || target.resolved || target.payload.streaming === false
    || typeof seq !== 'number' || !Number.isSafeInteger(seq)
    || seq <= Number(target.payload.streamSeq ?? 0)) return detail;
  const events = detail.events.slice();
  events[index] = { ...target, content: patch.content, payload: { ...target.payload, ...patch.payload } };
  return { ...detail, events };
}

// A read already in flight when a turn starts may not contain its placeholder
// yet. Hold that patch for the requested follow-up read, not indefinitely.
export function consumePanePatches(detail: TeamThreadDetail, early: Map<string, StreamPatch>, readAgain: boolean) {
  let snapshot = detail;
  for (const [id, patch] of early) {
    if (readAgain && !detail.events.some(event => event.id === id)) continue;
    snapshot = patchPaneTurn(snapshot, detail.thread.id, patch) ?? snapshot;
    early.delete(id);
  }
  return snapshot;
}

// Both the manager and member panes receive whole-turn patches. Keep at
// most one structural read in flight and one trailing read per subscription.
// The caller handles read errors and ignores results after unmount.
export function createPaneUpdates(read: () => Promise<void>) {
  let known = new Set<string>();
  const early = new Map<string, StreamPatch>();
  let reading = false;
  let pending = false;
  let disposed = false;

  async function refresh() {
    if (disposed) return;
    if (reading) { pending = true; return; }
    reading = true;
    try {
      do {
        pending = false;
        await read();
      } while (pending && !disposed);
    } finally {
      reading = false;
    }
  }

  return {
    refresh,
    get pending() { return pending; },
    snapshot(next: TeamThreadDetail) {
      known = new Set(next.events.map(event => event.id));
      return consumePanePatches(next, early, pending);
    },
    bufferIfUnknown(patch: StreamPatch) {
      if (known.has(patch.id)) return false;
      const seq = patch.payload.streamSeq;
      if (typeof seq === 'number' && Number.isSafeInteger(seq) && seq > Number(early.get(patch.id)?.payload.streamSeq ?? 0)) {
        early.set(patch.id, patch);
        void refresh();
      }
      return true;
    },
    dispose() {
      disposed = true;
      early.clear();
    },
  };
}

// An assignment reserves its recipient, not every member of the room.
// A queued card can belong to the same member as a running one.
export function roomMemberAccess(thread?: TeamThread | null, board?: TeamRoomBoard, deliveryActive = false): {
  taskOnly: boolean; taskId?: string; reason: string; roomChat?: boolean;
} {
  const free = { taskOnly: false, reason: '' };
  if (!thread?.roomId || !thread.parentThreadId) return free;
  let occupied = deliveryActive;
  let queued = false;
  for (const task of board?.tasks ?? []) {
    if (task.status === 'done' || task.status === 'cancelled') continue;
    occupied = true;
    if (task.memberId !== thread.id) continue;
    if (task.status === 'queued' || thread.displayState === 'pending') queued = true;
    else return { taskOnly: true, taskId: task.id, reason: '' };
  }
  if (!occupied) return free;
  if (queued) return { taskOnly: true, reason: '任务开始后可补充要求' };
  if (isRemoteThread(thread)) return { taskOnly: true, reason: '本批结束后可向远程成员提问' };
  return { ...free, roomChat: true };
}

// Only a live answer can receive follow-up input. A manager may be marked
// running merely because work was delegated to another thread.
export function managerChatState(thread: TeamThread | null, events: readonly TeamThreadEvent[], working: boolean) {
  const manager = !!thread?.roomId && thread.id === thread.roomId;
  const live = manager ? events.filter(event => event.threadId === thread.id && event.kind === 'agent_turn'
    && !event.resolved && event.payload.streaming) : [];
  const discussing = live.some(event => event.payload.roomChat === true);
  const summary = manager && ((thread.internalSubstate === 'summary_queued' && !discussing)
    || live.some(event => event.payload.roomSummaryPlanId || event.payload.trigger === 'room_summary'));
  const queued = manager && thread.displayState === 'pending' && thread.internalSubstate === 'queued';
  return {
    summary, queued,
    roomChat: manager && (working || discussing) && !summary,
    running: thread?.displayState === 'running' && !summary && (!manager || !working || live.length > 0),
  };
}

// Null means a private message. A task may start or end between render and IPC.
export function memberMessageTarget(thread: TeamThread, taskId?: string) {
  return thread.roomId && thread.parentThreadId ? { expectedRoomTaskId: taskId ?? null } : {};
}

export type PaneDraft = { text: string; target: string; branch?: string; taskId?: string };

// Typing and inserting references must preserve the original destination,
// including a private draft started before the member received a task.
export function editPaneDraft(draft: PaneDraft, text: string, route: { taskId?: string; steer?: string }): PaneDraft {
  return {
    ...draft, text,
    target: text ? draft.target || route.steer || '' : '',
    taskId: text ? (draft.text ? draft.taskId : route.taskId) : undefined,
  };
}

type RoomTask = TeamRoomBoard['tasks'][number];

// A CLI can return just a result fence, or publish through a tool without
// writing any prose. Never attach a later retry's conclusion to an old reply.
export function memberHandoffSummary(task: RoomTask | undefined, answerId: string, text: string) {
  if (task?.status !== 'done' || task.invalidToolOutput || task.answerId !== answerId) return;
  const body = text.trim();
  if (body && (!/^```pi-result[ \t]*\r?\n/.test(body) || body.indexOf('\n```') !== body.length - 4)) return;
  return task.summary?.trim() || undefined;
}

// A queued assignment has no message yet. Keep its board selection distinct
// from the member's current assignment, which is the only one we can steer.
export function memberTaskSession(thread: TeamThread, board?: TeamRoomBoard, taskId?: string) {
  if (!thread.roomId || !thread.parentThreadId || !board) return;
  const own = board.tasks.filter(task => task.memberId === thread.id);
  const target = taskId ? own.find(task => task.id === taskId) : undefined;
  const current = own.find(task => ['assigned', 'running', 'blocked'].includes(task.status));
  const queue = own.filter(task => task.status === 'queued');
  const preview = target?.status === 'queued' && !!current;
  const task = target?.status === 'queued' ? target : current ?? queue[0];
  const status = !task ? '' : task.status === 'running' ? (task.answerId ? '重试中' : '执行中')
    : task.status === 'blocked' ? (thread.internalSubstate === 'failed' ? '任务受阻' : SUBSTATE_LABEL[thread.internalSubstate] || '任务受阻')
    : roomTaskWait(task, board.tasks);
  return { task, target, current, preview, status, queued: queue.length - Number(task?.status === 'queued') };
}

// During a retry the board still points at the failed attempt. A running
// assignment can only land on its live turn or its original dispatch.
export function memberTaskAnchor(thread: TeamThread, events: TeamThreadEvent[], task?: RoomTask, answerId?: string) {
  if (!task) return answerId ? { kind: 'answer', id: answerId } : undefined;
  if (task.memberId !== thread.id || task.status === 'queued') return;
  const waiting = task.status === 'blocked' && (thread.internalSubstate?.startsWith('awaiting_')
    || ['start_unknown', 'stop_unknown', 'output_incomplete'].includes(thread.internalSubstate));
  const result = task.answerId || answerId;
  if (result && (task.status === 'done' || (task.status === 'blocked' && !waiting))) {
    return { kind: 'answer', id: result };
  }
  const own = events.filter(event => event.threadId === thread.id && event.payload.roomTaskId === task.id);
  if (waiting) {
    // CLI requests point to an answer, not directly to the room card.
    const decision = events.find(event => event.threadId === thread.id && pendingDecisionLabel(event)
      && own.some(turn => turn.kind === 'agent_turn' && turn.id === event.payload.answerEventId));
    if (decision) return { kind: 'decision', id: decision.id };
  }
  const turn = own.filter(event => event.kind === 'agent_turn' && (!event.resolved || task.status === 'done')).at(-1);
  if (turn) return { kind: 'answer', id: turn.id };
  const prompt = own.find(event => event.kind === 'user_message' && event.payload.roomAssignment);
  if (prompt) return { kind: 'prompt', id: prompt.id };
}

// A pane can have more than one active answer, even though the thread has
// only one display state. Never fall back to stopping the entire thread.
export function paneRouting(thread: TeamThread, events: TeamThreadEvent[], transcript: ReturnType<typeof projectRounds>,
  selected: string, hasDraft = false, branch = '', board?: TeamRoomBoard, draftTaskId?: string, deliveryActive = false) {
  const { taskOnly, reason, taskId, roomChat } = roomMemberAccess(thread, board, deliveryActive);
  const pending = events.filter(e => e.threadId === thread.id && pendingDecisionLabel(e));
  const live = events.filter(e => e.threadId === thread.id && e.kind === 'agent_turn' && !e.resolved && e.payload.streaming);
  const waiting = new Set(pending.map(e => e.payload.answerEventId ?? transcript.byId.get(e.id)?.turnId));
  // A message drafted before a run began (or while two runs were open)
  // must not silently become an instruction to the last surviving answer.
  const single = live.length === 1;
  // A historical branch must never turn into a live steer, even after a retry or a deletion.
  const source = !taskOnly && branch && transcript.byId.get(branch);
  const from = source && source.turnId === branch && source.events.some(e => e.id === branch && e.threadId === thread.id)
    ? replyTarget(transcript, branch, false).from : undefined;
  const changedTask = hasDraft && taskId !== draftTaskId;
  const target = branch || changedTask ? undefined : selected ? live.find(e => e.id === selected) : single && !hasDraft ? live[0] : undefined;
  const stale = branch ? !from : changedTask || (!target && (!!selected || (single && hasDraft)));
  const running = thread.displayState === 'running';
  // Map each inline permission to its own live answer. Waiting disables
  // submission, but a draft can remain in the composer.
  const permissionTargets = new Map<string, string>();
  if (thread.internalSubstate === 'awaiting_permission') {
    for (const event of pending) {
      const owner = live.find(turn => event.payload.answerEventId === turn.id);
      if (event.kind === 'permission_request' && owner) permissionTargets.set(event.id, owner.id);
    }
  }
  const permission = target && [...permissionTargets.values()].includes(target.id);
  const stop = target && (running || permission) ? target.id : undefined;
  const steer = running && !pending.length ? target?.id : undefined;
  const editable = !reason && !pending.length && !thread.groupMerged && thread.verifyStatus !== 'running' &&
    (running || (!live.length && ['needs_you', 'ready'].includes(thread.displayState)));
  const canBranch = editable && !taskOnly;
  const disabledReason = reason || (taskOnly && branch ? '本轮分工结束后可从历史回答继续' : '');
  const ready = editable && !stale && (!running || !!steer || !!from);
  return { live, pending, waiting, permissionTargets, stale, stop, steer, from, canBranch, ready, disabledReason, taskId,
    roomChat: !!roomChat || (!taskOnly && target?.payload.roomChat === true) };
}

// A member may have finished several cards before a reservation was interrupted.
// If this card has no reply yet, show recovery below its assignment instead.
export function paneRetryTarget(thread: TeamThread, events: readonly TeamThreadEvent[], board?: TeamRoomBoard) {
  const taskId = board?.tasks.find(task => task.memberId === thread.id && task.status === 'blocked')?.id;
  const turn = events.filter(event => event.threadId === thread.id && event.kind === 'agent_turn'
    && (!taskId || event.payload.roomTaskId === taskId)).at(-1);
  return { turn, taskId };
}

export function paneRetry(thread: TeamThread, latest: TeamThreadEvent | undefined, board?: TeamRoomBoard) {
  if (thread.displayState !== 'needs_you' || !['stopped', 'interrupted', 'failed'].includes(thread.internalSubstate)
    || thread.verifyStatus === 'running' || latest?.payload.streaming || cancelledRoomTurn(latest, board)
    || roomMemberAccess(thread, board).reason) return;
  const payload = latest?.payload;
  // The last branch to finish need not be the last one submitted. Never
  // dispatch the default question again when its own answer succeeded.
  if (payload?.hasAnswer && !(payload.error || payload.interrupted || payload.stopped)) {
    // A CLI can return a complete reply that explicitly reports a blocker.
    // Only the board can mark that exact task and answer as retryable.
    if (!thread.roomId || !thread.parentThreadId || latest?.threadId !== thread.id || !latest.resolved ||
        !board?.tasks.some(task => task.status === 'blocked' && task.memberId === thread.id &&
          task.id === payload.roomTaskId && task.answerId === latest.id)) return;
  }
  const progress = thread.changedFiles || thread.durableConversationId || thread.engineSessionId
    || (Array.isArray(payload?.steps) && payload.steps.length)
    || (typeof payload?.thinking === 'string' && payload.thinking.trim())
    || (Array.isArray(payload?.toolCalls) && payload.toolCalls.length);
  const resume = thread.internalSubstate !== 'failed' || !!progress;
  return {
    label: resume ? '继续执行' : '重试',
    options: resume ? {
      trigger: 'resume',
      extraNote: '请承接当前线程和工作树已有进展，检查未完成的步骤后继续执行，避免重复已完成的操作。',
    } : undefined,
  };
}
