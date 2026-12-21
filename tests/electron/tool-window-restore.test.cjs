const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { compileFunction } = require('node:vm');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');

const filename = path.resolve(__dirname, '../../electron/main/services/tool-window/index.cjs');
const load = compileFunction(readFileSync(filename, 'utf8'), ['require', 'module', '__dirname'], { filename });
const requireFromService = createRequire(filename);
const owner = { key: 'draft:/restore-fixture', title: 'Restore fixture' };

function createToolWindow({ zoom = 1, captureEmpty = false } = {}) {
  const handlers = new Map();
  const windows = [];
  const views = [];
  const contentView = () => ({
    children: [],
    addChildView(view) { this.children.push(view); },
    removeChildView(view) { this.children = this.children.filter(child => child !== view); },
  });
  const sent = [];
  const makeContents = () => Object.assign(new EventEmitter(), {
    mainFrame: {}, isDestroyed: () => false, focus() {}, send(channel, ...args) { sent.push({ channel, args }); },
    getZoomFactor: () => zoom, close() { this.closed = true; },
    capturePage: async () => ({ isEmpty: () => captureEmpty, toDataURL: () => 'data:image/png;base64,freeze' }),
  });
  const host = Object.assign(new EventEmitter(), {
    webContents: makeContents(),
    contentView: contentView(), getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    getContentSize: () => [1200, 800], getBackgroundColor: () => '#ffffff',
    isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true,
  });
  class StageWindow extends EventEmitter {
    contentView = contentView();
    visible = false;
    alwaysOnTop = false;
    bounds = { x: 100, y: 100, width: 1000, height: 720 };
    constructor(opts = {}) {
      super();
      if (Number.isInteger(opts.x)) this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      windows.push(this);
    }
    getContentSize() { return [this.bounds.width, this.bounds.height]; }
    getNormalBounds() { return { ...this.bounds }; }
    getBounds() { return { ...this.bounds }; }
    setBounds(b) { this.bounds = { ...b }; }
    setAlwaysOnTop(val) { this.alwaysOnTop = Boolean(val); }
    isAlwaysOnTop() { return this.alwaysOnTop; }
    isDestroyed() { return false; }
    isVisible() { return this.visible; }
    isMinimized() { return false; }
    isMaximized() { return false; }
    show() { this.visible = true; this.emit('show'); }
    focus() { this.focused = true; }
    showInactive() { this.visible = true; this.emit('show'); }
    hide() { this.visible = false; this.emit('hide'); }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  class ToolView {
    loads = 0;
    webContents = Object.assign(makeContents(), { loadURL: async () => { this.loads++; } });
    constructor() { views.push(this); }
    setBounds(bounds) { this.bounds = bounds; }
    getBounds() { return this.bounds || {}; }
    setBackgroundColor() {}
  }
  const module = { exports: {} };
  load(request => {
    if (request === 'electron') return { BaseWindow: StageWindow, WebContentsView: ToolView,
      screen: { getDisplayMatching: () => ({ workArea: host.getBounds() }) },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) } };
    if (request === '../../core/state.cjs') return { getWindow: () => host };
    if (request === '../window/index.cjs') return { showMainWindow: () => host, installRendererSecurity() {}, trackCompanionWindow() {} };
    return requireFromService(request);
  }, module, path.dirname(filename));
  const service = module.exports;
  service.registerToolWindowIpc();
  const invoke = (sender, name, ...args) => handlers.get(`pi:tool-window-${name}`)({ sender, senderFrame: sender.mainFrame }, ...args);
  return {
    host, windows, sent, views,
    openAgent: (targetOwner = owner, url = 'https://example.test/agent') => service.dispatchBrowserCommand({ type: 'open', owner: targetOwner, url, newTab: true }),
    stageCommand: (stage, value, targetKey = owner.key) => invoke(stage.webContents, 'command', targetKey, value),
    stageAnchor: rect => invoke(service.toolContents(), 'stage-anchor', rect),
    freezeAck: () => invoke(service.toolContents(), 'stage-frozen'),
    open: request => invoke(host.webContents, 'open', request),
    setOwner: next => invoke(host.webContents, 'context', next),
    setSettings: patch => handlers.get('pi:floating-workspace-set-settings')({ sender: host.webContents, senderFrame: host.webContents.mainFrame }, patch),
    toggle: () => invoke(host.webContents, 'toggle'),
    finishHide: id => invoke(service.toolContents(), 'finish-hide', id),
    hide: () => invoke(host.webContents, 'hide'),
    hostState: () => invoke(host.webContents, 'host-state'),
    state: () => structuredClone(invoke(service.toolContents(), 'state')),
    group: () => {
      const { groups, key } = invoke(service.toolContents(), 'state');
      return structuredClone(groups.find(group => group.context.key === key));
    },
    command: (value, targetKey) => {
      const { key } = invoke(service.toolContents(), 'state');
      return invoke(service.toolContents(), 'command', targetKey ?? key, value);
    },
  };
}

