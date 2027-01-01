require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const Module = require('node:module');

const electronPath = require.resolve('electron');
const original = Module._cache[electronPath];
const fakeContents = new Map();
const studioSession = {};

Module._cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: {
    webContents: {
      fromId(id) {
        return fakeContents.get(id) || null;
      },
    },
    session: {
      fromPartition: () => studioSession,
    },
  },
};

test.after(() => {
  if (original) Module._cache[electronPath] = original;
  else delete Module._cache[electronPath];
});

const {
  captureAgentPreview,
  installBrowserTabWatchers,
  getTabWebContents,
  listBrowserTabs,
  resolveBrowserTab,
  withBrowserOwner,
  registerBrowserTab,
  setActiveBrowserTab,
  unregisterBrowserTab,
  updateBrowserTab,
} = require('../../electron/main/domains/browser/service/tabs.cjs');
const { getBrowserSession } = require('../../electron/main/domains/browser/service/session.cjs');
const { readConsoleEntries } = require('../../electron/main/domains/browser/service/telemetry.cjs');
const {
  beginBrowserSession,
  endBrowserSession,
  enqueueBrowserAction,
  getBrowserControlState,
  isBrowserControlPaused,
  requestBrowserControl,
  setBrowserControlPaused,
  subscribeBrowserControl,
} = require('../../electron/main/domains/browser/service/queue.cjs');

function agentFixture(t, id, guest = {}) {
  const ownerKey = 'conversation:' + id;
  const webContentsId = 710;
  const url = 'http://localhost:5173/login';
  const extension = require('../../electron/main/domains/browser/extension.cjs').createBrowserTools({
    defineExtension: spec => spec, defineTool: spec => spec, section: () => {}, hook: (_, hooks) => hooks,
  });
  t.mock.method(require('../../electron/main/services/tool-window/index.cjs'), 'browserConversationOwner', () => ({ key: ownerKey }));
  t.mock.method(require('../../electron/main/domains/notifications/index.cjs'), 'notifyBrowserAttention', () => ({ shown: false }));
  fakeContents.set(webContentsId, Object.assign(new EventEmitter(), {
    id: webContentsId, isDestroyed: () => false, getURL: () => url, getTitle: () => 'Test',
    executeJavaScript: async () => ({ ok: true, tag: 'input' }),
  }, guest));
  registerBrowserTab({ id, webContentsId, isAgentTab: true, ownerKey, url });
  const api = { conversationId: id };
  t.after(async () => {
    await extension.hooks[1].afterRun({}, api);
    unregisterBrowserTab(id);
    fakeContents.delete(webContentsId);
  });
  return async (name, args, callId = 'call-1') => {
    await extension.hooks[0].beforeTool({ name }, api);
    return extension.tools.find(tool => tool.name === name).execute(args, { ...api, callId }, {});
  };
}

test('manual attention locks the exact page, retains its reason, and blocks direct browser tools', async t => {
  const id = 'manual';
  const run = agentFixture(t, id);
  await run('browser_ask_user', { reason: '请扫码登录 https://localhost/?token=hidden' });
  const state = getBrowserControlState();
  assert.deepEqual(state.pausedTabs, [id]);
  assert.equal(state.tabStates[id].state, 'needs_you');
  assert.equal(state.tabStates[id].needsYou, '请扫码登录 当前页面');
  assert.equal(state.tabStates[id].toolCallId, 'call-1');
  assert.equal(state.activity.active, false);
  for (const [name, args] of [
    ['browser_navigate', { action: 'reload' }],
    ['browser_navigate', { url: 'http://localhost:5173/logout' }],
    ['browser_cdp', { method: 'Runtime.evaluate' }],
    ['browser_snapshot', {}],
    ['browser_screenshot', {}],
    ['browser_tabs', { action: 'close', tabId: id }],
    ['browser_type', { ref: 'e1', text: 'hello' }],
    ['browser_ask_user', { reason: '请再次扫码' }],
  ]) await assert.rejects(run(name, args), { code: 'paused_by_user' });
  const handedOver = await requestBrowserControl(true, id);
  assert.equal(handedOver.tabStates[id].state, 'paused');
  assert.equal(handedOver.tabStates[id].needsYou, state.tabStates[id].needsYou);
  const resumed = await requestBrowserControl(false, id);
  assert.equal(resumed.tabStates[id].needsYou, '');
  assert.equal(resumed.tabStates[id].state, 'running');
});

