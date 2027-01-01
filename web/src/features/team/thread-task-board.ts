import type { TeamBot, TeamDeliveryBatch, TeamPlanNode, TeamRoomBoard, TeamThread, TeamThreadDetail, TeamThreadEvent } from '../../types/team';
import type { ParallelGroup } from '../board/compare/parallel-options';
import { parallelActions, parallelStatus } from '../board/compare/parallel-options.ts';
import { legacyRoomMember } from './room-choices.ts';
import { roomBatchNumbers } from './room-batches.ts';
import { currentRoomReview, endedReviewPlans, reviewResult, roomReviewForTurn } from './room-review.ts';
import { executorValue, needsExecutor, remoteTaskIssue } from './plan-editor.ts';
import { DISPLAY_STATE_LABEL, SUBSTATE_LABEL } from './team-display.ts';
import { answerStatus, collaborationMemberState } from './thread-rounds.ts';

// Joining the first member changes the root's kind, not its navigation.
// Older plan threads have no room id and still own their original board.
export function hasTaskBoard(thread: TeamThread, events: readonly TeamThreadEvent[]) {
  if (thread.roomId) return thread.roomId === thread.id && !thread.parentThreadId;
  return thread.kind === 'orchestrator' &&
    events.some(event => event.kind === 'user_message' && event.payload?.launchMode === 'plan');
}

export function unfinishedRoomTasks(board?: TeamRoomBoard) {
  const planId = board?.tasks.at(-1)?.planId;
  return board?.tasks.filter(task => task.planId === planId &&
    ['queued', 'assigned', 'running', 'blocked'].includes(task.status)) ?? [];
}

type RoomTask = TeamRoomBoard['tasks'][number];

export function remainingRoomPlan(board?: TeamRoomBoard) {
  const tasks = unfinishedRoomTasks(board);
  const running = tasks.filter(task => task.status === 'running').length;
  const blocked = tasks.filter(task => task.status === 'blocked').length;
  const queued = tasks.length - running - blocked;
  return {
    planId: tasks[0]?.planId, total: tasks.length, running, blocked, queued,
    // Reconfirm if a queued task started while the decision was open.
    revision: JSON.stringify(tasks.map(task => [task.id, task.status])),
  };
}

// Navigation carries the identity of the card that was clicked. A retry can
// keep the previous failure in answerId until the new result is sealed.
export type RoomTaskTarget = Pick<RoomTask, 'planId' | 'memberId' | 'status' | 'awaitingMerge' | 'awaitingOwnMerge'> & {
  roomId: string;
  taskId: string;
  answerId?: string;
  recordedAnswerId: string | null;
  blockedState?: TeamThread['internalSubstate'];
};

export function roomTaskTarget(roomId: string, task: RoomTask, member?: TeamThread): RoomTaskTarget {
  // answerId can still point to the previous failure while a retry runs.
  const showAnswer = task.status === 'done' ||
    (task.status === 'blocked' && !member?.internalSubstate?.startsWith('awaiting_'));
  return {
    roomId, planId: task.planId, taskId: task.id, memberId: task.memberId, status: task.status,
    answerId: showAnswer ? task.answerId || undefined : undefined, recordedAnswerId: task.answerId ?? null,
    blockedState: task.status === 'blocked' ? member?.internalSubstate : undefined,
    awaitingMerge: task.awaitingMerge, awaitingOwnMerge: task.awaitingOwnMerge,
  };
}

export function matchesTaskTarget(target: RoomTaskTarget, board?: TeamRoomBoard) {
  const row = board?.tasks.find(item => item.id === target.taskId);
  return !!row && row.planId === target.planId && row.memberId === target.memberId &&
    row.status === target.status && (row.answerId ?? null) === target.recordedAnswerId &&
    !!row.awaitingMerge === !!target.awaitingMerge && !!row.awaitingOwnMerge === !!target.awaitingOwnMerge;
}