function isolateToolDatabase(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'pi-studio-tool-window-'));
  const originalDatabase = process.env.PI_STUDIO_DB;
  process.env.PI_STUDIO_DB = path.join(directory, 'studio.sqlite');
  t.after(() => {
    closeStudioDatabase();
    if (originalDatabase === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = originalDatabase;
    rmSync(directory, { recursive: true, force: true });
  });
}

const mountedChildren = workbench => workbench.host.contentView.children;
const freezeFrames = workbench => workbench.sent.filter(item => item.channel === 'pi:tool-window-stage-freeze').map(item => item.args[0]);

async function openPanelWithAgent(workbench, options = {}) {
  workbench.setSettings({ scopeMode: 'per-session' });
  workbench.setOwner(owner);
  const manual = await workbench.open({ kind: 'browser', url: 'https://example.test/manual' });
  const agent = await workbench.openAgent();
  return { manual, agent, stage: workbench.views.at(-1) };
}

test('closing keeps the embedded view mounted until the current fade finishes, even after reversal', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  await workbench.open({ kind: 'browser', url: 'https://example.test/manual' });
  const view = workbench.views[0];
  const bounds = view.getBounds();
  await workbench.toggle();
  const first = workbench.state().closing;
  assert.ok(first);
  assert.ok(mountedChildren(workbench).includes(view));
  await workbench.toggle();
  assert.equal(workbench.state().closing, undefined);
  await workbench.command({ kind: 'hide' });
  const second = workbench.state().closing;
  assert.ok(second && second !== first);
  await workbench.command({ kind: 'hide' });
  workbench.finishHide(first);
  assert.equal(workbench.state().closing, second);
  assert.equal(workbench.state().visible, true);
  workbench.finishHide(second);
  assert.equal(workbench.state().visible, false);
  assert.ok(!mountedChildren(workbench).includes(view));
  await workbench.toggle();
  assert.ok(mountedChildren(workbench).includes(view));
  assert.equal(workbench.views.length, 1);
  assert.deepEqual(view.getBounds(), bounds);
});

test('a missing fade acknowledgement cannot leave the workspace blocked', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  await workbench.open();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await workbench.toggle();
  assert.ok(workbench.state().closing);
  t.mock.timers.tick(300);
  assert.equal(workbench.state().visible, false);
  assert.equal(workbench.state().closing, undefined);
  assert.equal(mountedChildren(workbench).length, 0);
});

