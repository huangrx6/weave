import { summarizeThreadError } from '../../web/src/features/team/thread-error.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attentionPreviews, boardPreview, boardStatusLabel, galleryPreview, galleryState, projectContentsLabel, groupProjects, indexBoards, recentProjectBoards, reorderBoardIds, searchMatches, shortPath, sortGalleryBoards } from '../../web/src/shell/spatial/boards.ts';
import {
  threadConversationRequest, threadDestination, pushSpatialHistory, readLastBoardRoute, readSpatialRoute, sameSpatialLocation, spatialDestination,
  SPATIAL_LAST_BOARD_STORAGE_KEY, SPATIAL_NAV_STORAGE_KEY, stepSpatialHistory, writeLastBoardRoute, writeSpatialRoute,
} from '../../web/src/shell/spatial/spatial-types.ts';
import { attentionChoices, submitAttentionChoice } from '../../web/src/features/team/attention-actions.ts';
import { boardHint, projectHint } from '../../web/src/shell/spatial/preview-hints.ts';

test('自动交付执行根与成员的聊天链接只定位原房间右栏，变更、开发和终端保留执行目录', () => {
  const room = { workspace: '/work', id: 'room', roomId: 'room', displayState: 'ready', updatedAt: 1 };
  const deliveryOrigin = { roomId: room.id, batchId: 'delivery' };
  const root = { id: 'run', workspace: '/work', kind: 'orchestrator', displayState: 'running', updatedAt: 2, deliveryOrigin };
  const worker = { ...root, kind: 'worker', parentThreadId: root.id, id: 'dev' };
  const threads = [room, root, worker];
  const { projects, children, deliveries } = indexBoards(threads);
  assert.deepEqual(projects.get('/work').map(b => b.id), [room.id]);
  assert.equal(projects.get('/work')[0].displayState, 'running');
  assert.equal(children.size, 0);
  assert.deepEqual(deliveries.get(room.id), [root, worker]);
  for (const execution of [root, worker]) {
    const link = { level: 'board', cwd: room.workspace, threadId: execution.id };
    const destination = threadDestination(link, threads);
    assert.deepEqual(destination, { ...link, threadId: room.id, tab: 'chat' });
    assert.deepEqual(threadConversationRequest(destination, link.threadId, threads),
      { id: execution.id, deliveryBatchId: 'delivery' });
    assert.deepEqual(threadConversationRequest(destination, room.id, threads), { id: room.id });
    for (const route of [{ ...link, tab: 'diff' }, { ...link, tab: 'code' }, { ...link, terminalRequest: 2 }]) {
      assert.equal(threadDestination(route, threads), route);
      assert.equal(threadConversationRequest(route, link.threadId, threads), undefined);
    }
    assert.equal(threadDestination(link, [root, worker]).level, 'project');
    assert.equal(threadDestination(link, [{ ...room, workspace: '/other' }, root, worker]).level, 'project');
  }
});

test('恢复交付成员旧链接时保留准确执行目标，历史只写原空间，归属冲突时不跳转', t => {
  const old = globalThis.window;
  t.after(() => { if (old) globalThis.window = old; else delete globalThis.window; });
  const store = new Map();
  globalThis.window = { localStorage: {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  } };
  const workspace = '/repo';
  const room = { id: 'room', roomId: 'room', workspace };
  const root = { id: 'batch-root', kind: 'orchestrator', workspace, deliveryOrigin: { roomId: room.id, batchId: 'b' } };
  const worker = { id: 'worker', parentThreadId: root.id, kind: 'worker', workspace };
  const threads = [room, root, worker];
  const chat = { level: 'board', cwd: workspace, tab: 'chat', threadId: room.id };
  writeSpatialRoute({ ...chat, threadId: worker.id });
  writeLastBoardRoute({ ...chat, tab: 'board', threadId: worker.id });
  for (const saved of [readSpatialRoute(), readLastBoardRoute()]) {
    const destination = threadDestination(saved, threads);
    assert.deepEqual(destination, chat);
    assert.deepEqual(threadConversationRequest(destination, saved.threadId, threads), { id: worker.id, deliveryBatchId: 'b' });
    assert.equal(threadDestination(destination, threads), destination);
    writeLastBoardRoute(destination);
    writeSpatialRoute(destination);
  }
  assert.deepEqual(readSpatialRoute(), chat);
  assert.deepEqual(readLastBoardRoute(), chat);
  const mismatch = { ...worker, deliveryOrigin: { roomId: room.id, batchId: 'different' } };
  const link = { ...chat, threadId: worker.id };
  for (const records of [[room, root, mismatch], [room, mismatch], [room, { ...root, workspace: '/other' }, worker]]) {
    assert.deepEqual(threadDestination(link, records), { level: 'project', cwd: workspace });
    assert.equal(threadConversationRequest(chat, worker.id, records), undefined);
  }
});

