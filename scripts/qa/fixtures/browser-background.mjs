import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { hideToolPanel, openToolPanel } from './tool-panel.mjs';
import { runPaletteCommand } from './isolated-desktop.mjs';

export function serveBrowserBackgroundFixture(url, response) {
  if (!url?.startsWith('/background-stage/')) return false;
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
    <title>Browser workspace ${url.split('/').at(-1)}</title>
    <button id="probe">Run check</button>
    <input id="entry" aria-label="Test input">
    <p id="status" role="status">waiting</p>
    <script>
      window.evidence = { clicks: 0, trusted: false, enter: 0 };
      document.querySelector('#probe').addEventListener('click', async event => {
        evidence.clicks++;
        evidence.trusted = event.isTrusted;
        if (location.pathname.endsWith('/placement')) {
          await new Promise(resolve => document.addEventListener('qa-confirm', resolve, { once: true }));
        }
        requestAnimationFrame(() => { document.querySelector('#status').textContent = 'checked'; });
      });
      document.querySelector('#entry').addEventListener('keydown', event => {
        if (event.key === 'Enter' && event.isTrusted) evidence.enter++;
      });
    </script>`);
  return true;
}

export async function seedBrowserThreads(app, workspace, titles) {
  await app.evaluate(({ app }, {workspace, titles}) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const db = require('./electron/main/core/studio-db.cjs').getStudioDatabase().db;
    const now = Date.now();
    let seq = 0;
    for (const [id, title] of Object.entries(titles)) {
      db.prepare(`INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at,durable_conversation_id)
        VALUES(?,?,?,?,?,'ready','answered','standalone',?,?,?)`).run('qa-' + id, workspace, ++seq, title, title, now, now, id);
    }
  }, {workspace, titles});
}

export async function runBrowserBackgroundQa({ app, main, owner, workspace, origin, result, tool, placementOnly }) {
  const href = path => `${origin}/background-stage/${path}`;
  const setup = patch => main.evaluate(value => window.piApi.floatingWorkspaceSetSettings(value), patch);
  const isVisible = () => main.evaluate(() => window.piApi.toolWindowVisible());
  const other = await main.evaluate(async cwd => (await window.piApi.createConversation({ cwd, title: '浏览器前台验收' })).id, workspace);
  const titles = { [owner]: '网页测试甲', [other]: '网页测试乙' };
  await seedBrowserThreads(app, workspace, titles);
  await main.reload();
  await main.locator('.spatial-shell').waitFor();
  await setup({scopeMode: 'per-session'});
  const selectSession = async id => {
    await main.bringToFront();
    await main.keyboard.press('ControlOrMeta+k');
    const palette = main.locator('.command-palette');
    await palette.getByRole('combobox').fill(titles[id]);
    await palette.getByRole('option').filter({hasText:titles[id]}).first().click();
    await main.waitForFunction(async key => (await window.piApi.toolWindowState()).key === key, 'thread:qa-' + id, {timeout:8000});
  };
  await selectSession(owner);
  await main.waitForFunction(() => document.visibilityState === 'visible');

  const fixture = await app.evaluate(async ({ BrowserWindow }, mainUrl) => {
    const studio = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === mainUrl);
    if (studio.listenerCount('ready-to-show')) await process.getBuiltinModule('events').once(studio, 'ready-to-show', { signal: AbortSignal.timeout(10_000) });
    if (!studio.isVisible()) await process.getBuiltinModule('events').once(studio, 'show', { signal: AbortSignal.timeout(10_000) });
    const other = new BrowserWindow({ width: 380, height: 200, show: false });
    await other.loadURL('data:text/html,<input id="user" value="user work">');
    other.show();
    other.focus();
    await other.webContents.executeJavaScript('document.querySelector("input").focus()');
    const activity = { focus: 0, show: 0, restore: 0 };
    for (const event of Object.keys(activity)) studio.on(event, () => activity[event]++);
    activity.otherBlur = 0;
    other.on('blur', () => activity.otherBlur++);
    globalThis.backgroundQa = { studio, other, activity };
    return other.id;
  }, main.url());
  const focusState = () => app.evaluate(async ({ BaseWindow }) => {
    const { studio, other, activity } = globalThis.backgroundQa;
    return { id: BaseWindow.getFocusedWindow()?.id, mainFocused: studio.isFocused(), activity: { ...activity },
      inputFocused: await other.webContents.executeJavaScript('document.activeElement.id === "user"'),
      inputIntact: await other.webContents.executeJavaScript('document.querySelector("input").value === "user work"') };
  });
  const focusOther = () => app.evaluate(async () => {
    const { other } = globalThis.backgroundQa;
    if (other.isFocused()) return;
    const focused = process.getBuiltinModule('events').once(other, 'focus', { signal: AbortSignal.timeout(15_000) });
    other.focus();
    await focused;
  });
  const guestState = webContentsId => app.evaluate(({ webContents }, id) => webContents.fromId(id)?.executeJavaScript(`({
    ...window.evidence, width: innerWidth, height: innerHeight, value: document.querySelector('#entry').value
  })`), webContentsId);
  const toolState = () => app.evaluate(({ app }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    return require('./electron/main/services/tool-window/index.cjs').toolContents()?.executeJavaScript('window.toolWindowApi.state()');
  });
  const studioId = () => app.evaluate(() => globalThis.backgroundQa.studio.id);
  const stageView = () => app.evaluate(async ({ BaseWindow }) => {
    const window = BaseWindow.getAllWindows().find(win => win.getTitle().startsWith('AI 浏览器 · '));
    const view = window?.contentView.children[0];
    return { visible: Boolean(window?.isVisible()), guestId: await view?.webContents.executeJavaScript(
      'document.querySelector("webview")?.getWebContentsId() ?? null',
    ) };
  });
  // Which native windows currently parent the stage that hosts this guest.
  const stagePlacement = guestId => app.evaluate(({ BaseWindow, webContents }, id) => {
    const stage = webContents.fromId(id)?.hostWebContents;
    const parents = stage ? BaseWindow.getAllWindows().filter(win => win.contentView.children.some(view => view.webContents === stage)) : [];
    return { id: stage?.id, containers: parents.map(win => win.id), visible: parents.length > 0 && parents.every(win => win.isVisible()) };
  }, guestId);
  const waitForPlacement = async (guestId, expected, timeout = 10_000) => {
    const deadline = Date.now() + timeout;
    let state;
    while (Date.now() < deadline) {
      state = await stagePlacement(guestId);
      if (JSON.stringify(state) === JSON.stringify(expected)) return state;
      await delay(50);
    }
    return assert.deepEqual(state, expected);
  };
  const run = (name, args) => tool(owner, name, args);
  const ref = (snapshot, name) => {
    const id = Object.keys(snapshot.refs).find(key => snapshot.refs[key].name === name);
    assert.ok(id, `Missing ${name}`);
    return id;
  };
  // Drive the tab strip through DOM events so Playwright never activates a native window.
  // The Agent tab's accessible name carries an origin suffix (「来自会话…」), so match on the prefix.
  const tabButton = (panel, title) => panel.getByRole('button', { name: new RegExp(`^AI 浏览器 · Browser workspace ${title}(?: · |$)`) });
  const selectTab = button => button.evaluate(el => el.click());
  async function checkBackground() {
    await focusOther();
    const before = await focusState();
    const expectSameWindow = async label => assert.deepEqual(await focusState(), before, label);
    assert.equal(before.id, fixture);
    assert.ok(before.inputFocused && before.inputIntact);
    assert.equal(await isVisible(), false);
    const first = (await run('browser_open', { url: href('agent') })).tab;
    await expectSameWindow('background open changed native focus');
    assert.ok(first.active && first.webContentsId);
    const snapshot = await run('browser_snapshot', { interactiveOnly: true, viewportOnly: true });
    const button = ref(snapshot, 'Run check');
    const entry = ref(snapshot, 'Test input');
    await run('browser_batch', { steps: [{ action: 'click', ref: button, expect: { textIncludes: 'checked' } }], snapshot: false });
    await expectSameWindow('background batch changed native focus');
    await run('browser_type', { ref: entry, text: 'agent entry', snapshot: false });
    await expectSameWindow('background type changed native focus');
    await run('browser_press', { ref: entry, key: 'Enter', snapshot: false });
    await expectSameWindow('background key changed native focus');
    const image = await run('browser_screenshot', {});
    await expectSameWindow('background screenshot changed native focus');
    assert.ok(image.width > 0 && image.height > 0, JSON.stringify(image).slice(0, 1500));
    const observed = await guestState(first.webContentsId);
    assert.ok(observed.width >= 400 && observed.height >= 240, JSON.stringify(observed));
    assert.deepEqual([observed.clicks, observed.trusted, observed.enter, observed.value], [1, true, 1, 'agent entry']);
    assert.equal(await isVisible(), false);
    assert.deepEqual(await focusState(), before);
    assert.deepEqual((await stagePlacement(first.webContentsId)).containers, [], 'a background open mounts nothing');
    result.checks.push('Agent opens, clicks, types, presses and screenshots an unshown workspace while the unrelated window and its text field keep focus');

    await main.locator('.agent-browser-preview img').waitFor({timeout:8000});
    await expectSameWindow('live preview changed native focus');
    const panel = await openToolPanel(app, main, () => main.locator('.agent-browser-frame').evaluate(el => el.click()));
    const agentTab = tabButton(panel, 'agent');
    await agentTab.waitFor();
    await selectTab(agentTab);
    const panelHome = await waitForPlacement(first.webContentsId, { id: (await stagePlacement(first.webContentsId)).id, containers: [await studioId()], visible: true });
    assert.equal((await stageView()).visible, false, 'selecting the tab mounts the stage in the panel instead of opening a window');
    const selectedGuest = () => panel.locator('.tool-group:visible .tool-content:visible webview').evaluate(view => view.getWebContentsId());
    assert.equal((await guestState(first.webContentsId)).value, 'agent entry');
    await main.evaluate(url => window.piApi.openToolWindow({ kind: 'browser', url }), href('manual'));
    const address = panel.getByRole('textbox', { name: '浏览器地址', exact: true });
    await panel.waitForFunction(expected => {
      const view = document.querySelector('.tool-group:not([hidden]) .tool-content:not([hidden]) webview');
      try { return view?.getURL() === expected && !view.isLoading(); } catch { return false; }
    }, href('manual'));
    await address.fill('user is typing');
    const manualGuest = await selectedGuest();
    assert.deepEqual((await stagePlacement(first.webContentsId)).containers, [], 'opening a manual tab unmounts the Agent stage');
    const selectedBefore = (await toolState()).groups.find(group => group.tabs.some(tab => tab.agentOwnerKey)).active;
    const otherAgent = (await run('browser_open', { url: href('second') })).tab;
    const focus = await run('browser_tabs', { action: 'focus', tabId: first.id });
    assert.equal(focus.tab.active, true);
    assert.deepEqual(focus.tabs.filter(tab => tab.active).map(tab => tab.id), [first.id]);
    assert.notEqual(otherAgent.id, selectedBefore);
    assert.equal((await toolState()).groups.find(group => group.tabs.some(tab => tab.agentOwnerKey)).active, selectedBefore);
    assert.equal(await selectedGuest(), manualGuest);
    assert.equal(await address.inputValue(), 'user is typing');
    assert.equal(await address.evaluate(input => document.activeElement === input), true);
    await run('browser_navigate', { tabId: otherAgent.id, url: href('navigated') });
    assert.equal(await address.evaluate(input => document.activeElement === input), true, 'background navigation changed address focus');
    const parked = await run('browser_snapshot', { tabId: otherAgent.id, interactiveOnly: true, viewportOnly: true });
    assert.equal(await address.evaluate(input => document.activeElement === input), true, 'background snapshot changed address focus');
    await run('browser_click', { tabId: otherAgent.id, ref: ref(parked, 'Run check'), snapshot: false });
    assert.equal((await guestState(otherAgent.webContentsId)).clicks, 1);
    assert.equal(await selectedGuest(), manualGuest);
    assert.equal(await address.evaluate(input => document.activeElement === input), true, 'background click changed address focus');
    await run('browser_type', { tabId: otherAgent.id, ref: ref(parked, 'Test input'), text: 'background text', snapshot: false });
    assert.equal(await address.evaluate(input => document.activeElement === input), true, 'background type changed address focus');
    await run('browser_press', { tabId: otherAgent.id, ref: ref(parked, 'Test input'), key: 'Enter', snapshot: false });
    assert.equal(await address.evaluate(input => document.activeElement === input), true, 'background key changed address focus');
    result.checks.push('Selecting the Agent tab mounts its live Guest in the panel; background open, logical focus, navigation and click preserve the user’s browser tab and address input');

    await hideToolPanel(main);
    await selectSession(other);
    await main.locator('.agent-browser-preview').waitFor({ state: 'detached' });
    const foreign = await tool(other, 'browser_tabs', {});
    assert.equal(foreign.tabs.length, 0);
    await assert.rejects(tool(other, 'browser_snapshot', { tabId: first.id }), /找不到浏览器标签/);
    const secondSession = (await tool(other, 'browser_open', { url: href('agent') })).tab;
    assert.notEqual(secondSession.id, first.id);
    const environmentColor = (id, color) => app.evaluate(({webContents}, {id, color}) => {
      const guest = webContents.fromId(id);
      return guest.executeJavaScript(color ? "localStorage.setItem('qa-color', 'blue')" : "localStorage.getItem('qa-color')");
    }, {id, color});
    await environmentColor(first.webContentsId, true);
    assert.equal(await environmentColor(manualGuest), 'blue');
    assert.equal(await environmentColor(secondSession.webContentsId), null);
    const oldGroup = await run('browser_snapshot', { interactiveOnly: true, viewportOnly: true });
    await run('browser_click', { ref: ref(oldGroup, 'Run check'), snapshot: false });
    assert.equal((await guestState(first.webContentsId)).clicks, 2);
    assert.equal((await guestState(secondSession.webContentsId)).clicks, 0);
    assert.equal(await isVisible(), false);
    result.checks.push('Switching conversations preserves the old Guest and its viewport while each Agent targets only its own tabs');

    await setup({ scopeMode: 'global' });
    const globalOwner = (await run('browser_open', { url: href('global') })).tab;
    const globalOther = (await tool(other, 'browser_open', { url: href('global') })).tab;
    assert.notEqual(globalOwner.id, globalOther.id);
    assert.equal(await environmentColor(globalOwner.webContentsId), 'blue');
    assert.equal(await environmentColor(globalOther.webContentsId), null);
    result.checks.push('Per-thread site storage is independent of panel layout, shared only within the same conversation');
    const visibleState = await main.evaluate(() => window.piApi.toolWindowState());
    assert.ok(visibleState.agentPages.some(tab => tab.id === globalOther.id));
    assert.ok(visibleState.agentPages.every(tab => tab.agentOwnerKey === 'thread:qa-' + other));
    assert.equal(visibleState.agentStageStates[globalOwner.id], undefined);
    assert.equal(visibleState.agentTabStates[globalOwner.id], undefined);
    assert.equal(await main.evaluate(({ key, id }) => window.piApi.agentBrowserPreview(key, id),
      { key: 'thread:qa-' + owner, id: globalOwner.id }), null);
    assert.equal((await run('browser_tabs', {})).tabs.some(tab => tab.id === globalOther.id), false);
    assert.equal(await isVisible(), false);
    result.checks.push('A shared workbench layout still keeps Agent browser tabs separated by conversation');

    await setup({ scopeMode: 'per-session' });
    await selectSession(owner);
    await openToolPanel(app, main, () => main.evaluate(id => window.piApi.openToolWindow({kind:'browser',tabId:id}), first.id));
    await selectTab(agentTab);
    await waitForPlacement(first.webContentsId, panelHome);
    await hideToolPanel(main);
    assert.equal(await isVisible(), false);
    await focusOther();
    const beforeDetached = await focusState();
    assert.equal(beforeDetached.id, fixture);
    const detached = await run('browser_snapshot', { tabId: first.id, interactiveOnly: true, viewportOnly: true });
    await run('browser_click', { tabId: first.id, ref: ref(detached, 'Run check'), snapshot: false });
    assert.equal((await guestState(first.webContentsId)).clicks, 3);
    assert.equal(await isVisible(), false);
    assert.deepEqual((await stagePlacement(first.webContentsId)).containers, [], 'hiding the panel unmounts the stage');
    assert.equal((await stageView()).visible, false);
    assert.deepEqual(await focusState(), beforeDetached);
    result.checks.push('Hiding the panel unmounts the Agent stage, and further actions keep it unmounted with its original Guest');
  }

  async function checkPlacement() {
    const panel = await openToolPanel(app, main, () =>
      main.evaluate(url => window.piApi.openToolWindow({ kind: 'browser', url }), href('manual-placement')));
    const selectedGuest = () => panel.locator('.tool-group:visible .tool-content:visible webview').evaluate(view => view.getWebContentsId());
    await panel.waitForFunction(url => {
      try { return document.querySelector('.tool-group:not([hidden]) .tool-content:not([hidden]) webview')?.getURL() === url; } catch { return false; }
    }, href('manual-placement'));
    const manualGuest = await selectedGuest();
    const moving = (await run('browser_open', { url: href('placement') })).tab;
    const movingTab = tabButton(panel, 'placement');
    await selectTab(movingTab);
    const stageId = (await stagePlacement(moving.webContentsId)).id;
    const panelHome = { id: stageId, containers: [await studioId()], visible: true };
    await waitForPlacement(moving.webContentsId, panelHome);
    const windowsNow = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().map(win => ({ title: win.getTitle(), visible: win.isVisible(), children: win.contentView.children.length })));
    assert.equal((await stageView()).visible, false, `a background open followed by selection never opens a window: ${JSON.stringify(windowsNow)}`);

    const controls = await run('browser_snapshot', { tabId: moving.id, interactiveOnly: true });
    await run('browser_type', { tabId: moving.id, ref: ref(controls, 'Test input'), text: 'unsaved draft', snapshot: false });
    const inGuest = script => app.evaluate(({ webContents }, { id, script }) =>
      webContents.fromId(id).executeJavaScript(script), { id: moving.webContentsId, script });
    const documentStamp = await inGuest('performance.timeOrigin');
    await focusOther();
    const whileMoving = await focusState();
    assert.equal(whileMoving.id, fixture);
    assert.ok(whileMoving.inputFocused && whileMoving.inputIntact);
    const started = inGuest(`window.evidence.clicks ? window.evidence.trusted :
      new Promise(resolve => document.addEventListener('click', event => resolve(event.isTrusted), { once: true }))`);
    const batch = run('browser_batch', { tabId: moving.id, steps: [
      { action: 'click', ref: ref(controls, 'Run check'), expect: { textIncludes: 'checked', timeoutMs: 12000 } },
      { action: 'press', ref: ref(controls, 'Test input'), key: 'Enter' },
    ], snapshot: false });
    const moveTo = async (action, expected, label) => {
      const t0 = Date.now();
      await action();
      const tAction = Date.now();
      await waitForPlacement(moving.webContentsId, expected);
      const tPlace = Date.now();
      assert.deepEqual(await focusState(), whileMoving);
      result.timings ??= {};
      result.timings[label] = { action: tAction - t0, placement: tPlace - tAction, total: Date.now() - t0 };
    };
    try {
      const earlyCompletion = batch.then(() => { throw new Error('Batch ended before the test confirmed the click'); });
      assert.equal(await Promise.race([started, earlyCompletion]), true);
      const manual = panel.getByRole('button', { name: 'Browser workspace manual-placement', exact: true });
      const parked = { id: stageId, containers: [], visible: false };
      await moveTo(() => selectTab(manual), parked, 'park');
      await moveTo(() => selectTab(movingTab), panelHome, 'expand');
      await moveTo(() => selectTab(manual), parked, 'park-again');
    } finally {
      await inGuest("document.dispatchEvent(new Event('qa-confirm'))");
      const outcome = await batch;
      assert.equal(outcome.ok, true, `${JSON.stringify(result.timings)} ${JSON.stringify(outcome).slice(0, 1200)}`);
    }
    assert.deepEqual(await focusState(), whileMoving);
    const finished = await guestState(moving.webContentsId);
    assert.deepEqual([finished.value, finished.clicks, finished.enter], ['unsaved draft', 1, 1]);
    assert.equal(await inGuest('performance.timeOrigin'), documentStamp);
    assert.equal(result.requests.filter(url => url === '/background-stage/placement').length, 1);
    const image = await run('browser_screenshot', { tabId: moving.id });
    assert.ok(image.width > 0 && image.height > 0);
    assert.deepEqual(await focusState(), whileMoving);
    result.checks.push('Repeated background and panel moves preserve both native view identities, one document load, its unsaved input and an in-flight batch with one trusted click');
    result.checks.push('All moves, the subsequent Agent keypress and a background screenshot preserve the unrelated native window, text field and blur count');

    await selectTab(movingTab);
    await waitForPlacement(moving.webContentsId, panelHome);
    await panel.getByRole('button', { name: 'Browser workspace manual-placement', exact: true }).evaluate(el => el.click());
    assert.equal(await selectedGuest(), manualGuest);
    assert.deepEqual((await stagePlacement(moving.webContentsId)).containers, []);
    await selectTab(movingTab);
    await waitForPlacement(moving.webContentsId, panelHome);
    await hideToolPanel(main);
    assert.equal(await isVisible(), false);
    assert.deepEqual((await stagePlacement(moving.webContentsId)).containers, []);
    await assert.rejects(tool(other, 'browser_snapshot', { tabId: moving.id }), /找不到浏览器标签/);
    await runPaletteCommand(main, '展开右侧面板');
    await waitForPlacement(moving.webContentsId, panelHome);
    assert.equal((await guestState(moving.webContentsId)).value, 'unsaved draft');
    result.checks.push('Returning to manual tabs, reselecting the Agent tab, collapsing and reopening retain the original manual and Agent guests and owner checks');

    await hideToolPanel(main);
    await main.locator('.agent-browser-preview img').waitFor();
    assert.deepEqual((await stagePlacement(moving.webContentsId)).containers, []);
    assert.equal(await inGuest('performance.timeOrigin'), documentStamp);
    result.checks.push('Watching the preview keeps the live page parked outside all windows.');
  }

  try {
    if (!placementOnly) await checkBackground();
    await checkPlacement();
  } finally {
    await app.evaluate(() => {
      globalThis.backgroundQa?.other.destroy();
      delete globalThis.backgroundQa;
    }).catch(() => {});
  }
}