test('a completed input refreshes its page once, without leaking text into activity or previews', async t => {
  const id = 'input';
  const run = agentFixture(t, id);
  const events = [];
  t.after(subscribeBrowserControl(event => events.push(event)));
  await run('browser_type', { ref: 'e1', text: 'confidential-input', snapshot: false }, 'call-type');
  const page = getBrowserControlState().tabStates[id];
  assert.equal(page.previewRevision, 1);
  assert.equal(page.label, '输入文本');
  assert.equal(page.toolCallId, 'call-type');
  assert.equal(JSON.stringify(events).includes('confidential-input'), false);
  assert.ok(events.some(event => event.tabId === id && event.action === 'type' && !event.tabStates[id].previewRevision));
  await run('browser_wait', { timeoutMs: 10 }, 'call-wait');
  assert.equal(getBrowserControlState().tabStates[id].previewRevision, 1);
});

test('takeover drains the in-flight press, cancels a queued navigation and cannot send a second click', async t => {
  const id = 'draining';
  const run = agentFixture(t, id);
  const { dispatchCdpMouseClick } = require('../../electron/main/domains/browser/service/cdp.cjs');
  const pressed = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const events = [];
  const guest = {
    isDestroyed: () => false,
    debugger: { isAttached: () => true, async sendCommand(_name, event) {
      events.push(event.type);
      if (event.type === 'mousePressed') {
        pressed.resolve();
        await resume.promise;
      }
    } },
  };
  beginBrowserSession(id, { tabId: id });
  const click = enqueueBrowserAction(id, () => dispatchCdpMouseClick(guest, id, 10, 20, { doubleClick: true }));
  await pressed.promise;
  const stale = run('browser_navigate', { action: 'reload' });
  await Promise.resolve();
  let confirmed = false;
  const takeover = requestBrowserControl(true, id).then(state => { confirmed = true; return state; });
  const duplicate = requestBrowserControl(true, id);
  assert.equal(getBrowserControlState().tabStates[id].takingOver, true);
  await assert.rejects(requestBrowserControl(false, id), /正在交接/);
  assert.equal(confirmed, false);
  assert.equal(await enqueueBrowserAction('other', () => 42), 42);
  resume.resolve();
  await Promise.all([click, stale].map(promise => assert.rejects(promise, { code: 'paused_by_user' })));
  for (const result of await Promise.all([takeover, duplicate])) {
    assert.equal(result.tabStates[id].state, 'paused');
    assert.ok(!result.tabStates[id].takingOver);
  }
  assert.deepEqual(events, ['mouseMoved', 'mousePressed', 'mouseReleased']);
});

test('stopping a batch interrupts waits and keeps the run locked through session expiry', { timeout: 5000 }, async t => {
  const id = '710';
  const run = agentFixture(t, id);
  const waiting = Promise.withResolvers();
  t.after(subscribeBrowserControl(event => {
    if (event.type === 'activity' && event.tabId === id && event.action === 'wait') waiting.resolve();
  }));
  const batch = run('browser_batch', {
    steps: [{ action: 'wait', timeoutMs: 10_000 }, { action: 'click', ref: 'e1' }], stopOnError: false,
  });
  await waiting.promise;
  const stop = requestBrowserControl(true, id, { stop: true });
  const result = await batch;
  assert.equal(result.isError, true);
  assert.equal(result.details.results.length, 1);
  assert.match(result.details.results[0].error, /用户已接管/);
  assert.equal((await stop).tabStates[id].stopped, true);
  endBrowserSession(id, { expired: true });
  await requestBrowserControl(true);
  await requestBrowserControl(false);
  await assert.rejects(requestBrowserControl(false, id), /已停止本轮操作/);
  await assert.rejects(run('browser_navigate', { action: 'reload' }), { code: 'paused_by_user' });
  endBrowserSession(Number(id));
  assert.ok(!getBrowserControlState().tabStates[id].stopped);
  assert.equal(isBrowserControlPaused(id), true);
  await requestBrowserControl(false, id);
  assert.equal(isBrowserControlPaused(id), false);
});

test('a takeover stops navigation on the selected tab and removes its readiness listeners', async t => {
  const id = 'reload';
  const loading = Promise.withResolvers();
  let stopped = 0;
  const run = agentFixture(t, id, {
    reload: () => loading.resolve(),
    stop() { stopped++; this.emit('did-stop-loading'); },
  });
  const loadingTool = run('browser_navigate', { action: 'reload', snapshot: false });
  await loading.promise;
  const pause = requestBrowserControl(true, id);
  await assert.rejects(loadingTool, { code: 'paused_by_user' });
  assert.equal((await pause).tabStates[id].state, 'paused');
  assert.equal(stopped, 1);
  const guest = fakeContents.get(710);
  for (const event of ['did-finish-load', 'did-stop-loading', 'did-navigate-in-page']) {
    assert.equal(guest.listenerCount(event), 0);
  }
});