export function resolveTaskTarget(target: RoomTaskTarget, detail: TeamThreadDetail | null, workspace: string) {
  if (!detail || detail.thread.id !== target.memberId || detail.thread.workspace !== workspace ||
    detail.thread.roomId !== target.roomId || detail.thread.parentThreadId !== target.roomId ||
    !matchesTaskTarget(target, detail.roomBoard)) return;
  const answer = target.answerId && detail.events.find(event => event.kind === 'agent_turn' &&
    event.id === target.answerId && event.threadId === target.memberId &&
    (event.payload.roomTaskId == null || event.payload.roomTaskId === target.taskId));
  if (target.answerId && (!answer || target.answerId !== target.recordedAnswerId ||
    (target.status === 'done' && !answer.resolved))) return;
  if (target.status === 'blocked' && target.blockedState !== detail.thread.internalSubstate) return;
  const ended = target.status === 'done' || target.status === 'cancelled';
  const otherWork = detail.thread.displayState !== 'ready' || detail.roomBoard?.tasks.some(row =>
    row.memberId === target.memberId && row.id !== target.taskId && row.status !== 'done' && row.status !== 'cancelled');
  return { answer: answer || undefined, preview: ended && (!!otherWork || target.status === 'cancelled' || !answer) };
}

// Only an approved, bound A/B pair can replace ordinary cards. Role ids may
// match, but the two execution conversations and sealed task ids must differ.
export function matchingParallelGroup(roomId: string, board: TeamRoomBoard | undefined,
  plan: TeamThreadEvent, group: ParallelGroup) {
  if (plan.threadId !== roomId || plan.kind !== 'plan_proposal' || !plan.resolved || !plan.payload.parallelOptions ||
    plan.payload.automation || plan.payload.autoDelivery || group.roomId !== roomId || group.batchId !== plan.id ||
    group.candidates.length !== 2) return false;
  const { taskIds, createdThreadIds, nodes, parallelOptions } = plan.payload;
  if (typeof parallelOptions !== 'object' || !('candidates' in parallelOptions)) return false;
  const submitted = parallelOptions.candidates;
  const batch = board?.tasks.filter(task => task.planId === plan.id);
  return !!plan.payload.approvedAt && batch?.length === 2 && Array.isArray(taskIds) && Array.isArray(createdThreadIds) &&
    Array.isArray(nodes) && nodes.length === 2 && Array.isArray(submitted) && submitted.length === 2 &&
    taskIds.length === 2 && taskIds[0] !== taskIds[1] && createdThreadIds.length === 2 && createdThreadIds[0] !== createdThreadIds[1] &&
    group.candidates.every((candidate, i) => {
      const task = batch.find(item => item.id === taskIds[i]);
      const approved = submitted[i];
      return candidate.id === (i === 0 ? 'A' : 'B') && candidate.id === approved?.id && approved.independent === true &&
        candidate.roleId === approved.roleId && candidate.roleId === nodes[i]?.botPresetId &&
        !!task && task.id === candidate.taskId && task.memberId === createdThreadIds[i] &&
        task.isolation === 'worktree' && task.key === 'option-' + candidate.id;
    });
}

// When the whole queue is waiting, link only to checkouts that can unblock
// this batch. Older changes and multiple cards on one branch are common.
export function roomMergeTargets(board?: TeamRoomBoard) {
  const open = unfinishedRoomTasks(board);
  if (!board || !open.length || open.some(task => task.status !== 'queued')) return [];
  const ids = new Set<string>();
  const pending = board.tasks.filter(task => task.awaitingMerge && task.planId === open[0].planId);
  for (const task of open) {
    if (task.awaitingOwnMerge) ids.add(task.memberId);
    for (const source of pending) {
      if (source.memberId !== task.memberId && task.dependsOnKeys.includes(source.key)) ids.add(source.memberId);
    }
  }
  return board.members.filter(member => ids.has(member.id));
}

export function roomHandoffBatch(tasks: readonly RoomTask[], selection: string | undefined, otherShares: boolean) {
  const batches = roomBatchNumbers(tasks);
  const options = Array.from(batches, ([value, number]) => ({ value, label: '第 ' + number + ' 批' })).reverse();
  if (otherShares) options.push({ value: '', label: '其他共享' });
  // A fully cancelled batch will never deliver an artifact. Keep it selectable
  // while defaulting to the most recent live or partially delivered batch.
  const planId = options.find(option => option.value === selection)?.value
    ?? tasks.filter(task => task.status !== 'cancelled').at(-1)?.planId
    ?? (otherShares ? '' : options[0]?.value ?? '');
  const batch = tasks.filter(task => task.planId === planId);
  const done = batch.filter(task => task.status === 'done' && !task.invalidToolOutput);
  const empty = batch.length && batch.every(task => task.status === 'cancelled')
    ? '本批任务已全部取消，没有共享产物。'
    : '暂无共享产物。成员完成任务后，结果会显示在这里。';
  return { options, planId, batch, done, empty };
}

