import assert from 'node:assert/strict';
import test from 'node:test';
import { directSessionIds, directSubagentRows, refreshChildTranscript } from '../../web/src/features/team/direct-subagents.ts';
import { assignments, assignmentEvents, isSubagentStep } from '../../web/src/features/team/direct-subagent-run.ts';
import { roomProgress } from '../../web/src/features/team/room-progress.ts';

const child = { key: 'conversation:84', index: 0, agent: 'subagent', status: 'running' };

test('a sliding live page preserves opened history by entry and offset, without bridging gaps or runs', () => {
  const first = { sourceIndex: 10 }, end = { sourceIndex: 10, sourceOffset: 1 };
  const before = { child, messages: [first, end], messageStart: 10, hasMore: true, nextCursor: 'older' };
  const update = { child, messages: [{ ...end, text: '完成' }, { sourceIndex: 11 }], hasMore: true, nextCursor: 'later' };
  assert.deepEqual(refreshChildTranscript(before, update), { ...before, messages: [first, ...update.messages] });
  for (const page of [ { ...update, child: { ...child, runId: 'another' } },
    { ...update, child: { ...child, key: 'another' } }, { ...update, messages: [{ sourceIndex: 22 }] },
    { ...update, messages: [] }, { ...update, hasMore: false } ]) {
    assert.equal(refreshChildTranscript(before, page), page);
  }
});

test('direct children belong to the selected Pi sessions even during a thread switch', () => {
  const cache = new Map([
    ['first', [{ ...child, name: '检查页面' }]],
    ['second', [{ ...child, name: '检查接口' }]],
  ]);
  const ids = directSessionIds([' second ', '', 'first', 'second']);
  assert.deepEqual(ids, ['second', 'first']);
  const rows = directSubagentRows(ids, cache);
  assert.deepEqual(rows.map(row => row.name), ['检查接口', '检查页面']);
  assert.notEqual(rows[0].id, rows[1].id);
  assert.equal(rows[0].id, 'pi-subagent:second:conversation:84');
  assert.equal(rows[0].engineId, 'pi-studio');
  assert.equal(rows[0].sessionId, 'second');
  assert.equal(rows[0].child.key, child.key);
  assert.deepEqual(directSubagentRows(['first'], cache), [rows[1]]);
  assert.deepEqual(directSubagentRows([], cache), []);
  assert.deepEqual(directSubagentRows(['not-yet-loaded'], cache), []);
});

test('real child statuses drive the same roster states as team threads', () => {
  const statuses = ['queued', 'pending', 'running', 'waiting', 'paused', 'failed', 'stopped', 'completed'];
  const children = statuses.map((status, index) => ({ ...child, key: 'conversation:' + index, index, status }));
  children[0].agent = 'reviewer';
  const rows = directSubagentRows(['parent'], new Map([['parent', children]]));
  assert.equal(rows[0].name, 'reviewer');
  assert.equal(rows[1].name, '子智能体 2');
  assert.deepEqual(rows.map(row => row.state), [
    'pending', 'pending', 'running', 'needs_you', 'needs_you', 'needs_you', 'settled', 'settled',
  ]);
});

const launch = { kind: 'tool', name: 'subagent', id: 'a', status: 'running',
  arguments: { action: 'spawn', tasks: [{ name: 'web', task: '检查页面' }, { name: 'api', task: '核对接口' }] } };

test('only adjacent assignments share a disclosure; status, follow-up, and progress keep their own place', () => {
  const check = { ...launch, id: 'c', arguments: { action: 'status' } };
  const followUp = { ...launch, id: 'd', arguments: { action: 'send' } };
  const steps = [launch, { ...launch, id: 'b', arguments: {} }, check, followUp,
    { ...launch, id: 'e' }, { kind: 'text', id: 'f', text: '核对中' }, { ...launch, id: 'g' }];
  assert.deepEqual(steps.map(isSubagentStep), [true, true, false, false, true, false, true]);
  assert.deepEqual(roomProgress(steps).map(part => part.steps?.map(row => row.id) ?? part.id),
    [['a', 'b'], ['c', 'd'], ['e'], 'f', ['g']]);
});

test('only live unambiguous assignments can use child progress before the tool returns', () => {
  const web = { ...child, name: 'web', task: '检查页面' };
  const api = { ...child, name: 'api', task: '其他任务', key: 'conversation:99' };
  const items = directSubagentRows(['parent'], new Map([['parent', [web, api]]]));
  assert.deepEqual(assignments(launch, items, true).map(row => row.status), ['running', undefined]);
  assert.equal(assignments(launch, [...items, items[0]], true)[0].agent, undefined);
  assert.equal(assignments(launch, items, false)[0].agent, undefined);
  assert.equal(assignments({ ...launch, status: 'completed', output: '[web completed]' }, items, true)[0].status, undefined);
  assert.deepEqual(assignments({ ...launch, arguments: { tasks: '[{"name":"web",…' } }, items, true), [{ name: '' }]);
});

test('child reports keep their original status after another run; time ordering requires matching receipts', () => {
  const web = { ...child, name: '前端', status: 'completed', runId: '1', startedAt: 10, durationMs: 50 };
  const api = { ...child, key: 'conversation:99', name: '后端', status: 'failed', runId: '2', startedAt: 20, durationMs: 20 };
  const items = directSubagentRows(['parent'], new Map([['parent', [web, api]]]));
  const done = { ...launch, status: 'completed', subagents: [
    { key: web.key, name: 'web', runId: '1', status: 'completed' },
    { key: api.key, name: 'api', runId: '2', status: 'failed' },
  ] };
  const events = assignmentEvents(assignments(done, items, false));
  assert.deepEqual(events.map(row => [row.name, row.start, row.time]), [
    ['前端', true, 10], ['后端', true, 20], ['后端', false, 40], ['前端', false, 60],
  ]);
  web.runId = '3';
  web.status = 'running';
  const earlier = assignments(done, items, false);
  assert.equal(earlier[0].status, 'completed');
  assert.equal(earlier[0].startedAt, undefined);
  assert.equal(assignments(done, [], false)[1].name, 'api');
});
