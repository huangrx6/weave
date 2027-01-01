import test from 'node:test';
import assert from 'node:assert/strict';
import { consumePanePatches, createPaneUpdates, editPaneDraft, managerChatState, memberHandoffSummary, memberMessageTarget, memberTaskAnchor, memberTaskSession, mergePaneSnapshot, paneRetry, paneRetryTarget, paneRouting, patchPaneTurn } from '../../web/src/features/team/collaboration-stream.ts';
import { projectRounds } from '../../web/src/features/team/thread-rounds.ts';

test('only a completed handoff without prose needs a visible summary for its own reply', () => {
  const task = { status: 'done', answerId: 'retry', summary: '净额为 1344 分' };
  const packet = '```pi-result\n{"data":{"netCents":1344}}\n```';
  for (const text of ['', packet, packet.replaceAll('\n', '\r\n')]) {
    assert.equal(memberHandoffSummary(task, 'retry', text), task.summary);
  }
  for (const text of ['已核对。\n' + packet, packet + '\n已核对。', packet + '\n' + packet, packet.replace('pi-result', 'json')]) {
    assert.equal(memberHandoffSummary(task, 'retry', text), undefined);
  }
  assert.equal(memberHandoffSummary(task, 'original', packet), undefined);
  assert.equal(memberHandoffSummary({ ...task, status: 'blocked' }, 'retry', packet), undefined);
});

function detail(id, seq, resolved = false) {
  return { thread: { id }, events: [
    { id: 'input', threadId: id, kind: 'user_message', content: 'goal', payload: {} },
    {
      id: 'turn', threadId: id, kind: 'agent_turn', content: 'text' + seq, resolved,
      payload: { streaming: !resolved, streamSeq: seq, userEventId: 'input' },
    },
  ] };
}

test('bursts ahead of a turn require one follow-up read and keep only the newest complete text', async () => {
  const reads = [];
  const updates = createPaneUpdates(() => new Promise(resolve => reads.push(resolve)));
  const patch = streamSeq => ({ id: 'turn', content: 'live' + streamSeq, payload: { streamSeq } });
  updates.refresh();
  for (const seq of [1, 2, 6, 3, '7', Infinity, 6]) assert.equal(updates.bufferIfUnknown(patch(seq)), true);
  assert.equal(reads.length, 1);
  const empty = { ...detail('A', 0), events: [] };
  assert.equal(updates.snapshot(empty), empty);
  reads[0]();
  await Promise.resolve();
  assert.equal(reads.length, 2);
  const visible = updates.snapshot(detail('A', 0));
  assert.equal(visible.events[1].content, 'live6');
  assert.equal(updates.bufferIfUnknown(patch(7)), false);
  assert.equal(patchPaneTurn(visible, 'A', patch(7)).events[1].content, 'live7');
  reads[1]();
  await Promise.resolve();
  assert.equal(reads.length, 2);
});

test('switching away discards scheduled reads and late patches cannot overwrite completed answers', async () => {
  const reads = [];
  const updates = createPaneUpdates(() => new Promise(resolve => reads.push(resolve)));
  updates.bufferIfUnknown({ id: 'turn', content: 'late', payload: { streamSeq: 8 } });
  updates.refresh();
  const final = detail('A', 2, true);
  assert.equal(updates.snapshot(final), final);
  updates.dispose();
  reads[0]();
  await Promise.resolve();
  assert.equal(reads.length, 1);
});

