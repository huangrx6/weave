import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

// Check the cascade in the desktop renderer, including menus portaled out of the toolbar.
await mkdir('.qa', { recursive: true });
const profile = await mkdtemp(path.resolve('.qa/icon-feedback-'));
const demo = path.join(profile, 'pi-studio-demo');
const other = path.join(profile, 'other');
let app;
try {
  await Promise.all([mkdir(demo), mkdir(other)]);
  const desktop = await launchTestDesktop(demo, profile, 1360, 844);
  app = desktop.app;
  const { page } = desktop;
  await page.locator('.spatial-shell').waitFor();
  await seedSpatialPages(page, path.join(profile, 'studio.sqlite'), demo, other);
  await page.reload();
  await page.locator('.spatial-folder-card').first().waitFor();
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox', { name: '搜索项目或画板' }).fill('键盘');
  await page.keyboard.press('Enter');
  await page.locator('.board-canvas').waitFor();

  const style = locator => locator.evaluate(async el => {
    const css = getComputedStyle(el);
    await Promise.allSettled(el.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished));
    return { bg: css.backgroundColor, color: css.color, opacity: Number(css.opacity), shadow: css.boxShadow };
  });
  const escape = async popup => {
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'hidden' });
  };
  const inbox = page.locator('.spatial-inbox-btn');
  const more = page.locator('[aria-label="更多线程操作"]');
  const toggle = page.locator('.spatial-workbench-btn');
  const transparent = 'rgba(0, 0, 0, 0)';
  for (const theme of ['dark', 'light']) {
    await page.evaluate(mode => { document.documentElement.dataset.theme = mode; }, theme);
    const menuFill = theme === 'dark' ? 'rgb(34, 34, 34)' : 'rgb(255, 255, 255)';
    const dialogFill = theme === 'dark' ? 'rgb(24, 24, 24)' : 'rgb(255, 255, 255)';
    const buttons = page.locator('.spatial-header-right button:visible, .studio-sidebar-header button:visible');
    for (const button of await buttons.all()) {
      const { width, height } = await button.boundingBox();
      assert.equal(height, 28);
      if (!await button.locator('b').count()) assert.equal(width, 28);
    }
    const disabled = page.locator('.studio-sidebar-nav-btn:disabled').first();
    await disabled.hover();
    assert.equal((await style(disabled)).bg, transparent);
    assert.ok((await style(disabled)).opacity < 1);
    const checkHover = async button => {
      const normal = await style(button);
      await button.hover();
      const hovered = await style(button);
      assert.equal(normal.bg, transparent);
      assert.equal(hovered.bg, transparent);
      assert.notEqual(hovered.color, normal.color);
    };
    await checkHover(page.locator('.studio-sidebar-search-btn'));
    await checkHover(page.getByRole('button', { name: '放大画板', exact: true }));
    const idle = await style(inbox);
    assert.equal(idle.bg, transparent);
    await inbox.hover();
    const hover = await style(inbox);
    assert.equal(hover.bg, transparent);
    assert.notEqual(hover.color, idle.color);
    await page.mouse.down();
    const pressed = await style(inbox);
    await page.mouse.up();
    assert.equal(pressed.bg, transparent);
    assert.ok(pressed.opacity < hover.opacity);
    const dialog = page.locator('.needs-you-dialog[open]');
    await dialog.waitFor();
    assert.equal((await style(dialog)).bg, dialogFill);
    await checkHover(dialog.getByRole('button', { name: '关闭收件箱' }));
    await escape(dialog);

    const moreIdle = await style(more);
    await more.click();
    const menu = page.locator('.t2-overflow-popover');
    const surface = await style(menu);
    assert.equal(surface.bg, menuFill);
    assert.ok(surface.shadow.includes(theme === 'dark' ? '0.26)' : '0.07)'));
    await inbox.hover();
    const active = await style(more);
    assert.equal(active.bg, transparent);
    assert.equal(active.color, moreIdle.color);
    const danger = menu.locator('.is-danger');
    const rename = menu.locator('.t2-pop-item').first();
    await rename.hover();
    const normal = await style(rename);
    await danger.hover();
    const red = await style(danger);
    assert.notEqual(red.bg, transparent);
    assert.notEqual(red.bg, normal.bg);
    assert.notEqual(red.color, normal.color);
    await escape(menu);

    await page.locator('.board-toolbar .pi-select-trigger').click();
    const select = page.locator('.pi-select-menu:visible');
    assert.equal((await style(select)).bg, menuFill);
    await escape(select);
    const toggleIdle = await style(toggle);
    await toggle.click();
    const picker = page.locator('.rw-start');
    await picker.waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.ok(await picker.locator('input').isVisible());
    await page.mouse.move(490, 200);
    const expanded = await style(toggle);
    assert.equal(expanded.bg, transparent);
    assert.equal(expanded.color, toggleIdle.color);
    await escape(picker);
    await page.mouse.move(490, 200);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal((await style(toggle)).bg, transparent);
    assert.equal((await style(toggle)).color, toggleIdle.color);
    console.log(theme, 'icon feedback, menu and dialog surfaces passed');
  }

  await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
  await page.getByRole('menuitemradio', { name: '临时对话', exact: true }).click();
  const attach = page.getByRole('button', { name: '临时聊天添加图片' });
  const mic = page.locator('.temporary-chat .composer-mic-button');
  for (const theme of ['dark', 'light']) {
    await page.evaluate(mode => { document.documentElement.dataset.theme = mode; }, theme);
    await attach.hover();
    assert.equal((await style(attach)).bg, transparent);
    await mic.hover();
    assert.equal((await style(mic)).bg, transparent);
    console.log(theme, 'temporary composer icons passed');
  }
} finally {
  try { await app?.close(); }
  finally { await rm(profile, { recursive: true, force: true }); }
}