test('the Studio guest captures its current document console before tab registration', () => {
  const app = new EventEmitter();
  const session = getBrowserSession();
  const mainFrame = { origin: 'https://project.example' };
  installBrowserTabWatchers(app);
  function createContents(id, type, browserSession) {
    const contents = Object.assign(new EventEmitter(), { id, getType: () => type, session: browserSession, mainFrame });
    app.emit('web-contents-created', {}, contents);
    return contents;
  }
  assert.equal(createContents(21, 'window', session).listenerCount('console-message'), 0);
  assert.equal(createContents(22, 'webview', {}).listenerCount('console-message'), 0);
  const guest = createContents(23, 'webview', session);
  guest.emit('console-message', { frame: mainFrame, level: 'error', message: 'startup failed' });
  guest.emit('console-message', { frame: { origin: mainFrame.origin }, level: 'warning', message: 'same origin' });
  guest.emit('console-message', { frame: { origin: 'https://other.example' }, level: 'info', message: 'other origin' });
  guest.emit('did-fail-load', {}, -105, 'unreachable', 'https://other.example/frame', false);
  guest.emit('did-navigate-in-page');
  assert.deepEqual(readConsoleEntries(23).entries.map(entry => entry.message), ['startup failed', 'same origin']);
  guest.emit('did-navigate');
  assert.equal(readConsoleEntries(23).summary.total, 0);
  guest.emit('did-fail-load', {}, -105, 'unreachable', 'https://project.example/frame', false);
  assert.equal(readConsoleEntries(23).entries[0].kind, 'load-error');
  guest.emit('destroyed');
  assert.equal(readConsoleEntries(23).summary.total, 0);
});

test('register and list browser tabs with active selection', () => {
  // Isolate by clearing via unregister of known ids if re-run in same process.
  for (const tab of listBrowserTabs()) unregisterBrowserTab(tab.id);

  const first = registerBrowserTab({
    id: 'guest:a',
    webContentsId: 101,
    url: 'https://a.example',
    title: 'A',
    active: true,
  });
  const second = registerBrowserTab({
    id: 'guest:b',
    webContentsId: 102,
    url: 'https://b.example',
    title: 'B',
  });
  assert.equal(first.active, true);
  assert.equal(second.id, 'guest:b');
  const listed = listBrowserTabs();
  assert.equal(listed.length, 2);
  assert.equal(listed.find((tab) => tab.id === 'guest:a')?.active, true);

  setActiveBrowserTab('guest:b');
  assert.equal(listBrowserTabs().find((tab) => tab.id === 'guest:b')?.active, true);

  updateBrowserTab('guest:b', { title: 'Bee', url: 'https://b.example/path' });
  assert.equal(listBrowserTabs().find((tab) => tab.id === 'guest:b')?.title, 'Bee');

  unregisterBrowserTab('guest:a');
  unregisterBrowserTab('guest:b');
  assert.equal(listBrowserTabs().length, 0);
});

test('background conversations list and operate only on their own browser guests', async () => {
  registerBrowserTab({ id: 'scope:a', isAgentTab: true, ownerKey: 'conversation:a', webContentsId: 111 });
  registerBrowserTab({ id: 'scope:b', isAgentTab: true, ownerKey: 'temporary:b', webContentsId: 112, active: true });
  try {
    await Promise.all([['conversation:a', 'scope:a', 'scope:b'], ['temporary:b', 'scope:b', 'scope:a']].map(
      ([key, own, other]) => withBrowserOwner({ key }, async () => {
        await Promise.resolve();
        assert.deepEqual(listBrowserTabs().map(tab => tab.id), [own]);
        assert.equal(resolveBrowserTab().id, own);
        assert.throws(() => resolveBrowserTab(other), /找不到/);
      }),
    ));
  } finally {
    unregisterBrowserTab('scope:a');
    unregisterBrowserTab('scope:b');
  }
});

test('closing a handed-over tab releases only its own pause', () => {
  setBrowserControlPaused(false);
  registerBrowserTab({ id: 'pause:a', ownerKey: 'conversation:pause', webContentsId: 131 });
  registerBrowserTab({ id: 'pause:b', ownerKey: 'conversation:pause', webContentsId: 132, active: true });
  try {
    setBrowserControlPaused(true, 'pause:a');
    setBrowserControlPaused(true, 'pause:b');
    unregisterBrowserTab('pause:a');
    assert.deepEqual(getBrowserControlState().pausedTabs, ['pause:b']);
    assert.equal(isBrowserControlPaused('pause:a'), false);
    assert.equal(isBrowserControlPaused('pause:b'), true);
    assert.equal(getBrowserControlState().paused, false);
  } finally {
    unregisterBrowserTab('pause:b');
    setBrowserControlPaused(false);
  }
});

