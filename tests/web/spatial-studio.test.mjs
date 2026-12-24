import { summarizeThreadError } from '../../web/src/features/team/thread-error.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupProjects, indexBoards, recentProjectBoards, reorderBoardIds, searchMatches, shortPath, sortGalleryBoards } from '../../web/src/shell/spatial/boards.ts';
import { pushSpatialHistory, readSpatialRoute, sameSpatialLocation, stepSpatialHistory, writeSpatialRoute } from '../../web/src/shell/spatial/spatial-types.ts';
import { attentionChoices, submitAttentionChoice } from '../../web/src/features/team/attention-actions.ts';

test('gallery counts only roots and sorts urgent boards before recent running work', () => {
  const board = (id, displayState, updatedAt, parentThreadId) => ({ id, displayState, updatedAt, workspace: 'work', parentThreadId });
  const { projects, children } = indexBoards([
    board('older', 'running', 20), board('worker', 'needs_you', 30, 'older'),
    board('newer', 'running', 40), board('archived', 'settled', 50), board('blocking', 'needs_you', 10),
  ]);
  assert.deepEqual(projects.get('work').map(b => b.id), ['blocking', 'newer', 'older', 'archived']);
  assert.equal(children.get('older')[0].id, 'worker');
  assert.ok(searchMatches('  导航  STUDIO ', '确认导航', 'Pi Studio'));
  assert.equal(searchMatches('导航 修改', '确认导航'), false);
  assert.equal(shortPath('C:\\work\\repo\\studio'), '…/repo/studio');
});

test('desk disambiguates names and lists the five most recent visible root boards by filter', () => {
  const workspaces = ['/one/demo', '/two/demo', '/three/other'].map(cwd => ({ cwd, name: cwd.split('/').at(-1) }));
  const boards = Array.from({ length: 7 }, (_, i) => ({
    workspace: workspaces[i % 2].cwd, updatedAt: i, displayState: i % 2 ? 'running' : 'needs_you',
  }));
  const groups = groupProjects(workspaces, [
    ...boards,
    { ...boards[0], updatedAt: 8, parentThreadId: 'child' },
    { ...boards[1], updatedAt: 9, workspace: '/removed' },
  ]);
  const before = structuredClone(groups);
  assert.deepEqual(groups.all.map(row => row.parent), ['one', 'two', '']);
  const timestamps = filter => recentProjectBoards(groups, filter).map(({ board }) => board.updatedAt);
  assert.deepEqual(timestamps('all'), [6, 5, 4, 3, 2]);
  assert.deepEqual(timestamps('running'), [5, 3, 1]);
  assert.deepEqual(timestamps('needs_you'), [6, 4, 2, 0]);
  assert.deepEqual(groups, before);
});

test('project filters count matching workspaces once, ignoring children and unavailable projects', () => {
  const workspaces = [{ cwd: 'empty' }, { cwd: 'active' }];
  const board = (displayState, updatedAt) => ({ workspace: 'active', displayState, updatedAt });
  const { all, running, needs_you } = groupProjects(workspaces, [
    board('running', 1), board('running', 2), board('needs_you', 3),
    { ...board('running', 4), parentThreadId: 'root' },
    { ...board('needs_you', 5), workspace: 'removed' },
  ]);
  assert.deepEqual(all.map(row => row.ws), workspaces);
  assert.deepEqual(running, [all[1]]);
  assert.deepEqual(needs_you, [all[1]]);
  assert.equal(all[1].running, 2);
  assert.equal(all[1].needsYou, 1);
  assert.equal(all[1].updatedAt, 3);
});

test('failed turns keep diagnostic details out of the summary', () => {
  assert.match(summarizeThreadError('unexpected status 401 Unauthorized'), /认证失败/);
  assert.match(summarizeThreadError('429 Too Many Requests'), /频繁/);
  assert.equal(summarizeThreadError('异常\n堆栈'), '异常');
  assert.equal(summarizeThreadError("Codex CLI: The 'test-model' model is not supported when using Codex with a ChatGPT account."),
    '当前 ChatGPT 账号不支持 test-model。请更换 Codex 模型后重试。');
});

