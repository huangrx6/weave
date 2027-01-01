import type { TeamRoomBoard, TeamThreadEvent } from '../../types/team';
import { roomBatchSubjects, taskSubject } from './room-batches.ts';
import { currentRoomReview, endedReviewPlans, reviewResult } from './room-review.ts';

export function receiptFailed(event: TeamThreadEvent) {
  return event.payload.failed === true || event.payload.status === 'failed';
}

// A receipt refers to an immutable reply. The board's task may already be
// retrying or have a newer result, so only use it when no reply was recorded.
export function receiptTarget(event: TeamThreadEvent, historical: boolean, people?: ReadonlyMap<string, unknown>) {
  const { childThreadId, childAnswerId, roomTaskId } = event.payload;
  if (typeof childThreadId !== 'string' || !childThreadId.trim() || childThreadId === event.threadId
    || (people && !people.has(childThreadId))) return;
  if (typeof childAnswerId === 'string' && childAnswerId.trim()) return { memberId: childThreadId, answerId: childAnswerId };
  if (historical) return;
  if (typeof roomTaskId === 'string' && roomTaskId.trim()) return { memberId: childThreadId, taskId: roomTaskId };
  // Older plans assigned one thread per task.
  return { memberId: childThreadId };
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// Only remove the orchestrator's exact prefix. Historical and custom receipts
// may contain arbitrary Markdown, including text that resembles a status line.
export function receiptSummary(event: TeamThreadEvent): { text: string; sequence?: number; changes?: string } {
  const original = { text: event.content };
  if (event.kind !== 'child_receipt') return original;
  const { childSeqNo, childTitle, addedLines, removedLines, changedFiles } = event.payload;
  if (!event.content) {
    return isCount(changedFiles) && changedFiles > 0 ? { ...original, changes: `变更 ${changedFiles} 个文件` } : original;
  }
  if (typeof childTitle !== 'string' || !childTitle.trim()) return original;
  if (typeof event.payload.roomTaskId === 'string' && event.payload.roomTaskId) {
    const prefix = childTitle + (receiptFailed(event) ? '受阻' : '已完成') + ' · ';
    const text = event.content.slice(prefix.length);
    return event.content.startsWith(prefix) && text.trim() ? { text } : original;
  }
  if (!isCount(childSeqNo) || !childSeqNo) return original;

  const label = `子线程 #${childSeqNo}「${childTitle}」`;
  let prefix = label + '执行受阻：';
  let changes = '';
  if (!receiptFailed(event)) {
    if (!isCount(addedLines) || !isCount(removedLines) || !isCount(changedFiles)) return original;
    prefix = `${label}已完成（+${addedLines}/-${removedLines}，${changedFiles} 文件）：`;
    const lines = [addedLines && `+${addedLines}`, removedLines && `−${removedLines}`].filter(Boolean).join(' ');
    changes = [changedFiles && `${changedFiles} 个文件`, lines].filter(Boolean).join(' · ');
  }
  if (!event.content.startsWith(prefix)) return original;
  const text = event.content.slice(prefix.length);
  if (!text.trim()) return original;
  return { text, sequence: childSeqNo, ...(changes && { changes }) };
}

type Rounds = ReadonlyMap<string, { id: string }>;

type RoomTasks = ReadonlyMap<string, TeamRoomBoard['tasks'][number]>;

function receiptTask(report: TeamThreadEvent, tasks?: RoomTasks) {
  const { roomTaskId, childThreadId } = report.payload;
  const task = typeof roomTaskId === 'string' ? tasks?.get(roomTaskId) : undefined;
  return task && task.memberId === childThreadId ? task : undefined;
}

// A new turn, another branch or an intervening message ends the group.
// Index by its first receipt so grouping never changes the event order.
export function groupThreadReceipts(events: readonly TeamThreadEvent[], rounds: Rounds, tasks?: RoomTasks) {
  const groups = new Map<string, TeamThreadEvent[]>();
  let group: TeamThreadEvent[] = [];
  for (const event of events) {
    if (event.kind !== 'child_receipt') {
      group = [];
      continue;
    }
    const first = group[0];
    if (!first || first.threadId !== event.threadId || first.payload.answerEventId !== event.payload.answerEventId
      || receiptTask(first, tasks)?.planId !== receiptTask(event, tasks)?.planId
      || rounds.get(first.id)?.id !== rounds.get(event.id)?.id || (!rounds.has(first.id) && first.turnNo !== event.turnNo)) {
      group = [];
      groups.set(event.id, group);
    }
    group.push(event);
  }
  return groups;
}

export type ThreadActivity = {
  reports: TeamThreadEvent[];
  completed: number;
  failed: number;
  retrying: number;
  subject: string;
  batch?: number;
  reporter?: string;
  superseded: ReadonlySet<string>;
  results?: ReadonlyMap<string, '待验收' | '未通过'>;
};

// Only attach to a visible answer explicitly named by the proposal. A manual
// draft or a decision from a filtered branch still needs its own entry.
export function groupReplyPlans(events: readonly TeamThreadEvent[], timeline?: {
  hidden: ReadonlySet<string>;
}, standalone?: ReadonlyMap<string, unknown>) {
  const answers = new Map<string, TeamThreadEvent>();
  const plansByAnswer = new Map<string, TeamThreadEvent[]>();
  const entries: TeamThreadEvent[] = [];
  for (const event of events) {
    if (timeline?.hidden.has(event.id)) continue;
    if (event.kind === 'agent_turn') answers.set(event.id, event);
    if (event.kind === 'plan_proposal' && !event.payload.manualAssignment && !standalone?.has(event.id)) {
      const id = event.payload.answerEventId;
      const answer = typeof id === 'string' && answers.get(id);
      if (answer && answer.threadId === event.threadId) {
        const plans = plansByAnswer.get(answer.id) ?? [];
        plans.push(event);
        plansByAnswer.set(answer.id, plans);
        continue;
      }
    }
    entries.push(event);
  }
  return { entries, plansByAnswer };
}

const stopNotices = new Set(['', '已停止执行', '执行已手动停止', '上次生成因应用重启而中断。']);

function emptyStop(event: TeamThreadEvent) {
  const p = event.payload;
  return event.kind === 'agent_turn' && event.resolved && !p.streaming && (p.stopped || p.interrupted)
    && !p.error && !p.hasAnswer && stopNotices.has(event.content.trim())
    && !p.finalContent && !p.thinking && !p.todos && !p.diffStats
    && ![p.steps, p.toolCalls].some(value => Array.isArray(value) && value.length);
}

// A member may report again after a retry. Keep the entire journal, but
// count only its latest status and never borrow recovery from another turn.
function latestReports(reports: TeamThreadEvent[], tasks: RoomTasks,
  review: TeamRoomBoard['review'], ended: ReadonlySet<string>) {
  const latest = new Map<string | TeamThreadEvent, TeamThreadEvent>();
  const superseded = new Set<string>();
  for (const report of reports) {
    const id = report.payload.roomTaskId || report.payload.childThreadId;
    // A receipt without a member id has no known siblings. Its event id
    // must not collide with another member's thread id.
    const key = typeof id === 'string' && id ? id : report;
    const previous = latest.get(key);
    if (previous) superseded.add(previous.id);
    latest.set(key, report);
  }
  let retrying = 0;
  const results = new Map<string, '待验收' | '未通过'>();
  const blocked: TeamThreadEvent[] = [];
  for (const report of latest.values()) {
    const { childAnswerId } = report.payload;
    const task = receiptTask(report, tasks);
    // Cancelling the remaining work keeps the last failed answer on the
    // card. It is history even when no newer reply replaced it.
    if (task?.status === 'cancelled') {
      superseded.add(report.id);
      continue;
    }
    // The task retains the failed answer until its retry settles. A later
    // receipt can also live in another group after an intervening message.
    if (task?.answerId && typeof childAnswerId === 'string' && childAnswerId) {
      if (task.answerId !== childAnswerId) {
        superseded.add(report.id);
        continue;
      }
      if (task.status === 'assigned' || task.status === 'running' || task.status === 'queued') {
        superseded.add(report.id);
        retrying++;
        continue;
      }
    }
    if (task) {
      const result = reviewResult(task, review, ended);
      if (result) {
        results.set(report.id, result);
        continue;
      }
      // Reopening clears the previous successful answer while it queues.
      if ((!receiptFailed(report) || report.payload.invalidToolOutput) && task.status !== 'done' && task.status !== 'blocked') {
        superseded.add(report.id);
        continue;
      }
    }
    if (receiptFailed(report)) blocked.push(report);
  }
  return { latest: [...latest.values()], blocked, completed: reports.length - superseded.size - blocked.length - results.size,
    retrying, superseded, results };
}

export function projectThreadActivity(events: readonly TeamThreadEvent[], rounds: Rounds,
  recovery?: { answerId: string; lastEventId: string; message: string }, roomBoard?: TeamRoomBoard) {
  const tasks = new Map(roomBoard?.tasks.map(task => [task.id, task]));
  const batches = roomBatchSubjects(roomBoard?.tasks);
  const groups = groupThreadReceipts(events, rounds, tasks);
  const review = currentRoomReview(roomBoard);
  const ended = endedReviewPlans(events);
  const activities = new Map<string, ThreadActivity>();
  const summariesAfterReports = new Set<string>();
  const attempts = new Map<string, TeamThreadEvent[]>();
  const hidden = new Set<string>();
  let retryAt: string | undefined;

  for (const [i, event] of events.entries()) {
    const next = events[i + 1];
    if (emptyStop(event) && next?.kind === 'agent_turn' && event.threadId === next.threadId
      && typeof event.payload.userEventId === 'string' && event.payload.userEventId
      && event.payload.userEventId === next.payload.userEventId
      && (event.payload.parentAnswerEventId ?? null) === (next.payload.parentAnswerEventId ?? null)
      && rounds.get(event.id)?.id === rounds.get(next.id)?.id) {
      const previous = attempts.get(event.id) ?? [];
      previous.push(event);
      attempts.delete(event.id);
      attempts.set(next.id, previous);
      hidden.add(event.id);
    }

    const reports = groups.get(event.id);
    if (!reports) continue;
    const { latest, blocked, completed, retrying, superseded, results } = latestReports(reports, tasks, review, ended);
    // An unrelated chat can separate these receipts from their approval. Keep
    // the recorded title, even when the member has since moved to another task.
    const planId = receiptTask(event, tasks)?.planId;
    const batch = planId ? batches.get(planId) : undefined;
    const current = latest.filter(report => !superseded.has(report.id));
    const blocker = blocked.length === 1 && current.length > 1;
    const subjects = blocker ? blocked : current.length ? current : latest;
    const subject = taskSubject(subjects.map(report => {
      const title = report.payload.childTitle;
      return { title: typeof title === 'string' && title.trim() || receiptTask(report, tasks)?.title };
    }));
    const reporter = subjects.length === 1 && subjects[0].payload.childThreadId;
    // Keep each report at its own point in the feed, even when the summary
    // starts streaming. Only omit an immediately repeated title for the same batch.
    const summary = events[i + reports.length];
    if (planId && subject && subject === batch?.title && summary?.kind === 'agent_turn'
      && summary.threadId === event.threadId && summary.payload.roomSummaryPlanId === planId) {
      summariesAfterReports.add(summary.id);
    }
    activities.set(event.id, { ...(results.size && { results }),
      ...(batch?.number && { batch: batch.number }), ...(typeof reporter === 'string' && { reporter }),
      reports, completed, failed: blocked.length, retrying, subject, superseded });
    if (recovery && reports.at(-1)?.id === recovery.lastEventId
      && recovery.answerId === event.payload.answerEventId && blocked.some(({ payload }) =>
        typeof payload.childTitle === 'string' && payload.childTitle &&
        recovery.message === '子线程「' + payload.childTitle + '」执行受阻，请检查后继续。')) {
      retryAt = event.id;
    }
  }
  return { activities, attempts, hidden, retryAt, batches, summariesAfterReports };
}