test('Agent tab selection stays independent of the user, and overlapping calls release background rendering', async () => {
  const key = 'conversation:workspace';
  registerBrowserTab({ id: 'workspace:user', ownerKey: key, webContentsId: 121, active: true });
  registerBrowserTab({ id: 'workspace:agent', isAgentTab: true, ownerKey: key, webContentsId: 122 });
  const subscriptions = [];
  const guest = {
    backgroundThrottling: true, isDestroyed: () => false,
    beginFrameSubscription: dirtyOnly => subscriptions.push(['begin', dirtyOnly]),
    endFrameSubscription: () => subscriptions.push(['end']),
  };
  fakeContents.set(122, guest);
  const firstReady = Promise.withResolvers();
  const secondReady = Promise.withResolvers();
  const finishFirst = Promise.withResolvers();
  const finishSecond = Promise.withResolvers();
  try {
    const first = withBrowserOwner({ key }, async () => {
      assert.throws(() => resolveBrowserTab('workspace:user'), /找不到/);
      setActiveBrowserTab('workspace:agent');
      assert.equal(getTabWebContents(resolveBrowserTab()), guest);
      assert.deepEqual(subscriptions, []);
      getTabWebContents(resolveBrowserTab(), { frames: true });
      getTabWebContents(resolveBrowserTab(), { frames: true });
      firstReady.resolve();
      await finishFirst.promise;
    });
    await firstReady.promise;
    const second = withBrowserOwner({ key }, async () => {
      assert.equal(getTabWebContents(resolveBrowserTab(), { frames: true }), guest);
      secondReady.resolve();
      await finishSecond.promise;
      throw new Error('tool cancelled');
    });
    await secondReady.promise;
    assert.equal(resolveBrowserTab().id, 'workspace:user');
    assert.equal(guest.backgroundThrottling, false);
    finishFirst.resolve();
    await first;
    assert.equal(guest.backgroundThrottling, false);
    assert.deepEqual(subscriptions, [['begin', true]]);
    finishSecond.resolve();
    await assert.rejects(second, /tool cancelled/);
    assert.deepEqual(subscriptions, [['begin', true], ['end']]);
    assert.equal(guest.backgroundThrottling, true);
  } finally {
    unregisterBrowserTab('workspace:user');
    unregisterBrowserTab('workspace:agent');
    fakeContents.delete(122);
  }
});

test('preview releases background rendering after a stalled frame and can capture again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const owner = 'thread:preview';
  const stage = {};
  const subscriptions = [];
  const guest = {
    id: 135, hostWebContents: stage, backgroundThrottling: true, isDestroyed: () => false,
    capturePage: () => new Promise(() => {}),
    beginFrameSubscription: dirty => subscriptions.push(['begin', dirty]),
    endFrameSubscription: () => subscriptions.push(['end']),
  };
  registerBrowserTab({ id: 'preview', isAgentTab: true, ownerKey: owner, webContentsId: guest.id });
  fakeContents.set(guest.id, guest);
  try {
    assert.equal(await captureAgentPreview('preview', 'thread:other', stage), null);
    assert.equal(await captureAgentPreview('preview', owner, {}), null);
    assert.deepEqual(subscriptions, []);
    const stalled = captureAgentPreview('preview', owner, stage);
    assert.equal(guest.backgroundThrottling, false);
    assert.deepEqual(subscriptions, [['begin', true]]);
    t.mock.timers.tick(1000);
    await assert.rejects(stalled, { code: 'ETIMEDOUT' });
    assert.equal(guest.backgroundThrottling, true);
    assert.deepEqual(subscriptions, [['begin', true], ['end']]);
    guest.capturePage = async () => ({
      isEmpty: () => false,
      resize: () => ({ toJPEG: () => Buffer.from('fresh') }),
    });
    assert.equal(await captureAgentPreview('preview', owner, stage), 'data:image/jpeg;base64,ZnJlc2g=');
    assert.equal(guest.backgroundThrottling, true);
    const pending = captureAgentPreview('preview', owner, stage);
    guest.hostWebContents = {};
    assert.equal(await pending, null);
    assert.equal(guest.backgroundThrottling, true);
    assert.deepEqual(subscriptions.slice(2), [['begin', true], ['end'], ['begin', true], ['end']]);
  } finally {
    unregisterBrowserTab('preview');
    fakeContents.delete(guest.id);
  }
});
