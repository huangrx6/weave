import test from 'node:test';
import assert from 'node:assert/strict';
import { attentionChoices, submitAttentionBatch, submitAttentionChoice, watchTeamAttention } from '../../web/src/features/team/attention-actions.ts';

const previous = globalThis.window;
test.afterEach(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });

test('retry addresses the assignment from the inbox snapshot, including a private conversation', async () => {
  const calls = [];
  globalThis.window = { piApi: { teamThreadDispatch: (...args) => calls.push(args) } };
  for (const payload of [{ expectedRoomTaskId: 'card-2' }, { expectedRoomTaskId: null }, {}]) {
    const item = { threadId: 'member', kind: 'interrupted', payload };
    await submitAttentionChoice(item, attentionChoices(item)[0]);
  }
  assert.deepEqual(calls, [['member', { expectedRoomTaskId: 'card-2' }], ['member', { expectedRoomTaskId: null }], ['member']]);
});

function makeBatch() {
  const requests = ['first', 'second'].map(id => ({
    id, threadId: id + '-thread', kind: 'permission_request', workspace: '/project',
    engineId: 'local', botName: '开发', createdAt: 1, content: '读取资料', payload: { command: 'ls docs' },
  }));
  const targets = requests.map(item => ({
    item, choice: attentionChoices(item).find(choice => choice.decision === (item.id === 'first' ? 'allow_once' : 'allow_always')),
  }));
  const feed = structuredClone(requests);
  const completed = new Set();
  const calls = [];
  const api = {
    teamAttention: async () => ({ needsYou: structuredClone(feed) }),
    async teamThreadResolvePermission(...args) { calls.push(args); feed.shift(); },
  };
  globalThis.window = { piApi: api };
  return { feed, api, completed, calls, run: () => submitAttentionBatch(targets, completed) };
}

test('a changed permission scope invalidates the entire batch before the first response', async () => {
  const { feed, run, calls } = makeBatch();
  feed[1].payload.canAllowOnce = false;
  assert.ok((await run()).stale);
  assert.deepEqual(calls, []);
});

test('a changed command, recipient or resolved event after the first response blocks the next grant', async () => {
  for (const change of [
    feed => { feed[0].payload.command = 'ls elsewhere'; },
    feed => { feed[0].threadId = 'different-thread'; },
    feed => { feed[0].engineId = 'other-engine'; },
    feed => { feed.shift(); },
  ]) {
    const { feed, run, calls, api, completed } = makeBatch();
    const send = api.teamThreadResolvePermission;
    api.teamThreadResolvePermission = async (...args) => { await send(...args); change(feed); };
    const { stale, snapshot } = await run();
    assert.ok(stale);
    assert.deepEqual(snapshot.needsYou, feed);
    assert.deepEqual(calls, [['first-thread', 'first', 'allow_once']]);
    assert.deepEqual([...completed], ['first']);
  }
});

test('each valid grant uses its own reviewed scope and resolved events cannot be sent again', async () => {
  const { run, calls, completed } = makeBatch();
  assert.equal((await run()).stale, false);
  assert.deepEqual([...completed], ['first', 'second']);
  assert.ok((await run()).stale);
  assert.deepEqual(calls, [['first-thread', 'first', 'allow_once'], ['second-thread', 'second', 'allow_always']]);
});

test('a mid-batch refresh error reports only confirmed responses as completed', async () => {
  const { run, api, completed } = makeBatch();
  const read = api.teamAttention;
  api.teamAttention = async () => {
    if (completed.size) throw new Error('刷新失败');
    return read();
  };
  await assert.rejects(run(), /刷新失败/);
  assert.deepEqual([...completed], ['first']);
});

test('an error after recording an answer refreshes the queue and never sends the next choice', async () => {
  const { run, api, calls, completed, feed } = makeBatch();
  const send = api.teamThreadResolvePermission;
  const error = new Error('继续执行失败');
  api.teamThreadResolvePermission = async (...args) => {
    await send(...args);
    feed.push({ ...feed[0], id: 'new', kind: 'failed' });
    throw error;
  };
  const result = await run();
  assert.equal(result.failure.cause, error);
  assert.deepEqual(result.snapshot.needsYou.map(item => item.id), ['second', 'new']);
  assert.equal(completed.size, 0);
  assert.deepEqual(calls, [['first-thread', 'first', 'allow_once']]);
});

test('a failed recovery read preserves the submission error and the last unprocessed choice', async () => {
  const { run, api, calls, completed } = makeBatch();
  const send = api.teamThreadResolvePermission;
  const error = new Error('发送失败');
  api.teamThreadResolvePermission = async (...args) => {
    if (!completed.size) return send(...args);
    api.teamAttention = async () => { throw new Error('刷新失败'); };
    throw error;
  };
  const result = await run();
  assert.equal(result.failure.cause, error);
  assert.deepEqual(result.snapshot.needsYou.map(item => item.id), ['second']);
  assert.deepEqual([...completed], ['first']);
  assert.deepEqual(calls, [['first-thread', 'first', 'allow_once']]);
});

test('the inbox ignores streaming updates, coalesces state and badge updates, and cancels pending work', () => {
  let emit, badge, task, reads = 0;
  globalThis.window = {
    piApi: {
      onTeamStateChanged(listener) { emit = listener; return () => { emit = undefined; }; },
      onAttentionBadgeChanged(listener) { badge = listener; return () => { badge = undefined; }; },
    },
    setTimeout(next) { assert.equal(task, undefined); task = next; return 0; },
    clearTimeout() { task = undefined; },
  };
  const stop = watchTeamAttention(() => { reads++; });
  for (let i = 0; i < 100; i++) emit({ kind: 'thread', streaming: true });
  emit({ reviewProgress: { active: true } });
  assert.equal(task, undefined);
  emit({ kind: 'thread' });
  badge({ total: 2 });
  emit({ kind: 'thread' });
  task();
  task = undefined;
  assert.equal(reads, 1);
  badge({ total: 1 });
  assert.equal(typeof task, 'function');
  stop();
  assert.equal(task, undefined);
  assert.equal(emit, undefined);
  assert.equal(badge, undefined);
});
