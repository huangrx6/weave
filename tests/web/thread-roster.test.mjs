import assert from 'node:assert/strict';
import test from 'node:test';
import { rosterControls, splitThreadChildren } from '../../web/src/features/team/thread-roster.ts';
import { hasTaskBoard } from '../../web/src/features/team/thread-task-board.ts';
import { removedMemberMessages } from '../../web/src/features/team/removed-member-history.ts';

const room = { id: 'room', roomId: 'room', workspace: '/example', executionHostId: 'local',
  displayState: 'ready', internalSubstate: 'draft', kind: 'orchestrator' };
const member = { ...room, id: 'dev', parentThreadId: room.id, kind: 'worker', botPresetId: 'developer',
  internalSubstate: 'waiting_task' };

test('room and legacy plan members stay in the rail, autonomous workers belong only to the summary', () => {
  const root = { ...room, roomId: undefined };
  const worker = { ...member, roomId: undefined, internalSubstate: 'working' };
  const plan = [{ kind: 'user_message', payload: { launchMode: 'plan' } }];
  assert.deepEqual(splitThreadChildren(room, [member], hasTaskBoard(room, [])), { members: [member], workers: [] });
  assert.deepEqual(splitThreadChildren(root, [worker], hasTaskBoard(root, plan)), { members: [worker], workers: [] });
  const blocked = { ...worker, id: 'review', displayState: 'needs_you' };
  assert.deepEqual(splitThreadChildren(root, [
    worker, blocked, member, { ...worker, workspace: '/other' }, { ...worker, parentThreadId: 'other' },
    { ...worker, internalSubstate: 'removed' }, { ...worker, id: root.id },
  ], hasTaskBoard(root, [])), { members: [], workers: [worker, blocked] });
});

test('roster actions omit naming for all rows and only allow removing room workers', () => {
  assert.deepEqual(rosterControls(room, room), {
    memory: true, location: true, stop: false, removeReason: undefined,
  });
  assert.deepEqual(rosterControls(room, member), {
    memory: true, location: true, stop: false, removeReason: '',
  });
  assert.equal(rosterControls(room, { ...member, botPresetId: '' }).memory, false);
  const solo = { ...room, kind: 'standalone', roomId: undefined };
  assert.equal('rename' in rosterControls(solo, solo), false);
  assert.equal(rosterControls(solo, member).removeReason, undefined);
  assert.equal(rosterControls(room, { ...member, parentThreadId: 'other' }).removeReason, undefined);
  assert.equal(rosterControls(room, member, undefined, true).removeReason, undefined);
});

test('only a single running conversation can be stopped from its row', () => {
  const running = { ...member, displayState: 'running', internalSubstate: 'working' };
  const lead = { ...room, displayState: 'running', internalSubstate: 'orchestrating' };
  assert.equal(rosterControls(room, running).stop, true);
  assert.equal(rosterControls(room, running, undefined, true).stop, false);
  assert.equal(rosterControls(lead, lead).stop, false);
  const busy = { ...lead, internalSubstate: 'working' };
  assert.equal(rosterControls(busy, busy, { tasks: [{ status: 'assigned', memberId: member.id }] }).stop, false);
  assert.equal(rosterControls(busy, busy).stop, false);
  assert.equal(rosterControls(busy, busy, undefined, false, true).stop, true);
  assert.equal(rosterControls(busy, busy, { tasks: [{ status: 'assigned', memberId: member.id }] }, false, true).stop, true);
  assert.equal(rosterControls(busy, busy, undefined, true, true).stop, false);
  const remote = { ...running, executionHostId: 'remote' };
  assert.deepEqual(rosterControls(room, remote), {
    memory: false, location: false, stop: false, removeReason: '请等待执行结束',
  });
  remote.remote = { pending: { state: 'running', answerEventId: 'answer' } };
  assert.equal(rosterControls(room, remote).stop, true);
  remote.remote.pending.state = 'stop_unknown';
  assert.equal(rosterControls(room, remote).stop, false);
});

test('the removal reason is scoped to the selected worker, including all open assignments', () => {
  const board = { tasks: [
    { memberId: 'another', status: 'running' },
    { memberId: member.id, status: 'done' },
    { memberId: member.id, status: 'cancelled' },
  ] };
  assert.equal(rosterControls(room, member, board).removeReason, '');
  for (const status of ['assigned', 'running', 'queued', 'blocked']) {
    const tasks = [{ memberId: member.id, status }, ...board.tasks];
    assert.match(rosterControls(room, member, { tasks }).removeReason, /任务/);
  }
  for (const change of [{ displayState: 'pending' }, { internalSubstate: 'awaiting_permission' },
    { verifyStatus: 'running' }, { remote: { pending: { state: 'start_unknown' } } }, { worktreeId: 'worktree' }]) {
    assert.ok(rosterControls(room, { ...member, ...change }, board).removeReason);
  }
});

const removed = { ...member, displayState: 'settled', internalSubstate: 'removed' };
const names = new Map([[room.id, { name: '经理' }], [member.id, { name: '开发' }], ['reviewer', { name: '评审' }]]);

test('history accepts only the removed conversation in the original workspace', () => {
  assert.deepEqual(removedMemberMessages(removed, { thread: removed, events: [] }, names), []);
  for (const thread of [member, { ...removed, workspace: '/other' }, { ...removed, id: 'other' },
    { ...removed, roomId: 'not-room' }, { ...removed, parentThreadId: 'not-room' }]) {
    assert.throws(() => removedMemberMessages(removed, { thread, events: [] }, names), /不可用/);
  }
  assert.throws(() => removedMemberMessages(removed, null, names), /不可用/);
});

test('the read-only history keeps assignments, peer questions and public answers without replaying tools', () => {
  const event = { threadId: member.id, createdAt: 10, payload: {} };
  const events = [
    { ...event, kind: 'user_message', content: '任务', payload: {
      roomTaskId: 'task', roomAssignment: { acceptanceCriteria: '要求' },
    } },
    { ...event, kind: 'system_notice', content: '进度如何？', payload: { kind: 'peer_question', fromThreadId: 'reviewer' } },
    { ...event, kind: 'agent_turn', content: '内部过程', resolved: true, payload: { finalContent: '结果' } },
    { ...event, kind: 'agent_turn', content: '<think>内部过程</think>完成', resolved: true },
    { ...event, kind: 'permission_request', content: '不应回放' },
    { ...event, kind: 'user_message', content: '看到了' },
    { ...event, kind: 'user_message', threadId: 'another', content: '其他对话' },
  ];
  const history = removedMemberMessages(removed, { thread: removed, events }, names);
  assert.deepEqual(history.map(({ author, text }) => [author, text]), [
    ['经理', '任务\n\n验收要求\n要求'], ['评审', '进度如何？'], ['开发', '结果'], ['开发', '完成'], ['你', '看到了'],
  ]);
});
