const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMenuBarState } = require('../../electron/main/services/menu-bar/state.cjs');

test('stopping from the tray publishes one cancellation from the terminal conversation event', async t => {
  const Module = require('node:module');
  const { EventEmitter } = require('node:events');
  const { subscribeMenuBarEvent } = require('../../electron/main/services/menu-bar/events.cjs');
  const handlers = new Map();
  const events = [];
  t.after(subscribeMenuBarEvent(event => events.push(event)));
  let broadcast;
  const conversations = {
    subscribeConversation: async (_id, _owner, emit) => { broadcast = emit; return {}; },
    conversationSnapshot: async () => ({ title: 'Demo', requestId: 'request' }),
    abortConversation: async () => ({ wasRunning: true }),
  };
  const electron = {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    webContents: { getAllWebContents: () => [] },
  };
  const originalLoad = Module._load;
  const stub = t.mock.method(Module, '_load', function(request, parent, isMain) {
    if (parent?.filename === require.resolve('../../electron/main/domains/conversation/ipc-sessions.cjs')) {
      if (request === 'electron') return electron;
      if (request === '../../runtime/conversations.cjs') return conversations;
    }
    return originalLoad.call(this, request, parent, isMain);
  });
  const { registerConversationIpc, interruptConversation } = require('../../electron/main/domains/conversation/ipc-sessions.cjs');
  stub.mock.restore();
  registerConversationIpc();
  const id = '17';
  const sender = Object.assign(new EventEmitter(), { id: 2 });
  await handlers.get('pi:conversation-subscribe')({ sender }, id);
  const emit = type => broadcast({ type, conversationId: id, payload: { running: type === 'run.started' } });
  emit('run.started');
  await Promise.resolve();
  await interruptConversation(id);
  assert.deepEqual(events.map(event => event.type), ['started']);
  emit('run.completed');
  emit('run.completed');
  await new Promise(resolve => setImmediate(resolve));
  emit('run.started');
  emit('run.completed');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events.filter(event => event.type === 'finished').map(event => event.status), ['cancelled', 'done']);
});

test('the tray and open popover share one attention read per state change, ignoring answer deltas', async t => {
  const { EventEmitter } = require('node:events');
  const Module = require('node:module');
  const entry = require.resolve('../../electron/main/services/menu-bar/index.cjs');
  const updates = [];
  let notify, reads = 0, tooltip, tray, panel;
  const workspaceCalls = [];
  let counts = { running: 1 };
  class Tray extends EventEmitter {
    constructor() { super(); tray = this; }
    getBounds() { return { x: 20, y: 0, width: 20, height: 20 }; }
    isDestroyed() { return false; }
    setToolTip(value) { tooltip = value; }
    setIgnoreDoubleClickEvents() {}
    setTitle() {}
    setImage() {}
    destroy() {}
  }
  class Popover extends EventEmitter {
    constructor() { super(); panel = this; }
    visible = false;
    webContents = { isLoading: () => false, send: (_event, data) => updates.push(data.teamAttention) };
    async loadFile() {}
    isDestroyed() { return false; }
    setBounds() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces(...args) { workspaceCalls.push(args); }
    setBackgroundColor() {}
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    destroy() {}
  }
  const mocks = {
    electron: {
      app: {}, Tray, BrowserWindow: Popover, nativeTheme: new EventEmitter(),
      nativeImage: { createFromPath: () => ({ isEmpty: () => true, resize() { return this; } }) },
      screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 900, height: 650 } }) },
    },
    '../../core/app-settings.cjs': {
      getMenuBarEnabled: () => true, getTheme: () => 'system', getPalette: () => '', getRadiusPreset: () => '',
    },
    '../../domains/team/index.cjs': {
      getThreadAttentionCounts: () => { reads++; return counts; },
      onTeamStateChanged: callback => { notify = callback; return () => { notify = undefined; }; },
    },
    '../../domains/appearance/index.cjs': { themeBackground: () => '' },
    '../window/index.cjs': {}, '../../domains/updates/index.cjs': {}, '../../domains/conversation/index.cjs': {},
  };
  const load = Module._load;
  const stub = t.mock.method(Module, '_load', function (request, parent, isMain) {
    if (parent?.filename === entry && mocks[request]) return mocks[request];
    return load.call(this, request, parent, isMain);
  });
  const menu = require(entry);
  stub.mock.restore();
  t.after(() => { menu.shutdownMenuBar(); delete require.cache[entry]; });
  menu.initializeMenuBar();
  assert.equal(reads, 1);
  tray.emit('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.isVisible(), true);
  assert.deepEqual(workspaceCalls, process.platform === 'darwin'
    ? [[true, { visibleOnFullScreen: true, skipTransformProcessType: true }]]
    : []);
  assert.equal(reads, 2);
  for (let index = 0; index < 100; index++) notify({ streaming: true });
  notify({ reviewProgress: { step: 'checking' } });
  assert.equal(reads, 2);
  assert.deepEqual(updates, [{ running: 1 }]);
  counts = { needsYou: 1 };
  notify({ kind: 'thread' });
  assert.equal(reads, 3);
  assert.match(tooltip, /待处理/);
  assert.deepEqual(updates.at(-1), counts);
  counts = { ready: 1 };
  notify({ kind: 'thread', meta: true });
  assert.equal(reads, 4);
  assert.match(tooltip, /待验收/);
  assert.deepEqual(updates.at(-1), counts);
  tray.emit('click');
  assert.equal(panel.isVisible(), false);
  menu.shutdownMenuBar();
  assert.equal(notify, undefined);
});