// An ordinary follow-up can come after the report, and a failed summary can
// be retried. Only link to the newest summary belonging to the visible batch.
export function roomSummaryTarget(board: TeamRoomBoard | undefined, events: readonly TeamThreadEvent[],
  planId = board?.tasks.at(-1)?.planId) {
  if (!planId || !board?.tasks.some(t => t.planId === planId)) return;
  for (let i = events.length - 1; i >= 0; i--) {
    const turn = events[i];
    if (turn.kind !== 'agent_turn' || turn.payload.roomSummaryPlanId !== planId) continue;
    // A summary can ask for a decision before there is a final report.
    // Jump straight to the open question, including from shared artifacts.
    const question = events.find(e => e.kind === 'escalation' && !e.resolved
      && e.threadId === turn.threadId && e.payload.answerEventId === turn.id);
    if (question) return { id: question.id, label: '回复项目经理' };
    if (roomReviewForTurn(turn, board)?.pending) return { id: turn.id, label: '查看验收' };
    const state = answerStatus(turn);
    const label = state === 'running' ? '项目经理汇总中' : state !== 'answered' ? '查看未完成的汇总'
      : board.tasks.at(-1)?.planId === planId ? '查看本轮汇总' : '查看第 ' + roomBatchNumbers(board.tasks).get(planId) + ' 批汇总';
    return { id: turn.id, label };
  }
}

// Board rows omit write paths. Only the approved plan's positional binding
// can distinguish a read-only task from a writer with no declared paths.
function sharedWriters(roomId: string, tasks: RoomTask[], events: readonly TeamThreadEvent[]) {
  const writers = new Map<string, 'explicit' | 'unknown'>();
  const plan = events.find(event => event.id === tasks[0]?.planId && event.threadId === roomId &&
    event.kind === 'plan_proposal' && event.resolved);
  if (!plan) return writers;
  const { nodes, taskIds, createdThreadIds } = plan.payload;
  if (!Array.isArray(nodes) || !Array.isArray(taskIds) || !Array.isArray(createdThreadIds)) return writers;
  for (const task of tasks) {
    const index = taskIds.indexOf(task.id);
    const node = nodes[index];
    if (index < 0 || !node || createdThreadIds[index] !== task.memberId || node.key !== task.key ||
      task.isolation !== 'workspace' || node.isolation !== task.isolation || node.remoteText) continue;
    if (node.writePaths === undefined) writers.set(task.id, 'unknown');
    else if (Array.isArray(node.writePaths) && node.writePaths.length) writers.set(task.id, 'explicit');
  }
  return writers;
}