test('member messages and boards open in their team while reviews and development keep the worker checkout', () => {
  const lead = { workspace: '/work', id: 'lead', kind: 'orchestrator' };
  const member = { ...lead, id: 'worker', kind: 'worker', parentThreadId: lead.id };
  const chat = { level: 'board', cwd: lead.workspace, threadId: member.id };
  const threads = [member, lead];
  assert.deepEqual(threadDestination(chat, threads), { ...chat, threadId: lead.id });
  for (const threadId of [member.id, lead.id]) {
    assert.deepEqual(threadDestination({ ...chat, threadId, tab: 'board' }, threads),
      { ...chat, threadId: lead.id, tab: 'chat' });
  }
  const solo = { ...lead, kind: 'standalone', roomId: lead.id };
  const board = { ...chat, threadId: solo.id, tab: 'board' };
  assert.equal(threadDestination(board, [solo]), board);
  for (const tab of ['board', 'chat']) {
    assert.deepEqual(threadDestination({ ...chat, tab }, threads.map(t => ({ ...t, roomId: lead.id }))),
      { ...chat, tab, threadId: lead.id });
  }
  for (const route of [{ ...chat, tab: 'diff' }, { ...chat, tab: 'code' }, { ...chat, terminalRequest: 1 }, { ...chat, threadId: lead.id }]) {
    assert.equal(threadDestination(route, threads), route);
  }
  for (const records of [[], [member], [member, { ...lead, workspace: '/other' }]]) {
    assert.deepEqual(threadDestination(chat, records), { level: 'project', cwd: lead.workspace });
  }
  assert.deepEqual(threadDestination({ ...chat, cwd: '/other' }, threads), { level: 'project', cwd: '/other' });
});

test('project and conversation hints use public display fields without raw diagnostics or host identifiers', () => {
  const board = {
    workspace: '/project', title: '继续检查', updatedAt: 300, displayState: 'running',
    executionHostId: 'remote-machine-id', lastError: 'private diagnostic',
  };
  const { all } = groupProjects([{ name: 'Project', cwd: board.workspace }], [
    board, { ...board, parentThreadId: 'root', updatedAt: 400 }, { ...board, displayState: 'needs_you' },
  ]);
  const project = projectHint(all[0]);
  assert.equal(project.title, '/project');
  assert.equal(project['data-hint-updated'], 300);
  assert.equal(project['data-hint-summary'], '2 个对话 · 1 个待处理 · 1 个运行中');
  const remote = boardHint(board, 'Project', board.title);
  assert.equal(remote['data-hint-host'], 'remote');
  assert.equal(remote['data-hint-summary'], undefined);
  assert.doesNotMatch(JSON.stringify([project, remote]), /remote-machine-id|private diagnostic/);
  const local = boardHint({ ...board, executionHostId: 'local' }, 'Project', '内容'.repeat(1000));
  assert.equal(local['data-hint-host'], 'local');
  assert.equal(local['data-hint-summary'].length, 240);
});

test('project counts distinguish rooms from old conversations and project member activity without changing the lead', () => {
  const root = Object.freeze({ workspace: '/app', id: 'r', roomId: 'r', displayState: 'ready', internalSubstate: 'draft', updatedAt: 1 });
  const member = { ...root, id: 'm', parentThreadId: 'r', internalSubstate: 'waiting_task', updatedAt: 2 };
  const old = { ...root, id: 'old', roomId: undefined, internalSubstate: 'answered' };
  const project = (...members) => groupProjects([{ name: 'app', cwd: '/app' }], [root, old, ...members]).all[0];
  assert.equal(projectContentsLabel(project(member).boards), '1 个工作空间 · 1 个对话');
  assert.equal(boardStatusLabel(project(member).boards[0], {}), '未开始');
  assert.equal(galleryState(old), 'answered');
  assert.equal(galleryState(project({ ...member, internalSubstate: 'answered' }).boards[0]), 'idle');
  const running = { ...member, displayState: 'running', updatedAt: 9 };
  assert.equal(project(running).running, 1);
  const blocked = project(running, { ...member, id: 'b', displayState: 'needs_you', updatedAt: 7 });
  assert.equal(blocked.needsYou, 1);
  assert.equal(blocked.running, 0);
  assert.equal(blocked.updatedAt, 9);
  assert.equal(boardStatusLabel(blocked.boards[0], { draft: '草稿' }), '待处理');
  assert.equal(root.displayState, 'ready');
});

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

