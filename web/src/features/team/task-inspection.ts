import type { TeamRoomBoard, TeamThreadDetail } from '../../types/team';
import { memberHandoffSummary } from './collaboration-stream.ts';
import { reviewResultText } from './group-review.ts';
import { currentRoomReview, endedReviewPlans, reviewResult, taskProgressLabel } from './room-review.ts';
import { answerParts } from './round-index.ts';
import { DISPLAY_STATE_LABEL, SUBSTATE_LABEL } from './team-display.ts';
import { resolveTaskTarget, roomSummaryTarget, roomTaskTarget, roomTaskWait } from './thread-task-board.ts';

type Task = TeamRoomBoard['tasks'][number];

// A member can own several cards, plus unrelated direct messages. A queued
// assignment has no transcript yet, so use only its exact approved plan node.
function assignedNode(root: TeamThreadDetail, task: Task) {
  const plan = root.events.find(event => event.threadId === root.thread.id && event.id === task.planId &&
    event.kind === 'plan_proposal' && event.resolved);
  const { taskIds, createdThreadIds, nodes } = plan?.payload ?? {};
  if (!Array.isArray(taskIds) || !Array.isArray(createdThreadIds) || !Array.isArray(nodes)) return;
  const index = taskIds.indexOf(task.id);
  if (index >= 0 && createdThreadIds[index] === task.memberId && nodes[index]?.key === task.key) return nodes[index];
}

export function taskInspection(root: TeamThreadDetail, detail: TeamThreadDetail | null, memberId: string, taskId: string) {
  if (!detail || detail.thread.id !== memberId || detail.thread.parentThreadId !== root.thread.id ||
    detail.thread.workspace !== root.thread.workspace) return;
  const { thread, events } = detail;
  const member = root.children.find(item => item.id === memberId);
  const active = !!member && member.internalSubstate !== 'removed' && thread.internalSubstate !== 'removed';
  const writable = active && root.thread.displayState !== 'settled' && !root.thread.groupMerged;
  if (!taskId) {
    if (!member || root.thread.roomId || root.roomBoard || thread.roomId) return;
    return {
      title: thread.title, status: DISPLAY_STATE_LABEL[thread.displayState],
      prompt: thread.description || events.find(event => event.kind === 'user_message' && event.threadId === memberId)?.content,
      criteria: thread.acceptanceCriteria, answer: reviewResultText(detail), answerId: undefined, conclusion: undefined,
      active, changes: false, summary: undefined, note: thread.lastError,
    };
  }

  const board = root.roomBoard;
  const task = board?.tasks.find(row => row.id === taskId && row.memberId === memberId);
  if (!board || !task || root.thread.id !== root.thread.roomId) return;
  const target = roomTaskTarget(root.thread.id, task, member ?? thread);
  const result = resolveTaskTarget(target, detail, root.thread.workspace);
  if (!result) return;

  const own = events.filter(event => event.threadId === memberId && event.payload.roomTaskId === taskId);
  const dispatch = own.filter(event => event.kind === 'user_message' && event.payload.roomAssignment).at(-1);
  const assignment = dispatch?.payload.roomAssignment;
  const node = assignedNode(root, task);
  const criteria = assignment && typeof assignment === 'object' && 'acceptanceCriteria' in assignment
    ? assignment.acceptanceCriteria : node?.acceptanceCriteria;
  const prompt = dispatch?.content || (typeof node?.description === 'string' ? node.description : task.title);
  // Ignore the previous (failed) answer during retry. A streaming turn must
  // belong to this assignment even when another member question is live.
  const answer = result.answer ?? (task.status === 'running'
    ? own.filter(event => event.kind === 'agent_turn' && !event.resolved && event.id !== task.answerId).at(-1) : undefined);
  const review = currentRoomReview(board);
  const verdict = reviewResult(task, review, endedReviewPlans(root.events));
  const status = taskProgressLabel(task, verdict);
  const note = task.invalidToolOutput ? '成员未提交有效结果'
    : verdict === '待验收' ? review?.items.find(item => item.taskId === taskId)?.reason
    : task.status === 'blocked' ? SUBSTATE_LABEL[thread.internalSubstate] || task.summary || '任务受阻'
    : task.status === 'queued' ? roomTaskWait(task, board.tasks.filter(row => row.planId === task.planId))
    : undefined;
  const trial = root.events.some(event => event.id === task.planId && event.payload.parallelOptions);
  const changes = writable && !trial && !!(task.awaitingMerge || task.awaitingOwnMerge)
    && !!thread.worktreeId && member?.worktreeId === thread.worktreeId;
  const summary = roomSummaryTarget(board, root.events.filter(event => event.threadId === root.thread.id), task.planId);
  const text = !task.invalidToolOutput && answer ? answerParts(answer).trailingText : '';
  const conclusion = answer?.resolved && !answer.payload.streaming && !answer.payload.error &&
    !answer.payload.stopped && !answer.payload.interrupted ? memberHandoffSummary(task, answer.id, text) : undefined;
  return {
    title: task.title, status, prompt, criteria: typeof criteria === 'string' ? criteria : '',
    answer: text || (!answer && !task.invalidToolOutput && task.status === 'done' ? task.summary : ''), conclusion,
    answerId: target.answerId, active, changes, summary, note,
  };
}