// Match schedule() in team-room-board.cjs: a checkout only gates a different
// member. An explicit dependency takes precedence over the member's queue.
function roomWaitState(task: RoomTask, tasks: readonly RoomTask[], writers?: ReturnType<typeof sharedWriters>) {
  if (task.awaitingOwnMerge) return { note: '先合回该成员的改动，再同步前置任务' };
  if (task.status === 'assigned') return { note: '已分配，排队中' };
  const batch = tasks.filter(item => item.planId === task.planId);
  const dependencies = task.dependsOnKeys.map(key => batch.find(item => item.key === key));
  const waiting: string[] = [];
  const merging: string[] = [];
  const blocked: string[] = [];
  for (const dependency of dependencies) {
    if (!dependency) return { note: '前置任务已移除' };
    if (dependency.status === 'blocked') {
      blocked.push(dependency.title);
      continue;
    }
    if (dependency.status === 'cancelled') return { note: '前置任务「' + dependency.title + '」已取消' };
    if (dependency.status !== 'done') waiting.push(dependency.title);
    else if (dependency.awaitingMerge && dependency.memberId !== task.memberId) merging.push(dependency.title);
  }
  const remaining = blocked.length + waiting.length + merging.length;
  if (remaining) {
    const names = (titles: string[]) => '「' + titles.join('」和「') + '」';
    const breakdown = [
      ...blocked.map(title => '受阻 · ' + title),
      ...waiting.map(title => '待完成 · ' + title),
      ...merging.map(title => '待合回 · ' + title),
    ];
    if (blocked.length) {
      const reason = blocked.length === 1 ? '前置任务' + names(blocked) + '受阻' : blocked.length + ' 项前置任务受阻';
      return remaining === 1 ? { note: reason } : {
        note: [reason, waiting.length && waiting.length + ' 项待完成', merging.length && merging.length + ' 项待合回']
          .filter(Boolean).join('，'),
        waitDetails: breakdown.join('\n'),
      };
    }
    if (remaining > 2) {
      const note = [waiting.length && waiting.length + ' 项完成', merging.length && merging.length + ' 项合回'].filter(Boolean).join('、');
      return { note: '等待 ' + note, waitDetails: breakdown.join('\n') };
    }
    const detail = merging.length
      ? (waiting.length ? names(waiting) + '完成、' : '') + names(merging)
      : names(waiting) + '完成';
    return { note: '等待' + detail, waitForMerge: merging.length > 0 };
  }
  const active = batch.filter(item => item.id !== task.id &&
    (item.status === 'assigned' || item.status === 'running' || item.status === 'blocked'));
  const busy = active.find(item => item.memberId === task.memberId);
  if (busy) return { note: '等待本成员完成「' + busy.title + '」' };
  const scope = writers?.get(task.id);
  const writer = scope && active.find(item => writers?.has(item.id) &&
    (scope === 'unknown' || writers.get(item.id) === 'unknown'));
  if (writer) return { note: '共享工作树写入范围未明确，等待「' + writer.title + '」结束' };
  return { note: '排队中' };
}

export function roomTaskWait(task: RoomTask, tasks: readonly RoomTask[]) {
  const { note, waitForMerge } = roomWaitState(task, tasks);
  return note + (waitForMerge ? '合回' : '');
}

function blockedNote(task: RoomTask, member?: TeamThread) {
  if (member?.internalSubstate?.startsWith('awaiting_')) return SUBSTATE_LABEL[member.internalSubstate] || '等待确认';
  const reason = task.summary || member?.lastError;
  return reason ? '受阻 · ' + reason : '任务受阻';
}

function batchStatus(tasks: RoomTask[], number: number) {
  if (!tasks.length) return '';
  const count = (status: RoomTask['status']) => tasks.filter(task => task.status === status).length;
  const cancelled = count('cancelled');
  const running = count('running');
  const blocked = count('blocked');
  const merging = tasks.filter(task => task.status === 'done' && task.awaitingMerge).length;
  const complete = merging ? (count('done') - merging) + ' 项已完成' : count('done') + ' / ' + tasks.length + ' 项完成';
  return (number > 1 ? '第 ' + number + ' 批 · ' : '') + complete
    + (running ? ' · ' + running + ' 项执行中' : '')
    + (blocked ? ' · ' + blocked + ' 项受阻' : '')
    + (merging ? ' · ' + merging + ' 项待合回' : '')
    + (cancelled ? ' · ' + cancelled + ' 项已取消' : '');
}