test('activating an agent tab mounts its stage over the panel content slot and unmounts it without reloading on leave', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { manual, agent, stage } = await openPanelWithAgent(workbench);
  assert.equal(workbench.windows.length, 0, 'a background open never creates a window');
  assert.ok(!mountedChildren(workbench).includes(stage));
  const initialBounds = { ...stage.bounds };

  await workbench.command({ kind: 'activate', id: agent });
  assert.equal(workbench.windows.length, 0, 'activation must not open a separate window');
  assert.equal(mountedChildren(workbench).at(-1), stage, 'the stage is mounted above the panel renderer');
  assert.equal(workbench.group().active, agent);
  workbench.stageAnchor({ x: 0, y: 40, width: 420, height: 790 });
  assert.notDeepEqual(stage.bounds, initialBounds);

  await workbench.command({ kind: 'activate', id: manual });
  assert.deepEqual(stage.bounds, initialBounds, 'returning to preview restores the original viewport');
  assert.ok(!mountedChildren(workbench).includes(stage), 'leaving the agent tab unmounts the stage');
  assert.equal(stage.loads, 1, 'the guest renderer stays alive in the background');

  await workbench.command({ kind: 'activate', id: agent });
  assert.ok(mountedChildren(workbench).includes(stage));
  assert.equal(stage.loads, 1);
});

test('the mounted stage follows the slot rect and zoom reported by the panel renderer', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow({ zoom: 1.25 });
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  const base = workbench.views[0].getBounds();
  workbench.stageAnchor({ x: 12, y: 48, width: 600, height: 300 });
  assert.deepEqual(stage.bounds, { x: base.x + 15, y: base.y + 60, width: 750, height: 375 });
});

test('a tool-view overlay hides the mounted stage behind a freeze frame and restores it when closed', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });

  // Keep the 120 ms fallback from racing the acknowledgement on busy CI workers.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hiding = workbench.command({ kind: 'overlay', open: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(freezeFrames(workbench), ['data:image/png;base64,freeze'], 'the last painted frame is shown before hiding');
  assert.ok(mountedChildren(workbench).includes(stage), 'the stage stays until the renderer acknowledged the frame');
  await workbench.freezeAck();
  await hiding;
  assert.ok(!mountedChildren(workbench).includes(stage), 'the stage is detached while the overlay is open');

  await workbench.command({ kind: 'overlay', open: false });
  assert.ok(mountedChildren(workbench).includes(stage));
  assert.equal(freezeFrames(workbench).at(-1), null, 'the freeze frame is cleared once the stage is back');
  assert.equal(stage.loads, 1);
});

test('an empty capture (undrawn or blank guest) hides the stage without a freeze frame', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow({ captureEmpty: true });
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  await workbench.command({ kind: 'overlay', open: true });
  assert.ok(!mountedChildren(workbench).includes(stage), 'the stage still hides');
  assert.equal(freezeFrames(workbench).length, 0, 'no frame is sent for an empty capture');
  await workbench.command({ kind: 'overlay', open: false });
  assert.ok(mountedChildren(workbench).includes(stage));
});

test('the mounted stage unmounts for another workspace or a hidden panel and remounts without reload', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  workbench.setOwner({ key: 'draft:/second', title: 'Other workspace' });
  assert.ok(!mountedChildren(workbench).includes(stage), 'another workspace never shows this stage');
  await assert.rejects(workbench.stageCommand(stage, { kind: 'hide' }, 'draft:/second'), /已切换/);

  workbench.setOwner(owner);
  assert.ok(mountedChildren(workbench).includes(stage), 'returning to the owning workspace remounts the still-active tab');
  workbench.hide();
  assert.ok(!mountedChildren(workbench).includes(stage), 'hiding the panel unmounts the stage');
  await workbench.open();
  assert.ok(mountedChildren(workbench).includes(stage), 'showing the panel remounts it');
  assert.equal(stage.loads, 1);
});

test('parking an AI browser group preserves the live guest for this conversation without a window', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  await workbench.command({ kind: 'close-tabs', ids: [agent], parkAgent: true });
  assert.ok(!mountedChildren(workbench).includes(stage));
  assert.ok(!workbench.group().tabs.some(tab => tab.id === agent));
  assert.equal(workbench.state().agentPages[0].id, agent);
  await workbench.open({ kind: 'browser', tabId: agent });
  assert.ok(mountedChildren(workbench).includes(stage));
  assert.equal(stage.loads, 1);
  assert.equal(workbench.windows.length, 0);
});