test('desk disambiguates names and lists up to five recent root boards only for status filters', () => {
  const workspaces = ['/one/demo', '/two/demo', '/three/other'].map(cwd => ({ cwd, name: cwd.split('/').at(-1) }));
  const boards = Array.from({ length: 11 }, (_, i) => ({
    workspace: workspaces[i % 2].cwd, updatedAt: i, displayState: i % 2 ? 'running' : 'needs_you',
  }));
  const groups = groupProjects(workspaces, [
    ...boards,
    { ...boards[0], updatedAt: 11, parentThreadId: 'child' },
    { ...boards[1], updatedAt: 12, workspace: '/removed' },
  ]);
  const before = structuredClone(groups);
  assert.deepEqual(groups.all.map(row => row.parent), ['one', 'two', '']);
  const timestamps = filter => recentProjectBoards(groups, filter).map(({ board }) => board.updatedAt);
  assert.deepEqual(timestamps('all'), []);
  assert.deepEqual(timestamps('running'), [9, 7, 5, 3, 1]);
  assert.deepEqual(timestamps('needs_you'), [10, 8, 6, 4, 2]);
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
  assert.match(summarizeThreadError('Claude Code 执行失败（退出码 1）：Not logged in · Please run /login'), /claude auth login/);
  assert.match(summarizeThreadError('Codex CLI not logged in'), /codex login/);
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

test('retired thread terminal opens the development dock once without persisting a request', (t) => {
  const original = globalThis.window;
  t.after(() => { if (original) globalThis.window = original; else delete globalThis.window; });
  const store = new Map();
  globalThis.window = { localStorage: {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  } };
  const board = { level: 'board', cwd: '/repo', threadId: 't1', tab: 'code' };
  const legacy = JSON.stringify({ ...board, tab: 'terminal' });
  store.set(SPATIAL_NAV_STORAGE_KEY, legacy);
  store.set(SPATIAL_LAST_BOARD_STORAGE_KEY, legacy);
  const request = { ...board, terminalRequest: 1 };
  assert.deepEqual(readSpatialRoute(), request);
  assert.deepEqual(readLastBoardRoute(), request);
  assert.deepEqual(spatialDestination(request), board);
  writeSpatialRoute(request);
  writeLastBoardRoute(request);
  assert.deepEqual(JSON.parse(store.get(SPATIAL_NAV_STORAGE_KEY)), board);
  assert.deepEqual(JSON.parse(store.get(SPATIAL_LAST_BOARD_STORAGE_KEY)), board);
  assert.deepEqual(readSpatialRoute(), board);
  assert.deepEqual(readLastBoardRoute(), board);

  const project = { level: 'project', cwd: '/repo', tab: 'code' };
  writeSpatialRoute({ ...project, terminalRequest: 2 });
  assert.deepEqual(JSON.parse(store.get(SPATIAL_NAV_STORAGE_KEY)), project);
  assert.deepEqual(readSpatialRoute(), project);
});

test('conversation previews prefer the current decision and never surface raw permission prompts', () => {
  const previews = attentionPreviews([
    { threadId: 'config', kind: 'permission_request', content: 'private arguments' },
    { threadId: 'choice', kind: 'escalation', content: '  立即重试吗？\n第二段' },
    { threadId: 'choice', kind: 'escalation', content: 'older' },
    { threadId: 'plan', kind: 'plan_proposal', content: '试'.repeat(300) },
  ]);
  assert.equal(previews.has('config'), false);
  assert.equal(previews.get('plan').text.length, 180);
  const boards = [
    { id: 'config', title: '检查配置', displayState: 'needs_you', updatedAt: 4 },
    { id: 'plan', title: '整理计划', displayState: 'needs_you', updatedAt: 2 },
    { id: 'choice', title: '测试连接', displayState: 'needs_you', updatedAt: 1 },
    { id: 'busy', title: '发布', displayState: 'running', description: '检查中', resultEnvelope: { summary: '上次结果' }, updatedAt: 3 },
  ];
  assert.equal(boardPreview(boards[2], previews), '立即重试吗？');
  assert.equal(boardPreview(boards[3], previews), '检查中');
  assert.equal(boardPreview(boards[0], previews), '检查配置');
  assert.equal(boardPreview({ ...boards[3], displayState: 'settled' }, previews), '上次结果');
});

test('gallery cards suppress repeated task text and keep distinct status details', () => {
  const preview = (title, description) => galleryPreview({ title, description }, new Map());
  assert.equal(preview('项目验收', ''), '');
  assert.equal(preview('项目 验收', '项目\n验收'), '');
  assert.equal(preview('项目验收…', '项目验收，核对长分支。'), '核对长分支。');
  assert.equal(preview('项目验收', '项目验收：核对长分支。'), '核对长分支。');
  assert.equal(preview('验收', '验收失败，等待处理。'), '验收失败，等待处理。');
  assert.equal(galleryPreview({ id: 'a', title: '验收', displayState: 'needs_you' },
    new Map([['a', { text: '要重新运行吗？' }]])), '要重新运行吗？');
});
