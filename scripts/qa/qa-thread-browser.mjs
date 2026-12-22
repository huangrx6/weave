// Drive a real project thread, Durable tools and Electron guest with a local model fixture.
import { checkDesktopStage } from './fixtures/desktop-stage.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop, configureTestModel } from './fixtures/isolated-desktop.mjs';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const profile = await mkdtemp(path.join(root, 'thread-browser-'));
const cwd = path.join(profile, 'BrowserQA');
await mkdir(cwd);
const ready = Promise.withResolvers();
const finish = Promise.withResolvers();
let app, page, url;
const results = [];
const server = createServer(async (req, res) => {
  if (req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>工作台测试</title>
      <style>body{background:#f6f8fa;color:#253347;padding:8%;font:22px system-ui}
      button{padding:12px 22px;background:#245acb;color:white;border:0;border-radius:8px;font:inherit}</style>
      <h1>工作台测试</h1><p>THREAD_BROWSER_OK</p><button>查看详情</button>`);
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const { messages, tools } = JSON.parse(body);
  const main = tools?.some(t => t.function.name === 'browser_open');
  const calls = messages.filter(m => m.role === 'tool');
  if (main) {
    await ready.promise;
    if (calls.length === 2) await finish.promise;
    results.push(...calls.slice(results.length).map(m => JSON.stringify(m.content)));
  }
  const tool = main && ['browser_open', 'browser_tabs'][calls.length];
  const delta = tool ? { role: 'assistant', tool_calls: [{
    index: 0, type: 'function', id: 'call_' + tool,
    function: { name: tool, arguments: JSON.stringify(tool === 'browser_open' ? { url } : {}) },
  }] } : { role: 'assistant', content: '网页检查完成' };
  const payload = { choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }] };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end('data: ' + JSON.stringify(payload) + '\n\ndata: [DONE]\n\n');
});

try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + server.address().port + '/';
  ({ app, page } = await launchTestDesktop(cwd, profile, 1380, 840));
  await page.locator('.spatial-shell').waitFor();
  await configureTestModel(page, cwd, url + 'v1');
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ scopeMode: 'per-session' }));
  const id = await app.evaluate(async ({ app }, cwd) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace({ cwd, name: 'BrowserQA' });
    const team = require('./electron/main/domains/team/index.cjs');
    team.saveTeamSettings({ boardAutoDraw: false, boardModelRef: 'local' });
    const thread = await team.createAndStartThread(cwd, {
      title: '浏览器回放', prompt: '打开本地测试页面并列出标签', isolation: 'workspace', engineId: 'pi-studio',
    });
    return thread.id;
  }, cwd);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  if (!await page.locator('.spatial-folder-open').count()) {
    await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
    await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
  }
  await page.locator('.spatial-folder-open').filter({ hasText: 'BrowserQA' }).click();
  await page.locator('.spatial-board-card').first().click();
  await page.waitForFunction(async key => (await window.piApi.toolWindowState()).key === key, 'thread:' + id);
  // Confirm only the two expected fixture calls on this isolated desktop.
  const prompt = page.locator('.confirm-body').filter({ hasText: /browser_(open|tabs)/ });
  await page.addLocatorHandler(prompt, async () => {
    await page.getByRole('button', { name: '允许', exact: true }).click();
  });
  ready.resolve();
  const stage = page.locator('.agent-browser-preview');
  await stage.locator('img').waitFor();
  const before = await page.evaluate(() => window.piApi.toolWindowState());
  const [tabId] = Object.keys(before.agentStageStates);
  assert.equal(before.visible, false);
  assert.equal(before.agentStageStates[tabId], 'parked');
  const toolbar = await page.locator('.board-toolbar').boundingBox();
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  if (process.env.WEAVE_QA_SCREEN) await page.screenshot({path: root + 'qa-thread-stage.png', scale: 'css'});
  assert.ok((await stage.boundingBox()).y > toolbar.y + toolbar.height);
  const box = await stage.boundingBox();
  await page.mouse.move(box.x + 36, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x - 120, box.y + 60, { steps: 5 });
  await page.mouse.up();
  assert.ok((await stage.boundingBox()).x < box.x - 100);
  await stage.locator('strong').dblclick();
  assert.ok(Math.abs((await stage.boundingBox()).x - box.x) < 1);
  await checkDesktopStage(app, page, id, process.env.WEAVE_QA_SCREEN && root);
  await stage.getByRole('button', { name: '放大实时画面' }).click();
  await page.waitForFunction(async id => {
    const state = await window.piApi.toolWindowState();
    return state.visible && state.agentStageStates[id] === 'slot';
  }, tabId);
  await page.locator('.rw-tab.is-active').filter({ hasText: '浏览器' }).waitFor();
  await stage.waitFor({ state: 'hidden' });
  finish.resolve();
  await app.evaluate(async ({ app }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    await require('./electron/main/domains/team/index.cjs').waitForTeamExecutionsForTest();
  });
  assert.match(results[0], /THREAD_BROWSER_OK/);
  assert.match(results[1], /工作台测试/);
  assert.equal(await page.evaluate(async () => (await window.piApi.toolWindowState()).visible), true);
  console.log('Thread browser passed: real browser_open snapshot, browser_tabs, stage first and manual panel expansion.');
  const oldIds = await app.evaluate(({ webContents }) => webContents.getAllWebContents().map(w => w.id));
  await page.evaluate(() => window.piApi.applicationCommand('window', 'browser'));
  await page.waitForFunction(async () => (await window.piApi.applicationCommand('sync')).windows.includes('browser'));
  const closed = await app.evaluate(async ({ webContents }, oldIds) => {
    const created = webContents.getAllWebContents().filter(w => !oldIds.includes(w.id));
    await Promise.all(created.filter(w => w.isLoadingMainFrame()).map(w =>
      new Promise(resolve => w.once('did-finish-load', resolve))));
    const tools = created.find(w => w.getURL().endsWith('tools.html'));
    if (!tools) throw new Error('Missing tools renderer ' + created.map(w => w.getURL()).join(', '));
    await new Promise(resolve => {
      tools.once('destroyed', resolve);
      tools.close();
    });
    return tools.isDestroyed();
  }, oldIds);
  assert.equal(closed, true);
  assert.deepEqual(await page.evaluate(async () => (await window.piApi.applicationCommand('sync')).windows), []);
  console.log('Independent browser disposed after native webContents destruction.');
} catch (error) {
  console.error(results, await page?.evaluate(() => document.body.innerText.slice(-450)).catch(() => ''));
  throw error;
} finally {
  ready.resolve();
  finish.resolve();
  server.close();
  server.closeAllConnections();
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