test('attention separates plan review, permission scope, retry and escalation actions', async t => {
  const calls = [];
  const original = globalThis.window;
  t.after(() => { if (original) globalThis.window = original; else delete globalThis.window; });
  globalThis.window = { piApi: new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args]) }) };
  const item = { threadId: 'board', id: 'event', payload: { options: ['暂缓', '暂缓', ''] } };
  assert.deepEqual(attentionChoices({ ...item, kind: 'plan_proposal' }), []);
  assert.deepEqual(attentionChoices({ ...item, kind: 'permission_request', payload: {canAllowOnce: false} }).map(o => o.decision), ['deny']);
  const actions = kind => attentionChoices({ ...item, kind });
  assert.deepEqual(actions('permission_request').map(o => o.decision), ['allow_once','allow_turn','allow_always','deny']);
  assert.deepEqual(actions('escalation').map(o => o.label), ['暂缓', '由智能体决定并继续']);
  assert.equal(calls.length, 0);
  for (const kind of ['permission_request', 'escalation', 'failed', 'relay_cap']) {
    await submitAttentionChoice({ ...item, kind }, actions(kind).at(kind === 'permission_request' ? -1 : 0));
  }
  assert.deepEqual(calls, [
    ['teamThreadResolvePermission', 'board', 'event', 'deny'],
    ['teamThreadReplyEscalation', 'board', 'event', { reply: '暂缓', resume: true }],
    ['teamThreadDispatch', 'board'], ['teamThreadContinueRelay', 'board'],
  ]);
});

test('gallery sorting supports updated, created, name, status, and manual drag reorder', () => {
  const mk = (id, title, seqNo, createdAt, updatedAt, displayState = 'ready') => ({
    id, title, seqNo, createdAt, updatedAt, displayState, workspace: 'w',
  });
  const list = [
    mk('a', '任务 10', 1, 100, 300, 'needs_you'),
    mk('b', '任务 2', 2, 200, 500, 'ready'),
    mk('c', '红楼梦', 3, 300, 400, 'ready'),
  ];
  assert.deepEqual(sortGalleryBoards(list, 'updated', 'desc').map(t => t.id), ['b', 'c', 'a']);
  assert.deepEqual(sortGalleryBoards(list, 'updated', 'asc').map(t => t.id), ['a', 'c', 'b']);
  assert.deepEqual(sortGalleryBoards(list, 'created', 'desc').map(t => t.id), ['c', 'b', 'a']);
  assert.deepEqual(sortGalleryBoards(list, 'name', 'asc').map(t => t.id), ['c', 'b', 'a']);
  assert.deepEqual(sortGalleryBoards(list, 'status').map(t => t.id), ['a', 'b', 'c']);
  const reordered = reorderBoardIds(['b', 'c', 'a'], [], 'a', 'b');
  assert.deepEqual(reordered, ['a', 'b', 'c']);
  // Unordered new board appears first in manual mode.
  const withNew = [...list, mk('d', '新任务', 4, 400, 600, 'ready')];
  assert.deepEqual(sortGalleryBoards(withNew, 'manual', 'desc', reordered).map(t => t.id), ['d', 'a', 'b', 'c']);
});

test('spatial navigation history deduplicates consecutive locations and steps back/forward across boards and tools', () => {
  const board = { level: 'board', cwd: '/repo', threadId: 't1', tab: 'chat' };
  const cap = { level: 'capabilities', tab: 'plugins' };
  const scratch = { level: 'scratchpad' };
  const settings = { level: 'settings' };

  assert.equal(sameSpatialLocation(board, { level: 'board', cwd: '/repo', threadId: 't1' }), true);
  assert.equal(sameSpatialLocation(board, { level: 'board', cwd: '/repo', threadId: 't1', tab: 'board' }), false);

  let history = { entries: [board], index: 0 };
  history = pushSpatialHistory(history, { level: 'board', cwd: '/repo', threadId: 't1' });
  assert.equal(history.entries.length, 1);

  history = pushSpatialHistory(history, cap);
  history = pushSpatialHistory(history, scratch);
  history = pushSpatialHistory(history, settings);
  assert.equal(history.index, 3);

  const b1 = stepSpatialHistory(history, -1);
  assert.deepEqual(b1.next, scratch);
  const b2 = stepSpatialHistory(b1.state, -1);
  assert.deepEqual(b2.next, cap);
  const b3 = stepSpatialHistory(b2.state, -1);
  assert.deepEqual(b3.next, board);
  assert.equal(stepSpatialHistory(b3.state, -1).next, null);

  const f1 = stepSpatialHistory(b3.state, 1);
  assert.deepEqual(f1.next, cap);
  const branched = pushSpatialHistory(f1.state, { level: 'desktop' });
  assert.equal(branched.entries.length, 3);
  assert.equal(stepSpatialHistory(branched, 1).next, null);
});

test('retired tools space route gracefully falls back to desktop when read from storage', (t) => {
  const store = new Map();
  const original = globalThis.window;
  t.after(() => { if (original) globalThis.window = original; else delete globalThis.window; });
  globalThis.window = {
    localStorage: {
      getItem: (key) => store.has(key) ? store.get(key) : null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
  };

  store.set('studio.spatial.route.v1', JSON.stringify({ level: 'tools' }));
  assert.deepEqual(readSpatialRoute(), { level: 'desktop' });

  const board = { level: 'board', cwd: '/repo', threadId: 't1', tab: 'chat' };
  writeSpatialRoute(board);
  assert.deepEqual(readSpatialRoute(), board);
});
