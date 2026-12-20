// Run against a built desktop. All projects, threads and preferences are isolated.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const profile = await mkdtemp(root + 'palette-check-');
let app;
try {
  const ws = profile + '/Projects/pi-studio-demo';
  const second = profile + '/Projects/studio';
  for (const dir of [ws, second]) await mkdir(dir, { recursive: true });
  const desktop = await launchTestDesktop(ws, profile + '/data', 1300, 830);
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const panel = page.locator('dialog.command-palette');
  const input = panel.getByRole('combobox');
  const selected = panel.locator('[role=option][aria-selected=true]');
  const key = value => page.keyboard.press(value);
  const open = async () => {
    await key('ControlOrMeta+k');
    await input.waitFor();
    assert.ok(await input.evaluate(el => el === document.activeElement));
  };
  const check = async (name, theme) => {
    await panel.evaluate(async (el, value) => {
      document.documentElement.dataset.theme = value;
      await Promise.allSettled(el.getAnimations().map(a => a.finished));
      await Promise.all([...el.querySelectorAll('img')].map(img => img.decode()));
    }, theme);
    assert.ok(await panel.evaluate(el => [el, ...el.querySelectorAll('.command-palette-scopes, .command-palette-row, footer')]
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
  await key('Escape');
  await panel.waitFor({ state: 'detached' });
  await seedSpatialPages(page, profile + '/data/studio.sqlite', ws, second);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.spatial-folder-card').first().waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await open();
  await check('work', 'dark');
  const size = await panel.boundingBox();
  assert.ok(await panel.getByRole('option').count() <= 7);
  assert.ok(await panel.getByRole('listbox').evaluate(el => el.scrollHeight <= el.clientHeight));
  await key('Shift+Tab');
  for (const command of ['End', 'Home', 'ArrowUp', 'ArrowDown', 'PageDown', 'PageUp']) {
    await key(command);
    await assertVisible();
  }
  await key('End');
  await input.fill('#3');
  await check('empty', 'light');
  await key('Enter');
  assert.match(await selected.innerText(), /为画廊添加键盘操作/);
  await assertVisible();
  await input.fill('模型');
  await check('results', 'light');
  assert.deepEqual(await panel.boundingBox(), size);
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
  await panel.getByRole('button', { name: '项目', exact: true }).click();
  await key('Enter');
  await page.locator('.spatial-quick-launch').waitFor();
  await open();
  await input.fill('新建画板');
  await key('Enter');
  await page.waitForFunction(() => document.activeElement?.closest('.spatial-quick-launch'));
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(380, 400);
    win.setContentSize(420, 510);
  });
  await page.waitForFunction(() => innerWidth <= 430);
  await open();
  await check('narrow', 'dark');
  await key('Tab');
  await key('End');
  await assertVisible();
  await key('ControlOrMeta+k');
  await panel.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('Command palette passed: keyboard, search, scope reset, IME, project focus and narrow viewport.');
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