test('thread pages start on the stage and only mount in the panel on explicit expansion', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const current = { key: 'thread:shown', title: 'Shown' };
  workbench.setSettings({ scopeMode: 'global' });
  workbench.setOwner(current);
  await workbench.openAgent({ key: 'thread:other', title: 'Other' });
  assert.equal(mountedChildren(workbench).length, 0);
  const first = await workbench.openAgent(current);
  assert.equal(workbench.hostState().visible, false);
  assert.equal(workbench.hostState().agentStageStates[first], 'parked');
  await workbench.open({ kind: 'browser', tabId: first });
  assert.equal(workbench.state().visible, true);
  assert.equal(workbench.group().active, first);
  assert.equal(workbench.state().agentStageStates[first], 'slot');
  const manual = await workbench.open({ kind: 'browser', url: 'https://example.test/manual' });
  await workbench.openAgent(current);
  assert.equal(workbench.group().active, manual);
});

test('a browser stage can be destroyed after Electron clears the view handle', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  const contents = stage.webContents;
  stage.webContents = undefined;
  contents.isDestroyed = () => true;
  contents.emit('destroyed');
  assert.equal(contents.closed, undefined);
  assert.equal(workbench.state().agentStageStates[agent], undefined);
});

test('closing the agent tab destroys its stage', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  await workbench.command({ kind: 'close', id: agent });
  assert.ok(!mountedChildren(workbench).includes(stage));
  assert.equal(stage.webContents.closed, true);
});

test('a cold restore never selects an agent tab and creates no stage renderer until it is activated', async t => {
  isolateToolDatabase(t);
  const initial = createToolWindow();
  const { manual, agent } = await openPanelWithAgent(initial);
  await initial.command({ kind: 'activate', id: agent });
  closeStudioDatabase();

  const restored = createToolWindow();
  restored.setOwner(owner);
  await restored.open();
  assert.equal(restored.group().active, manual);
  assert.equal(restored.views.length, 1, 'only the panel renderer exists after a cold restore');
  await restored.command({ kind: 'activate', id: agent });
  assert.equal(mountedChildren(restored).at(-1), restored.views.at(-1));
});

test('cold tool panel restores all saved tabs without opening content, even for the selected tab', async t => {
  isolateToolDatabase(t);
  const initial = createToolWindow();
  initial.setSettings({ scopeMode: 'per-session' });
  initial.setOwner(owner);
  const terminal = await initial.open({ kind: 'terminal', remoteHostId: 'qa-host' });
  const browser = await initial.open({ kind: 'browser', url: 'https://example.test/saved' });
  const extension = await initial.open({ kind: 'extension', panelId: 'qa.panel' });
  await initial.command({ kind: 'rename', id: browser, title: 'Saved page' });
  await initial.command({ kind: 'activate', id: browser });
  closeStudioDatabase();

  const restored = createToolWindow();
  restored.setOwner(owner);
  await restored.open();
  const group = restored.group();
  assert.equal(group.active, browser);
  assert.deepEqual(group.tabs.map(tab => [tab.id, tab.kind, tab.suspended]), [
    [terminal, 'terminal', true], [browser, 'browser', true], [extension, 'extension', true],
  ]);
  assert.equal(group.tabs[0].remoteHostId, 'qa-host');
  assert.equal(group.tabs[1].url, 'https://example.test/saved');
  assert.equal(group.tabs[1].customTitle, 'Saved page');
  assert.equal(group.tabs[2].panelId, 'qa.panel');

  await restored.command({ kind: 'activate', id: browser });
  assert.deepEqual(restored.group().tabs.map(tab => tab.suspended), [true, undefined, true]);
  restored.hide();
  await restored.open();
  assert.equal(restored.group().mountId, group.mountId);
  assert.deepEqual(restored.group().tabs.map(tab => tab.suspended), [true, undefined, true]);

  assert.equal(await restored.open({ kind: 'terminal', tabId: terminal }), terminal);
  assert.equal(restored.group().active, terminal);
  assert.deepEqual(restored.group().tabs.map(tab => tab.suspended), [undefined, undefined, true]);
  const saved = getStudioDatabase().getSessionLayout(owner.key, 'tools');
  assert.equal(saved.active, terminal);
  assert.deepEqual(saved.tabs.map(tab => tab.id), [terminal, browser, extension]);
  assert.ok(saved.tabs.every(tab => !Object.hasOwn(tab, 'suspended')));
});

