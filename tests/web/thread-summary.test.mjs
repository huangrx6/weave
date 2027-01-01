import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryAgents, summaryCards, summaryTasks, summaryCalls, summaryEdits, summaryReview } from '../../web/src/features/team/thread-summary.ts';
import { isProcessLive, processRows, processOutput } from '../../web/src/features/team/thread-processes.ts';
import { threadSubagentSessions } from '../../web/src/features/team/direct-subagents.ts';
import { projectRounds } from '../../web/src/features/team/thread-rounds.ts';
import { threadSources } from '../../web/src/features/team/thread-sources.ts';

const root = { workspace: '/repo', id: 'lead', roomId: 'lead', executionHostId: 'local', engineId: 'pi-studio' };
const member = { ...root, id: 'worker', parentThreadId: root.id };

test('delivery agents keep their own batches, and manual history never counts as live or delivered', () => {
  const task = { threadId: 'w', title: '检查', name: '审查', state: 'pending' };
  const batch = { roomId: 'lead', batchId: 'b', stage: 'executing', threadId: 'run', tasks: [task] };
  const batches = [batch, { ...batch, stage: 'manual', batchId: 'old', tasks: [{ ...task, threadId: 'old-w' }] }];
  assert.deepEqual(deliveryAgents('lead', batches).map(row => [row.id, row.number, row.state]),
    [['w', 2, 'waiting'], ['old-w', 1, 'ended']]);
  assert.equal(deliveryAgents('lead', [{ ...batch, stage: 'delivered' }])[0].state, 'done');
  assert.deepEqual(deliveryAgents('worker', batches), []);
  assert.deepEqual(deliveryAgents('lead', [{ ...batch, threadId: '' }]), []);
});
const event = (threadId, id, path, status = 'completed') => ({
  threadId, id, kind: 'agent_turn', payload: { engineSessionId: id, steps: [
    { kind: 'tool', name: 'edit', arguments: { path }, status },
  ] },
});

test('a member preview scopes shared-directory edits to its own successful turns and counts paths only once', () => {
  const first = event(member.id, 'a', 'src/a.ts');
  const second = event(member.id, 'b', '/repo/src/a.ts');
  const events = [first, event(root.id, 'c', 'src/b.ts'), event(member.id, 'd', 'src/c.ts', 'failed'), second];
  assert.deepEqual(summaryEdits(member, member.workspace, events), { count: 1, turns: [second, first] });
  assert.equal(summaryEdits({ ...member, worktreeId: 'git' }, '/repo', events).count, 0);
  assert.equal(summaryEdits({ ...member, executionHostId: 'ssh' }, '/repo', events).count, 0);
  assert.equal(summaryEdits(member, '', events).count, 0);
});

test('the task summary only links current members and avoids locating prior attempts of a retry', () => {
  const task = { planId: 'current', memberId: member.id, status: 'done', id: 'ok', answerId: 'result' };
  const data = summaryTasks({ thread: root, children: [member, { ...member, id: 'foreign', workspace: '/other' }],
    roomBoard: { tasks: [
      { ...task, id: 'earlier', planId: 'previous' }, task, { ...task, id: 'running', status: 'running', answerId: 'prior' },
      { ...task, id: 'cancelled', status: 'cancelled' }, { ...task, id: 'history', memberId: 'removed' },
    ] } });
  assert.deepEqual(data.members, [member]);
  assert.equal(data.done, 2);
  assert.deepEqual(data.tasks.map(row => row.task.id), ['ok', 'running', 'history']);
  assert.equal(data.tasks[0].target.answerId, 'result');
  assert.equal(data.tasks[1].target.answerId, undefined);
  assert.equal(data.tasks[2].target, undefined);
});

