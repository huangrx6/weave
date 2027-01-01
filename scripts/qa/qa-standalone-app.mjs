/** Pass task-board and optionally keep-awake. To also test upgrades, supply
 * old and new packages/ roots containing official keep-awake and ppt-studio.
 * WEAVE_QA_APPS can point at the official packages/ directory for multi-window checks. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { checkTabHover } from './fixtures/tab-hover.mjs';
import { enterToolScope, openPluginCatalog, openPluginTool, reopenEmptyToolPanel, waitForPluginView } from './fixtures/tool-panel.mjs';

const source = await realpath(process.argv[2]);
const widget = process.argv[3] && await realpath(process.argv[3]);
const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const dir = await mkdtemp(root + 'standalone-');
let app, page;
try {
  ({ app, page } = await launchTestDesktop(dir, dir + '/profile', 1360, 850));
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ quitPolicy: 'clear' }));
  page.on('pageerror', error => console.error('Renderer error', error.message));
  const stage = page.locator('.spatial-stage');
  const launcher = page.locator('.cc-launcher');
  await launcher.waitFor();
  const sidebar = page.locator('.studio-sidebar');
  const toggle = sidebar.locator('.studio-sidebar-toggle');
  const checkLayout = async closed => {
    await page.locator('.studio-sidebar[data-closed="' + closed + '"]').waitFor({ state: 'attached' });
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const rect = await stage.boundingBox();
    assert.equal(await page.locator('.studio-status-bar').count(), 0);
    assert.equal(rect.height, height);
    const rail = await sidebar.boundingBox();
    const corners = await stage.evaluate(el => {
      const s = getComputedStyle(el);
      return [s.borderTopLeftRadius, s.borderBottomLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius].map(parseFloat);
    });
    assert.equal(rect.x, rail.width);
    assert.equal(rect.x + rect.width, width);
    assert.deepEqual(corners.slice(2), [0, 0]);
    if (closed) {
      assert.equal(rect.x, 0);
      assert.deepEqual(corners.slice(0, 2), [0, 0]);
      assert.ok(await page.locator('.spatial-header .cc-launcher').isVisible());
    } else {
      assert.ok(corners[0] > 0 && corners[0] === corners[1]);
      assert.equal(rail.height, height);
      const centers = await sidebar.evaluate(el => {
        const center = selector => {
          const rect = el.querySelector(selector).getBoundingClientRect();
          return rect.x + rect.width / 2;
        };
        return [center('[aria-label="后退"]'), center('[aria-label="前进"]'),
          center('.studio-sidebar-actions .cc-launcher'), center('.studio-sidebar-search-btn')];
      });
      assert.deepEqual(centers.slice(2), centers.slice(0, 2));
    }
    assert.ok(await launcher.isVisible());
    assert.equal(await launcher.getAttribute('aria-label'), '控制中心');
    assert.equal(await launcher.innerText(), '');
  };
  await checkLayout(false);
  await toggle.click();
  await checkLayout(true);
  await launcher.click();
  await page.locator('.cc-dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.cc-dialog').waitFor({ state: 'detached' });
  await toggle.click();
  await checkLayout(false);
  await launcher.click();
  assert.equal(await launcher.getAttribute('aria-expanded'), 'true');
  const center = page.locator('.cc-dialog');
  const pick = title => center.locator('.cc-list button').filter({hasText:title}).click();
  const headings = () => center.locator('.cc-list section > h3').allTextContents();
  const centerSearch = center.getByRole('searchbox', {name:'搜索控制中心'});
  assert.deepEqual(await headings(), ['内置工具', '服务']);
  await centerSearch.fill('nothing-to-open');
  assert.deepEqual(await headings(), []);
  await center.getByRole('button', {name:'清空搜索'}).click();
  await pick('本机服务');
  await center.locator('.runtime-services-panel').waitFor();
  const originalRect = await center.boundingBox();
  await center.locator('input').fill('localhost:5173');
  await center.getByText('本机端口 · 5173').waitFor();
  await center.locator('input').fill('');
  await center.getByRole('button', {name:'固定', exact:true}).click();
  await center.locator('.cc-list [aria-current=true] [aria-label="已固定"]').waitFor();
  assert.deepEqual(await headings(), ['内置工具', '服务']);
  await center.getByRole('button', {name:'取消固定', exact:true}).click();
  assert.deepEqual(await center.boundingBox(), originalRect);
  await page.keyboard.press('Escape');
  await center.waitFor({state:'detached'});
  await page.keyboard.press('ControlOrMeta+k');
  const commands = page.locator('dialog.command-palette');
  await commands.getByRole('combobox').fill('控制中心');
  await commands.locator('.command-palette-title').filter({hasText:/^控制中心$/}).first().waitFor();
  assert.equal(await commands.locator('.command-palette-title').filter({hasText:/^控制中心$/}).count(), 1);
  await commands.getByRole('combobox').press('Enter');
  await center.waitFor();
  for (const title of ['终端', '浏览器']) {
    await pick(title);
    await center.locator('.cc-open').click();
    const selector = title === '终端' ? '.terminal-panel .xterm' : '.browser-address input';
    await page.waitForFunction(async () => (await window.piApi.applicationCommand('sync')).windows.length > 0);
    const ready = await app.evaluate(async ({webContents}, selector) => {
      for (let n = 0; n < 60; n++) {
        for (const wc of webContents.getAllWebContents().filter(w => w.getURL().endsWith('tools.html'))) {
          if (await wc.executeJavaScript('!!document.querySelector(' + JSON.stringify(selector) + ')')) return true;
        }
        await new Promise(r => setTimeout(r, 100));
      }
      return false;
    }, selector);
    assert.ok(ready, title + ' did not render');
    await page.bringToFront();
    await launcher.click();
  }
  await center.locator('.window-nav-btn').first().click();
  await center.waitFor({state:'detached'});
  const tabs = () => app.evaluate(({webContents}) => webContents.getAllWebContents().find(w => w.getURL().includes('application.html?bar='))
    ?.executeJavaScript("Array.from(document.querySelectorAll('nav span'), el=>el.textContent)"));
  const tools = await tabs();
  console.log('Floating tool tabs', tools);
  assert.equal(tools.length, 2);
  await app.evaluate(async ({webContents, BaseWindow}, output) => {
    const strip = webContents.getAllWebContents().find(w => w.getURL().includes('application.html?bar='));
    const win = BaseWindow.getAllWindows().find(w => w.contentView.children.some(c => c.webContents === strip));
    const content = win.contentView.children.find(c => c.webContents !== strip);
    const bounds = JSON.stringify(content.getBounds());
    const click = async selector => {
      const clicked = await strip.executeJavaScript(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el?.click(); return !!el; })()`);
      if (!clicked) throw new Error('Missing click target ' + selector + await strip.executeJavaScript('document.body.innerText'));
    };
    const wait = async selector => {
      for (let i = 0; i < 100; i++) {
        if (await strip.executeJavaScript(`!!document.querySelector(${JSON.stringify(selector)})`)) return;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw new Error('Missing ' + selector + ' ' + await strip.executeJavaScript('document.body.innerText'));
    };
    if (process.platform === 'darwin') {
      // Exercise the native event handlers without moving the desktop to another Space.
      const checkInset = async (lights, expected) => {
        await wait('.app-strip[data-traffic-lights="' + lights + '"]');
        const left = await strip.executeJavaScript("document.querySelector('.app-strip-rail').getBoundingClientRect().left");
        if (left !== expected) throw new Error('Unexpected tab rail inset: ' + left);
      };
      await checkInset(true, 84);
      win.emit('enter-full-screen');
      await checkInset(false, 10);
      win.emit('leave-full-screen');
      await checkInset(true, 84);
    }
    await click('[aria-label="新建标签页"]');
    await wait('[role=menuitem]');
    if (win.contentView.children.at(-1).webContents !== strip || bounds !== JSON.stringify(content.getBounds())) throw new Error('Menu displaced the application');
    const capture = async name => {
      if (!output) return;
      await strip.executeJavaScript('Promise.all(document.getAnimations().map(a => a.finished.catch(() => {}))).then(() => true)');
      await new Promise(resolve => setTimeout(resolve, 120));
      process.getBuiltinModule('fs').writeFileSync(output + '/' + name + '.png', (await strip.capturePage()).toPNG());
    };
    await capture('menu');
    await click('[role=menuitem]:last-child');
    await wait('nav div:nth-child(3)');
    await new Promise(resolve => setTimeout(resolve, 220));
    await click('nav div:first-child button:last-child');
    await wait('dialog[open] .confirm-cancel');
    await click('.confirm-cancel');
    await wait('body:not(:has(dialog)) nav div:nth-child(3)');
    await strip.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    await strip.executeJavaScript("document.querySelector('nav div').dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, clientX:112, clientY:23 }))");
    await wait('[role=menuitem].is-danger');
    await capture('context');
    await click('[role=menuitem].is-danger');
    await wait('dialog[open] .confirm-accept');
    await capture('confirm');
    await click('.confirm-accept');
  }, process.env.WEAVE_QA_CAPTURE || '');
  await page.waitForFunction(async () => !(await window.piApi.applicationCommand('sync')).windows.length);
  for (const reducedMotion of ['no-preference','reduce']) {
    await page.emulateMedia({ reducedMotion });
    const positions = await page.evaluate(async () => {
      const trigger = document.querySelector('[data-control-toggle]');
      const samples = new Set();
      for (let i = 0; i < 6; i++) {
        if (i % 2) document.querySelector('.cc-dialog .window-nav-btn')?.click();
        else trigger.click();
        await new Promise(r => setTimeout(r, 220));
        const rect = document.querySelector('.spatial-workspace').getBoundingClientRect();
        samples.add([rect.x, rect.y, rect.width, rect.height].join('/'));
      }
      return samples.size;
    });
    assert.equal(positions, 1);
    await page.locator('.cc-dialog').waitFor({state:'detached'});
  }
  await page.emulateMedia({ reducedMotion:'no-preference' });
  await openPluginCatalog(page);
  async function install(folder, upgrade = false) {
    folder = await realpath(folder);
    const { id, version } = JSON.parse(await readFile(folder + '/pi-studio.plugin.json', 'utf8'));
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, folder);
    const windowReady = app.waitForEvent('window', {timeout:12000});
    await page.getByRole('button', {name:'添加插件',exact:true}).click();
    await page.getByRole('menuitem', {name:'选择插件目录…',exact:true}).click();
    const review = await windowReady;
    await review.getByRole('button', { name: upgrade ? '更新并信任' : '安装并信任', exact: true }).click({ timeout: 9000 });
    if (!review.isClosed()) await review.waitForEvent('close', { timeout: 5000 });
    let installed;
    for (let i = 0; i < 100 && !installed; i++) {
      installed = await page.evaluate(async ({ id, version }) =>
        (await window.piApi.listPlugins()).find(item => item.id === id && item.version === version), { id, version });
      if (!installed) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(installed, 'Install failed ' + id + ' ' + (await page.locator('body').innerText()).slice(-340));
    const expected = await readFile(folder + '/assets/artwork.webp').catch(() => null);
    if (expected) {
      const actual = await page.evaluate(id => window.piApi.pluginArtwork(id), id);
      assert.ok(actual === 'data:image/webp;base64,' + expected.toString('base64'), 'Installed artwork for ' + id);
      assert.ok(installed.iconDataUrl === 'data:image/png;base64,' + (await readFile(folder + '/assets/icon.png')).toString('base64'));
    }
    console.log(id, version, upgrade ? 'upgraded' : 'installed');
  }
  await install(source);
  if (process.argv[4] && process.argv[5]) {
    for (const name of ['keep-awake', 'ppt-studio']) {
      await install(process.argv[4] + '/' + name);
      await install(process.argv[5] + '/' + name, true);
    }
  } else if (widget) await install(widget);
  const suite = process.env.WEAVE_QA_APPS;
  if (suite) {
    for (const name of ['notes-library', 'excalidraw', 'ppt-studio']) await install(suite + '/' + name);
    await page.locator('.plugin-card-open').filter({ hasText: '任务看板' }).click();
    const identity = page.locator('.plugin-drawer-identity');
    await identity.locator('.plugin-detail-icon > svg').waitFor();
    assert.equal(await identity.locator('img').count(), 0);
    await page.keyboard.press('Escape');
    await identity.waitFor({ state: 'detached' });
  }
  await app.evaluate(({dialog}) => { dialog.showMessageBox = async () => ({response: 1}); });
  await page.locator(".settings-add-button").first().waitFor();
  if (widget) {
    await page.evaluate(() => window.piApi.setMenuBarVisible(true));
    const showTray = async () => {
      await app.evaluate(async ({app}) => {
        const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
        await require('./electron/main/services/menu-bar/index.cjs').showMenuBarPopover();
      });
      let tray;
      for (let i = 0; i < 80 && !tray; i++) {
        tray = app.windows().find(p => p.url().endsWith('/menubar/index.html'));
        if (!tray) await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.ok(tray);
      await tray.locator('.cc-power:enabled').waitFor({timeout: 4000});
      return tray;
    };
    const main = await app.browserWindow(page);
    await main.evaluate(win => win.hide());
    const tray = await showTray();
    if (suite) {
      const shortcuts = tray.locator('.cc-grid button');
      assert.deepEqual(await shortcuts.allTextContents(), ['任务看板','知识库','Excalidraw','PPT 工坊']);
      const marks = await shortcuts.locator('.cc-app-icon i').evaluateAll(nodes =>
        nodes.map(node => getComputedStyle(node).maskImage));
      assert.equal(new Set(marks).size, 4);
      assert.ok(marks.every(mask => mask.includes('data:image/svg+xml,')));
    }
    await tray.locator('.cc-choices button').nth(1).click();
    await tray.locator('.cc-detail small').filter({hasText:'45 分钟'}).waitFor({timeout: 5000});
    assert.equal(await main.evaluate(win => win.isVisible()), false);
    await tray.locator('.cc-grid button').filter({hasText:'任务看板'}).click();
    await page.waitForFunction(async () => (await window.piApi.applicationCommand('sync')).windows.length === 1);
    assert.equal(await main.evaluate(win => win.isVisible()), false);
    await main.evaluate(win => {win.show();win.focus();});
    await main.dispose();
    await launcher.click();
    assert.deepEqual(await headings(), ['内置工具', '应用', '服务']);
    const names = group => center.locator('.cc-list section[aria-label="' + group + '"] button span').allTextContents();
    assert.deepEqual(await names('内置工具'), ['终端', '浏览器']);
    assert.deepEqual(await names('服务'), ['防休眠', '本机服务']);
    const apps = await names('应用');
    if (suite) {
      assert.deepEqual([...apps].sort(), ['任务看板','知识库','Excalidraw','PPT 工坊'].sort());
      const icons = center.locator('.cc-list section button > svg:first-child');
      assert.equal(await icons.count(), apps.length + 4);
      assert.equal(await center.locator('.cc-list section button > img').count(), 0);
      assert.ok(await icons.evaluateAll(items => items.every(icon => icon.getBoundingClientRect().width >= 16)));
      const labels = await center.locator('.cc-list section button > span').evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().left));
      assert.equal(new Set(labels).size, 1);
    }
    await pick('浏览器');
    await centerSearch.press('ArrowDown');
    assert.equal(await center.locator('.cc-list [aria-current=true] span').innerText(), apps[0]);
    await centerSearch.fill('应用');
    assert.deepEqual(await headings(), ['应用']);
    await centerSearch.fill('');
    await pick('本机服务');
    await center.getByRole('button', {name:'固定', exact:true}).click();
    assert.deepEqual(await names('服务'), ['本机服务', '防休眠']);
    assert.deepEqual(await headings(), ['内置工具', '应用', '服务']);
    assert.equal(await center.locator('.cc-list [aria-current=true] span').innerText(), '本机服务');
    await center.getByRole('button', {name:'取消固定', exact:true}).click();
    await pick('防休眠');
    await center.frameLocator('iframe.is-ready').locator('#btn-primary-toggle:enabled').waitFor();
    const awakeBody = center.frameLocator('iframe.is-ready').locator('body');
    assert.ok(await awakeBody.evaluate(el => el.scrollWidth <= el.clientWidth));
    if (process.env.WEAVE_QA_CAPTURE) {
      await center.screenshot({path: process.env.WEAVE_QA_CAPTURE + '/awake.png', scale: 'css'});
      const previous = await page.evaluate(() => {
        const root = document.documentElement;
        const value = root.dataset.theme;
        root.dataset.theme = 'dark';
        return value;
      });
      await page.waitForTimeout(400);
      await center.screenshot({path: process.env.WEAVE_QA_CAPTURE + '/dark.png', scale: 'css'});
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, previous);
    }
    await center.frameLocator('iframe.is-ready').locator('#btn-primary-toggle:enabled').click();
    await page.keyboard.press('Escape');
    await center.waitFor({state:'detached'});
    console.log('Tray and control center share controls while Weave stays hidden.');
  }
  const {page: host} = await openPluginTool(app, page, '任务看板');
  const frame = host.locator('iframe.is-ready:visible');
  const parents = () => app.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().filter(win =>
    win.contentView.children.some(child => child.webContents?.getURL().endsWith('/application.html'))).map(win => win.getTitle()));
  assert.deepEqual(await parents(), ['Weave']);
  await page.bringToFront();
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.locator('dialog.command-palette');
  const search = palette.getByRole('combobox');
  await search.fill('任务看板');
  await palette.getByRole('option').filter({ hasText: '切换到窗口' }).first().waitFor();
  await search.press('Enter');
  await palette.waitFor({state:'detached'});
  assert.deepEqual(await parents(), ['Weave']);
  assert.equal(page.context().pages().filter(p => p.url().endsWith('/application.html')).length, 1);
  await frame.waitFor();
  const original = await frame.elementHandle();
  const documentHandle = await original.contentFrame();
  await documentHandle.locator('body').waitFor();
  const doc = await documentHandle.evaluateHandle(() => document);
  const saved = await app.evaluate(({BaseWindow, screen}) => {
    const win = BaseWindow.getAllWindows().find(w => w.contentView.children.some(c => c.webContents?.getURL().includes('application.html?bar=')));
    const { x, y } = screen.getDisplayMatching(win.getBounds()).workArea;
    win.setBounds({width:760,height:512,x:x+40,y:y+30});
    const actual = win.getNormalBounds();
    win.close();
    return actual;
  });
  assert.equal((await openPluginTool(app, page, '任务看板')).page, host);
  assert.deepEqual(await app.evaluate(({BaseWindow}) =>
    BaseWindow.getAllWindows().find(w => w.contentView.children.some(c => c.webContents?.getURL().includes('application.html?bar='))).getNormalBounds()), saved);
  assert.equal(await documentHandle.evaluate(doc => document === doc, doc), true);
  await enterToolScope(page);
  await page.getByRole('button',{name:'展开右侧面板'}).click();
  const startTab = page.locator('.rw-start');
  await startTab.getByText('任务看板', {exact:true}).waitFor();
  assert.equal(await startTab.getByText(/防休眠|防止电脑休眠/).count(), 0);
  if (suite) {
    for (const name of ['知识库', 'Excalidraw', 'PPT 工坊']) await startTab.getByText(name, {exact:true}).waitFor();
    if (process.env.WEAVE_QA_SCREEN) {
      await page.locator('[role=status]').filter({ hasText: '插件已安装' }).first().waitFor({state:'hidden'});
      await page.screenshot({path:root + 'workbench-start.png', scale:'css', animations:'disabled'});
    }
    // Exercise the actual plugin's revealPanel callback without a model.
    await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({scopeMode:'per-session'}));
    await page.waitForFunction(async () => (await window.piApi.toolWindowState()).key.startsWith('temporary:'));
    const { key } = await page.evaluate(() => window.piApi.toolWindowState());
    await page.locator('.rw-actions [aria-label="收起右侧面板"]').click();
    await startTab.waitFor({state:'detached'});
    await app.evaluate(async ({app}, key) => {
      const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
      const runtime = await require('./electron/main/runtime/durable-runtime.cjs').getDurableRuntime();
      const { withTemporaryTool } = require('./electron/main/core/conversation-owner.cjs');
      const db = require('./electron/main/core/studio-db.cjs').getStudioDatabase().db;
      db.prepare("INSERT INTO weave_temporary_chats(id,durable_id,title,created_at,updated_at,model_ref,thinking_level) VALUES (?,1234,'演示',1,1,'','off')")
        .run(key.slice('temporary:'.length));
      const {tool} = runtime.registry.snapshot().tools().find(({tool}) => tool.name === 'ppt_create_or_attach');
      await withTemporaryTool(1234, () => tool.execute({title:'右侧文稿验收'}, {conversationId:1234}, runtime.context));
    }, key);
    const pptTab = page.locator('.rw-tab.is-active').filter({hasText:'PPT 工坊'});
    await pptTab.waitFor({timeout:6000});
    const { frame: pptFrame } = await waitForPluginView(page, 'PPT 工坊');
    const deckTitle = pptFrame.getByText('右侧文稿验收').or(pptFrame.locator('input[value="右侧文稿验收"]')).first();
    await deckTitle.waitFor({timeout:8000}).catch(async error => {
      console.error((await pptFrame.locator('body').innerText()).slice(0,200));
      throw error;
    });
    await pptTab.locator('.rw-tab-close').click();
    await reopenEmptyToolPanel(page);
    await startTab.getByRole('region',{name:'继续使用'}).getByText('PPT 工坊').click();
    await pptTab.waitFor();
    await deckTitle.waitFor({timeout:8000});
    await pptTab.locator('.rw-tab-close').click();
    await reopenEmptyToolPanel(page);
    await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({scopeMode:'global'}));
    console.log('PPT reveal opened the current conversation and restored the deck from recent apps.');
  }
  await startTab.locator('.rw-start-card').filter({hasText:'任务看板'}).click();
  await page.locator('.rw-frame[data-mode=split] .rw-tool-anchor').waitFor({state:'attached'});
  await page.evaluate(() => window.piApi.applicationCommand('sync'));
  assert.deepEqual(await parents(), [await page.title()]);
  await page.locator('.rw-actions [aria-label="收起右侧面板"]').click();
  await page.getByRole('button',{name:'展开右侧面板'}).click();
  await page.locator('.rw-tab.is-active .rw-tab-close').click();
  await reopenEmptyToolPanel(page);
  await startTab.getByRole('region',{name:'继续使用'}).getByText('任务看板').click();
  // The iframe stays rendered while its native view is detached.
  const reattachDeadline = Date.now() + 5000;
  while (!(await parents()).length && Date.now() < reattachDeadline) {
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  assert.deepEqual(await parents(), [await page.title()]);
  await frame.waitFor();
  assert.equal(await documentHandle.evaluate(doc => document === doc, doc), true);
  await app.evaluate(({BaseWindow}) => {
    const wc = BaseWindow.getAllWindows().flatMap(w => w.contentView.children)
      .find(c => c.webContents?.getURL().endsWith('/application.html')).webContents;
    wc.focus();
    const modifiers = [process.platform === 'darwin' ? 'meta' : 'control'];
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: '\\', modifiers });
  });
  await page.getByRole('button',{name:'展开右侧面板'}).click({timeout:4000});
  await page.locator('.rw-tool-anchor').waitFor({state:'attached'});
  assert.equal(await documentHandle.evaluate(doc => document === doc, doc), true);
  const input = page.getByRole('textbox', {name:'聊天消息'});
  await input.fill('保留我的草稿', { timeout: 5000 });
  await documentHandle.evaluate(() => window.parent.postMessage({
    protocol:'pi-studio:ext-view:v1', type:'view:sendPrompt', prompt:'看板选区', submit:true,
  }, '*'));
  await page.locator('.rw-destination').getByRole('button',{name:'聊天空间'}).click({ timeout: 5000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('[aria-label="聊天消息"]');
    return /保留我的草稿[\s\S]+看板选区/.test(el?.value ?? el?.innerText);
  }, undefined, { timeout: 4000 });
  console.log('Reference appended to the existing draft without sending.');
  if (widget) {
    await launcher.click();
    await pick('防休眠');
    await center.locator('iframe.is-ready').waitFor();
    await page.keyboard.press('Escape');
    await center.waitFor({state:'hidden'});
    await frame.waitFor();
    console.log('Keep-awake widget opened and closed above the active application.');
  }
  await page.locator('.rw-tab-add').click();
  await page.locator('.rw-start').getByText('新终端', {exact:true}).click();
  await page.waitForFunction(async () => await window.piApi.toolWindowVisible());
  await page.locator('.rw-tab.is-active .rw-tab-hit').filter({hasText:'终端'}).waitFor();
  const appTab = page.locator('.rw-tab-hit').filter({hasText:'任务看板'});
  await appTab.click();
  await frame.waitFor();
  await page.locator('.rw-tab.is-active .rw-tab-hit').filter({hasText:'任务看板'}).waitFor();
  assert.equal(await page.locator('.rw-tab').count(), 2);
  // Pick the supplied Electron menu action without OS-specific automation.
  await app.evaluate(({ Menu }) => {
    const build = Menu.buildFromTemplate;
    Menu.buildFromTemplate = function(items) {
      Menu.buildFromTemplate = build;
      return { popup(options) {
        items.find(item => item.label === '关闭全部标签页').click();
        options.callback();
      } };
    };
  });
  await appTab.click({button:'right'});
  await page.locator('dialog[open] .confirm-cancel').click();
  assert.equal(await page.locator('.rw-tab').count(), 2);
  assert.equal(await documentHandle.evaluate(doc => document === doc, doc), true);
  assert.equal((await openPluginTool(app, page, '任务看板')).page, host);
  await appTab.waitFor({state:'detached'});
  assert.deepEqual(await parents(), ['Weave']);
  assert.equal(await documentHandle.evaluate(doc => document === doc, doc), true);
  await page.locator('.rw-tab-hit').last().click();
  await page.waitForFunction(async () => await window.piApi.toolWindowVisible());
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ enabled:false }));
  await page.waitForFunction(async () => !await window.piApi.toolWindowVisible());
  // The main process hides the tool window before React receives the preferences update.
  await page.locator('.rw-tab-add').waitFor({ state:'hidden', timeout:5000 });
  await page.getByRole('button', { name:'展开右侧面板' }).waitFor({ state:'hidden', timeout:5000 });
  if (suite) {
    for (const title of ['知识库','Excalidraw','PPT 工坊']) {
      const {page: instance} = await openPluginTool(app, page, title);
      await instance.waitForFunction(() => {
        const frame = document.querySelector('iframe.is-ready');
        return frame && frame.clientWidth >= innerWidth - 2 && frame.clientHeight >= innerHeight - 2;
      }, undefined, {timeout:5000});
      if (title === '知识库') {
        const start = instance.frameLocator('iframe.is-ready').locator('.library-setup');
        await start.getByRole('button', {name:'选择文件夹'}).waitFor({timeout:8000});
        assert.equal(await start.locator('img').count(), 0);
      }
      if (title === 'Excalidraw') {
        const gallery = instance.frameLocator('iframe.is-ready');
        await gallery.locator('.g-first').getByRole('button', {name:'新建画板'}).waitFor({timeout:8000});
        assert.equal(await gallery.locator('.g-first img').count(), 0);
        if (process.env.WEAVE_QA_CAPTURE) await instance.screenshot({path:process.env.WEAVE_QA_CAPTURE + '/first.png', scale:'css'});
      }
    }
    assert.deepEqual(await parents(), ['Weave']);
    assert.deepEqual((await tabs()).sort(), ['任务看板','知识库','Excalidraw','PPT 工坊'].sort());
    const strip = await app.evaluate(async ({ BaseWindow }, output) => {
      const win = BaseWindow.getAllWindows().find(w => w.contentView.children.some(c => c.webContents?.getURL().includes('application.html?bar=')));
      const bar = win.contentView.children.find(c => c.webContents?.getURL().includes('application.html?bar=')).webContents;
      const previous = win.getBounds();
      const frames = () => bar.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      const snapshot = () => bar.executeJavaScript(`(() => {
        const list = document.querySelector('nav');
        const r = list.getBoundingClientRect();
        const active = list.querySelector('[aria-current=true]').getBoundingClientRect();
        return { left:list.scrollLeft, max:list.scrollWidth-list.clientWidth,
          activeVisible:active.left >= r.left-1 && active.right <= r.right+1,
          x:Math.round(r.x+10), y:active.y+active.height/2,
          arrows:document.querySelectorAll('.app-strip .scrollable-tab-strip > button').length };
      })()`);
      try {
        win.setSize(460, previous.height);
        await frames();
        let before = await snapshot();
        for (let i = 0; i < 30 && !before.activeVisible; i++) {
          await frames();
          before = await snapshot();
        }
        if (output) process.getBuiltinModule('fs').writeFileSync(output + '/strip.png', (await bar.capturePage()).toPNG());
        // A reopened PPT tab keeps its original position. Scroll toward the end with more room.
        const direction = before.left > before.max / 2 ? -1 : 1;
        bar.sendInputEvent({type:'mouseWheel', x:before.x, y:Math.round(before.y), deltaX:0, deltaY:-180*direction, canScroll:true});
        await frames();
        const after = await snapshot();
        const lights = win.getWindowButtonPosition?.();
        return {before, after, direction, center:lights ? lights.y + 7 : 22};
      } finally { win.setBounds(previous); }
    }, process.env.WEAVE_QA_CAPTURE || '');
    console.log('Floating bar geometry', strip);
    assert.equal(strip.before.arrows, 0);
    assert.ok(strip.before.max > 0);
    assert.ok(Math.abs(strip.before.y - strip.center) <= 0.5);
    assert.ok(strip.before.activeVisible);
    assert.ok((strip.after.left - strip.before.left) * strip.direction > 0);
    console.log('Four plugin tabs coexisted and filled their native views.');
  }
  await page.bringToFront();
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ enabled:true }));
  await launcher.click();
  if (suite) {
    for (const [appName, section] of [['知识库','已打开的笔记'],['Excalidraw','最近画板'],['PPT 工坊','最近演示文稿']]) {
      await pick(appName);
      await center.getByText(section, {exact:true}).waitFor();
      if (appName === 'PPT 工坊' && process.env.WEAVE_QA_CAPTURE) {
        await center.locator('.cc-guide p').waitFor();
        await center.screenshot({path:process.env.WEAVE_QA_CAPTURE + '/ppt.png', scale:'css'});
      }
    }
  }
  await pick('任务看板');
  await center.getByText('最近添加的任务').waitFor();
  await page.evaluate(async () => {
    const api = window.piApi;
    const { subscriptionId } = await api.openExtensionDataView({sourceId:'user:studio.task-board/board-data'});
    try { await api.invokeExtensionView({ subscriptionId, method:'createTask', params:{title:'确认新版首页的布局'} }); }
    finally { await api.closeExtensionDataView(subscriptionId); }
  });
  const recent = center.getByText('确认新版首页的布局');
  await recent.waitFor();
  if (process.env.WEAVE_QA_CAPTURE) await center.screenshot({path: process.env.WEAVE_QA_CAPTURE + '/tasks.png', scale:'css'});
  await recent.click();
  const target = await page.waitForFunction(async () => (await window.piApi.applicationCommand('sync')).windows.filter(id => id === 'user:studio.task-board/board').length === 2);
  await target.dispose();
  const detail = page.context().pages().find(p => p.url().endsWith('application.html') && p !== host && !p.isClosed() && p.frames().some(f => f.url().includes('weave-item=')));
  const taskPage = detail ?? await new Promise((resolve, reject) => {
    let attempts = 0;
    const check = setInterval(() => {
      const match = page.context().pages().find(p => p.frames().some(f => f.url().includes('weave-item=')));
      if (match || ++attempts === 60) { clearInterval(check); if (match) resolve(match); else reject(new Error('Missing task target')); }
    }, 100);
  });
  await taskPage.frameLocator('iframe').locator('#tb-editor-dialog[open]').waitFor({timeout: 5000});
  await page.bringToFront();
  await launcher.click();
  await pick('任务看板');
  const existing = center.locator('.cc-sessions button').first();
  await existing.click();
  await center.waitFor({state:'detached'});
  const boardTabs = await page.evaluate(async () => (await window.piApi.applicationCommand('sync')).floatingTabs
    .filter(tab => tab.id === 'user:studio.task-board/board'));
  assert.equal(boardTabs.length, 2);
  assert.equal(boardTabs[0].active, true);
  console.log('Recent task opened in a second independent board tab and the original was refocused.');
  const bar = page.context().pages().find(p => p.url().includes('application.html?bar='));
  assert.ok(bar, 'the native floating tab strip is open');
  for (const active of [true, false]) {
    await checkTabHover(bar.locator(`.app-strip nav > [aria-current=${active}]`).first(), active);
  }
  if (process.env.WEAVE_QA_CAPTURE) await bar.screenshot({path: process.env.WEAVE_QA_CAPTURE + '/plugin-tabs.png', scale:'css'});
  console.log('Floating plugin tabs stayed stable and only the hovered close button gained a circular background.');
  const proceed = await app.evaluate(async ({app, dialog}) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const original = dialog.showMessageBox;
    try {
      dialog.showMessageBox = async () => ({ response: 0 });
      return await require('./electron/main/services/tool-window/applications.cjs').confirmApplicationQuit();
    } finally { dialog.showMessageBox = original; }
  });
  assert.equal(proceed, false);
  assert.equal(await documentHandle.evaluate(doc => document === doc, doc), true);
  console.log('Cancelled batch close kept the app and terminal. Disabling tools hid the host.');
  console.log('Window bounds, reopen, transfer in both directions and collapse retained the original document.');
} catch (error) {
  console.error(await app?.evaluate(({BaseWindow}) => BaseWindow.getAllWindows().map(w => [w.getTitle(), w.contentView.children.map(c => c.webContents?.getURL().split('/').at(-1))])).catch(() => null));
  console.error(await page?.evaluate(async () => [await window.piApi.applicationCommand('sync'),
    ...[...document.querySelectorAll('.rw-tab,dialog[open]')].map(row => [row.className,row.innerText])]).catch(() => null));
  throw error;
} finally {
  await app?.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); }).catch(() => {});
  await app?.close().catch(() => {});
  await rm(dir, {recursive:true,force:true});
}
