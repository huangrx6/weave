import { modelPickerChecks } from './fixtures/model-picker.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';
import { openThreadFiles } from './fixtures/isolated-desktop.mjs';
import { assertRoomEntry, enterNewRoom, openRoomForm } from './fixtures/room-launch.mjs';
/**
 * Spatial Studio v3 — Full Page-by-Page Visual Audit Script
 * Captures real Electron renderer screenshots of every primary screen into .qa/spatial-visual-audit/
 */
import { recordSpatialMotion } from './spatial-motion.mjs';
import assert from 'node:assert/strict';
import { checkPanelEdges } from './fixtures/panel-edges.mjs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa', process.env.PI_SPATIAL_QA_OUTPUT || 'spatial-visual-audit');
const profile = await mkdtemp(path.join(os.tmpdir(), 'pi-studio-spatial-qa-'));
const ws1 = path.join(profile, 'pi-studio-demo');
const ws2 = path.join(profile, 'agent-workbench');
await mkdir(output, { recursive: true });
await mkdir(ws1, { recursive: true });
await mkdir(ws2, { recursive: true });
await copyFile(path.join(root, 'assets/icon.png'), path.join(ws1, 'preview.png'));
await writeFile(path.join(ws1, 'README.md'), '# Pi Studio Demo\n');
await writeFile(path.join(ws2, 'README.md'), '# Agent Workbench\n');