test('unified global floating panel preserves tabs and origin metadata across menus and conversations', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const projectA = {
    key: 'conversation:conv-a',
    title: '文析演示',
    cwd: '/tmp/project-alpha',
    sessionId: 'conv-a',
    workspaces: [{ name: '文析', path: '/tmp/project-alpha' }, { name: 'Pi Studio', path: '/tmp/project-beta' }],
  };
  const projectB = {
    key: 'conversation:conv-b',
    title: '重构面板',
    cwd: '/tmp/project-beta',
    sessionId: 'conv-b',
    workspaces: projectA.workspaces,
  };

  workbench.setOwner(projectA);
  const pptTabId = await workbench.open({ kind: 'extension', panelId: 'studio.ppt-studio:view', title: 'PPT 工坊' });
  const termAId = await workbench.open({ kind: 'terminal' });
  const aiTabId = await workbench.openAgent(projectA);

  // Manual tabs stay shared. Agent pages never leave their owner.
  const aiTab = workbench.state().agentPages.find(tab => tab.id === aiTabId);
  workbench.setOwner({ key: 'studio', title: 'Pi Studio', workspaces: projectA.workspaces });
  let group = workbench.group();
  assert.equal(group.context.key, 'studio');
  assert.deepEqual(group.tabs.map(tab => tab.id), [pptTabId, termAId]);
  assert.deepEqual(workbench.state().agentPages, []);
  assert.equal(workbench.state().agentStageStates[aiTabId], undefined);
  await assert.rejects(workbench.command({ kind: 'activate', id: aiTabId }), /所属的对话/);
  await assert.rejects(workbench.open({ kind: 'browser', tabId: aiTabId }), /所属的对话/);
  await assert.rejects(workbench.command({ kind: 'close-tabs', ids: [aiTabId] }), /所属的对话/);
  workbench.setOwner(projectA);
  assert.equal(workbench.state().agentPages[0].id, aiTabId);
  assert.equal(group.active, termAId); // AI tab must not steal active focus

  const pptTab = group.tabs.find(tab => tab.id === pptTabId);
  const termATab = group.tabs.find(tab => tab.id === termAId);

  assert.equal(pptTab.originCwd, '/tmp/project-alpha');
  assert.equal(pptTab.originWorkspaceName, '文析');
  assert.equal(termATab.originCwd, '/tmp/project-alpha');
  assert.equal(termATab.originWorkspaceName, '文析');
  assert.equal(aiTab.originTitle, '文析演示');
  assert.equal(aiTab.originWorkspaceName, '文析');

  // Lock PPT tab to Project A, then switch to Project B and open a second terminal.
  await workbench.command({ kind: 'toggle-context-lock', id: pptTabId });
  assert.equal(workbench.group().tabs.find(tab => tab.id === pptTabId).contextLocked, true);

  workbench.setOwner(projectB);
  const termBId = await workbench.open({ kind: 'terminal' });
  // Re-opening PPT singleton while locked keeps Project A origin intact.
  assert.equal(await workbench.open({ kind: 'extension', panelId: 'studio.ppt-studio:view', title: 'PPT 工坊' }), pptTabId);
  group = workbench.group();
  assert.equal(group.tabs.find(tab => tab.id === pptTabId).originCwd, '/tmp/project-alpha');
  assert.equal(group.tabs.find(tab => tab.id === termBId).originCwd, '/tmp/project-beta');
  assert.equal(group.tabs.find(tab => tab.id === termBId).originWorkspaceName, 'Pi Studio');

  // Persist and restore across cold restart.
  closeStudioDatabase();
  const restored = createToolWindow();
  restored.setOwner(projectB);
  await restored.open();
  const restoredGroup = restored.group();
  assert.equal(restoredGroup.context.key, 'studio');
  assert.equal(restoredGroup.tabs.find(tab => tab.id === pptTabId).contextLocked, true);
  assert.equal(restoredGroup.tabs.find(tab => tab.id === pptTabId).originWorkspaceName, '文析');
  assert.equal(restoredGroup.tabs.find(tab => tab.id === termBId).originWorkspaceName, 'Pi Studio');

  // Jump-to-origin-session action forwards targetOwnerKey from global panel even on non-conversation menus.
  restored.setOwner({ key: 'studio', title: 'Pi Studio', workspaces: projectA.workspaces });
  await restored.command({ kind: 'action', action: { kind: 'focus-owner', targetOwnerKey: 'conversation:conv-a', cwd: '/tmp/project-alpha' } });
  const focusEvent = restored.sent.find(item => item.channel === 'pi:tool-window-action' && item.args[0]?.kind === 'focus-owner');
  assert.deepEqual(focusEvent?.args[0], {
    kind: 'focus-owner',
    targetOwnerKey: 'conversation:conv-a',
    cwd: '/tmp/project-alpha',
    ownerKey: 'studio',
  });
});

