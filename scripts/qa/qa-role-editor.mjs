// Offline role editor and avatar regression in an isolated Electron profile.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

await mkdir('.qa', { recursive: true });
const dir = await mkdtemp(path.resolve('.qa/role-editor-'));
const project = path.join(dir, 'project');
const screenshots = !!process.env.WEAVE_QA_SCREEN;
let app, page;
try {
  await mkdir(project);
  ({ app, page } = await launchTestDesktop(project, path.join(dir, 'profile'), 1360, 920, {
    development: process.argv.includes('--dev'), extraArgs: ['--weave-qa-hidden'],
  }));
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(20000);
  const db = new DatabaseSync(path.join(dir, 'profile', 'studio.sqlite'));
  try {
    db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
      .run(project, '设计协作', Date.now(), Date.now());
  } finally { db.close(); }
  await page.reload();
  await page.locator('.spatial-shell').waitFor({ timeout: 60000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
  await page.locator('.studio-sidebar-space-menu').getByRole('menuitemradio', { name: '系统设置' }).click();
  await page.locator('.spatial-settings-nav [data-settings-page="agent-roles"]').click();
  await page.getByRole('tab', { name: 'Bot', exact: true }).click();
  await page.getByRole('button', { name: '新建 Bot', exact: true }).click();
  const editor = page.locator('.role-profile-dialog');
  const tab = name => editor.getByRole('tab', { name, exact: true });
  const button = name => editor.getByRole('button', { name, exact: true });
  const trigger = editor.locator('.role-avatar-trigger');
  const preview = trigger.locator('.porcelain-avatar');
  const picker = editor.getByRole('group', { name: '内置头像' });
  const radio = name => picker.getByRole('radio', { name, exact: true });
  const shot = async (name, target = editor) => {
    if (!screenshots) return;
    await page.mouse.move(0, 0);
    await target.screenshot({ path: path.join(dir, name + '.png'), scale: 'css', animations: 'disabled' });
  };
  assert.equal(await editor.getAttribute('data-dialog-size'), 'lg');
  await tab('项目执行').click();
  const model = button('Bot 模型');
  await model.waitFor();
  assert.equal(await model.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(await model.locator('.lucide-chevron-right').count(), 1);
  await shot('identity');
  const caption = await model.innerText();
  await model.click();
  const directory = page.locator('dialog.thread-picker');
  await directory.waitFor();
  const projectModel = directory.getByRole('button', { name: '使用项目默认模型', exact: true });
  await projectModel.click();
  await page.keyboard.press('Escape');
  await directory.waitFor({ state: 'hidden' });
  assert.equal(await model.innerText(), caption);
  assert.equal(await model.getAttribute('aria-expanded'), 'false');
  await model.click();
  await projectModel.click();
  await directory.getByRole('button', { name: '确定', exact: true }).click();
  await directory.waitFor({ state: 'hidden' });
  assert.match(await model.innerText(), /使用项目默认模型/);
  await tab('项目权限').click();
  const permissions = editor.getByRole('region', { name: '权限与能力' });
  await shot('permissions');
  assert.doesNotMatch(await permissions.innerText(), /父智能体|运行默认值|继承|系统权限/);
  const assignment = editor.getByRole('button', { name: /^协助时的模型，/ });
  await editor.locator('summary').filter({ hasText: '高级设置' }).click();
  await editor.locator('summary').filter({ hasText: '通过 # 指定此 Bot 协助时' }).click();
  await assignment.click();
  await page.getByRole('option', { name: '使用发起对话的模型' }).click();
  await tab('项目执行').click();
  assert.match(await model.innerText(), /使用项目默认模型/);
  await tab('性格与偏好').click();
  await button('保存').click();
  await editor.locator('input[name="roleName"]:focus').waitFor();
  assert.equal(await preview.getAttribute('data-color'), 'ink');
  await tab('Bot 资料').press('ArrowDown');
  await picker.waitFor();
  assert.equal(await tab('Bot 头像').getAttribute('aria-selected'), 'true');
  for (const [name, count] of [['轮廓', 26], ['表情', 12], ['颜色', 12], ['材质', 4]]) {
    const group = picker.getByRole('radiogroup', { name, exact: true });
    assert.equal(await group.getByRole('radio').count(), count);
    assert.equal(await group.getByRole('radio', { checked: true }).count(), 1);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const [width, height] of [[1920, 1080], [1280, 800], [1200, 620], [720, 560], [520, 740]]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      const compact = width < 760;
      const direction = compact ? 'horizontal' : 'vertical';
      await editor.locator('.role-profile-tabs[aria-orientation=' + direction + ']').waitFor();
      const box = await editor.evaluate(el => {
        const nav = el.querySelector('.role-profile-nav').getBoundingClientRect();
        const body = el.querySelector('.dialog-body');
        body.scrollTop = 0;
        const materials = el.querySelector('[data-part=material]').getBoundingClientRect();
        const footer = el.querySelector('footer').getBoundingClientRect();
        return { overflow: body.scrollWidth - body.clientWidth, navEnd: footer.top - nav.bottom,
          reserve: footer.top - materials.bottom };
      });
      await shot('layout-' + width);
      assert.ok(box.overflow <= 1, JSON.stringify({ width, box }));
      if (!compact) assert.ok(Math.abs(box.navEnd) <= 1, JSON.stringify({ width, box }));
      assert.ok(box.reserve >= 8, JSON.stringify({ width, box }));
      await radio('珠光').check();
      await radio('磨砂').check();
    }
    await tab('Bot 头像').press('ArrowRight');
    assert.equal(await tab('性格与偏好').getAttribute('aria-selected'), 'true');
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await cdp.detach();
  }
  await tab('Bot 资料').click();
  const name = editor.locator('[name=roleName]');
  await name.fill('设计师'.repeat(25));
  assert.ok(await editor.locator('.role-profile-summary strong').evaluate(el => el.scrollWidth > el.clientWidth));
  await name.fill('交互设计');
  const description = editor.locator('[name=description]');
  await description.fill('整理用户反馈，设计交互原型。');
  const rect = await description.boundingBox();
  await page.mouse.move(rect.x + rect.width - 5, rect.y + rect.height - 5);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width - 5, rect.y + rect.height + 25, { steps: 4 });
  await page.mouse.up();
  assert.ok((await description.boundingBox()).height > rect.height);
  await trigger.click();
  await radio('雪白').check();
  assert.equal(await preview.getAttribute('data-color'), 'ivory');
  await radio('墨黑').check();
  assert.equal(await preview.getAttribute('data-color'), 'ink');
  await radio('磨砂').press('ArrowLeft');
  assert.equal(await preview.getAttribute('data-material'), 'plush');
  await button('恢复默认').click();
  assert.ok(await button('恢复默认').isDisabled());
  assert.equal(await preview.getAttribute('data-material'), 'matte');
  await button('随机搭配').click();
  assert.equal(await picker.getByRole('radio', { checked: true }).count(), 4);
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate(el => el === document.activeElement));
  await trigger.click();
  for (const item of ['猫耳', '专注', '墨黑', '磨砂']) await radio(item).check();
  await shot('ink-cat');
  await radio('毛绒').check();
  await radio('圆眼').check();
  await shot('plush-cat');
  await radio('雪白').check();
  await shot('ivory-cat');
  await radio('团子').check();
  assert.equal(await preview.getAttribute('data-shape'), 'pebble');
  await radio('圆球').check();
  await radio('圆球').press('ArrowRight');
  assert.equal(await preview.getAttribute('data-shape'), 'sprout');
  for (const item of ['垂耳兔', '星星眼', '蜜桃', '果冻']) await radio(item).check();
  await shot('jelly-bunny');
  await radio('毛绒').check();
  assert.equal(await preview.locator('filter').count(), 1);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await shot('avatar-' + theme);
  }
  await trigger.click();
  assert.equal(await preview.getAttribute('data-smiling'), null);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await trigger.click();
  assert.equal(await preview.getAttribute('data-smiling'), '');
  await button('人物').click();
  assert.equal(await picker.getByRole('radio').count(), 36);
  await picker.getByRole('group', { name: '头像类型' }).getByRole('button', { pressed: false }).click();
  assert.equal(await preview.getAttribute('data-material'), 'plush');
  await button('完成').click();
  await button('保存').click();
  await editor.waitFor({ state: 'hidden' });
  const saved = await page.evaluate(async () => (await window.piApi.subagentProfiles()).find(item => item.name === '交互设计'));
  assert.equal(saved.avatarId, 'porcelain-bunny-sparkle-rose-plush');
  assert.equal(saved.model, 'parent');
  const grid = page.locator('.role-directory-grid');
  const cards = grid.locator('.role-directory-card');
  const card = cards.filter({ has: page.getByRole('button', { name: '查看 交互设计 详情' }) });
  await card.hover();
  await card.getByRole('button', { name: '编辑 交互设计', exact: true }).click();
  assert.equal(await preview.getAttribute('data-material'), 'plush');
  await tab('项目执行').click();
  await model.waitFor();
  assert.match(await model.innerText(), /使用项目默认模型/);
  await shot('edited-role');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await tab('性格与偏好').click();
  const personality = editor.locator('textarea[name=personality]');
  const instructions = editor.locator('textarea[name=instructions]');
  const original = await personality.boundingBox();
  await page.mouse.move(original.x + original.width - 5, original.y + original.height - 5);
  await page.mouse.down();
  await page.mouse.move(original.x + original.width - 5, original.y + original.height + 60, { steps: 5 });
  await page.mouse.up();
  assert.ok((await personality.boundingBox()).height > original.height);
  assert.ok(Math.abs((await instructions.boundingBox()).y - (await personality.boundingBox()).y) < 1);
  await shot('character-resized');
  await tab('项目权限').click();
  await permissions.waitFor();
  await editor.locator('summary').filter({ hasText: '高级设置' }).click();
  await editor.locator('summary').filter({ hasText: '通过 # 指定此 Bot 协助时' }).click();
  assert.match(await assignment.innerText(), /使用发起对话的模型/);
  await button('取消').click();
  await editor.waitFor({ state: 'hidden' });
  // Seed an isolated directory with different names, avatars and workspace counts.
  await app.evaluate(({ ipcMain }, roleId) => {
    ipcMain.removeHandler('pi:team-role-spaces');
    ipcMain.handle('pi:team-role-spaces', () => [{
      roleId, roomId: 'studio', title: '桌面交互优化', project: '设计协作', projectKey: 'studio',
      state: '运行中', tasks: [{ id: 'review', title: '检查原型', state: '进行中' }],
    }]);
  }, saved.id);
  await page.evaluate(async () => {
    for (const [name, description] of [
      ['产品经理', '梳理用户需求，定义范围和验收条件。'],
      ['软件架构师', '评估接口设计，明确模块边界和依赖。'],
      ['前端开发', '实现界面交互，完善组件和样式。'],
      ['测试工程师', '复现问题，补充回归用例。'],
      ['后端开发', '设计数据模型和服务接口。'],
      ['跨平台无障碍体验与国际化质量验收负责人', '检查键盘导航、屏幕阅读器、布局缩放与多语言文案，验证不同分辨率下的交互流程，记录问题并跟进复测。'],
    ]) await window.piApi.teamSaveBot({ name, description, engineId: 'pi-studio', roleKind: 'worker' });
  });
  await cards.filter({ hasText: '跨平台无障碍体验' }).waitFor();
  await card.getByText('1 个空间', { exact: true }).waitFor();
  await card.hover();
  await card.getByRole('button', { name: '交互设计 的更多操作' }).click();
  await page.getByRole('menuitem', { name: '项目记忆' }).click();
  const memory = editor.locator('.role-memory-embedded');
  await memory.locator('[data-section=project][aria-pressed=true]').waitFor();
  assert.equal(await page.locator('dialog:modal').count(), 1);
  assert.equal(await tab('Bot 记忆').getAttribute('aria-selected'), 'true');
  const switcher = memory.locator('.role-memory-switch');
  const expectDialogSurface = async () => {
    const colors = await editor.evaluate(el => {
      const nav = getComputedStyle(el.querySelector('.role-profile-nav'));
      const track = getComputedStyle(el.querySelector('.role-memory-switch'));
      return {
        base: getComputedStyle(el).backgroundColor,
        nav: nav.backgroundColor, track: track.backgroundColor,
        images: [nav.backgroundImage, track.backgroundImage],
      };
    });
    assert.equal(colors.nav, colors.base);
    assert.equal(colors.track, 'rgba(0, 0, 0, 0)');
    assert.deepEqual(colors.images, ['none', 'none']);
  };
  await expectDialogSurface();
  const expectThumb = async () => {
    assert.ok(await switcher.evaluate(track => {
      const selected = track.querySelector('button[aria-pressed=true]');
      const thumb = getComputedStyle(track, '::before');
      const offset = new DOMMatrix(thumb.transform);
      return getComputedStyle(track).borderTopStyle === 'solid'
        && Math.abs(selected.offsetLeft - parseFloat(thumb.left) - offset.m41) <= 1
        && Math.abs(selected.offsetTop - parseFloat(thumb.top) - offset.m42) <= 1
        && Math.abs(selected.offsetWidth - parseFloat(thumb.width)) <= 1
        && Math.abs(selected.offsetHeight - parseFloat(thumb.height)) <= 1;
    }), '滑块须与当前记忆分类对齐');
  };
  await switcher.locator('[data-section=project]').press('End');
  await switcher.locator('[data-section=pending][aria-pressed=true]').waitFor();
  await expectThumb();
  await switcher.locator('[data-section=pending]').press('Home');
  await switcher.locator('[data-section=project][aria-pressed=true]').waitFor();
  await shot('memory-empty');
  await button('添加经验').click();
  const entry = page.locator('dialog.role-memory-editor');
  await entry.locator('textarea').waitFor();
  await page.keyboard.press('Escape');
  await entry.waitFor({ state: 'hidden' });
  assert.ok(await memory.isVisible());
  await button('添加经验').click();
  await entry.locator('textarea').fill('界面验收时，分别检查浅色和深色模式。');
  await entry.getByRole('button', { name: '记住', exact: true }).click();
  await entry.waitFor({ state: 'hidden' });
  await memory.getByText(/界面验收时/).first().waitFor();
  assert.ok(await editor.isVisible());
  await shot('memory');
  await memory.locator('[data-section=team]').click();
  await tab('性格与偏好').click();
  await instructions.fill('先画交互原型，再核对可用性。');
  await tab('Bot 记忆').click();
  assert.equal(await memory.locator('[data-section=team]').getAttribute('aria-pressed'), 'true');
  await tab('性格与偏好').click();
  assert.equal(await instructions.inputValue(), '先画交互原型，再核对可用性。');
  await shot('character');
  await button('保存').click();
  await editor.waitFor({ state: 'hidden' });
  const desktop = await page.context().newCDPSession(page);
  const measureCards = async () => {
    const layout = await grid.evaluate(element => {
      const items = [...element.querySelectorAll('.role-directory-card')];
      const boxes = items.map(item => item.getBoundingClientRect());
      const fits = node => node.scrollWidth <= node.clientWidth + 1;
      return {
        width: element.clientWidth,
        columns: boxes.filter(box => Math.abs(box.top - boxes[0].top) < 1).length,
        sameHeight: boxes.every(box => Math.abs(box.height - boxes[0].height) <= 1),
        contained: fits(element) && items.every((item, index) => {
          const bounds = boxes[index];
          const controls = item.querySelectorAll('.role-directory-controls button, .tm-char-cta');
          return fits(item) && fits(item.querySelector('.tm-char-footer')) && controls.length === 4 && [...controls].every(button => {
            const hit = button.getBoundingClientRect();
            return hit.left >= bounds.left - 1 && hit.right <= bounds.right + 1
              && hit.top >= bounds.top - 1 && hit.bottom <= bounds.bottom + 1;
          });
        }),
      };
    });
    assert.ok(layout.contained && layout.sameHeight, JSON.stringify(layout));
    return layout;
  };
  try {
    await desktop.send('Emulation.setDeviceMetricsOverride', { width: 1740, height: 920, deviceScaleFactor: 1, mobile: false });
    await page.waitForFunction(() => innerWidth === 1740);
    const full = await measureCards();
    assert.ok(full.columns > 1, JSON.stringify(full));
    const search = page.getByRole('searchbox', { name: '搜索 Bot 或工作空间' });
    if (screenshots) {
      await search.focus();
      await search.blur();
      await page.locator('.pi-toast').first().waitFor({ state: 'hidden' });
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await shot('cards-' + theme, page);
    }
    await search.fill('桌面交互优化');
    await cards.nth(1).waitFor({ state: 'detached' });
    assert.ok((await card.boundingBox()).width <= full.width / 2 + 1);
    await page.getByRole('button', { name: '清除 Bot 搜索' }).click();
    await cards.filter({ hasText: '跨平台无障碍体验' }).waitFor();
    const main = card.locator('.role-directory-main');
    await main.press('Enter');
    const detail = page.locator('.role-detail');
    await detail.locator('.role-detail-list').waitFor();
    assert.ok(await detail.evaluate(el => {
      const rows = el.querySelectorAll('.role-detail-list button, .role-detail-space summary');
      return rows.length > 1 && [...rows].every(row => row.offsetHeight === rows[0].offsetHeight);
    }));
    await detail.locator('.role-detail-space summary').click();
    await detail.getByText('检查原型').waitFor();
    assert.equal(await main.getAttribute('aria-expanded'), 'true');
    const split = await measureCards();
    assert.ok(split.width < full.width && split.columns <= full.columns, JSON.stringify({ full, split }));
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await shot('directory-' + theme, page);
    }
    await detail.getByRole('button', { name: '查看用户偏好' }).click();
    await editor.locator('textarea[name=memory]:focus').waitFor();
    await button('取消').click();
    await editor.waitFor({ state: 'hidden' });
    await detail.getByRole('button', { name: '查看团队共识' }).click();
    await memory.locator('[data-section=team][aria-pressed=true]').waitFor();
    assert.equal(await page.locator('dialog:modal').count(), 1);
    await expectDialogSurface();
    await memory.locator('[data-section=project]').click();
    await shot('memory-dark');
    await desktop.send('Emulation.setDeviceMetricsOverride', { width: 520, height: 740, deviceScaleFactor: 1, mobile: false });
    await editor.locator('.role-profile-tabs[aria-orientation=horizontal]').waitFor();
    await shot('memory-narrow');
    assert.ok(await memory.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await button('关闭').click();
    await editor.waitFor({ state: 'hidden' });
    await shot('detail-narrow', detail);
    assert.ok(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  } finally {
    await desktop.send('Emulation.clearDeviceMetricsOverride');
    await desktop.detach();
  }
  assert.deepEqual(errors, []);
  console.log('Role editor layout, navigation, theme, motion, avatar selection and persistence passed.');
} finally {
  try { await app?.close(); } finally {
    if (screenshots) {
      await rm(project, { recursive: true, force: true });
      await rm(path.join(dir, 'profile'), { recursive: true, force: true });
      console.log(dir);
    } else await rm(dir, { recursive: true, force: true });
  }
}
