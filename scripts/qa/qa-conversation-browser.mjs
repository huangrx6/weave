/** Run the real browser tools in a temporary chat without a model or external network. */
import { checkBrowserEnvironments } from './fixtures/browser-environments.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { enterToolScope, hideToolPanel } from './fixtures/tool-panel.mjs';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const dir = await mkdtemp(root + 'conversation-browser-');
const server = createServer((req, res) => {
  if (req.url === '/redirect') {
    res.writeHead(302, { Location: 'http://127.0.0.1:' + server.foreignPort + '/redirected' }).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
    <title>${req.url === '/other' ? '第二个网页' : '本地页面测试'}</title><style>body{font:24px system-ui;padding:7%;background:#eaf1ff;color:#164898}
    button{font:inherit;padding:12px 24px;border:0;border-radius:8px;color:white;background:#315ce8}</style>
    <h1>本地页面测试</h1><button onclick="document.body.style.background='#caf2dd';this.textContent='已完成'">开始检查</button>`);
});
let app, page;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  ({ app, page } = await launchTestDesktop(dir, dir + '/profile', 1390, 868));
  await enterToolScope(page);
  const state = () => page.evaluate(() => window.piApi.toolWindowState());
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ scopeMode: 'per-session' }));
  const {key} = await state();
  assert.match(key, /^temporary:.+/);
  await app.evaluate(({app}, key) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().db.prepare(
      "INSERT INTO weave_temporary_chats (id,durable_id,title,created_at,updated_at,model_ref,thinking_level) VALUES (?,1234,'验收',1,1,'','off')"
    ).run(key.slice('temporary:'.length));
  }, key);
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ scopeMode: 'global' }));
  const tool = (name, args) => app.evaluate(async ({app}, {name, args}) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const runtime = await require('./electron/main/runtime/durable-runtime.cjs').getDurableRuntime();
    const browser = require('./electron/main/domains/browser/index.cjs').createBrowserTools(runtime.durable, { temporary: true });
    const result = await browser.tools.find(item => item.name === name).execute(args, {conversationId: 1234}, runtime.context);
    if (result.isError) throw new Error(result.output[0].text);
    return result.details;
  }, {name, args});
  const preview = page.locator('.agent-browser-preview');
  const frame = preview.locator('img');
  const button = name => page.getByRole('button', { name, exact: true });
  const input = page.locator('.temporary-question');
  await input.click();
  const focus = await page.evaluateHandle(() => document.activeElement);
  const {tab} = await tool('browser_open', {url});
  assert.equal(tab.isAgentTab, true);
  assert.equal((await state()).visible, false);
  await frame.waitFor();
  const before = await frame.getAttribute('src');
  assert.match(before, /^data:image\/jpeg;base64,/);
  const other = await tool('browser_open', { url: url + '/other' });
  await preview.getByText('第二个网页').waitFor();
  await tool('browser_tabs', { action: 'focus', tabId: tab.id });
  await preview.getByText('本地页面测试').waitFor();
  assert.equal((await state()).visible, false);
  const snapshot = await tool('browser_snapshot', {interactiveOnly:true});
  const ref = Object.entries(snapshot.refs).find(([, item]) => item.name === '开始检查')[0];
  await tool('browser_click', { ref, snapshot: false });
  await page.waitForFunction(src => {
    const img = document.querySelector('.agent-browser-preview img');
    if (!img?.complete || img.naturalWidth !== 512 || img.src === src) return false;
    // A cursor move also changes JPEG bytes. Check the actual page color after the click.
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(img, 0, 0);
    const [red, green, blue] = ctx.getImageData(5, 5, 1, 1).data;
    return green > red + 20 && green > blue + 10;
  }, before);
  assert.equal(await page.evaluate(handle => document.activeElement === handle, focus), true);
  assert.equal(await page.evaluate(id => window.piApi.agentBrowserPreview('temporary:other', id), tab.id), null);
  if (process.env.WEAVE_QA_SCREEN) await page.screenshot({ path: root + 'workbench-live.png', scale: 'css' });
  await tool('browser_tabs', { action: 'close', tabId: other.tab.id });
  await button('最小化预览').click();
  assert.equal(await frame.count(), 0);
  await button('显示实时画面').click();
  await frame.waitFor();
  await button('在右侧面板查看网页').click();
  const mounted = async () => page.waitForFunction(async id => (await window.piApi.toolWindowState()).agentStageStates[id] === 'slot', tab.id);
  await mounted();
  await page.locator('.rw-tab.is-active').filter({hasText:'浏览器'}).waitFor();
  await preview.waitFor({state:'hidden'});
  await hideToolPanel(page);
  await frame.waitFor();
  await button('隐藏预览').click();
  await button('展开右侧面板').click();
  await mounted();
  await page.locator('.rw-tab.is-active .rw-tab-close').click();
  await page.locator('.rw-start').waitFor();
  await page.locator('.rw-start-card').filter({hasText:'AI 网页'}).click();
  await mounted();
  assert.equal((await tool('browser_tabs', {action:'list'})).tabs[0].webContentsId, tab.webContentsId);
  assert.equal(await page.evaluate(id => window.piApi.agentBrowserPreview('temporary:other', id), tab.id), null);
  await checkBrowserEnvironments({ app, page, url, tab, tool, server });
  console.log('Live preview changed after an AI click without stealing focus. Collapse, hide, park and reopen preserved the same guest.');
} catch (error) {
  if (page) console.error(await page.evaluate(async () => {
    const state = await window.piApi.toolWindowState();
    return {text:document.body.innerText.slice(-260), stages:state.agentStageStates, statuses:state.agentTabStates};
  }).catch(() => null));
  throw error;
} finally {
  server.close();
  server.closeAllConnections();
  await app?.close().catch(() => {});
  await rm(dir, {recursive:true, force:true});
}