test('Phase C: cold restore marks persisted AI tabs interrupted, clears on activation, and caps active live stages at 4', async t => {
  isolateToolDatabase(t);
  const initial = createToolWindow();
  initial.setSettings({ scopeMode: 'per-session' });
  initial.setOwner(owner);
  await initial.open({ kind: 'browser', url: 'https://example.test/manual' });

  // Open 5 distinct AI tabs: oldest idle parked stage must be evicted to keep live stages <= 4.
  const ids = [];
  for (let i = 1; i <= 5; i += 1) {
    ids.push(await initial.openAgent(owner, `https://example.test/ai-${i}`));
  }
  const st = initial.state();
  assert.equal(Object.keys(st.agentStageStates).length, 4, 'live AI stages must be capped at 4');
  assert.equal(st.agentStageStates[ids[0]], undefined, 'oldest idle parked stage must be evicted');
  assert.equal(initial.group().tabs.find(tab => tab.id === ids[0]).suspended, true);

  // Clicking the evicted AI tab remounts it cleanly into slot.
  await initial.command({ kind: 'activate', id: ids[0] });
  assert.equal(initial.state().agentStageStates[ids[0]], 'slot');

  // Notification route open({ kind: 'browser', tabId }) activates the target AI tab directly.
  await initial.open({ kind: 'browser', tabId: ids[4] });
  assert.equal(initial.group().active, ids[4]);
  assert.equal(initial.state().agentStageStates[ids[4]], 'slot');

  // Cold restart marks persisted AI tabs interrupted and leaves them parked.
  closeStudioDatabase();
  const restored = createToolWindow();
  restored.setOwner(owner);
  await restored.open();
  const restoredAgentTab = restored.group().tabs.find(tab => tab.id === ids[0]);
  assert.equal(restoredAgentTab.interrupted, true);
  assert.equal(restoredAgentTab.suspended, true);
  assert.equal(Object.keys(restored.state().agentStageStates).length, 0);

  // Activating clears interrupted.
  await restored.command({ kind: 'activate', id: ids[0] });
  assert.equal(restored.group().tabs.find(tab => tab.id === ids[0]).interrupted, undefined);
});

test('Phase C: detach command is retired and tools remain embedded in the unified workbench', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  workbench.setOwner(owner);
  await workbench.open({ kind: 'browser', url: 'https://example.test/manual' });
  await workbench.command({ kind: 'detach' });

  assert.equal(workbench.windows.length, 0, 'unified right workbench must not spawn a detached floating window');
  assert.equal(workbench.state().detached, false);
  assert.equal(workbench.state().visible, true);

  const tabs = workbench.group().tabs;
  await workbench.open();
  assert.equal(workbench.windows.length, 0);
  assert.deepEqual(workbench.group().tabs, tabs);
});