test('the board summary uses visible accessible cards and keeps selected cards out of the remaining list', () => {
  const data = summaryCards({ view: { selected: ['c', 'a'] }, cards: [
    { id: 'a', hidden: true }, { id: 'b', invalidated: true }, { id: 'c' },
    { id: 'd', source: { status: 'unavailable' } }, { id: 'e' },
  ] });
  assert.deepEqual(data, { selected: [{ id: 'c' }], cards: [{ id: 'e' }], total: 2 });
});

test('a member never inherits parent, other engine or remote sessions when looking up subagents', () => {
  const events = [event(member.id, 'first'), event(root.id, 'root'), event(member.id, 'second')];
  const thread = { ...member, durableConversationId: 'second' };
  assert.deepEqual(threadSubagentSessions({ thread, events }), ['second', 'first']);
  assert.deepEqual(threadSubagentSessions({ thread: { ...thread, engineId: 'codex' }, events }), []);
  assert.deepEqual(threadSubagentSessions({ thread: { ...thread, executionHostId: 'ssh' }, events }), []);
  assert.deepEqual(threadSubagentSessions({ thread: member, events: [{ ...events[0], payload: {} }] }), ['team-task-worker']);
});

test('thumbnails request the asset from its original event and navigate to the current reference', () => {
  const [source] = threadSources(projectRounds([{ kind: 'user_message', id: 'current', content: '',
    payload: { imageAssets: [{ assetId: 'sample', ownerEventId: 'source' }] } }]), '/repo');
  assert.deepEqual(source.image, { assetId: 'sample', eventId: 'source' });
  assert.equal(source.eventId, 'current');
});

test('a summary distinguishes model requests from external execution turns', () => {
  assert.equal(summaryCalls({ totalCount: 0, externalTotalCount: 0 }), '');
  assert.equal(summaryCalls({ totalCount: 4, externalTotalCount: 2 }), '4 次请求 · 2 轮执行');
});

test('the pending section names just the current review and links to the decision', () => {
  const review = { planId: 'current', eventId: 'decision', state: 'pending' };
  const task = { planId: 'current', title: '  交付测试  ', status: 'done' };
  const tasks = [{ ...task, planId: 'last' }, task, { ...task, status: 'cancelled' }];
  assert.deepEqual(summaryReview({ review, tasks }), { eventId: 'decision', label: '交付测试' });
  assert.deepEqual(summaryReview({ review, tasks: [...tasks, { ...task, title: '复核改动' }] }),
    { eventId: 'decision', label: '2 项任务' });
  assert.equal(summaryReview({ review, tasks: [...tasks, { ...task, planId: 'next' }] }), undefined);
  for (const state of ['accepted', 'ended', 'returned']) {
    assert.equal(summaryReview({ review: { ...review, state }, tasks }), undefined);
  }
});

test('the background list shows only owned processes with live commands first and recent runs above older ones', () => {
  const rows = ['completed', 'running', 'failed', 'stopping', 'stopped'].map((status, index) =>
    ({ id: String(index), status, threadId: root.id, startedAt: index }));
  const mixed = [...rows, { ...rows[1], threadId: member.id }, { ...rows[3], id: '' }];
  const { visible, history } = processRows(root.id, mixed);
  assert.deepEqual(visible.map(row => row.status), ['stopping', 'running', 'stopped']);
  assert.deepEqual(history.map(row => row.status), ['failed', 'completed']);
  assert.deepEqual(visible.map(isProcessLive), [true, true, false]);
  const active = processRows(root.id, rows.map(row => ({ ...row, status: 'running' })));
  assert.equal(active.visible.length, 5);
  assert.deepEqual(active.history, []);
  assert.equal(mixed[0].status, 'completed');
});

test('a process detail refuses results belonging to a different thread or command', () => {
  const output = { threadId: member.id, id: 'run', output: 'one line of output' };
  assert.equal(processOutput(member.id, 'run', output), output);
  assert.throws(() => processOutput(root.id, 'run', output), /后台进程/);
  assert.throws(() => processOutput(member.id, 'changed', output), /后台进程/);
});