test('running sessions keep stable start times and accept generated titles', () => {
  let clock = 100;
  const state = createMenuBarState({ now: () => clock });
  state.start({ id: 'a', title: '  First   task ', cwd: '/repo', requestId: 'r1' });
  clock = 200;
  state.start({ id: 'b', title: 'Second task', cwd: '/repo' });
  clock = 300;
  assert.equal(state.updateTitle('a', 'A clearer title'), true);
  assert.equal(state.updateTitle('a', '  A clearer   title '), false);
  assert.equal(state.updateTitle('a', ''), false);
  state.start({ id: 'a', title: 'ignored duplicate', cwd: '/repo', requestId: 'r2' });

  const snapshot = state.snapshot({ theme: 'dark' });
  assert.equal(snapshot.theme, 'dark');
  assert.deepEqual(snapshot.running.map(item => item.id), ['a', 'b']);
  assert.equal(snapshot.running[0].title, 'ignored duplicate');
  assert.equal(snapshot.running[0].startedAt, 100);
  assert.equal(snapshot.running[0].requestId, 'r2');
});

test('completion moves a session into recent results and preserves unread state', () => {
  let clock = 100;
  const state = createMenuBarState({ now: () => clock, recentLimit: 2 });
  state.start({ id: 'a', title: 'First', cwd: '/repo' });
  state.start({ id: 'b', title: 'Second', cwd: '/repo' });
  state.start({ id: 'c', title: 'Third', cwd: '/repo' });

  clock = 500;
  assert.equal(state.finish({ id: 'a', status: 'success' }).completedAt, 500);
  clock = 600;
  state.finish({ id: 'b', status: 'error', title: 'Second failed' });
  clock = 700;
  state.finish({ id: 'c', status: 'success' });

  let snapshot = state.snapshot();
  assert.deepEqual(snapshot.running, []);
  assert.deepEqual(snapshot.recent.map(item => item.id), ['c', 'b']);
  assert.equal(snapshot.recent[1].title, 'Second failed');
  assert.equal(snapshot.recent[1].status, 'error');
  assert.equal(snapshot.unreadCount, 2);

  assert.equal(state.markSeen('c'), true);
  snapshot = state.snapshot();
  assert.equal(snapshot.unreadCount, 1);
  assert.equal(snapshot.recent.find(item => item.id === 'c').unread, false);
  assert.equal(snapshot.recent.find(item => item.id === 'b').unread, true);
  assert.equal(state.markSeen('c'), false);
  assert.equal(state.markSeen('b'), true);
  assert.equal(state.snapshot().unreadCount, 0);
  assert.equal(state.clearRecent(), true);
  assert.deepEqual(state.snapshot().recent, []);
  assert.equal(state.clearRecent(), false);
});