test('a pane updates only its own live turn and ignores late or duplicate packets', () => {
  const initial = detail('A', 2);
  const patch = { id: 'turn', content: 'new', payload: { streamSeq: 3 } };
  assert.equal(patchPaneTurn(initial, 'B', patch), initial);
  assert.equal(patchPaneTurn(initial, 'A', { ...patch, id: 'input' }), initial);
  assert.equal(patchPaneTurn(initial, 'A', { ...patch, id: 'unknown' }), initial);
  for (const streamSeq of [undefined, null, '7', Infinity, NaN, 3.2, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(patchPaneTurn(initial, 'A', { ...patch, payload: { streamSeq } }), initial);
  }
  const next = patchPaneTurn(initial, 'A', patch);
  assert.equal(initial.events[1].content, 'text2');
  assert.equal(next.events[0], initial.events[0]);
  assert.equal(next.events[1].content, 'new');
  assert.equal(next.events[1].payload.userEventId, 'input');
  assert.equal(patchPaneTurn(next, 'A', patch), next);
  assert.equal(patchPaneTurn(next, 'A', initial.events[1]), next);
  const settled = detail('A', 2, true);
  assert.equal(patchPaneTurn(settled, 'A', patch), settled);
});

test('lagging snapshots refresh metadata without rolling back a streamed or settled answer', () => {
  const newer = detail('A', 4);
  const old = detail('A', 2);
  old.thread.title = 'renamed';
  old.events[1].payload.readingLog = ['read'];
  const merged = mergePaneSnapshot(newer, old);
  assert.equal(merged.thread.title, 'renamed');
  assert.equal(merged.events[1].content, 'text4');
  assert.deepEqual(merged.events[1].payload.readingLog, ['read']);
  const final = detail('A', 3, true);
  assert.equal(mergePaneSnapshot(merged, final).events[1], final.events[1]);
  assert.equal(mergePaneSnapshot(final, newer).events[1].payload.streaming, false);
  const other = detail('B', 1);
  assert.equal(mergePaneSnapshot(final, other), other);
  const moved = detail('A', 1);
  moved.thread.workspace = '/another';
  assert.equal(mergePaneSnapshot(final, moved), moved);
});

function route(detail, selected = '', hasDraft = false, branch = '', taskId) {
  return paneRouting(detail.thread, detail.events, projectRounds(detail.events), selected, hasDraft, branch, detail.roomBoard, taskId);
}

test('a member draft never changes from a private question to a blocked task or between blocked cards', () => {
  const state = detail('B', 1, true);
  Object.assign(state.thread, { parentThreadId: 'R', roomId: 'R', displayState: 'needs_you', internalSubstate: 'failed' });
  const first = { id: 'first', memberId: 'B', status: 'blocked' };
  const next = { ...first, id: 'second', status: 'queued' };
  state.roomBoard = { tasks: [first, next] };
  const draft = taskId => route(state, '', true, '', taskId);
  assert.equal(draft().ready, false, 'a private draft must not restart a task');
  assert.equal(draft().stale, true);
  assert.equal(route(state).taskId, first.id);
  assert.equal(draft(first.id).ready, true);
  first.status = 'done';
  next.status = 'blocked';
  assert.equal(draft(first.id).ready, false);
  assert.equal(draft(first.id).stale, true);
  assert.equal(draft(next.id).ready, true);
  next.status = 'cancelled';
  state.thread.displayState = 'ready';
  assert.equal(draft(next.id).ready, false, 'a withdrawn assignment cannot become a private follow-up');
  assert.equal(draft().ready, true);
});

test('edits and attached references keep the original member task until the draft is cleared', () => {
  const member = { id: 'B', roomId: 'R', parentThreadId: 'R' };
  const empty = { text: '', target: '' };
  const first = editPaneDraft(empty, '核对金额', { taskId: 'first' });
  const changed = editPaneDraft(first, '核对金额 @账单', { taskId: 'second' });
  assert.deepEqual(memberMessageTarget(member, changed.taskId), { expectedRoomTaskId: 'first' });
  const cleared = editPaneDraft(changed, '', { taskId: 'second' });
  const typed = editPaneDraft(cleared, '换个问题', {});
  const appended = editPaneDraft(typed, '换个问题 @说明', { taskId: 'second' });
  assert.deepEqual(memberMessageTarget(member, appended.taskId), { expectedRoomTaskId: null });
  assert.deepEqual(memberMessageTarget({ id: 'R', roomId: 'R' }), {});
  assert.deepEqual(memberMessageTarget({ id: 'legacy', parentThreadId: 'R' }), {});
});

test('a stream arriving before the turn placeholder survives one outstanding read', () => {
  const early = new Map([['turn', detail('A', 3).events[1]]]);
  const before = detail('A', 0);
  before.events.pop();
  assert.equal(consumePanePatches(before, early, true), before);
  assert.equal(early.size, 1);
  const current = consumePanePatches(detail('A', 0), early, false);
  assert.equal(current.events[1].content, 'text3');
  assert.equal(early.size, 0);
  early.set('turn', detail('A', 5).events[1]);
  assert.equal(consumePanePatches(before, early, false), before);
  assert.equal(early.size, 0);
});

test('concurrent turns require an explicit target for steering and stopping, even when one disappears', () => {
  const state = detail('A', 1);
  state.thread.displayState = 'running';
  assert.equal(route(state).steer, 'turn');
  assert.equal(route(state).stop, 'turn');
  assert.equal(route(state).ready, true);
  const other = { ...state.events[1], id: 'second', payload: { streaming: true } };
  state.events.push(other);
  const multiple = route(state);
  assert.equal(multiple.ready, false);
  assert.equal(multiple.stop, undefined);
  assert.equal(multiple.steer, undefined);
  assert.equal(route(state, 'second').steer, 'second');
  assert.equal(route(state, 'second').stop, 'second');
  state.events[1].resolved = true;
  for (const target of ['turn', '']) {
    const preserved = route(state, target, true);
    assert.equal(preserved.stale, true);
    assert.equal(preserved.stop, undefined);
    assert.equal(preserved.steer, undefined);
    assert.equal(preserved.ready, false);
  }
  assert.equal(route(state, 'second', true).ready, true);
  state.thread.displayState = 'ready';
  other.resolved = true;
  assert.equal(route(state, 'second', true).ready, false);
  assert.equal(route(state, '', true).ready, true);
});

test('a member can branch from an assignment without a user event while another answer is live', () => {
  const state = detail('A', 1);
  state.thread.displayState = 'running';
  state.events.unshift({ id: 'assignment', threadId: 'A', kind: 'agent_turn', resolved: true, content: 'report', payload: {} });
  const branch = () => route(state, '', true, 'assignment');
  assert.deepEqual(branch().from, { roundId: 'assignment', answerEventId: 'assignment' });
  assert.equal(branch().ready, true);
  assert.equal(branch().steer, undefined);
  assert.equal(branch().stop, undefined);
  state.events.shift();
  assert.equal(branch().stale, true);
  assert.equal(branch().ready, false);
  assert.equal(branch().steer, undefined);
});

test('branch drafts reject replaced, blocked and foreign answers and wait for an editable member', () => {
  const state = detail('A', 1, true);
  state.thread.displayState = 'ready';
  const branch = () => route(state, '', true, 'turn');
  assert.deepEqual(branch().from, { roundId: 'input', answerEventId: 'turn' });
  for (const restriction of [{ groupMerged: true }, { verifyStatus: 'running' }, { displayState: 'settled' }]) {
    assert.equal(route({ ...state, thread: { ...state.thread, ...restriction } }, '', true, 'turn').ready, false);
  }
  const answer = state.events[1];
  state.events.push({ ...answer, id: 'replacement' });
  assert.equal(branch().from, undefined);
  assert.equal(branch().ready, false);
  state.events.pop();
  answer.payload.continuation = 'blocked';
  assert.equal(branch().ready, false);
  delete answer.payload.continuation;
  answer.threadId = 'B';
  assert.equal(branch().ready, false);
});

test('permission gates identify their answer and suppress steering until resolved', () => {
  const state = detail('A', 1);
  Object.assign(state.thread, { displayState: 'needs_you', internalSubstate: 'awaiting_permission' });
  const permission = { id: 'permission', threadId: 'A', kind: 'permission_request',
    resolved: false, payload: { answerEventId: 'turn' } };
  state.events.push(permission, { ...permission, threadId: 'B', id: 'foreign' });
  const blocked = route(state);
  assert.deepEqual(blocked.pending, [permission]);
  assert.equal(blocked.waiting.has('turn'), true);
  assert.equal(blocked.stop, 'turn');
  assert.equal(blocked.steer, undefined);
  assert.equal(blocked.ready, false);
  state.events.push({ ...state.events[1], id: 'sibling', payload: { streaming: true } });
  assert.deepEqual([...route(state).permissionTargets], [['permission', 'turn']]);
  assert.equal(route(state, 'sibling').stop, undefined);
  assert.equal(route(state, 'turn').stop, 'turn');
  state.events.push({ ...permission, id: 'other-permission', payload: { answerEventId: 'sibling' } });
  assert.deepEqual([...route(state).permissionTargets], [['permission', 'turn'], ['other-permission', 'sibling']]);
  state.events.pop();
  permission.resolved = true;
  state.thread.displayState = 'running';
  assert.equal(route(state, 'turn').ready, true);
  state.events.push({ ...permission, id: 'question', kind: 'escalation', resolved: false });
  assert.equal(route(state, 'turn').ready, false);
  assert.equal(route(state, 'turn').steer, undefined);
});

test('recovery reuses progress and never competes with verification, queued work or active turns', () => {
  const state = detail('A', 3, true);
  const { thread, events: [, turn] } = state;
  Object.assign(thread, { displayState: 'needs_you', internalSubstate: 'failed' });
  assert.equal(paneRetry(thread, turn).label, '重试');
  assert.equal(paneRetry(thread, turn).options, undefined);
  turn.payload.hasAnswer = true;
  assert.equal(paneRetry(thread, turn), undefined, 'A successful answer needs neither a retry nor a second chat view');
  turn.payload.hasAnswer = false;
  thread.changedFiles = 2;
  assert.equal(paneRetry(thread, turn).options.trigger, 'resume');
  thread.changedFiles = 0;
  for (const substate of ['interrupted', 'stopped']) {
    thread.internalSubstate = substate;
    assert.equal(paneRetry(thread, turn).label, '继续执行');
  }
  assert.equal(paneRetry(thread, detail('A', 4).events[1]), undefined);
  thread.verifyStatus = 'running';
  assert.equal(paneRetry(thread, turn), undefined);
  assert.equal(route(state).ready, false);
  thread.verifyStatus = 'none';
  for (const displayState of ['pending', 'settled', 'running']) {
    thread.displayState = displayState;
    assert.equal(paneRetry(thread, turn), undefined);
    assert.equal(route(state).ready, false);
  }
});

test('取消任务后不能从中断的回答重试，成员仍可接收普通追问', () => {
  const state = detail('B', 2, true);
  const { thread, events: [, turn] } = state;
  Object.assign(thread, { roomId: 'R', parentThreadId: 'R', displayState: 'needs_you', internalSubstate: 'stopped' });
  Object.assign(turn.payload, { roomTaskId: 'old', stopped: true });
  const cancelled = { id: 'old', memberId: 'B', status: 'cancelled', answerId: turn.id };
  state.roomBoard = { tasks: [cancelled] };
  assert.equal(paneRetry(thread, turn, state.roomBoard), undefined);
  assert.equal(paneRetry(thread, { ...turn, payload: { ...turn.payload, cancelled: true } }), undefined);
  for (const patch of [{ memberId: 'other' }, { id: 'other' }, { status: 'blocked' }]) {
    assert.ok(paneRetry(thread, turn, { tasks: [{ ...cancelled, ...patch }] }));
  }
  Object.assign(thread, { displayState: 'ready', internalSubstate: 'answered' });
  assert.ok(route(state).ready);
  const followup = { ...turn, id: 'new', payload: { error: true } };
  Object.assign(thread, { displayState: 'needs_you', internalSubstate: 'failed' });
  assert.ok(paneRetry(thread, followup, state.roomBoard));
});

test('a reservation interrupted before its first reply recovers on its own card, never on the previous reply', () => {
  const { thread, events } = detail('B', 2, true);
  Object.assign(thread, { roomId: 'R', parentThreadId: 'R', displayState: 'needs_you', internalSubstate: 'interrupted' });
  const previous = events[1];
  Object.assign(previous.payload, { roomTaskId: 'first', hasAnswer: true });
  events.push({ kind: 'user_message', id: 'dispatch', threadId: 'B', payload: { roomTaskId: 'next', roomAssignment: {} } });
  const blocked = { id: 'next', memberId: 'B', status: 'blocked', answerId: null };
  const board = { tasks: [
    { id: 'peer', memberId: 'C', status: 'blocked' },
    { id: 'first', memberId: 'B', status: 'done', answerId: previous.id }, blocked,
  ] };
  const target = paneRetryTarget(thread, events, board);
  assert.equal(paneRetry(thread, target.turn, board)?.label, '继续执行');
  assert.deepEqual(target, { taskId: blocked.id, turn: undefined });
  previous.payload.interrupted = true;
  assert.deepEqual(paneRetryTarget(thread, events, board), target);
  assert.notEqual(paneRetryTarget(thread, events, { tasks: [{ ...blocked, id: 'other' }] }).taskId, target.taskId);
  const answer = { ...previous, id: 'new', payload: { roomTaskId: blocked.id, interrupted: true } };
  events.push(answer);
  blocked.answerId = answer.id;
  assert.equal(paneRetryTarget(thread, events, board).turn, answer);
  assert.equal(paneRetryTarget(thread, events).turn, answer);
});

test('a CLI reply reporting a blocked task is retryable only on its matching current answer', () => {
  const { thread, events: [, turn] } = detail('B', 2, true);
  Object.assign(thread, { roomId: 'R', parentThreadId: 'R', displayState: 'needs_you', internalSubstate: 'failed' });
  Object.assign(turn.payload, { roomTaskId: 'amount', hasAnswer: true, error: false });
  const blocked = { id: 'amount', memberId: 'B', status: 'blocked', answerId: turn.id };
  const board = { tasks: [
    { id: 'previous', memberId: 'B', status: 'done', answerId: 'old' },
    { id: 'followup', memberId: 'B', status: 'queued' }, blocked,
  ] };
  assert.equal(paneRetry(thread, turn, board)?.label, '重试');
  assert.equal(memberTaskSession(thread, board).status, '任务受阻');
  assert.equal(memberTaskSession({ ...thread, internalSubstate: 'awaiting_permission' }, board).status, '待授权');
  turn.payload.steps = [{ kind: 'tool' }];
  assert.equal(paneRetry(thread, turn, board)?.options?.trigger, 'resume');
  for (const patch of [{ answerId: 'old' }, { memberId: 'C' }, { id: 'other' },
    { status: 'assigned' }, { status: 'running' }, { status: 'done' }, { status: 'cancelled' }]) {
    assert.equal(paneRetry(thread, turn, { tasks: [{ ...blocked, ...patch }] }), undefined);
  }
  assert.equal(paneRetry(thread, { ...turn, payload: { hasAnswer: true } }, board), undefined);
  assert.equal(paneRetry(thread, { ...turn, threadId: 'C' }, board), undefined);
  assert.equal(paneRetry(thread, turn), undefined);
});

test('invited members accept a first message without a task or live reply', () => {
  const member = { id: 'worker', roomId: 'room', displayState: 'ready', internalSubstate: 'waiting_task' };
  const result = route({ thread: member, events: [] }, '', true);
  assert.equal(result.ready, true);
  assert.equal(result.from, undefined);
  assert.equal(result.steer, undefined);
  assert.equal(route({ thread: { ...member, displayState: 'pending' }, events: [] }).ready, false);
});

test('manager can discuss during dispatch, with summary and queue reserved and no batch-wide stop', () => {
  const { thread, events } = detail('R', 1);
  Object.assign(thread, { roomId: 'R', displayState: 'running' });
  const active = events[1].payload;
  const state = (working = true, feed = events) => managerChatState(thread, feed, working);
  assert.deepEqual(state(true, []), { summary: false, queued: false, roomChat: true, running: false });
  assert.equal(state(true, detail('A', 2).events).running, false);
  active.roomChat = true;
  assert.equal(state().running, true);
  assert.equal(state(false).roomChat, true, 'steering retains read-only scope after last task settles');
  delete active.roomChat;
  active.roomSummaryPlanId = 'approved';
  assert.deepEqual(state(false), { summary: true, queued: false, roomChat: false, running: false });
  Object.assign(thread, { displayState: 'pending', internalSubstate: 'summary_queued' });
  assert.equal(state(false, []).summary, true);
  thread.internalSubstate = 'queued';
  assert.equal(state(false, []).queued, true);
  Object.assign(thread, { displayState: 'needs_you', internalSubstate: 'failed' });
  assert.equal(state(true, []).roomChat, true);
  assert.deepEqual(state(false, []), { summary: false, queued: false, roomChat: false, running: false });
});

test('delivery allows idle local member discussion, including steering while delivery finishes', () => {
  const { thread, events } = detail('B', 1);
  Object.assign(thread, { roomId: 'R', parentThreadId: 'R', displayState: 'ready' });
  const idle = paneRouting(thread, [], projectRounds([]), '', false, '', undefined, undefined, true);
  assert.equal(idle.ready, true);
  assert.equal(idle.roomChat, true);
  events[1].payload.roomChat = true;
  thread.displayState = 'running';
  const active = route({ thread, events });
  assert.equal(active.steer, 'turn');
  assert.equal(active.roomChat, true);
});

test('room membership reserves only the assigned member and permits read-only discussion with idle local members', () => {
  const thread = { id: 'B', parentThreadId: 'R', roomId: 'R', displayState: 'ready', internalSubstate: 'waiting_task' };
  const state = { thread, events: [], roomBoard: { tasks: [] } };
  const active = { memberId: 'A', status: 'running' };
  const old = { memberId: 'B', status: 'done' };
  assert.equal(route(state).ready, true);
  state.roomBoard.tasks.push(active);
  assert.equal(route(state).ready, true);
  assert.equal(route(state).roomChat, true);
  const remote = route({ ...state, thread: { ...thread, executionHostId: 'remote' } });
  assert.equal(remote.ready, false);
  assert.match(remote.disabledReason, /远程成员/);
  state.roomBoard.tasks.unshift(old);
  thread.internalSubstate = 'answered';
  assert.equal(route(state).ready, true);
  assert.equal(route(state).roomChat, true);
  assert.equal(route({ ...state, thread: { ...thread, roomId: '' } }).ready, true);
  assert.equal(route({ ...state, thread: { ...thread, id: 'R', parentThreadId: '' } }).ready, true);
  for (const status of ['done', 'cancelled']) {
    active.status = status;
    assert.equal(route(state).ready, true);
    assert.equal(route(state).roomChat, false);
    assert.equal(route(state).canBranch, true);
    assert.equal(route(state).disabledReason, '');
  }
});

test('live room cards take priority over queued cards but never accept a historical branch', () => {
  const state = detail('B', 1, true);
  const card = { memberId: 'B', status: 'assigned' };
  state.roomBoard = { tasks: [{ memberId: 'B', status: 'queued' }, card] };
  Object.assign(state.thread, { parentThreadId: 'R', roomId: 'R', displayState: 'pending' });
  assert.match(route(state).disabledReason, /任务开始后/);
  state.thread.displayState = 'running';
  state.events.push({ ...state.events[1], id: 'new', resolved: false, payload: { streaming: true } });
  card.status = 'running';
  assert.equal(route(state).ready, true);
  assert.equal(route(state).canBranch, false);
  assert.equal(route(state).steer, 'new');
  const draft = route(state, '', true, 'turn');
  assert.equal(draft.ready, false);
  assert.equal(draft.from, undefined);
  assert.match(draft.disabledReason, /历史回答/);
  state.events.pop();
  Object.assign(state.thread, { displayState: 'needs_you', internalSubstate: 'failed' });
  card.status = 'blocked';
  assert.equal(route(state).ready, true);
  assert.equal(route(state).canBranch, false);
  assert.ok(paneRetry(state.thread, state.events[1], state.roomBoard));
  card.status = 'cancelled';
  assert.equal(route(state).ready, false);
  assert.equal(paneRetry(state.thread, state.events[1], state.roomBoard), undefined);
});

test('a reused member distinguishes the selected queue card, its prerequisites and the active task', () => {
  const member = { id: 'B', roomId: 'R', parentThreadId: 'R', internalSubstate: 'working' };
  const old = { id: 'old', memberId: 'B', planId: '1', title: '上轮接口', key: 'api', status: 'done' };
  const api = { ...old, memberId: 'A', id: 'api', planId: '2', title: '导出接口', status: 'running' };
  const next = { id: 'next', memberId: 'B', planId: '2', title: '联调', key: 'qa', status: 'queued', dependsOnKeys: ['api'] };
  const current = { ...next, id: 'ui', title: '导出按钮', key: 'ui', status: 'running', dependsOnKeys: [] };
  const board = { tasks: [old, api, next, current] };
  assert.equal(memberTaskSession(member, board).task, current);
  assert.equal(memberTaskSession(member, board).queued, 1);
  assert.equal(memberTaskSession(member, board, old.id).task, current);
  assert.equal(memberTaskSession(member, board, api.id).target, undefined);
  const preview = memberTaskSession(member, board, next.id);
  assert.equal(preview.preview, true);
  assert.equal(preview.current, current);
  assert.equal(preview.task, next);
  assert.equal(preview.status, '等待「导出接口」完成');
  assert.equal(memberTaskAnchor(member, [], next, 'old'), undefined);
  current.status = 'done';
  Object.assign(api, { status: 'done', awaitingMerge: true });
  assert.equal(memberTaskSession(member, board, next.id).preview, false);
  assert.equal(memberTaskSession(member, board).status, '等待「导出接口」合回');
  next.status = 'assigned';
  assert.equal(memberTaskSession(member, board).current, next);
  assert.equal(memberTaskSession(member, board).queued, 0);
  next.status = 'done';
  assert.equal(memberTaskSession(member, board).task, undefined);
  assert.equal(memberTaskSession({ ...member, roomId: '' }, board), undefined);
});

test('member board jumps follow retries without landing on the previous failure or another assignment', () => {
  const member = { id: 'B', internalSubstate: 'failed' };
  const card = { id: 'api', memberId: 'B', status: 'blocked', answerId: 'failed' };
  const prompt = { id: 'prompt', threadId: 'B', kind: 'user_message', payload: { roomTaskId: 'api', roomAssignment: {} } };
  const failed = { id: 'failed', threadId: 'B', kind: 'agent_turn', payload: { roomTaskId: 'api' }, resolved: true };
  const events = [prompt, failed];
  const jump = () => memberTaskAnchor(member, events, card, 'failed');
  assert.deepEqual(jump(), { kind: 'answer', id: 'failed' });
  card.status = 'running';
  assert.deepEqual(jump(), { kind: 'prompt', id: 'prompt' });
  const retry = { ...failed, id: 'retry', resolved: false };
  events.push(retry, { ...retry, id: 'other', payload: { roomTaskId: 'ui' } }, { ...retry, id: 'foreign', threadId: 'A' });
  assert.deepEqual(jump(), { kind: 'answer', id: 'retry' });
  card.status = 'blocked';
  member.internalSubstate = 'awaiting_permission';
  assert.deepEqual(jump(), { kind: 'answer', id: 'retry' });
  const request = { id: 'permission', kind: 'permission_request', threadId: 'B', payload: { answerEventId: 'retry' } };
  events.push({ ...request, id: 'unrelated', payload: { answerEventId: 'other' } }, request);
  assert.deepEqual(jump(), { kind: 'decision', id: 'permission' });
  request.resolved = true;
  assert.deepEqual(jump(), { kind: 'answer', id: 'retry' });
  Object.assign(card, { status: 'done', answerId: 'success' });
  assert.deepEqual(jump(), { kind: 'answer', id: 'success' });
  assert.equal(memberTaskAnchor({ id: 'A' }, events, card), undefined);
  assert.deepEqual(memberTaskAnchor(member, events, undefined, 'legacy'), { kind: 'answer', id: 'legacy' });
});
