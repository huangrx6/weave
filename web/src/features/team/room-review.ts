import type { TeamRoomBoard, TeamRoomReview, TeamRoomReviewInput, TeamThreadEvent } from '../../types/team';

type RoomTask = TeamRoomBoard['tasks'][number];

export function currentRoomReview(board?: TeamRoomBoard) {
  const review = board?.review;
  if (review && review.planId === board?.tasks.at(-1)?.planId) return review;
}

export function endedReviewPlans(events: readonly TeamThreadEvent[]) {
  const ended = new Set<string>();
  for (const event of events) {
    const review = event.payload.roomReview;
    if (review?.state === 'ended' && event.id === review.eventId) ended.add(review.planId);
  }
  return ended;
}

export function reviewResult(task: RoomTask, review?: TeamRoomReview, ended?: ReadonlySet<string>) {
  if (task.status !== 'done') return;
  if (review?.state === 'pending' && review.planId === task.planId) return '待验收';
  if (task.invalidToolOutput || ended?.has(task.planId) || (review?.state === 'ended' && review.planId === task.planId)) return '未通过';
}

export function taskProgressLabel(task: RoomTask, verdict?: ReturnType<typeof reviewResult>) {
  if (task.invalidToolOutput) return '未提交有效结果';
  return task.awaitingMerge ? '待合回' : verdict || ({
    queued: '排队中', assigned: '已分配', running: '执行中', blocked: '受阻', done: '已完成', cancelled: '已取消',
  })[task.status];
}

export function memberReviewLabel(memberId: string, roomId: string, board?: TeamRoomBoard) {
  const review = currentRoomReview(board);
  const planId = board?.tasks.at(-1)?.planId;
  if (memberId !== roomId) {
    const tasks = board?.tasks.filter(t => t.planId === planId && t.memberId === memberId);
    if (!tasks?.length) return;
    if (tasks.some(t => t.invalidToolOutput)) return '受阻 · 未提交有效结果';
  }
  if (review?.state === 'pending') return '待验收';
  if (review?.state === 'ended') return '验收未通过';
}

export function roomReviewForTurn(event: TeamThreadEvent, board?: TeamRoomBoard) {
  if (event.kind !== 'agent_turn' || !event.resolved || event.payload.streaming) return;
  const live = currentRoomReview(board);
  const active = live?.eventId === event.id && live.planId === event.payload.roomSummaryPlanId;
  const review = active ? live : event.payload.roomReview;
  if (!review || review.eventId !== event.id || review.planId !== event.payload.roomSummaryPlanId) return;
  return { review, pending: active && review.state === 'pending' };
}

export function reviewOptions(review: TeamRoomReview, board: TeamRoomBoard) {
  const tasks = board.tasks.filter(task => task.planId === review.planId && task.status === 'done');
  const suggested = new Map(review.items.map(item => [item.taskId, item.reason]));
  const choices = tasks.map(task => {
    const member = board.members.find(m => m.id === task.memberId);
    const unavailable = task.remoteText ? '远程任务请重新分配' : !member ? '成员已移除'
      : member.state !== 'ready' ? '成员暂不可用' : '';
    return { task, reason: review.verdict === 'unknown' ? '' : suggested.get(task.id) || '', unavailable };
  });
  const available = choices.filter(choice => !choice.unavailable);
  const proposed = available.filter(choice => suggested.has(choice.task.id)).map(choice => choice.task.id);
  const initial = proposed.length || available.length !== 1 ? proposed : [available[0].task.id];
  return {
    choices, initial,
    direct: review.verdict === 'rework' && proposed.length > 0 && proposed.length === review.items.length &&
      proposed.every(id => suggested.get(id)?.trim()),
    canAccept: !!tasks.length && !tasks.some(task => task.invalidToolOutput),
  };
}

export function reviewReturn(options: ReturnType<typeof reviewOptions>, selected: string[], feedback: string) {
  const { choices } = options;
  const targets = choices.filter(({ task, unavailable }) => !unavailable && selected.includes(task.id));
  const required = targets.some(target => !target.reason.trim());
  const clean = feedback.trim();
  const dependents = reviewDependents(choices.map(c => c.task), selected);
  const problem = choices.some(({ task }) => task.invalidToolOutput && !selected.includes(task.id))
    ? '请勾选所有未提交有效结果的任务。'
    : choices.some(({ task, unavailable }) => unavailable && dependents.includes(task))
      ? '有依赖任务无法自动退回，请重新分工。'
    : !targets.length ? '请选择要退回的任务。'
    : targets.length !== selected.length ? '可退回的任务已变化，请重新选择。'
    : required && !clean ? '请填写修改要求。' : clean.length > 2000 ? '修改要求不能超过 2000 字。' : '';
  const input: TeamRoomReviewInput = {
    action: 'return', taskIds: targets.map(target => target.task.id), ...(clean && { feedback: clean }),
  };
  return { required, problem, input, dependents: dependents.map(task => task.title) };
}

// The server reopens the dependency closure. Preview downstream work before
// the user confirms so the cost of a return is visible on both surfaces.
function reviewDependents(tasks: RoomTask[], selected: string[]) {
  const keys = new Set(tasks.filter(t => selected.includes(t.id)).map(t => t.key));
  let size = 0;
  while (size < keys.size) {
    size = keys.size;
    for (const task of tasks) {
      if (task.dependsOnKeys.some(key => keys.has(key))) keys.add(task.key);
    }
  }
  return tasks.filter(task => keys.has(task.key) && !selected.includes(task.id));
}