const codexHome = path.join(profile, 'demo-codex');
await mkdir(codexHome);
await writeFile(path.join(codexHome, 'config.toml'), 'model = "demo-default"\n');
await writeFile(path.join(codexHome, 'models_cache.json'), JSON.stringify({
  models: [
    { slug: 'demo-fast', context_window: 128000, input_modalities: ['text', 'image'],
      supported_reasoning_levels: ['low', 'medium', 'high'].map(effort => ({ effort })) },
    { slug: 'demo-extended' }, { slug: 'demo-hidden', visibility: 'hide' },
  ],
}));
// A locally installed CLI takes priority over the cache. Feed both paths the same fixture.
const codexFixture = path.join(codexHome, 'codex');
await writeFile(codexFixture, `#!/bin/sh
case "$*" in
  --version) echo 'codex-cli 0.0.1' ;;
  'debug models') cat "$(dirname "$0")/models_cache.json" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
const env = {
  ...process.env,
  CODEX_HOME: codexHome,
  PI_STUDIO_USER_DATA: profile,
  PI_STUDIO_DB: path.join(profile, 'studio.sqlite'),
};
delete env.ELECTRON_RUN_AS_NODE;
const development = process.argv.includes('--dev');
if (development) env.PI_STUDIO_DEV = '1';
else delete env.PI_STUDIO_DEV;

let app;
async function audit() {
  app = await _electron.launch({
    args: [root, '--disable-background-networking', '--use-mock-keychain', ...(development ? ['--weave-qa-hidden'] : [])],
    env,
  });

  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('.spatial-shell', { timeout: development ? 240000 : 20000 });

  const mainWindow = await app.browserWindow(page);
  await mainWindow.evaluate(win => {
    // The window may be covered while the checks wait for stable frames.
    win.webContents.setBackgroundThrottling(false);
    win.setContentSize(1440, 900);
    win.center();
  });
  await page.waitForTimeout(500);

  let pages = 0;
  page.setDefaultTimeout(development ? 45000 : 7500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const shot = async (name) => {
    await page.waitForTimeout(420);
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
    console.log(name);
  };
  const theme = value => page.evaluate(theme => {
    document.documentElement.dataset.theme = theme;
  }, value);
  const button = (parent, name) => page.locator(parent).getByRole('button', { name, exact: true });
  const tab = name => page.getByRole('tab', { name, exact: true }).click();
  const returnToRecord = () => page.locator('.collab-leader[data-thread-id]').click();
  const escape = () => page.keyboard.press('Escape');
  const toggleRail = async name => {
    const rail = page.locator('.studio-sidebar[data-rail=' + name + ']');
    const toggle = rail.locator('.studio-sidebar-toggle');
    const closed = await rail.getAttribute('data-closed') !== 'true';
    const before = await toggle.boundingBox();
    await toggle.click();
    await page.locator('.studio-sidebar[data-rail=' + name + '][data-closed=' + closed + ']').waitFor({ state: 'attached' });
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    const trace = await rail.evaluate(el => ({
      width: el.getBoundingClientRect().width,
      inert: el.querySelector('.studio-sidebar-inner').inert,
      contentX: el.nextElementSibling.getBoundingClientRect().x,
    }));
    await writeFile(path.join(output, name + (closed ? '-collapse' : '-expand') + '.json'), JSON.stringify(trace));
    assert.equal(trace.width === 0, closed);
    assert.equal(trace.inert, closed);
    assert.equal(trace.contentX, trace.width);
    assert.deepEqual(await toggle.boundingBox(), before, 'window controls remain reachable when the sidebar is hidden');
  };
  const desktop = () => menu('项目空间');
  const menu = async name => {
    await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  const checkWorkspace = async (name, selector) => {
    const route = { 设置: 'settings', 聊天空间: 'scratchpad', 能力中心: 'capabilities' }[name];
    await page.locator('.spatial-workspace[data-page=' + route + ']').waitFor();
    const pane = page.locator('.spatial-workspace ' + selector);
    await pane.waitFor();
    const workspace = await page.locator('.spatial-workspace').boundingBox();
    const header = await page.locator('.spatial-header').boundingBox();
    const stage = await page.locator('.spatial-stage').boundingBox();
    assert.equal(header.y + header.height, workspace.y);
    assert.equal(workspace.y + workspace.height, stage.y + stage.height);
    // Settings extends its scrolling surface behind the translucent title bar.
    assert.deepEqual(await pane.boundingBox(), route === 'settings'
      ? { ...workspace, y: header.y, height: workspace.height + header.height }
      : workspace, name + ' stays inside the workspace');
    assert.equal(await page.locator('.spatial-header').evaluate(el => !el.closest('[inert]') && !el.matches(':modal')), true);
    assert.equal(await page.locator('.studio-status-bar').count(), 0);
    await page.locator('dialog:modal').waitFor({state:'hidden'});
  };
  const folder = () => page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).click();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.getByRole('textbox', { name: '聊天消息', exact: true }).waitFor();
  await page.locator('.chat-space-title:visible').filter({ hasText: /^普通聊天$/ }).waitFor();
  await desktop();
  await page.locator('.spatial-workspace[data-page=desktop] .project-desk').waitFor();
  await shot('00-empty');
  const now = await seedSpatialPages(page, env.PI_STUDIO_DB, ws1, ws2);
  await page.evaluate(binaryOverride => window.piApi.teamSaveSettings({ engines: { codex: { binaryOverride } } }), codexFixture);
  const finishMotion = process.env.PI_SPATIAL_MOTION === '1' ? await recordSpatialMotion(page, output) : null;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.spatial-folder-card');
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await theme('light');
  await shot('01-desktop');
  const modelsOnly = process.argv.includes('--models');
  const anchors = () => page.evaluate(() => ['.studio-sidebar-toggle'].map(selector => {
    const { x,y,width,height } = document.querySelector(selector).getBoundingClientRect();
    return [x,y,width,height];
  }));
  const initialAnchors = modelsOnly ? null : await anchors();
  if (!modelsOnly && process.platform === 'darwin') {
    const position = await mainWindow.evaluate(win => win.getWindowButtonPosition());
    assert.ok(position, 'Windowed macOS controls should have a custom position');
    const [, y, , height] = initialAnchors[0];
    assert.ok(Math.abs(y + height / 2 - (position.y + 7)) <= 1, 'macOS controls should align with the toolbar');
  }
  if (!modelsOnly) {
    await page.locator('.spatial-folder-open').filter({hasText:'智能体工作台'}).click();
    await shot('02-empty-project');
    await desktop();
  }
  await folder();
  // Role selection belongs to room creation. Check the same CLI catalogue
  // against the selected manager without invoking the model or launching work.
  const cliRoom = '模型选择回放';
  await enterNewRoom(page, cliRoom, '全栈研发工程师');
  const actorButton = page.locator('.weave-composer--chat:visible .thread-model-trigger');
  const originalActor = await actorButton.innerText();
  assert.match(originalActor, /demo-extended/);
  await actorButton.click();
  const cliDialog = page.locator('dialog.thread-picker');
  const cliRow = name => cliDialog.getByRole('menuitemradio', { name, exact: true });
  await cliRow('demo-default').waitFor();
  const agentDefault = cliRow('demo-extended');
  const cliBody = cliDialog.locator('.thread-picker-body');
  const cliInspector = cliBody.locator('.catalog-model-pane');
  const cliSearch = cliBody.locator('.thread-picker-directory').getByRole('textbox', { name: '搜索模型' });
  assert.equal(await cliDialog.getAttribute('data-dialog-size'), 'lg');
  await cliInspector.locator('footer').getByRole('button', { name: '确定' }).waitFor();
  await shot('03a-manager-model');
  if (modelsOnly) {
    const viewport = await page.context().newCDPSession(page);
    try {
      for (const [width, height] of [[720, 560], [478, 740]]) {
        await viewport.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await shot('03-models-' + width);
        assert.ok(await cliBody.evaluate(body => {
          const rect = selector => body.querySelector(selector).getBoundingClientRect();
          const list = rect('.thread-picker-sources');
          const pane = rect('.catalog-model-pane');
          const footer = rect('footer');
          const fits = [...body.querySelectorAll('.thread-picker-directory, .model-picker-right, footer')]
            .every(el => el.scrollWidth <= el.clientWidth + 1);
          return fits && list.height >= 36 && footer.bottom <= pane.bottom + 1
            && (list.right <= pane.left + 1 || list.bottom <= pane.top + 1);
        }), 'The model directory and actions stay accessible at ' + width);
      }
    } finally {
      await viewport.send('Emulation.clearDeviceMetricsOverride');
      await viewport.detach();
    }
  }
  const cliColumns = await cliBody.evaluate(el => [...el.children].map(child => child.offsetWidth));
  assert.equal(cliColumns.length, 2);
  assert.ok(await cliBody.evaluate(el => [...el.children].every(child => child.offsetHeight === el.clientHeight)),
    'CLI directory and inspector fill the same height');
  assert.equal(await agentDefault.getAttribute('aria-checked'), 'true');
  assert.match(await agentDefault.getAttribute('aria-description'), /默认模型/);
  assert.equal(await cliInspector.locator('.catalog-model-info .catalog-default').innerText(), '默认模型');
  assert.equal(await cliBody.locator('.model-option-default').count(), 0);
  assert.equal(await cliRow('demo-hidden').count(), 0);
  assert.equal(await cliSearch.inputValue(), '');
  await cliSearch.fill('demo-fast');
  await agentDefault.waitFor({ state: 'hidden' });
  await cliSearch.press('Enter');
  await cliInspector.getByRole('slider').waitFor();
  assert.deepEqual(await cliInspector.locator('.catalog-model-info dd').allTextContents(), ['128K', '—', '支持']);
  await escape();
  await agentDefault.waitFor();
  assert.equal(await cliSearch.inputValue(), '');
  assert.equal(await cliRow('demo-fast').getAttribute('aria-checked'), 'true');
  assert.equal(await agentDefault.getAttribute('aria-checked'), 'false');
  assert.equal(await agentDefault.locator('.model-option-current').innerText(), '当前');
  assert.equal(await agentDefault.locator('.model-option-default').innerText(), '默认');
  await shot('03b-cli-models');
  await cliSearch.fill('example/custom');
  await cliSearch.press('Enter');
  assert.equal(await cliInspector.getByRole('button', { name: '复制模型 ID' }).getAttribute('aria-description'), 'example/custom');
  assert.equal(await cliBody.locator('.thread-picker-custom-option[aria-pressed=true]').count(), 1);
  assert.equal(await cliBody.locator('.catalog-quota-slot, .thread-picker-manage').count(), 0);
  await escape();
  await escape();
  await cliDialog.waitFor({ state: 'hidden' });
  assert.equal(await actorButton.innerText(), originalActor);
  await actorButton.click();
  await cliRow('demo-fast').click();
  await button('.thread-picker', '确定').click();
  await cliDialog.waitFor({ state: 'hidden' });
  assert.match(await actorButton.innerText(), /demo-fast/);
  assert.equal(await page.evaluate(async () => (await window.piApi.teamBotsList()).find(bot => bot.name === '全栈研发工程师').engineModel), 'demo-extended');
  await actorButton.click();
  await agentDefault.click();
  await button('.thread-picker', '确定').click();
  await cliDialog.waitFor({ state: 'hidden' });
  assert.match(await actorButton.innerText(), /demo-extended/);
  const backToProject = async () => {
    await page.locator('.spatial-boards-switch').click();
    await page.getByRole('button', { name: '返回项目', exact: true }).click();
    await assertRoomEntry(page);
  };
  await backToProject();
  const models = modelPickerChecks({ app, page, button, tab, escape, shot, checkWorkspace });
  const checkProjectModels = async () => {
    const columns = await models.project();
    assert.deepEqual(cliColumns, columns, 'CLI and Weave use the same model picker columns');
    return columns;
  };
  if (modelsOnly) {
    const columns = await checkProjectModels();
    await menu('聊天空间');
    await page.waitForSelector('.temporary-chat');
    await theme('dark');
    await models.scratch(columns);
    assert.deepEqual(errors, []);
    console.log('CLI, project and scratch model picker checks passed');
    return;
  }
  await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
  assert.equal(await page.locator('.studio-sidebar-space-option').count(), 4);
  await shot('04-drawer');
  await escape();
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox', { name: '搜索项目、对话或命令' }).fill('键盘');
  await shot('05-search');
  await page.keyboard.press('Enter');
  const chat = page.locator('.t2-chat-shell');
  await chat.waitFor();
  await desktop();
  await folder();
  await shot('06-gallery');
  await page.locator('.spatial-board-card').filter({hasText:'了解应用架构'}).click();
  const answers = page.locator('.t2-chat-feed .t2-msg-markdown');
  await chat.locator('#turn-map-a .t2-msg-markdown').waitFor();
  await shot('06d-chat');
  const original = await answers.allTextContents();
  assert.equal(original.length, 2);
  await desktop();
  await folder();
  await page.locator('.spatial-board-card').filter({hasText:'选择数据更新策略'}).click();
  await chat.locator('.t2-quick-chips button').filter({hasText:'后台分批更新'}).click();
  const decision = page.locator('.t2-inbox-reply-row').getByRole('textbox');
  assert.equal(await decision.inputValue(), '');
  assert.equal(await chat.locator('.t2-quick-chips [aria-checked=true]').innerText(), '后台分批更新');
  assert.equal(await chat.locator('.t2-event-reply-echo').count(), 1);
  await decision.fill('后台分批更新，每次处理 100 条。');
  await shot('06c-decision');
  await chat.waitFor();
  assert.equal(await decision.inputValue(), '后台分批更新，每次处理 100 条。');
  await page.locator('.t2-quick-chips button').filter({hasText:'启动时一次重建'}).click();
  assert.equal(await decision.inputValue(), '');
  assert.equal(await page.locator('.t2-quick-chips [aria-checked=true]').innerText(), '启动时一次重建');
  await shot('06c-inline-choice');
  await desktop();
  await folder();
  if (process.argv.includes('--workspace')) {
    await page.locator('.spatial-board-card').filter({hasText:'检查工作区磁盘占用'}).click();
    await chat.waitFor();
    await shot('06h-result');
    await desktop();
    await folder();
    await page.locator('.spatial-board-card').filter({hasText:'验证账号支持的模型'}).click();
    await chat.waitFor();
    await shot('06h-failed');
    await desktop();
    await folder();
    await page.locator('.spatial-board-card').filter({hasText:'梳理工作区文档'}).click();
    await chat.waitFor();
    await shot('06i-running');
    await desktop();
    await folder();
    assert.deepEqual(errors, []);
    console.log('Workspace visual checks passed');
    return;
  }
  const projectColumns = await checkProjectModels();
  await desktop();
  await folder();
  const reopenRoom = async () => {
    await page.getByRole('button', { name: '打开工作空间 ' + cliRoom, exact: true }).click();
    return page.getByRole('textbox', { name: '继续对话', exact: true });
  };
  const draft = await reopenRoom();
  await draft.fill('待补充的任务');
  await backToProject();
  await reopenRoom();
  assert.equal(await draft.innerText(), '待补充的任务');
  await draft.fill('');
  await backToProject();
  await page.keyboard.press('ControlOrMeta+j');
  await page.locator('.spatial-files').waitFor();
  await page.getByRole('button', { name:'关闭文件栏' }).click();
  const { dialog, name, create } = await openRoomForm(page);
  await name.fill('新建项目工作空间');
  await shot('06b-new-room');
  await dialog.getByRole('button', { name: /^选择项目经理/ }).click();
  await page.getByRole('option').filter({ hasText: '项目负责人' }).waitFor();
  await shot('07-room-leaders');
  await escape();
  await page.getByRole('option').first().waitFor({ state: 'hidden' });
  assert.equal(await name.inputValue(), '新建项目工作空间');
  await escape();
  await dialog.waitFor({ state: 'hidden' });
  await create.and(page.locator(':focus')).waitFor();
  await page.getByRole('button', { name: '筛选工作空间状态' }).click();
  await page.getByRole('option', { name: /已完成/ }).click();
  await shot('08-filter');
  await page.getByRole('button', { name: '筛选工作空间状态' }).click();
  await page.getByRole('option', { name: '全部状态' }).click();
  await page.locator('.spatial-board-card').filter({ hasText:'优化空间' }).click();
  await chat.locator('.t2-plan-nodes').waitFor();
  await chat.locator('.t2-plan-node').nth(1).waitFor();
  for (const mode of ['projects','boards']) {
    const trigger = page.locator('.spatial-' + mode + '-switch');
    await trigger.click();
    const popup = page.locator('.spatial-drawer[data-switch="' + mode + '"]');
    await shot('09-menu-' + mode);
    const rect = await popup.boundingBox(), anchor = await trigger.boundingBox();
    assert.ok(Math.abs(rect.x - anchor.x) <= 2 && rect.y >= anchor.y + anchor.height, mode + ' anchored to breadcrumb');
    await popup.locator('.spatial-drawer-up').waitFor();
    await popup.getByRole('combobox').fill(mode === 'boards' ? '优化空间' : '智能体');
    assert.equal(await popup.getByRole('option').count(), 1);
    await escape();
  }
  await toggleRail('thread');
  await toggleRail('thread');
  await page.getByRole('separator', { name: '对话侧边栏宽度' }).press('ArrowRight');
  const dragPanel = async (panel, selector, delta) => {
    const target = page.locator(panel);
    const grip = target.locator(selector);
    await grip.hover();
    const { x, y, width, height } = await grip.boundingBox();
    const beforeWidth = (await target.boundingBox()).width;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + delta, y + height / 2, { steps: 5 });
    // Wait for Chromium to dispatch the last captured pointermove before releasing the grip.
    await page.waitForFunction(({panel, expected}) =>
      document.querySelector(panel).getBoundingClientRect().width >= expected,
      {panel, expected: beforeWidth + Math.abs(delta) - 1});
    await page.mouse.up();
    assert.ok((await target.boundingBox()).width >= beforeWidth + Math.abs(delta) - 1, panel + ' should resize');
  };
  await dragPanel('.studio-sidebar[data-rail=thread]', '.studio-sidebar-grip', 38);
  await shot('09b-expanded');
  assert.deepEqual(await anchors(), initialAnchors);
  assert.equal(await page.locator('.spatial-header .spatial-file-trigger').count(), 0);
  assert.equal(await page.locator('.spatial-header-left').evaluate(el =>
    new Set([...el.querySelectorAll('.spatial-crumb')].map(node => getComputedStyle(node).fontSize)).size), 1);
  const planSteps = page.locator('.t2-chat-feed .t2-plan-node');
  const planText = await planSteps.allTextContents();
  assert.equal(planText.length, 2);
  await chat.getByRole('button', { name: '批准并派发' }).waitFor();
  await shot('10-plan');
  await chat.waitFor();
  assert.deepEqual(await planSteps.allTextContents(), planText);
  await shot('11-chat');
  assert.deepEqual(await anchors(), initialAnchors);
  assert.equal(await page.locator('.t2-chat-shell').evaluate(el => getComputedStyle(el).backgroundImage), 'none');
  assert.equal(await page.getByRole('tab', { name: '对话', exact: true }).count(), 0);
  await page.locator('.collab-leader[aria-current=page]').waitFor();
  assert.equal(await page.locator('.t2-thread-tabs [aria-selected=true]').count(), 0);
  await page.locator('.t2-thread-tabs [aria-label="开发"][tabindex="0"]').press('Enter');
  await page.locator('.t2-thread-tabs [aria-selected=true]').filter({hasText:'开发'}).waitFor();
  await page.getByRole('tab', { name: '开发', exact: true }).press('ArrowRight');
  await page.locator('.t2-thread-tabs [aria-selected=true]').filter({hasText:'变更'}).waitFor();
  await shot('12-diff');
  await tab('开发');
  await page.locator('.ds-statusbar [aria-label="终端"]').click();
  await page.waitForSelector('.t2-terminal-wrap .xterm-screen');
  await page.waitForTimeout(1200);
  await page.keyboard.type('Weave | Terminal 0123456789');
  await shot('13-terminal');
  await page.keyboard.press('Control+u');
  const terminalCells = () => page.locator('.t2-terminal-wrap .xterm-helper-textarea').evaluate(el =>
    parseFloat(el.style.height));
  const before = await terminalCells();
  await menu('系统设置');
  await page.locator('.spatial-settings-nav [data-settings-page="terminal"]').click();
  await page.waitForSelector('.terminal-settings-grid');
  await toggleRail('settings');
  await toggleRail('settings');
  await shot('13a-terminal-settings');
  await checkWorkspace('设置', '.spatial-settings-page');
  await button('.terminal-settings-grid', '增加终端字号').click();
  await button('.terminal-settings-grid', '增加终端字号').click();
  await page.locator('.terminal-settings-grid [aria-label*="终端字号：14"]').waitFor();
  await escape();
  await theme('dark');
  await page.locator('.t2-terminal-wrap .xterm-screen').click();
  await page.keyboard.type('Weave  |  Terminal 14px');
  await page.waitForTimeout(450);
  await shot('13b-terminal-dark');
  await page.keyboard.press('Control+u');
  const after = await terminalCells();
  assert.ok(after > before, 'terminal row height should follow settings (' + before + ' → ' + after + ')');
  await theme('light');
  await returnToRecord();
  await page.locator('.collab-leader[aria-current=page]').waitFor();
  const stageWidth = async () => (await page.locator('.t2-thread-stage').boundingBox()).width;
  const widthBeforeFiles = await stageWidth();
  assert.equal(await page.locator('.spatial-header-right button[title*="检查器"]').count(), 0);
  assert.equal(await chat.locator('.t2-plan-node').count(), 2);
  await openThreadFiles(page);
  await page.getByRole('treeitem').filter({ hasText:'README.md' }).waitFor();
  const splitWidth = await stageWidth();
  assert.ok(splitWidth < widthBeforeFiles);
  await dragPanel('.studio-panel-frame[data-mode="split"]', '.spatial-split', -40);
  assert.ok(await stageWidth() < splitWidth);
  await shot('14b-files');
  const filePane = page.locator('.spatial-files');
  const workbench = page.getByRole('toolbar', { name: '右侧工作台标签栏' });
  await checkPanelEdges(filePane, false);
  await page.getByRole('treeitem').filter({ hasText:'README.md' }).click();
  await page.waitForTimeout(650);
  await shot('14c-preview');
  const filesWidth = (await filePane.boundingBox()).width;
  await workbench.getByRole('button', { name: '铺满主区' }).click();
  await shot('14d-max-files');
  assert.equal(await filePane.locator('.studio-panel-subhead').count(), 1);
  assert.equal(await filePane.locator('.studio-panel-subhead .file-preview-identity strong').innerText(), 'README.md');
  await checkPanelEdges(filePane, true);
  await escape();
  assert.equal((await filePane.boundingBox()).width, filesWidth);
  await page.getByRole('button', { name:'返回文件树' }).click();
  await page.getByRole('treeitem').filter({ hasText:'preview.png' }).click();
  const image = page.locator('.fv-image-canvas');
  await image.waitFor();
  const small = await image.boundingBox();
  await workbench.getByRole('button', { name: '铺满主区' }).click();
  await shot('14e-image');
  assert.ok((await image.boundingBox()).width > small.width);
  await page.getByLabel('顺时针旋转 90 度').click();
  await page.waitForTimeout(180);
  assert.ok(await image.evaluate(img => {
    const rect = img.getBoundingClientRect(), bounds = img.closest('.fv-image-stage').getBoundingClientRect();
    return rect.left >= bounds.left && rect.right <= bounds.right && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
  }));
  await workbench.getByRole('button', { name: '退出全屏视图' }).click();
  await workbench.locator('.rw-tab.is-active .rw-tab-close').click();
  await workbench.getByRole('tab', { name: '摘要', exact: true, selected: true }).waitFor();
  await workbench.getByRole('button', { name: '收起右侧面板' }).click();
  await page.locator('.spatial-inbox-btn.is-attention:visible').click();
  await shot('15-attention');
  await escape();
  await menu('聊天空间');
  await page.waitForSelector('.temporary-chat');
  await page.locator('.temporary-chat.is-empty .temporary-question').waitFor();
  await theme('dark');
  await toggleRail('scratch');
  // Exercise full-screen spacing without moving the user's desktop into another Space.
  const setFullscreen = async fullscreen => {
    const trace = await page.locator('.studio-sidebar-header').evaluate(async (header, value) => {
      const root = document.documentElement;
      const toggle = header.querySelector('.studio-sidebar-toggle');
      root.dataset.windowFullscreen = String(value);
      await new Promise(requestAnimationFrame);
      await Promise.all(header.getAnimations().map(animation => animation.finished));
      return { x: toggle.getBoundingClientRect().left, inset: parseFloat(getComputedStyle(header).paddingInlineStart) };
    }, fullscreen);
    assert.ok(Math.abs(trace.x - trace.inset) <= 1, 'window controls respect the traffic light gutter');
    if (fullscreen) assert.ok(Math.abs(trace.x - 12) <= 1, 'full-screen sidebar control aligns with the window edge');
  };
  await setFullscreen(true);
  await shot('16-scratch-collapsed');
  await setFullscreen(false);
  await theme('light');
  await toggleRail('scratch');
  await shot('16-scratch');
  const draftRow = page.locator('.temp-history-row-shell').filter({hasText:'梳理迭代计划'});
  await draftRow.hover();
  await draftRow.getByRole('button', {name: /更多操作/}).click();
  await page.getByText('重命名', { exact: true }).click();
  const rename = page.getByRole('textbox', { name: '聊天名称' });
  await rename.fill('整理设计评审记录');
  assert.equal(await page.locator('dialog:modal').count(), 0);
  await shot('16-inline-rename');
  await rename.press('Enter');
  const renamed = page.locator('.temp-history-row-shell').filter({hasText:'整理设计评审记录'});
  await renamed.hover();
  await renamed.getByRole('button', { name: '整理设计评审记录 更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '归档', exact: true }).click();
  await page.getByRole('button', { name: '撤销归档' }).click();
  await renamed.waitFor();
  await checkWorkspace('聊天空间', '.spatial-scratch');
  const scratchEditor = page.locator('.temporary-chat .composer-editor');
  await scratchEditor.click();
  await page.keyboard.insertText('$');
  await page.locator('#composer-suggestions').waitFor();
  await escape();
  await scratchEditor.press('Backspace');
  assert.equal(await scratchEditor.getAttribute('data-empty'), 'true', 'deleting the last character restores the scratch hint');
  await scratchEditor.press('Shift+Enter');
  assert.equal(await scratchEditor.textContent(), '\n', 'an intentional newline remains part of the draft');
  await scratchEditor.press('Backspace');

  await models.scratch(projectColumns);
  await page.locator('.spatial-header .is-attention').click();
  await page.locator('.needs-you-dialog').waitFor();
  await escape();
  await page.locator('.needs-you-dialog').waitFor({state:'hidden'});
  await menu('系统设置');
  await checkWorkspace('设置', '.spatial-settings-page');
  await page.keyboard.press('ControlOrMeta+k');
  const settingsSearch = page.getByRole('searchbox', {name:'搜索设置'});
  assert.ok(await settingsSearch.evaluate(el => el === document.activeElement));
  await settingsSearch.fill('模型');
  await escape();
  assert.equal(await settingsSearch.inputValue(), '');
  await escape();
  await checkWorkspace('聊天空间', '.spatial-scratch');
  await escape();
  await page.locator('.t2-thread-tabs').waitFor();
  await menu('系统设置');
  await checkWorkspace('设置', '.spatial-settings-page');
  await page.locator('[data-settings-page="agent-roles"]').click();
  const rolesToolbar = page.locator('.agents-roles-toolbar');
  await rolesToolbar.getByRole('tab', { name: 'Bot', exact: true }).click();
  await shot('17-bots');
  const roleCard = page.locator('.role-directory-card').first();
  await roleCard.hover();
  await roleCard.getByRole('button', { name: /^编辑 / }).click();
  const roleEditor = page.locator('.subagent-form-dialog');
  await roleEditor.waitFor();
  await shot('17b-edit');
  await roleEditor.getByRole('tab', { name: '性格与偏好' }).click();
  await shot('17b-character');
  const accessTab = roleEditor.getByRole('tab', { name: '项目权限' });
  if (await accessTab.count()) {
    await accessTab.click();
    const advanced = roleEditor.locator('.role-run-defaults');
    await advanced.locator('summary').click();
    await advanced.locator('.role-runtime-content').scrollIntoViewIfNeeded();
    await shot('17c-advanced');
  }
  await escape();
  await roleEditor.waitFor({state:'hidden'});
  await rolesToolbar.getByRole('tab', { name: 'Bot 模板', exact: true }).click();
  const templateFilters = page.locator('.tm-template-toolbar');
  await templateFilters.waitFor();
  await shot('18-templates');
  const [bar, filters] = await Promise.all([rolesToolbar.boundingBox(), templateFilters.boundingBox()]);
  assert.ok(bar.y + bar.height <= filters.y, 'template filters must not overlap actions');
  await menu('能力中心');
  await checkWorkspace('能力中心', '.spatial-cap-shell');
  const capabilityLinks = page.locator('.spatial-subnav button');
  assert.ok(await capabilityLinks.count() > 0);
  assert.equal(await capabilityLinks.locator('svg:visible').count(), await capabilityLinks.count());
  await shot('17a-navigation');
  await button('.spatial-subnav','远程文件').hover();
  await button('.spatial-subnav','远程文件').focus();
  await page.keyboard.press('Tab');
  assert.ok(await button('.spatial-subnav','端口映射').evaluate(el => el === document.activeElement));
  await toggleRail('capabilities');
  await shot('17d-rail');
  await toggleRail('capabilities');
  let stageFooterInset;
  for (const [tabName, subpages] of [
    ['能力扩展', ['插件目录','MCP工具','技能管理','扩展管理']],
    ['计划任务', ['执行日程','全部计划','运行记录']],
    ['远程主机', ['主机管理','远程文件','端口映射','后台任务']],
    ['移动端', ['扫码配对','设备管理']],
  ]) {
    console.log(tabName);
    for (const sub of subpages) {
      await button('.spatial-subnav', sub).click();
      if (sub === '插件目录') await page.waitForTimeout(3100);
      await shot(String(19 + pages++) + '-cap');
      if (sub === 'MCP工具') {
        await page.getByRole('button', { name: '添加外部工具', exact: true }).click();
        const editor = page.locator('dialog.plugin-form-dialog[data-layout=page]');
        await editor.waitFor();
        await shot('20a-mcp-editor');
        assert.ok(await editor.evaluate(el => Math.abs(el.getBoundingClientRect().width - innerWidth) < 1),
          'full-page editors must ignore dialog-specific width rules');
        await escape();
        await editor.waitFor({state:'hidden'});
      }
      const shell = page.locator('.spatial-cap-content :is(.plg-workspace-shell,.ps-workspace-shell,.ps-stage,.stage-content)').first();
      const panelWidth = (await page.locator('.spatial-cap-content').boundingBox()).width;
      assert.ok((await shell.boundingBox()).width >= panelWidth - 16, sub + ' uses full width');
      if (tabName === '远程主机' || tabName === '移动端') {
        const inset = await shell.locator('footer.stage-meta').evaluate(footer => {
          const bottom = footer.closest('.spatial-cap-content').getBoundingClientRect().bottom;
          const label = footer.firstElementChild.getBoundingClientRect();
          return { divider: bottom - footer.getBoundingClientRect().top, label: bottom - label.top - label.height / 2 };
        });
        stageFooterInset ??= inset;
        assert.deepEqual(inset, stageFooterInset, sub + ' aligns the divider and text with the other stage footers');
      }
    }
  }
  await page.evaluate(async () => {
    const planId = await window.piApi.planSave({ name: '整理周报', prompt: '整理上周的项目进度',
      schedule: { kind: 'interval', minutes: 720, zone: 'Asia/Shanghai' } });
    await window.piApi.planAction('pause', planId);
  });
  await button('.spatial-subnav', '执行日程').click();
  await page.locator('.pcal-stage').waitFor();
  await shot('31a-schedule');
  const calendar = await page.locator('.pcal-stage').boundingBox();
  assert.ok(calendar.height >= 400 && calendar.y + calendar.height <= (await page.locator('.ps-workspace-foot').boundingBox()).y);
  await button('.spatial-subnav', '全部计划').click();
  await shot('31a-plans');
  // The same detail stays mounted across the inbox and both plan editor presentations.
  await page.getByText('整理周报', { exact: true }).first().click();
  const planPanel = page.locator('.plan-detail-drawer');
  await planPanel.waitFor();
  assert.equal(await page.locator('dialog:modal').count(), 0);
  await page.locator('.spatial-header .is-attention').click();
  const switcher = page.locator('.studio-panel-switcher:visible');
  await switcher.waitFor();
  const tabs = await switcher.getByRole('button').allTextContents();
  await switcher.getByRole('button', { name: /计划详情/ }).click();
  await planPanel.waitFor();
  assert.deepEqual(await switcher.getByRole('button').allTextContents(), tabs);
  await button('.plan-detail-drawer', '编辑').first().click();
  const quickPlan = page.locator('dialog.plan-editor[data-layout=sheet]');
  await quickPlan.waitFor();
  await shot('31a-quick-plan');
  const quickName = quickPlan.locator('input').first();
  const planName = await quickName.inputValue();
  await quickName.fill('未保存的测试计划');
  await quickPlan.getByRole('button', { name: '完整编辑' }).click();
  const fullPlan = page.locator('dialog.plan-editor[data-layout=page]');
  await fullPlan.waitFor();
  assert.equal(await fullPlan.locator('input').first().inputValue(), '未保存的测试计划');
  await fullPlan.locator('input').first().fill(planName);
  await escape();
  await fullPlan.waitFor({ state: 'hidden' });
  assert.ok(await planPanel.evaluate(el => el.contains(document.activeElement)));
  await escape();
  await planPanel.waitFor({ state: 'hidden' });
  await page.locator('.needs-you-dialog').waitFor();
  await escape();
  await page.locator('.needs-you-dialog').waitFor({ state: 'hidden' });
  await menu('系统设置');
  await shot('31b-settings');
  await checkWorkspace('设置', '.spatial-settings-page');
  await page.locator('.settings-nav-row').first().hover();
  await toggleRail('settings');
  await shot('31c-settings-rail');
  await toggleRail('settings');
  const entries = await page.locator('.spatial-settings-nav [data-settings-page]').evaluateAll(els =>
    els.map(el => ({ pageId: el.dataset.settingsPage, label: el.innerText })));
  for (const [idx, entry] of entries.entries()) {
    if (['通用', '外观'].includes(entry.label)) continue;
    const link = page.locator('.spatial-settings-nav [data-settings-page="' + entry.pageId + '"]');
    await link.click();
    await shot('settings-' + String(idx + 1).padStart(2,'0') + '-' + entry.label.replace(/[^\p{L}\p{N}]+/gu, '-'));
  }

  await button('.studio-sidebar', '外观').click();
  await page.locator('.general-thinking-live-preview').waitFor({ state:'attached' });
  await shot('32-appearance');
  await escape();
  await desktop();
  await folder();
  await page.locator('.spatial-board-card').filter({hasText:'验证账号支持的模型'}).click();
  await chat.waitFor();
  const modelError = await page.evaluate(async () => (await window.piApi.teamThreadGet('model')).thread.lastError);
  const failure = chat.locator('.t2-msg-error-card');
  await failure.locator('.t2-msg-error-summary').filter({hasText:'demo-model'}).waitFor();
  await shot('32b-model');
  assert.equal(await failure.count(), 1);
  assert.equal(await failure.locator('pre').textContent(), modelError);
  await desktop();
  await folder();
  await page.locator('.spatial-board-card').filter({hasText:'梳理工作区文档'}).click();
  await theme('light');
  await chat.locator('.thread-reply-progress .narrative-live-status').waitFor();
  await shot('32c-running');
  const activeRound = chat.locator('#turn-live-a');
  assert.equal(await activeRound.locator('.narrative-stream.is-live').count(), 1);
  assert.equal(await activeRound.locator('.narrative-live-status').count(), 0);
  await shot('32ca-streaming');
  await chat.locator('#turn-live-a .narrative-group-trigger').click();
  await chat.locator('#turn-live-a').getByRole('button', { name: '逐条查看' }).click();
  await chat.locator('#turn-live-a .narrative-step.is-thinking button').click();
  await chat.locator('#turn-live-a .narrative-thought-md').waitFor();
  await shot('32cc-thinking');
  await chat.locator('.thread-reply-progress .narrative-live-status').waitFor();
  await page.locator('.studio-sidebar-brand-btn').click();
  await shot('32d-chat-navigation');
  await escape();
  await menu('系统设置');
  await page.locator('.spatial-settings-page').waitFor();
  await escape();
  await page.locator('.spatial-settings-page').waitFor({state:'hidden'});
  await desktop();
  if (finishMotion) await finishMotion();
  await page.waitForTimeout(3600);
  await theme('dark');
  await shot('33-dark');
  await folder();
  await shot('34-dark-gallery');
  await page.locator('.spatial-board-card').filter({hasText:'补充打包说明'}).click();
  await page.locator('.t2-thread-banner summary').click();
  await shot('35a-dark-error');
  await desktop();
  await folder();
  await page.locator('.spatial-board-card').filter({hasText:'优化空间'}).click();
  await shot('35b-dark-plan');
  await mainWindow.evaluate(win => win.setContentSize(920, 660));
  await theme('dark');
  await shot('36-narrow');
  await menu('系统设置');
  await shot('36b-narrow-settings');
  await checkWorkspace('设置', '.spatial-settings-page');
  // Draft changes in this isolated profile must survive a cancelled header navigation.
  await page.locator('.spatial-settings-nav [data-settings-page=network]').click();
  await page.locator('.network-mode').filter({hasText:'手动配置'}).click();
  await escape();
  await page.getByRole('button', {name:'继续编辑'}).click();
  await checkWorkspace('设置', '.spatial-settings-page');
  await desktop();
  await page.getByRole('button', {name:'继续编辑'}).click();
  await checkWorkspace('设置', '.spatial-settings-page');
  assert.ok(await page.locator('.network-mode input[value=manual]').isChecked());
  await menu('聊天空间');
  await page.getByRole('button', {name:'丢弃并离开'}).click();
  await checkWorkspace('聊天空间', '.spatial-scratch');
  assert.equal(await page.locator('.spatial-page-close').count(), 0);
  const newChatButton = button('.studio-sidebar', '新聊天');
  await toggleRail('scratch');
  await toggleRail('scratch');
  await shot('36c-narrow-scratch');
  await renamed.waitFor();
  await newChatButton.waitFor();
  await escape();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const boardRail = page.locator('.studio-sidebar[data-rail=thread]');
  await boardRail.locator('.studio-sidebar-toggle').click();
  assert.equal(await boardRail.evaluate(el => el.getAnimations().some(a => a.transitionProperty === 'width')), false);
  assert.equal(await boardRail.locator('.studio-sidebar-toggle svg').evaluate(el =>
    el.getAnimations({ subtree: true }).some(a => ['scale', 'd', 'translate'].includes(a.transitionProperty))), false);
  await boardRail.locator('.studio-sidebar-toggle').click();
  await returnToRecord();
  assert.equal(await page.locator('.t2-thread-tabs').evaluate(el =>
    el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length), 0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await desktop();
  await shot('37-narrow-desktop');
  // Exercise explicit deferral and high-density layout without dispatching a task.
  const extra = new DatabaseSync(env.PI_STUDIO_DB);
  const board = extra.prepare('INSERT INTO weave_team_threads(id, workspace, seq_no, title, description, display_state, internal_substate, kind, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  board.run('auth',ws2,1,'读取项目说明','检查项目说明是否完整。','needs_you','awaiting_permission','standalone',now,now);
  extra.prepare('INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,?,1,?,?,?,0,?)')
    .run('req','auth','permission_request','需要读取项目内的文件。',JSON.stringify({toolName:'read',path:'README.md'}), Date.now());
  for (let i = 2; i <= 100; i++) {
    board.run('queue-' + i,ws2,i,'任务 ' + i,'核对项目说明与当前功能。','pending','draft','standalone',now, now - i*50000);
  }
  extra.close();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.spatial-folder-card').first().waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await theme('light');
  await page.locator('.spatial-header .is-attention').click();
  await page.locator('.ny-row').filter({hasText:'读取项目说明'}).click();
  const options = page.locator('.needs-you-item').filter({hasText:'读取项目说明'});
  await options.waitFor();
  assert.equal(await options.locator('[aria-pressed=true]').count(), 0);
  await options.locator('button').filter({hasText:'仅本次允许'}).click();
  await shot('38-permission');
  await page.locator('.needs-you-footer .spatial-primary-btn').click();
  const cancelGrant = page.getByRole('button', { name: '返回待处理', exact: true });
  await cancelGrant.waitFor();
  await shot('38b-review-grant');
  await cancelGrant.click();
  await cancelGrant.waitFor({state:'hidden'});
  assert.equal(await options.locator('[aria-pressed=true]').count(), 1);
  await button('.needs-you-dialog','关闭收件箱').click();
  await page.locator('.spatial-folder-open').filter({hasText:'智能体工作台'}).click();
  await page.locator('.spatial-board-card').nth(99).waitFor({ state:'attached' });
  await page.locator('.spatial-board-card').last().scrollIntoViewIfNeeded();
  await shot('39-density');
  await page.locator('.spatial-board-card').filter({hasText:'读取项目说明'}).click();
  await page.locator('.t2-chat-shell .t2-event-card.is-warning')
    .getByRole('button', { name: '仅本次允许' }).waitFor();
  await shot('40-permission-chat');
  const readBack = new DatabaseSync(env.PI_STUDIO_DB, {readOnly:true});
  assert.equal(readBack.prepare("SELECT resolved FROM weave_team_thread_events WHERE id='req'").get().resolved,0);
  readBack.close();

  // These handlers belong only to this disposable Electron process. Never create a real pairing.
  await app.evaluate(({ ipcMain }) => {
    for (const key of ['state', 'start-pairing', 'cancel-pairing']) ipcMain.removeHandler('pi:remote-control-' + key);
    ipcMain.handle('pi:remote-control-state', () => ({
      status: 'online', config: { enabled: true, relayOrigin: 'https://relay.example.test' },
      hostName: 'Weave Desktop', onlineDeviceCount: 0,
    }));
    ipcMain.handle('pi:remote-control-start-pairing', (_, { scopes }) => ({
      expiresAt: Date.now() + 287000, manualCode: scopes.join(' '),
      pairingId: 'demo', qrUrl: 'https://example.test/demo', hostFingerprint: 'DEMO-ONLY',
    }));
    ipcMain.handle('pi:remote-control-cancel-pairing', () => true);
  });
  await menu('能力中心');
  await button('.spatial-subnav', '扫码配对').click();
  await page.locator('.rc-perm-trigger').click();
  const permissions = page.getByRole('dialog', { name:'配对初始权限' });
  await shot('41-permissions');
  assert.ok(await permissions.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth;
  }));
  await permissions.getByText('仅监看', { exact:true }).click();
  await permissions.getByRole('switch', { name:'远程审批' }).click();
  await escape();
  await permissions.waitFor({state:'hidden'});
  await page.getByRole('button', { name:'生成配对码' }).click();
  await page.getByRole('timer').waitFor();
  assert.match(await page.getByRole('timer').innerText(), /4:\d{2} 后失效/);
  assert.equal(await page.locator('.rc-key-strip code').innerText(), 'read approve');
  await shot('42-pairing');
  await button('.rc-qr-panel', '取消').click();
  await page.locator('.rc-perm-trigger').waitFor();
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('Visual audit screenshots saved to:', output);

}

try {
  await audit();
} finally {
  if (app) {
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.destroy();
    }).catch(() => {});
    await app.close().catch(() => {});
  }
  await rm(profile, { recursive: true, force: true });
}
