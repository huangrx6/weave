import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { launchProjectDesktop, openThreadFiles } from './fixtures/isolated-desktop.mjs';
import { checkTabHover } from './fixtures/tab-hover.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

// Check the cascade in the desktop renderer, including menus portaled out of the toolbar.
await mkdir('.qa', { recursive: true });
const profile = await mkdtemp(path.resolve('.qa/icon-feedback-'));
const demo = path.join(profile, 'pi-studio-demo');
const other = path.join(profile, 'other');
let app;
try {
  await Promise.all([mkdir(demo), mkdir(other)]);
  const desktop = await launchProjectDesktop(demo, profile, 1360, 844);
  app = desktop.app;
  const { page } = desktop;
  await page.locator('.spatial-shell').waitFor();
  await seedSpatialPages(page, path.join(profile, 'studio.sqlite'), demo, other);
  await page.evaluate(cwd => localStorage.setItem('pi-studio:spatial-nav:v2',
    JSON.stringify({ level: 'board', cwd, threadId: 'c', tab: 'chat' })), demo);
  await page.reload();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.locator('.t2-chat-feed').waitFor();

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
  const toggle = page.getByRole('button', { name: '摘要', exact: true });
  const transparent = 'rgba(0, 0, 0, 0)';
  for (const theme of ['dark', 'light']) {
    await page.evaluate(mode => { document.documentElement.dataset.theme = mode; }, theme);
    const expected = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.cssText = 'position:fixed;background:var(--dialog-surface);box-shadow:var(--shadow-popover);color:var(--error)';
      document.body.append(probe);
      const css = getComputedStyle(probe);
      const values = { fill: css.backgroundColor, shadow: css.boxShadow, danger: css.color };
      probe.remove();
      return values;
    });
    assert.notEqual(expected.fill, transparent);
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
    assert.equal((await style(dialog)).bg, expected.fill);
    await checkHover(dialog.getByRole('button', { name: '关闭收件箱' }));
    await escape(dialog);

    const moreIdle = await style(more);
    await more.click();
    const menu = page.getByRole('menu', { name: '对话操作', exact: true });
    const surface = await style(menu);
    assert.equal(surface.bg, expected.fill);
    assert.equal(surface.shadow, expected.shadow);
    await inbox.hover();
    const active = await style(more);
    assert.equal(active.bg, transparent);
    assert.equal(active.color, moreIdle.color);
    const danger = menu.locator('.is-danger');
    const rename = menu.getByRole('menuitem', { name: '重命名对话', exact: true });
    await rename.hover();
    const normal = await style(rename);
    assert.notEqual((await style(danger)).color, expected.danger);
    await danger.hover();
    const red = await style(danger);
    assert.equal(red.color, expected.danger);
    assert.notEqual(red.bg, transparent);
    assert.notEqual(red.bg, normal.bg);
    assert.notEqual(red.color, normal.color);
    await escape(menu);

    assert.ok(await page.locator('.studio-sidebar-toggle .lucide-panel-left').isVisible());
    assert.ok(await toggle.locator('.lucide-list-tree').isVisible());
    const toggleIdle = await style(toggle);
    await toggle.click();
    const summary = page.getByRole('tab', { name: '摘要', selected: true, exact: true });
    await summary.waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    await checkTabHover(page.locator('.rw-tab').filter({ has: summary }), true);
    assert.ok(await page.locator('.rw-actions [aria-label="收起右侧面板"] .lucide-panel-right').isVisible());
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await page.mouse.move(490, 200);
    const expanded = await style(toggle);
    assert.notEqual(expanded.bg, transparent);
    await page.getByRole('button', { name: '添加工具', exact: true }).click();
    const picker = page.locator('.rw-start');
    await picker.waitFor();
    assert.ok(await picker.locator('input').isVisible());
    await checkTabHover(page.locator('.rw-tab.is-active'), true);
    await escape(picker);
    await summary.waitFor();
    await toggle.click();
    await page.locator('.rw-frame').waitFor({ state: 'hidden' });
    await page.mouse.move(490, 200);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal((await style(toggle)).bg, transparent);
    assert.equal((await style(toggle)).color, toggleIdle.color);
    await openThreadFiles(page);
    await page.locator('#spatial-files').waitFor();
    await page.getByRole('button', { name: '添加工具', exact: true }).click();
    await picker.waitFor();
    const files = page.locator('.rw-tab').filter({ has: page.getByRole('tab', { name: '项目文件', exact: true }) });
    await checkTabHover(files, false);
    await files.locator('.tab-close').click();
    await page.getByRole('button', { name: '关闭新标签页' }).click();
    await picker.waitFor({ state: 'hidden' });
    await summary.waitFor();
    await toggle.click();
    await page.locator('.rw-frame').waitFor({ state: 'hidden' });
    console.log(theme, 'icon feedback, menu and dialog surfaces passed');
  }

  await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
  await page.getByRole('menuitemradio', { name: '聊天空间', exact: true }).click();
  const attach = page.getByRole('button', { name: '添加附件' });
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