test('Audit regression: in-panel agent stage settings command never crashes and eviction protects needs_you tabs', async t => {
  isolateToolDatabase(t);
  const queue = require('../../electron/main/domains/browser/service/queue.cjs');
  const workbench = createToolWindow();
  workbench.setSettings({ scopeMode: 'per-session' });
  workbench.setOwner(owner);
  await workbench.open({ kind: 'browser', url: 'https://example.test/manual' });

  const id1 = await workbench.openAgent(owner, 'https://example.test/need-user');
  const stage1 = workbench.views.at(-1);
  await workbench.command({ kind: 'activate', id: id1 });

  // Settings are routed to the main window while the stage is mounted in its right panel.
  await workbench.stageCommand(stage1, { kind: 'action', action: { kind: 'settings', page: 'browser' } });
  assert.ok(workbench.sent.some(item => item.channel === 'pi:tool-window-action' && item.args[0]?.kind === 'settings'));

  // Park id1 in needs_you state, then open 4 more AI tabs: id1 must NOT be evicted!
  await workbench.command({ kind: 'activate', id: workbench.group().tabs[0].id });
  queue.setBrowserTabAttention(id1, { state: 'needs_you', needsYou: '需要登录' });
  try {
    const others = [];
    for (let i = 2; i <= 5; i += 1) {
      others.push(await workbench.openAgent(owner, `https://example.test/ai-extra-${i}`));
    }
    const stages = workbench.state().agentStageStates;
    assert.ok(stages[id1], 'parked needs_you tab must be protected from eviction');
    assert.equal(stages[others[0]], undefined, 'oldest idle tab should be evicted instead');
  } finally {
    queue.releaseBrowserTabControl(id1);
  }
});

test('tool shortcuts reuse only a live local terminal in this project and can force a fresh browser tab', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  workbench.setSettings({ scopeMode: 'global' });
  const alpha = { key: 'draft:/alpha', cwd: '/alpha', title: 'alpha' };
  const beta = { key: 'draft:/beta', cwd: '/beta', title: 'beta' };
  const openTerminal = () => workbench.open({ kind: 'terminal', reuse: true });
  workbench.setOwner(alpha);
  const first = await openTerminal();
  assert.equal(await openTerminal(), first);
  const second = await workbench.open({ kind: 'terminal' });
  assert.notEqual(second, first);
  await workbench.command({ kind: 'activate', id: first });
  assert.equal(await openTerminal(), first);
  workbench.setOwner(beta);
  const remote = await workbench.open({ kind: 'terminal', remoteHostId: 'qa-host' });
  const local = await openTerminal();
  assert.ok(![first, second, remote].includes(local));
  const browser = await workbench.open({ kind: 'browser' });
  assert.equal(await workbench.open({ kind: 'browser' }), browser);
  assert.notEqual(await workbench.open({ kind: 'browser', newTab: true }), browser);
  assert.equal(await openTerminal(), local);
  assert.equal(workbench.group().active, local);
  const restored = createToolWindow();
  restored.setOwner(beta);
  assert.notEqual(await restored.open({ kind: 'terminal', reuse: true }), local);
});

test('browser tabs belong to the thread only while its hidden execution conversation is bound', t => {
  isolateToolDatabase(t);
  const { browserConversationOwner } = require('../../electron/main/services/tool-window/index.cjs');
  const db = getStudioDatabase();
  const workspace = '/demo';
  db.upsertWorkspace({ cwd: workspace });
  const execution = { workspace, kind: 'conversation', archived: true, registerWorkspace: false };
  db.insertConversation({ ...execution, id: '41', publicId: 'team-task-alpha' });
  db.insertConversation({ ...execution, id: '42', publicId: 'team-task-alpha-branch-new' });
  db.insertConversation({ ...execution, id: '43', publicId: 'archived-chat' });
  db.db.exec(`
    INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at,durable_conversation_id)
      VALUES('alpha','/demo',1,'Alpha','','running','working','standalone',1,1,'team-task-alpha');
  `);
  const expected = { key: 'thread:alpha', title: 'Alpha', cwd: workspace, sessionId: 'thread:alpha' };
  const noOwner = /无法确定浏览器标签所属的会话/;
  assert.deepEqual(browserConversationOwner(41, false), expected);
  assert.deepEqual(browserConversationOwner('team-task-alpha', false), expected);
  assert.throws(() => browserConversationOwner(43, false), noOwner);
  db.db.prepare('UPDATE weave_team_threads SET durable_conversation_id = ? WHERE id = ?').run('team-task-alpha-branch-new', 'alpha');
  assert.throws(() => browserConversationOwner(41, false), noOwner);
  assert.deepEqual(browserConversationOwner(42, false), expected);
  db.db.prepare('DELETE FROM weave_team_threads WHERE id = ?').run('alpha');
  assert.throws(() => browserConversationOwner(42, false), noOwner);
});

