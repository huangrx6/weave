/** Run the real browser tools in a temporary chat without a model or external network. */
import { measureBrowserPreview } from './fixtures/browser-preview-timing.mjs';
import { checkBrowserEnvironments } from './fixtures/browser-environments.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { enterToolScope, hideToolPanel, reopenEmptyToolPanel, waitForDevGuestRegistration } from './fixtures/tool-panel.mjs';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const dir = await mkdtemp(root + 'conversation-browser-');
const server = createServer((req, res) => {
  if (req.url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write('data: ready\n\n');
    return;
  }
  if (req.url === '/pending') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.write('pending');
    return;
  }
  if (req.url === '/redirect') {
    res.writeHead(302, { Location: 'http://127.0.0.1:' + server.foreignPort + '/redirected' }).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
    <title>${req.url === '/other' ? '第二个网页' : '本地页面测试'}</title><style>body{font:24px system-ui;padding:7%;background:#eaf1ff;color:#164898}
    button{font:inherit;padding:12px 24px;border:0;border-radius:8px;color:white;background:#315ce8}</style>
    <h1>本地页面测试</h1><button onclick="document.body.style.background='#caf2dd';this.textContent='已完成'">开始检查</button>
    <style>.target{position:relative;display:inline-block;margin:8px}
      .target>span{position:absolute;inset:0;background:white}
      .target>input{width:150px;height:40px;pointer-events:none}
    </style>
    <div class="target el-select__wrapper" onmouseenter="if(event.isTrusted) document.body.dataset.hover='yes'"
        onclick="if(event.isTrusted) document.body.dataset.picks+='x'">
      <input role="combobox" aria-label="模型" aria-expanded="false"><span class="el-select__placeholder">请选择</span>
    </div>
    <div class="target"><button onclick="document.body.dataset.partial+='x'">部分遮挡</button><span style="inset-inline:35%"></span></div>
    <div class="target"><button>完全遮挡</button><span onclick="document.body.dataset.wrong='yes'"></span></div>
    <div class="target ant-select" onclick="if(event.isTrusted) document.body.dataset.arrow='yes'">
      <div class="ant-select-selector" style="position:relative">
        <input role="combobox" aria-label="选择引擎" style="opacity:0;width:150px;height:40px">
        <span class="ant-select-selection-item" style="position:absolute;inset:0">引擎</span>
      </div>
      <span class="ant-select-arrow" style="pointer-events:none">
        <img alt="展开引擎" width="15" height="15" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E">
      </span>
    </div>
    <div class="ant-select-item-option ant-select-item-option-selected">选中项</div>
    <div role="listbox" onclick="this.setAttribute('aria-hidden','true')">
      <button>切换模型</button><button onclick="document.body.dataset.wrong='yes'">收起后的选项</button>
    </div>
    <script>document.body.dataset.picks='';document.body.dataset.partial=''</script>`);
});
let app, page;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  ({ app, page } = await launchTestDesktop(dir, dir + '/profile', 1390, 868, { development: process.env.WEAVE_QA_DEV === '1' }));
  if (process.env.WEAVE_QA_DEV) {
    page.setDefaultTimeout(240000);
    await waitForDevGuestRegistration(app);
  }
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
  const live = preview.getByText('实时', { exact: true });
  const button = name => page.getByRole('button', { name, exact: true });
  const input = page.locator('.temporary-question');
  await input.click();
  const focus = await page.evaluateHandle(() => document.activeElement);
  // A parked guest may never answer native captures until it is mounted.
  // Both the first frame and later pixel changes must still reach the preview.
  await app.evaluate(({app}) => {
    function stallPreview(_event, guest) {
      if (guest.getType() !== 'webview') return;
      app.off('web-contents-created', stallPreview);
      const capture = guest.capturePage;
      guest.qaStalls = 0;
      const stalled = Promise.withResolvers();
      guest.qaRestoreCapture = () => {
        guest.capturePage = capture;
        stalled.reject(new Error('late native failure'));
      };
      guest.capturePage = function (...args) {
        if (!args[1]?.stayHidden) return capture.apply(this, args);
        guest.qaStalls++;
        return stalled.promise;
      };
    }
    app.on('web-contents-created', stallPreview);
  });
  const {tab} = await tool('browser_open', {url});
  assert.equal(tab.isAgentTab, true);
  assert.equal((await state()).visible, false);
  await frame.waitFor({timeout: process.env.WEAVE_QA_DEV ? 60000 : 8000});
  await live.waitFor();
  assert.equal((await state()).agentStageStates[tab.id], 'parked');
  const measure = async () => frame.evaluate(img => {
    const box = img.parentElement.getBoundingClientRect();
    return [img.naturalWidth, img.naturalHeight, box.width, box.height];
  });
  const initial = await measure();
  const [width, height, boxWidth, boxHeight] = initial;
  assert.ok(width > height && Math.abs(boxHeight - boxWidth * height / width) <= 1,
    'Preview follows the guest ratio without stretching or cropping');
  console.log('Recovered stalled first frame without opening the panel', initial);
  const before = await frame.getAttribute('src');
  assert.match(before, /^data:image\/jpeg;base64,/);
  // Also interrupt the fallback. Keep the last frame, but do not label it live.
  await app.evaluate(({webContents}, id) => {
    const guest = webContents.fromId(id);
    const send = guest.debugger.sendCommand;
    guest.qaResumeViewport = () => { guest.debugger.sendCommand = send; };
    guest.debugger.sendCommand = function (method, ...args) {
      if (method === 'Page.captureScreenshot') return Promise.reject(new Error('viewport unavailable'));
      return send.call(this, method, ...args);
    };
  }, tab.webContentsId);
  await preview.getByText('重试中', { exact: true }).waitFor();
  assert.equal(await frame.isVisible(), true);
  await app.evaluate(({webContents}, id) => webContents.fromId(id).qaResumeViewport(), tab.webContentsId);
  await live.waitFor();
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
  assert.equal(await app.evaluate(({webContents}, id) => {
    const guest = webContents.fromId(id);
    guest.qaRestoreCapture();
    return guest.qaStalls;
  }, tab.webContentsId), 1, 'Polling must not pile up hung native captures');
  assert.equal((await state()).agentStageStates[tab.id], 'parked');
  assert.equal(await page.evaluate(handle => document.activeElement === handle, focus), true);
  assert.equal(await page.evaluate(id => window.piApi.agentBrowserPreview('temporary:other', id), tab.id), null);
  const guest = script => app.evaluate(({ webContents }, { id, script }) =>
    webContents.fromId(id).executeJavaScript(script), { id: tab.webContentsId, script });
  if (process.env.WEAVE_QA_TIMINGS === '1') await measureBrowserPreview({ page, guest, tool });
  const menu = await tool('browser_snapshot', { interactiveOnly: true, maxChars: 1500 });
  const option = name => Object.entries(menu.refs).find(([, item]) => item.name === name)[0];
  const target = { role: 'button', name: '切换模型' };
  await assert.rejects(tool('browser_click', { ref: option('切换模型'), target }), /target/);
  const selected = await tool('browser_click', { target });
  assert.equal(selected.completed, 1);
  assert.doesNotMatch(selected.snapshot.outline, /收起后的选项/);
  await assert.rejects(tool('browser_click', { ref: option('收起后的选项') }), /browser_snapshot/);
  assert.equal(await guest('document.body.dataset.wrong'), undefined);
  for (const mode of ['ax', 'dom_lite']) {
    const { refs } = await tool('browser_snapshot', { mode });
    const find = name => Object.entries(refs).find(([, item]) => item.name === name)[0];
    const ref = find('模型');
    if (mode === 'ax') {
      await tool('browser_wait', { ref, timeoutMs: 2000 });
      await tool('browser_hover', { ref, snapshot: false });
      assert.equal(await guest('document.body.dataset.hover'), 'yes');
      assert.equal(await guest('document.body.dataset.picks'), '');
    }
    await tool('browser_click', { ref, snapshot: false });
    await tool('browser_click', { ref: find('部分遮挡'), snapshot: false });
    await assert.rejects(tool('browser_click', { ref: find('完全遮挡'), snapshot: false }), /遮挡/);
    if (mode === 'dom_lite') {
      assert.equal(refs[find('选择引擎')].role, 'combobox');
      assert.equal(refs[find('选中项')].role, 'option');
      assert.deepEqual(refs[find('选中项')].states, ['selected']);
      await tool('browser_click', { ref: find('展开引擎'), snapshot: false });
      assert.equal(await guest('document.body.dataset.arrow'), 'yes');
    }
    const shot = await tool('browser_screenshot', { clean: mode === 'ax' });
    assert.ok(shot.width > 0 && shot.height > 0);
  }
  assert.deepEqual(await guest('[document.body.dataset.picks,document.body.dataset.partial,!!document.body.dataset.wrong]'), ['xx','xx',false]);
  const timed = await tool('browser_wait', { timeoutMs: 150 });
  assert.ok(timed.waitedMs >= 145);
  await assert.rejects(tool('browser_wait', {}), /等待条件/);
  await guest(`new Promise(resolve => {
    window.events = new EventSource('/events');
    events.onmessage = () => resolve(true);
  })`);
  await tool('browser_wait', { networkIdle: true, timeoutMs: 2000 });
  await guest(`window.request = new AbortController(); fetch('/pending', {signal: request.signal}).then(r => r.status)`);
  await assert.rejects(tool('browser_wait', { networkIdle: true, timeoutMs: 600 }), /在途请求/);
  await guest('request.abort(); events.close()');
  await tool('browser_wait', { networkIdle: true, timeoutMs: 2000 });
  console.log('AX hover, select values, pointer coverage, parked screenshots, timed waits and stream-aware idle passed.');
  if (process.env.WEAVE_QA_SCREEN) await page.screenshot({ path: (process.env.WEAVE_QA_OUTPUT || root) + 'workbench-live.png', scale: 'css' });
  await tool('browser_tabs', { action: 'close', tabId: other.tab.id });
  await button('预览选项').click();
  await page.getByRole('menuitem', { name: '最小化预览' }).click();
  assert.equal(await frame.count(), 0);
  // Force a stalled tool capture separately from the initial preview stall.
  await app.evaluate(({webContents}, id) => {
    const guest = webContents.fromId(id);
    const capture = guest.capturePage;
    guest.capturePage = function () {
      guest.capturePage = capture;
      guest.qaToolStalled = true;
      return new Promise(() => {});
    };
  }, tab.webContentsId);
  const recovered = await tool('browser_screenshot', { clean: true });
  assert.equal(await app.evaluate(({webContents}, id) => webContents.fromId(id).qaToolStalled, tab.webContentsId), true);
  assert.ok(recovered.width > 0 && recovered.height > 0);
  assert.equal((await state()).agentStageStates[tab.id], 'parked');
  console.log('Same-tab screenshot recovered with dimensions', recovered.width, recovered.height);
  await button('显示实时画面').click();
  await frame.waitFor();
  await live.waitFor();
  await button('放大实时画面').click();
  const mounted = async () => page.waitForFunction(async id => (await window.piApi.toolWindowState()).agentStageStates[id] === 'slot', tab.id);
  await mounted();
  await page.locator('.rw-tab.is-active').filter({hasText:'浏览器'}).waitFor();
  await preview.waitFor({state:'hidden'});
  await page.locator('.activity-stage-summary').waitFor();
  assert.equal(await page.locator('.activity-stage img').count(), 0);
  await hideToolPanel(page);
  await frame.waitFor();
  await live.waitFor();
  await page.waitForFunction(([w,h]) => {
    const img = document.querySelector('.agent-browser-preview img');
    return img?.naturalWidth === w && img.naturalHeight === h;
  }, initial, {timeout:5000});
  assert.deepEqual(await measure(), initial);
  console.log('Returned to original preview dimensions', initial);
  await button('接管此标签（暂停 AI 操作）').click();
  await mounted();
  await page.locator('.activity-stage-summary').getByText('由你操作', { exact: true }).waitFor();
  await button('收回到回答').click();
  await preview.getByText('由你操作', { exact: true }).waitFor();
  assert.equal(await frame.count(), 0);
  assert.equal(await page.evaluate(({key,id}) => window.piApi.agentBrowserPreview(key, id), {key, id:tab.id}), null);
  await button('继续此标签的 AI 操作').click();
  await frame.waitFor();
  await button('预览选项').click();
  await page.getByRole('menuitem', { name: '最小化预览' }).click();
  await button('展开右侧面板').click();
  await mounted();
  await page.locator('.rw-tab.is-active .rw-tab-close').click();
  await reopenEmptyToolPanel(page);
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