// The plan, its receipts and the live board can coexist in the transcript.
// Bind only the exact task IDs sealed by approval, never an old task by title.
export function planActivity(plan: TeamThreadEvent, board?: TeamRoomBoard, ended?: ReadonlySet<string>) {
  const { taskIds, nodes, createdThreadIds, cancelled, supersededByEventId, interrupted, parallelOptions } = plan.payload;
  if (!board || !plan.resolved || plan.kind !== 'plan_proposal' || cancelled || supersededByEventId ||
      interrupted || parallelOptions || !Array.isArray(taskIds) || !Array.isArray(nodes) || !Array.isArray(createdThreadIds) ||
      !nodes.length || taskIds.length !== nodes.length || createdThreadIds.length !== nodes.length ||
      new Set(taskIds).size !== nodes.length) return;
  const tasks = board.tasks.filter(task => task.planId === plan.id);
  if (tasks.length !== nodes.length) return;
  const byId = new Map(tasks.map(task => [task.id, task]));
  const ordered: RoomTask[] = [];
  for (const [index, id] of taskIds.entries()) {
    const task = byId.get(id);
    if (!task || task.key !== nodes[index]?.key || task.memberId !== createdThreadIds[index]) return;
    ordered.push(task);
  }
  const live = currentRoomReview(board);
  const review = live?.planId === plan.id ? live : undefined;
  const status = tasks.some(task => task.invalidToolOutput) ? '未提交有效结果'
    : ended?.has(plan.id) || review?.state === 'ended' ? '验收未通过'
    : review?.state === 'pending' ? '待验收' : review?.state === 'accepted' ? '已验收通过'
    : batchStatus(tasks, 1);
  return { status, tasks: ordered.map(task => ({ task, verdict: reviewResult(task, review, ended) } as const)) };
}

export type ThreadTaskSource = {
  thread: TeamThread;
  members: TeamThread[];
  bots: Record<string, TeamBot>;
  proposal?: TeamPlanNode[];
  manualAssignment?: boolean;
  roomBoard?: TeamRoomBoard;
};

export type ThreadTask = {
  planId?: string;
  taskId?: string;
  previousBatch?: number;
  historySummary?: boolean;
  answerId?: string;
  target?: RoomTaskTarget;
  action?: string;
  mergeSources?: { id: string; title: string }[];
  candidate?: boolean;
  trialNumber?: number;
  marker?: '受阻' | '已取消' | '建议退回' | '未通过';
  invalidToolOutput?: boolean;
  integrate?: boolean;
  memberId?: string;
  proposalKey?: string;
  title: string;
  engineId: string;
  assignee?: string;
  note: string;
  waitForMerge?: boolean;
  waitDetails?: string;
  attention?: boolean;
};

// The card itself opens the primary destination. Show a separate button only
// when it leads somewhere else, including while trial inspection is pending.
export function taskCardActions(task: ThreadTask, options: { readOnly: boolean; trialReady: boolean; canPlace: boolean }) {
  const inspect = task.trialNumber ? task.planId : undefined;
  const status = task.target?.status;
  const review = !!inspect && (status === 'done' || status === 'cancelled');
  const target = options.readOnly && task.target ? review ? '查看试做详情' : '查看任务记录'
    : task.action || '打开成员对话';
  const alternative = !inspect ? undefined : !review ? '试做详情' : !options.trialReady ? '查看任务记录' : undefined;
  const canPlace = options.canPlace && !options.readOnly && status === 'done' && !!task.answerId && !task.invalidToolOutput;
  return { inspect, review, target, alternative, canPlace };
}

function taskAction(task: RoomTask, member?: TeamThread) {
  if (task.awaitingMerge || task.awaitingOwnMerge) return '查看独立变更';
  if (task.status === 'queued' || task.status === 'assigned') return '查看排队详情';
  if (task.status === 'running') return '查看执行';
  if (task.status === 'cancelled') return '查看取消记录';
  if (task.status === 'done') return '查看任务回复';
  if (member?.internalSubstate === 'awaiting_permission') return '处理授权';
  if (member?.internalSubstate === 'awaiting_human_reply' || member?.internalSubstate === 'awaiting_answer') return '回答问题';
  if (member?.remote?.pending) return '核实远程执行';
  return '查看失败原因';
}

type Lane = 'todo' | 'active' | 'review' | 'done';

export function deliveryGoalTitle(goal: string) {
  const clean = goal.trim().replace(/^自动交付\s*[·：:，、-]\s*/u, '');
  const title = clean.split(/[。！？\n]|[!?](?=\s|$)/u, 1)[0].replace(/\s+/gu, ' ').trim() || '自动交付';
  const chars = Array.from(title);
  return chars.length > 36 ? chars.slice(0, 35).join('') + '…' : title;
}

