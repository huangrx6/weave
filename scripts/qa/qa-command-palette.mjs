// Run against a built desktop. All projects, threads and preferences are isolated.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const profile = await mkdtemp(root + 'palette-check-');
let app;
try {
  const ws = profile + '/Projects/pi-studio-demo';
  const second = profile + '/Projects/studio';
  for (const dir of [ws, second]) await mkdir(dir, { recursive: true });
  const desktop = await launchProjectDesktop(ws, profile + '/data', 1300, 830);
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' });
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const panel = page.locator('dialog.command-palette');
  const input = panel.getByRole('combobox');
  const selected = panel.locator('[role=option][aria-selected=true]');
  const hint = panel.locator('#command-palette-hint');
  const categories = panel.getByRole('group', { name: '按类别筛选' });
  const category = name => categories.getByRole('button', { name, exact: true });
  const assertCategories = async () => {
    const tabs = categories.getByRole('button');
    assert.deepEqual(await tabs.allTextContents(), ['全部', '工作空间', '项目', '操作', '空间与能力', '设置', '功能目录']);
    assert.equal(await category('全部').getAttribute('aria-pressed'), 'true');
    assert.ok(await tabs.evaluateAll(nodes => nodes.every(node => node.offsetTop === nodes[0].offsetTop)));
  };
  const key = value => page.keyboard.press(value);
  // The dialog can stay still while the returning list moves under a frozen
  // window snapshot. Sample from before activation, including the first paint.
  const switchTheme = async (theme, activate, closes = false) => {
    const recording = await page.evaluateHandle(() => {
      const frames = [];
      const sample = () => {
        const root = document.documentElement;
        const list = document.querySelector('.command-palette-list');
        const search = document.querySelector('.command-palette-search');
        const overview = document.querySelector('.command-palette-scopes');
        frames.push({
          theme: root.dataset.theme,
          snapshot: root.matches(':active-view-transition-type(weave-theme)'),
          offset: overview ? list.getBoundingClientRect().left - search.getBoundingClientRect().left : 0,
          opacity: overview ? Number(getComputedStyle(list).opacity) : 1,
        });
        frame = requestAnimationFrame(sample);
      };
      let frame = requestAnimationFrame(sample);
      return () => { cancelAnimationFrame(frame); return frames; };
    });
    await activate();
    if (closes) await panel.waitFor({ state: 'detached' });
    else await categories.waitFor();
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(document.getAnimations()
        .filter(a => ['weave-theme-fade', 'palette-drill', 'palette-confirm'].includes(a.animationName)).map(a => a.finished));
      await new Promise(requestAnimationFrame);
    });
    const frames = await recording.evaluate(stop => stop());
    await recording.dispose();
    assert.equal(frames.at(-1).theme, theme);
    const snapshots = frames.filter(f => f.snapshot).length;
    const drift = Math.max(...frames.map(f => Math.abs(f.offset)));
    const opacity = Math.min(...frames.map(f => f.opacity));
    console.log(theme, frames.length, 'frames,', snapshots, 'snapshot frames,', drift, 'px list drift, min opacity', opacity);
    assert.equal(snapshots, 0, 'palette theme changes must not blend two full windows');
    assert.equal(drift, 0, 'the new theme must return to stationary rows');
    assert.ok(opacity >= .84, 'returned list must remain legible');
  };
  const open = async () => {
    await page.mouse.move(0, 0);
    await key('ControlOrMeta+k');
    await input.waitFor();
    assert.ok(await input.evaluate(el => el === document.activeElement));
  };
  const check = async (name, theme) => {
    await panel.evaluate(async (el, value) => {
      document.documentElement.dataset.theme = value;
      await document.fonts.ready;
      await Promise.allSettled(el.getAnimations({ subtree: true }).map(a => a.finished));
      await Promise.all([...el.querySelectorAll('img')].map(img => img.decode()));
    }, theme);
    assert.ok(await panel.evaluate(el => [el, ...el.querySelectorAll('.command-palette-search, .command-palette-scopes, .command-palette-row, footer')]
      .every(node => node.scrollWidth <= node.clientWidth + 1)), name);
    if (process.env.WEAVE_PALETTE_PREVIEW) {
      await panel.screenshot({ path: root + 'palette-review/' + name + '.png', scale: 'css' });
    }
  };
  const assertVisible = async () => {
    assert.equal(await selected.getAttribute('id'), await input.getAttribute('aria-activedescendant'));
    assert.ok(await selected.evaluate(el => {
      const row = el.getBoundingClientRect();
      const list = el.closest('[role=listbox]').getBoundingClientRect();
      return row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
    }), await selected.innerText());
  };
  await open();
  await check('first', 'light');
  await assertCategories();
  assert.equal(await panel.evaluate(el => getComputedStyle(el).animationName), 'none');
  assert.equal(await input.evaluate(el => getComputedStyle(el).boxShadow), 'none');
  assert.match(await selected.innerText(), /问问 Weave/);
  await category('操作').click();
  await check('actions', 'light');
  assert.equal(await panel.locator('.command-palette-list :is(kbd, small, .command-palette-heading)').count(), 0);
  assert.match(await hint.textContent(), /回复或审批/);
  const firstAction = await selected.boundingBox();
  await key('ArrowDown');
  assert.match(await hint.textContent(), /文件夹/);
  await key('ArrowDown');
  assert.match(await selected.innerText(), /新聊天/);
  assert.equal(await panel.locator('footer kbd').count(), 1);
  assert.deepEqual(await panel.getByRole('option').first().boundingBox(), firstAction);
  await check('actions-shortcut', 'dark');
  await category('全部').click();
  await key('End');
  assert.match(await selected.innerText(), /切换主题/);
  // A transient scroll during the list animation is gone by the time check() runs.
  const panelOffsets = await panel.evaluateHandle(el => {
    const offsets = [];
    el.addEventListener('scroll', () => offsets.push(el.scrollLeft));
    return offsets;
  });
  await key('Enter');
  await check('themes', 'light');
  assert.equal(await panel.getByRole('option').count(), 3);
  await key('Escape');
  assert.match(await selected.innerText(), /切换主题/);
  await key('Enter');
  await switchTheme('dark', () => panel.getByRole('option').filter({ hasText: '深色' }).click());
  await panel.getByRole('option').filter({ hasText: /切换主题.*深色/s }).waitFor();
  assert.match(await selected.innerText(), /切换主题/);
  await key('Enter');
  assert.match(await selected.innerText(), /深色/);
  await key('Home');
  await switchTheme('light', () => key('Enter'));
  await panel.getByRole('option').filter({ hasText: /切换主题.*浅色/s }).waitFor();
  await page.emulateMedia({ colorScheme: 'dark' });
  await key('Enter');
  await key('End');
  await switchTheme('dark', () => key('Enter'));
  await panel.getByRole('option').filter({ hasText: /切换主题.*跟随系统/s }).waitFor();
  await key('Escape');
  await panel.waitFor({ state: 'detached' });
  assert.deepEqual(await panelOffsets.jsonValue(), [], 'theme navigation keeps the search bar and footer fixed');
  await panelOffsets.dispose();
  await open();
  await input.fill('切换到浅色模式');
  await switchTheme('light', () => key('Enter'), true);
  await seedSpatialPages(page, profile + '/data/studio.sqlite', ws, second);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.spatial-folder-card').first().waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await open();
  await check('recent', 'light');
  await check('work', 'dark');
  const size = await panel.boundingBox();
  assert.ok(await panel.getByRole('option').count() <= 7);
  assert.ok(await panel.getByRole('listbox').evaluate(el => el.scrollHeight <= el.clientHeight));
  await key('Shift+Tab');
  assert.equal(await category('功能目录').getAttribute('aria-pressed'), 'true');
  await check('features', 'light');
  assert.match(await selected.innerText(), /插件目录/);
  assert.ok(await panel.getByRole('listbox').evaluate(list => {
    const devices = [...list.querySelectorAll('[role=option]')].find(row => row.textContent.includes('设备管理'));
    return devices && devices.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom;
  }), 'all four capability groups fit above the footer on desktop');
  const headings = await panel.locator('.command-palette-heading').allTextContents();
  assert.equal(new Set(headings).size, headings.length);
  for (const group of ['快捷操作', '工具与服务', '计划任务', '模型与用量']) {
    assert.ok(headings.includes(group), group);
  }
  assert.doesNotMatch(await panel.getByRole('listbox').innerText(), /pi-studio-demo|为画廊添加键盘操作/);
  assert.equal(await panel.locator('.command-palette-list :is(kbd, small)').count(), 0);
  assert.match(await hint.textContent(), /安装插件/);
  await key('ArrowRight');
  assert.match(await selected.innerText(), /MCP工具/);
  await key('ArrowDown');
  assert.match(await selected.innerText(), /扩展管理/);
  await key('ArrowLeft');
  assert.match(await selected.innerText(), /技能管理/);
  await key('ArrowUp');
  assert.match(await selected.innerText(), /插件目录/);
  await key('ArrowRight');
  for (const title of ['扩展管理', '全部计划', '运行记录', '主机管理']) {
    await key('ArrowDown');
    assert.ok((await selected.innerText()).includes(title));
  }
  await panel.getByRole('option').filter({ hasText: '扫码配对' }).hover();
  await panel.locator('[aria-selected=true]').filter({ hasText: '扫码配对' }).waitFor();
  assert.match(await hint.textContent(), /手机/);
  await page.mouse.move(0, 0);
  for (const command of ['End', 'Home', 'ArrowUp', 'ArrowDown', 'PageDown', 'PageUp']) {
    await key(command);
    await assertVisible();
  }
  await key('End');
  await check('features-end', 'dark');
  await input.fill('访问远程服务');
  assert.match(await selected.innerText(), /端口映射/);
  assert.match(await hint.textContent(), /访问远程服务/);
  await check('feature-search', 'light');
  await category('设置').click();
  await input.fill('#3');
  await check('empty', 'light');
  await key('Enter');
  assert.match(await selected.innerText(), /为画廊添加键盘操作/);
  await assertVisible();
  await input.fill('模型');
  await check('results', 'light');
  const resultsBox = await panel.boundingBox();
  assert.deepEqual([resultsBox.x, resultsBox.y, resultsBox.width], [size.x, size.y, size.width]);
  assert.ok(resultsBox.height < size.height, 'a short result list collapses below the fixed search field');
  assert.match(await selected.innerText(), /模型配置/);
  assert.equal(await panel.getByRole('option').filter({ hasText: '系统设置' }).count(), 0);
  // A stationary mouse must not override keyboard selection during search.
  // Move between rows and wait for the pointer-driven React update.
  await panel.getByRole('option').first().hover();
  await panel.getByRole('option').nth(1).hover();
  await panel.locator('#command-palette-option-1[aria-selected=true]').waitFor();
  assert.equal(await panel.getByRole('option').nth(1).getAttribute('aria-selected'), 'true');
  await key('ArrowUp');
  assert.match(await selected.innerText(), /模型配置/);
  await input.fill('#3');
  assert.match(await selected.innerText(), /为画廊添加键盘操作/);
  await input.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })));
  assert.ok(await panel.isVisible());
  await input.fill('深色');
  assert.equal(await panel.getByRole('option').filter({ hasText: '深色' }).count(), 1);
  await input.fill('pi-studio-demo');
  await category('设置').click();
  assert.equal(await input.inputValue(), 'pi-studio-demo');
  assert.equal(await panel.getByRole('option').count(), 0);
  await category('项目').click();
  assert.ok(await input.evaluate(el => el === document.activeElement));
  await check('projects', 'light');
  assert.equal(await input.inputValue(), 'pi-studio-demo');
  assert.match(await selected.innerText(), /pi-studio-demo/);
  await key('Enter');
  await page.getByRole('button', { name: '新建工作空间', exact: true }).waitFor();
  await open();
  await input.fill('新建工作空间');
  await key('Enter');
  const room = page.getByRole('dialog', { name: '新建工作空间', exact: true });
  await room.getByRole('textbox', { name: '工作空间名称' }).and(page.locator(':focus')).waitFor();
  await key('Escape');
  await room.waitFor({ state: 'hidden' });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(380, 400);
    win.setContentSize(420, 510);
  });
  await page.waitForFunction(() => innerWidth <= 430);
  await open();
  await check('narrow', 'dark');
  await assertCategories();
  assert.ok(await panel.getByRole('listbox').evaluate(el => el.scrollHeight <= el.clientHeight));
  await key('Tab');
  assert.equal(await category('工作空间').getAttribute('aria-pressed'), 'true');
  await key('Backspace');
  assert.equal(await category('全部').getAttribute('aria-pressed'), 'true');
  await category('功能目录').click();
  await check('narrow-features', 'dark');
  await key('ArrowDown');
  assert.match(await selected.innerText(), /MCP工具/);
  await key('Backspace');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await key('End');
  await key('Enter');
  await panel.getByRole('option').filter({ hasText: '深色' }).click();
  await categories.waitFor();
  assert.equal(await panel.getByRole('listbox').evaluate(el => getComputedStyle(el).animationName), 'none');
  await key('Tab');
  assert.equal(await panel.getByRole('listbox').evaluate(el => getComputedStyle(el).animationName), 'none');
  await key('End');
  await assertVisible();
  await key('ControlOrMeta+k');
  await panel.waitFor({ state: 'detached' });
  await open();
  const question = '为什么秋天的树叶会变成金黄色？';
  await input.fill(question);
  await check('question', 'light');
  assert.match(await selected.innerText(), /问问 Weave/);
  await key('Enter');
  const draft = page.locator('.temporary-chat .composer-editor');
  await draft.waitFor();
  assert.equal(await draft.textContent(), question);
  await open();
  const followUp = '能举个落叶树的例子吗？';
  await input.fill(followUp);
  await key('Enter');
  await panel.waitFor({ state: 'detached' });
  const checkDraft = text => page.waitForFunction(value =>
    document.querySelector('.temporary-chat .composer-editor')?.textContent === value, text, { timeout: 3000 });
  await checkDraft(followUp);
  const drafts = page.getByRole('list', { name: '未发送的草稿' });
  await drafts.getByText(question, { exact: true }).click();
  await checkDraft(question);
  await drafts.getByText(followUp, { exact: true }).click();
  await checkDraft(followUp);
  await open();
  await category('功能目录').click();
  await panel.locator('.command-palette-title').filter({ hasText: /^外观$/ }).click();
  await panel.waitFor({ state: 'detached' });
  await page.locator('.theme-mode-picker').waitFor();
  assert.deepEqual(errors, []);
  console.log('Command palette passed: categories, feature discovery, keyboard, search, IME, focus and narrow viewport.');
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