test('parallel submissions resolve to the issuing thread while the resume target changes', t => {
  isolateToolDatabase(t);
  const { bindThreadExecution, threadBinding, conversationOwner } = require('../../electron/main/core/conversation-owner.cjs');
  const db = getStudioDatabase();
  db.upsertWorkspace({ cwd: '/parallel' });
  for (const id of ['51', '52']) {
    db.insertConversation({ id, publicId: 'branch-' + id, workspace: '/parallel', kind: 'conversation', archived: true });
  }
  db.db.exec(`
    INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at,durable_conversation_id)
      VALUES('parallel','/parallel',1,'Parallel','','running','working','standalone',1,1,'branch-52');
  `);
  const releaseA = bindThreadExecution('branch-51', 'parallel', 'answer-A');
  const releaseB = bindThreadExecution('branch-52', 'parallel', 'answer-B');
  assert.equal(threadBinding(51).answerEventId, 'answer-A');
  assert.equal(threadBinding('branch-52').answerEventId, 'answer-B');
  assert.equal(conversationOwner(51).key, 'thread:parallel');
  releaseA();
  assert.equal(conversationOwner(51), undefined);
  assert.equal(threadBinding(52).answerEventId, 'answer-B');
  releaseB();
  assert.equal(threadBinding(52).answerEventId, undefined);
  assert.equal(conversationOwner(52).key, 'thread:parallel');
});

test('thread layouts and tool reveals resolve colliding Durable IDs in the invoking store', async t => {
  isolateToolDatabase(t);
  const { conversationOwner, withTemporaryTool } = require('../../electron/main/core/conversation-owner.cjs');
  const db = getStudioDatabase();
  db.db.exec(`
    INSERT INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES('/demo','demo',0,0,1,1);
    INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at,durable_conversation_id)
      VALUES('alpha','/demo',1,'Alpha','','ready','answered','standalone',1,1,'1234');
    INSERT INTO weave_temporary_chats(id,durable_id,title,created_at,updated_at,model_ref,thinking_level)
      VALUES('beta',1234,'Beta',1,1,'','off');
  `);
  const [chat, thread] = await Promise.all([
    withTemporaryTool(1234, async () => {
      await Promise.resolve();
      assert.equal(conversationOwner(1235), undefined);
      return conversationOwner(1234);
    }),
    Promise.resolve().then(() => conversationOwner(1234)),
  ]);
  assert.deepEqual(chat, { key: 'temporary:beta', title: 'Beta' });
  assert.deepEqual(thread, { key: 'thread:alpha', title: 'Alpha', cwd: '/demo', sessionId: 'thread:alpha' });
  const layout = { active: 'tab', tabs: [{ id: 'tab', kind: 'browser' }] };
  db.setSessionLayout(thread.key, 'tools', layout);
  assert.deepEqual(db.getSessionLayout(thread.key, 'tools'), layout);
  db.db.prepare('DELETE FROM weave_team_threads WHERE id = ?').run('alpha');
  db.setSessionLayout(thread.key, 'tools', layout);
  assert.ok(!db.getSessionLayout(thread.key, 'tools'));
});