// Batches arrive newest first. A single goal owns all its execution threads.
// A historical, uncertain merge must still surface for reconciliation.
export function deliveryBoardLanes(batches: readonly TeamDeliveryBatch[]) {
  const lanes: Record<Lane, TeamDeliveryBatch[]> = { todo: [], active: [], review: [], done: [] };
  batches.forEach((batch, index) => {
    if (batch.stage === 'delivered') {
      if (!index) lanes.done.push(batch);
    } else if (batch.pendingCommit || batch.stage === 'checking') lanes.review.push(batch);
    else if (batch.stage === 'planning') lanes.todo.push(batch);
    else if (batch.stage !== 'manual' && batch.stage !== 'cancelled') lanes.active.push(batch);
  });
  return lanes;
}

// Inspection can lag the task stream. Keep both cards visible throughout and
// reserve every operation on an independent candidate for its verified pair.
function candidateProgress(task: RoomTask, group?: ParallelGroup): {
  lane: Lane; note: string; action: string; marker?: ThreadTask['marker'];
} {
  const item = group?.candidates.find(candidate => candidate.taskId === task.id);
  const action = '查看试做详情';
  if (task.status === 'cancelled') return { lane: 'done', marker: '已取消', note: '已停止试做', action };
  if (task.status === 'blocked') return { lane: 'todo', marker: '受阻', note: task.summary || '试做未完成', action: '查看任务' };
  if (task.status === 'running') return { lane: 'active', note: '独立工作树中执行', action: '查看执行' };
  if (task.status !== 'done') return { lane: 'todo', note: '等待独立执行', action: '查看排队详情' };
  if (!group || !item) return { lane: 'review', note: '试做结果待核对', action: '核对试做记录' };
  if (group.winner === item.id) return { lane: 'done', note: '已合回工作空间', action };
  if (item.cleaned) return { lane: 'done', note: '未采纳副本已清理', action };
  if (group.winner || group.declined) return { lane: 'done', note: '未采纳，保留副本', action };
  if (group.phase === 'applying') return { lane: 'active', note: '正在合回工作空间', action };
  if (group.phase === 'unknown') return { lane: 'review', note: '操作结果待确认', action: '核对操作回执' };
  if (item.status === 'manual' && !item.files.length && !item.canVerify) return { lane: 'done', note: '仅文字结果', action };
  const { accept, verify, apply } = parallelActions(group, item);
  const failed = item.status === 'failed' || item.status === 'error' || group.phase === 'blocked';
  return {
    lane: 'review', marker: failed ? '受阻' : undefined, note: parallelStatus[item.status] || '待核对结果',
    action: accept ? '逐项人工验收' : apply ? '选择合回方案'
      : verify && item.status === 'pending' ? '运行验证' : verify && failed ? '重新验证' : '对照与验收',
  };
}

function memberProgress(member: TeamThread, members: Map<string, TeamThread>): {
  lane: Lane; note: string; attention?: boolean;
} {
  const label = SUBSTATE_LABEL[member.internalSubstate] || DISPLAY_STATE_LABEL[member.displayState];
  const state = collaborationMemberState(member);
  if (state === 'blocked') {
    const note = member.displayState === 'needs_you' ? label
      : member.verifyStatus === 'failed' ? '验证未通过'
      : member.reviewVerdict === 'changes_requested' ? '审查要求修改' : label;
    return { lane: 'todo', note, attention: true };
  }
  if (member.verifyStatus === 'running') return { lane: 'active', note: '验证中' };
  // A usable result may unblock dependants before the user accepts it.
  if (state === 'done') {
    if (member.displayState === 'settled') return { lane: 'done', note: label };
    const note = member.changedFiles ? member.changedFiles + ' 个文件有变更'
      : member.resultEnvelope?.summary || member.acceptanceCriteria || label;
    return { lane: 'review', note };
  }
  if (member.displayState === 'running') {
    const note = member.description && member.description !== member.title ? member.description : label;
    return { lane: 'active', note };
  }
  if (member.internalSubstate === 'waiting_deps') {
    const pending = member.dependsOnIds.map(id => members.get(id))
      .filter(task => !task || collaborationMemberState(task) !== 'done');
    if (pending.some(task => !task)) return { lane: 'todo', note: '前置任务已移除', attention: true };
    if (pending.length) return { lane: 'todo', note: '等待「' + pending.map(task => task?.title).join('」「') + '」' };
  }
  return { lane: 'todo', note: label };
}