test('running a session again drops its earlier completion instead of listing it twice', () => {
  let clock = 1_000;
  const state = createMenuBarState({ now: () => clock });
  state.start({ id: 'a', title: '优化方向', cwd: '/workspace/pi-studio' });
  state.start({ id: 'b', title: '另一个任务', cwd: '/workspace/pi-studio' });
  clock = 2_000;
  state.finish({ id: 'a', status: 'success' });
  clock = 3_000;
  state.finish({ id: 'b', status: 'success' });
  assert.deepEqual(state.snapshot().recent.map(item => item.id), ['b', 'a']);

  // The same conversation starts another turn: it may only appear as running.
  clock = 4_000;
  state.start({ id: 'a', title: '优化方向', cwd: '/workspace/pi-studio' });
  let snapshot = state.snapshot();
  assert.deepEqual(snapshot.running.map(item => item.id), ['a']);
  assert.deepEqual(snapshot.recent.map(item => item.id), ['b']);
  assert.equal(snapshot.unreadCount, 1);

  // Finishing again replaces the old record instead of stacking a second copy.
  clock = 5_000;
  assert.equal(state.finish({ id: 'a', status: 'success' }).completedAt, 5_000);
  snapshot = state.snapshot();
  assert.deepEqual(snapshot.recent.map(item => item.id), ['a', 'b']);
  assert.equal(snapshot.unreadCount, 2);
});

test('cancelled sessions leave the running tray without creating unread results', () => {
  const state = createMenuBarState({ now: () => 42 });
  state.start({ id: 'a', title: 'Task' });
  const result = state.finish({ id: 'a', status: 'cancelled' });
  assert.equal(result.status, 'cancelled');
  assert.equal(result.unread, false);
  assert.equal(state.snapshot().unreadCount, 0);
});

test('attention is projected separately and clears without ending the run', () => {
  const state = createMenuBarState({ now: () => 42 });
  state.start({ id: 'a', title: 'Task', requestId: 'run-1' });
  assert.equal(state.setAttention({ id: 'a', kind: 'approval', label: '确认写入文件' }), true);
  assert.equal(state.setAttention({ id: 'a', kind: 'approval', label: ' 确认写入文件 ' }), false);
  let snapshot = state.snapshot();
  assert.equal(snapshot.running.length, 1);
  assert.equal(snapshot.attention.length, 1);
  assert.equal(snapshot.attention[0].attention.label, '确认写入文件');
  assert.equal(state.clearAttention('a'), true);
  snapshot = state.snapshot();
  assert.equal(snapshot.running.length, 1);
  assert.deepEqual(snapshot.attention, []);
  assert.equal(state.clearAttention('a'), false);
});

test('popover fits its rows and caps long lists without stretching the idle state', () => {
  const { menuBarPopoverHeight } = require('../../electron/main/services/menu-bar/state.cjs');
  assert.equal(menuBarPopoverHeight(), 148);
  assert.equal(menuBarPopoverHeight({ running: [{}] }), 198);
  assert.equal(menuBarPopoverHeight({ recent: [{}] }), 198);
  assert.equal(menuBarPopoverHeight({ attention: [{ id: 'a' }], running: [{ id: 'a' }] }), 198);
  // Two sections add only one inter-section gap; the middle remains compact.
  assert.equal(menuBarPopoverHeight({ running: [{}, {}], recent: [{}] }), 336);
  assert.equal(menuBarPopoverHeight({ running: Array(100).fill({}) }), 480);
});
