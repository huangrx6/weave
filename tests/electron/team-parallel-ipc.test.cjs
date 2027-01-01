'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const scope = { roomId: 'room', batchId: 'plan' };
const action = { ...scope, candidateId: 'A', revision: 'rev-a', operationId: 'op-1' };
const plain = value => JSON.parse(JSON.stringify(value));

// Run the actual preload and IPC registration over an in-memory Electron boundary.
function harness() {
  const handlers = new Map(), calls = [], changes = [], approvals = [], bindings = [];
  const sender = { mainFrame: {}, isDestroyed: () => false };
  const event = { sender, senderFrame: sender.mainFrame };
  const group = { ...scope, phase: 'finished', candidates: [] };
  const plan = { id: 'plan', kind: 'plan_proposal', threadId: 'room', resolved: true, payload: {
    parallelOptions: { goal: '布局' }, taskIds: ['first', 'second'], createdThreadIds: ['one', 'two'],
    parallelTrial: { targetId: 'internal', bindings: [{ worktreeId: 'private' }] },
    groupAcceptance: { private: true },
  } };
  const root = { id: 'room', roomId: 'room', workspace: 'demo', executionHostId: 'local' };
  let api;
  const electron = {
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    ipcRenderer: { on() {}, invoke: (channel, ...args) => handlers.get(channel)(event, ...args) },
    contextBridge: { exposeInMainWorld(name, value) { if (name === 'piApi') api = value; } },
  };
  const readHandoff = () => {};
  const service = {
    inspectParallelOptions(input) {
      calls.push(['inspect', plain(input)]);
      if (input.batchId === 'stale') throw Object.assign(new Error('版本已过期'), { code: 'PARALLEL_OPTIONS' });
      if (input.batchId === 'native') throw new Error('git: /private/worktree');
      return group;
    },
    performParallelAction(input) { calls.push(['perform', plain(input)]); return group; },
  };
  const dependencies = {
    electron,
    '../terminal/index.cjs': require('../../electron/main/domains/terminal/index.cjs'),
    '../../core/state.cjs': { getWindow: () => ({ webContents: sender, isDestroyed: () => false }) },
    './team-store.cjs': { initializeAgentLibrary() {}, getTeamSettings: () => ({}) },
    './team-thread-terminal.cjs': { subscribeThreadTerminalEvents() {} },
    './team-thread-orchestrator.cjs': {
      onTeamStateChanged() {},
      emitTeamChange: change => changes.push(plain(change)),
      approveThreadPlan(...args) { approvals.push(args); return { event: plan, threads: [] }; },
    },
    './team-thread-store.cjs': {
      getThread: id => id === 'room' ? root : undefined, listThreadEvents: () => [plan],
      resolveRootThreadId: () => 'room', listBlackboardEntries: () => [], listChildThreads: () => [],
    },
    './team-worktree.cjs': { inspectThreadRuntimeLocation: async () => null },
    './team-room-board.cjs': { roomBoard: () => ({}), projectRoomAssignments: (_, events) => events },
    './team-delivery-batch.cjs': { origin() {} },
    './team-remote-members.cjs': { isRemoteMember: () => false },
    './team-memory.cjs': { pendingForThread: () => [] },
    './team-parallel-options.cjs': service,
    '../board/index.cjs': {
      bindBoardDelivery(caller, input) {
        if (input.digest !== 'valid') throw new Error('交接已失效');
        bindings.push([caller, plain(input)]);
        return readHandoff;
      },
    },
  };
  const context = { require: id => dependencies[id] ?? {}, process: { argv: [] }, setTimeout: () => ({}),
    module: { exports: {} } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../../electron/main/domains/team/ipc.cjs'), 'utf8'), context);
  context.module.exports.registerTeamIpc();
  vm.runInNewContext(fs.readFileSync(require.resolve('../../electron/preload/index.cjs'), 'utf8'), context);
  return { api, event, calls, changes, approvals, bindings, readHandoff, group, plan };
}

test('background process IPC exposes no start or PID operation, and rejects foreign IDs and nested frames', () => {
  const { api, event } = harness();
  assert.equal(api.backgroundProcessStart, undefined);
  assert.deepEqual(api.backgroundProcesses('room'), []);
  assert.throws(() => api.backgroundProcesses('foreign'), /本地会话/);
  assert.throws(() => api.backgroundProcessRead('room', 'unowned'), /此会话/);
  assert.throws(() => api.backgroundProcessStop('room', process.pid), /此会话/);
  event.senderFrame = {};
  assert.throws(() => api.backgroundProcesses('room'), /主窗口/);
  assert.throws(() => api.backgroundProcessRead('room', 'id'), /主窗口/);
  assert.throws(() => api.backgroundProcessStop('room', 'id'), /主窗口/);
});

test('parallel IPC separates passive reads from versioned decisions and receipt checks', async () => {
  const { api, calls, changes, group } = harness();
  assert.deepEqual(await api.teamParallelOptions({ ...scope, kind: 'inspect' }), group);
  assert.deepEqual(calls, [['inspect', scope]]);
  assert.deepEqual(changes, []);
  for (const kind of ['verify', 'accept', 'apply', 'clean', 'inspect']) {
    const input = { ...action, kind, ...(kind === 'accept' && { checked: ['四列'] }) };
    assert.deepEqual(await api.teamParallelOptions(input), group);
    assert.deepEqual(calls.at(-1), ['perform', input]);
    assert.deepEqual(changes.at(-1), { kind: 'thread', id: 'room', workspace: 'demo', meta: true });
  }
  const decline = { ...scope, kind: 'decline', operationId: 'decline-both', revision: 'pair-revision' };
  assert.deepEqual(await api.teamParallelOptions(decline), group);
  assert.deepEqual(calls.at(-1), ['perform', decline]);
  assert.equal(changes.length, 6);
});

test('a nested frame, a foreign workspace, partial identifiers and arbitrary command or path fields fail closed', async () => {
  const { api, calls, event, approvals, changes } = harness();
  for (const input of [
    null, { ...scope, kind: 'inspect', candidateId: 'B' }, { ...action, kind: 'apply', roomId: 'other' },
    { ...action, kind: 'verify', command: 'arbitrary' }, { ...action, kind: 'accept', checked: [{}] },
    { ...action, kind: 'apply', revision: '' }, { ...action, kind: 'clean', path: '/unrelated' },
    { ...action, kind: 'apply', candidateId: 'C' }, { ...action, kind: 'run' },
    { ...action, kind: 'decline' }, { ...scope, kind: 'decline', operationId: 'op-2' },
  ]) await assert.rejects(api.teamParallelOptions(input));
  event.senderFrame = {};
  await assert.rejects(api.teamParallelOptions({ ...action, kind: 'apply' }), /主窗口/);
  await assert.rejects(api.teamThreadApprovePlan('room', 'plan', {}), /主窗口/);
  assert.deepEqual([calls, changes, approvals], [[], [], []]);
});

test('approval binds the originating board and keeps private worktree state out of all plan projections', async () => {
  const { api, plan, event, approvals, readHandoff, bindings } = harness();
  const binding = { boardId: 'board', handoffId: 'transfer', digest: 'valid' };
  const options = { parallelOptions: plan.payload.parallelOptions, boardHandoff: binding };
  await assert.rejects(api.teamThreadApprovePlan('room', 'plan', { ...options, boardHandoff: null }), /重新预览/);
  await assert.rejects(api.teamThreadApprovePlan('room', 'plan', { ...options, boardHandoff: { ...binding, digest: 'old' } }), /失效/);
  assert.equal(approvals.length, 0);
  const result = await api.teamThreadApprovePlan('room', 'plan', options);
  assert.deepEqual(approvals[0], ['room', 'plan', options, null, readHandoff]);
  assert.deepEqual(bindings, [[event, { roomId: 'room', ...binding }]]);
  for (const item of [result.event, (await api.teamThreadGet('room')).events[0]]) {
    assert.deepEqual(plain(item.payload), { parallelOptions: options.parallelOptions,
      taskIds: ['first', 'second'], createdThreadIds: ['one', 'two'] });
  }
  assert.equal(plan.payload.parallelTrial.targetId, 'internal');
});

test('a stale scope, navigation or raw Git error cannot return another group or local path', async () => {
  const { api, event } = harness();
  const inspect = batchId => api.teamParallelOptions({ ...scope, batchId, kind: 'inspect' });
  await assert.rejects(inspect('stale'), /版本已过期/);
  await assert.rejects(inspect('native'), /未能确认并行试做结果/);
  await assert.rejects(inspect('another-plan'), /未能确认并行试做结果/);
  const pending = inspect('plan');
  event.senderFrame = {};
  await assert.rejects(pending, /未能确认并行试做结果/);
});