export function proposedExecutor(node: TeamPlanNode, bots: Record<string, TeamBot>, leadEngine: string,
  room?: Pick<ThreadTaskSource, 'thread' | 'members'>) {
  const assignment = executorValue(node, Object.values(bots));
  const bot = assignment.startsWith('bot:') ? bots[assignment.slice(4)] : undefined;
  // Remote assignments must already be bound to a specific invited member.
  const remote = node.remoteText;
  const unavailable = room && remote
    ? !!remoteTaskIssue(node, room.members.find(item => item.id === remote.memberId), bot, room.thread.id)
    : !!bot?.executionHostId && bot.executionHostId !== 'local';
  const legacy = room && !bot && legacyRoomMember(node, room.members, room.thread);
  const unresolved = assignment === 'unresolved' || (!!room && (bot
    ? bot.id === room.thread.botPresetId || unavailable
    : !!remote || !legacy || (!!legacy.executionHostId && legacy.executionHostId !== 'local')));
  return {
    unresolved, botPresetId: unresolved ? '' : bot?.id || '', engineId: unresolved ? '' : bot?.engineId || node.engineId || leadEngine,
    assignee: unresolved ? '待指定执行者' : bot?.name, avatarId: unresolved ? undefined : bot?.avatarId,
  };
}

export function projectThreadTasks({ thread, members, bots, proposal, roomBoard, manualAssignment }: ThreadTaskSource,
  events: readonly TeamThreadEvent[] = [], groups: readonly ParallelGroup[] = []) {
  const lanes: Record<Lane, ThreadTask[]> = {
    todo: [], active: [], review: [], done: [],
  };
  const byId = new Map(members.map(member => [member.id, member]));
  let progress = '';
  let cancelled = false;
  const trials = new Map<string, { number: number; group?: ParallelGroup }>();
  if (roomBoard) {
    // Persisted cards arrive in approval order. A new draft has no board
    // rows yet, and completed batches are still navigable in their own lanes.
    const batches = roomBatchNumbers(roomBoard.tasks);
    for (const plan of events) {
      if (plan.threadId !== thread.id || plan.kind !== 'plan_proposal' || !plan.resolved || !plan.payload.parallelOptions) continue;
      const number = batches.get(plan.id);
      if (!number) continue;
      const group = groups.find(item => matchingParallelGroup(thread.id, roomBoard, plan, item));
      trials.set(plan.id, { number, group });
    }
    const currentPlan = proposal ? undefined : roomBoard.tasks.at(-1)?.planId;
    const current = roomBoard.tasks.filter(task => task.planId === currentPlan);
    const review = currentRoomReview(roomBoard);
    const ended = endedReviewPlans(events);
    const pending = current.filter(task => reviewResult(task, review) === '待验收').length;
    const writers = sharedWriters(thread.id, current, events);
    progress = currentPlan && trials.has(currentPlan) ? '第 ' + batches.size + ' 批 · 并行试做'
      : pending ? '第 ' + batches.size + ' 批 · ' + pending + ' 项待验收'
      : current.some(task => reviewResult(task, review) === '未通过') ? '第 ' + batches.size + ' 批 · 未通过'
      : batchStatus(current, batches.size);
    cancelled = current.some(task => task.status === 'cancelled');
    for (const task of roomBoard.tasks) {
      // Review, selection and cleanup belong to the pair. In particular the
      // generic worktree action must never integrate an unselected candidate.
      const trial = trials.get(task.planId);
      const member = byId.get(task.memberId);
      const candidate = trial && candidateProgress(task, trial.group);
      const result = reviewResult(task, review, ended);
      const suggestion = result === '待验收' ? review?.items.find(item => item.taskId === task.id) : undefined;
      const lane = candidate?.lane ?? (task.awaitingMerge || result === '待验收' ? 'review' : task.status === 'done' || task.status === 'cancelled' ? 'done'
        : task.status === 'running' ? 'active' : 'todo');
      const detail = candidate ? { note: candidate.note }
        : task.invalidToolOutput ? { note: '成员未提交有效结果' }
        : suggestion?.reason ? { note: suggestion.reason }
        : task.awaitingMerge ? { note: '独立工作树的改动尚未合回工作空间' }
        : task.status === 'cancelled' ? { note: '已取消' }
        : task.status === 'blocked' ? { note: blockedNote(task, member) }
        : task.status === 'done' ? { note: task.summary || '已回报项目经理' }
        : task.status === 'running' ? { note: task.answerId ? '重试中' : '执行中' }
        : roomWaitState(task, current, writers);
      const mergeSources = task.status === 'queued' && !task.awaitingOwnMerge
        ? current.filter(source => source.planId === task.planId && source.memberId !== task.memberId &&
          source.awaitingMerge && task.dependsOnKeys.includes(source.key))
          .map(({ id, title }) => ({ id, title })) : [];
      const target = roomTaskTarget(thread.id, task, member);
      lanes[lane].push({
        taskId: task.id, planId: task.planId, memberId: task.memberId, answerId: target.answerId, target,
        candidate: !!trial, trialNumber: trial?.number,
        invalidToolOutput: task.invalidToolOutput,
        marker: candidate?.marker ?? (result === '未通过' ? '未通过' : suggestion ? '建议退回'
          : task.status === 'cancelled' ? '已取消' : task.status === 'blocked' ? '受阻' : undefined),
        action: candidate ? candidate.action
          : mergeSources.length === 1 ? '定位待合回任务' : taskAction(task, member),
        mergeSources,
        title: task.title, ...detail,
        previousBatch: task.planId !== currentPlan ? batches.get(task.planId) : undefined,
        integrate: !trial && (task.awaitingMerge || task.awaitingOwnMerge),
        attention: task.status === 'blocked' || candidate?.marker === '受阻' || !!task.awaitingOwnMerge,
        engineId: member?.engineId || '', assignee: member?.title,
      });
    }
    lanes.todo.sort((a, b) => Number(b.attention) - Number(a.attention));
    // Latest batch first, retaining the manager's order within each batch.
    const recentFirst = (a: ThreadTask, b: ThreadTask) =>
      (b.previousBatch ?? batches.size) - (a.previousBatch ?? batches.size);
    lanes.review.sort(recentFirst);
    lanes.done.sort(recentFirst);
    // Keep one link per previous batch, including batches whose entire
    // output is still waiting for integration.
    const linked = new Set<number>();
    for (const lane of [lanes.done, lanes.review]) {
      for (const card of lane) {
        if (!card.previousBatch || linked.has(card.previousBatch)) continue;
        linked.add(card.previousBatch);
        card.historySummary = true;
      }
    }
  } else if (!thread.roomId) for (const member of members) {
    const { lane, ...progress } = memberProgress(member, byId);
    lanes[lane].push({
      memberId: member.id, title: member.title, engineId: member.engineId,
      assignee: bots[member.botPresetId]?.name, ...progress,
    });
  }

  // Never count a proposed node twice during the transition to real threads.
  const room = thread.roomId || roomBoard ? { thread, members } : undefined;
  const draft = (!!room || !members.length) && proposal !== undefined;
  if (draft) {
    for (const node of proposal) {
      const { unresolved, engineId, assignee } = manualAssignment && needsExecutor(node)
        ? { unresolved: true, engineId: '', assignee: '待指定执行者' }
        : proposedExecutor(node, bots, thread.engineId, room);
      const dependencies = node.dependsOnKeys?.map(key => proposal.find(item => item.key === key)?.title || key);
      const candidate = 'candidateId' in node && (node.candidateId === 'A' || node.candidateId === 'B')
        && 'parallelGroupId' in node && !!node.parallelGroupId;
      lanes.todo.push({
        title: node.title.trim() || '未命名任务',
        proposalKey: node.key, engineId, assignee, candidate, action: '调整分工',
        note: unresolved ? '选择执行者'
          : candidate ? '独立对话和工作树'
          : node.remoteText ? '远程文本交接 · ' + node.remoteText.hostName
          : dependencies?.length ? '依赖「' + dependencies.join('」「') + '」' : '批准后启动',
        attention: unresolved,
      });
    }
  }
  // Keep previous batches in the lanes for navigation, outside the header totals.
  const currentCount = (lane: Lane) => lanes[lane].filter(task => task.previousBatch === undefined).length;
  return { lanes, draft, progress, cancelled, currentCount, trials };
}
