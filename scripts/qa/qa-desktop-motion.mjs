// Run after pnpm run build. Optional WEAVE_QA_MOTION=1 records the local search panel only.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop, runPaletteCommand } from './fixtures/isolated-desktop.mjs';
import { checkDisclosure } from './fixtures/check-disclosure.mjs';
import { recordDesktopRegion } from './fixtures/desktop-region.mjs';

await mkdir('.qa', { recursive: true });
const output = await mkdtemp(path.resolve('.qa/desktop-motion-'));
const profile = path.join(output, 'profile');
const folder = path.join(profile, 'demo');
const record = process.env.WEAVE_QA_MOTION === '1';
let app, page;
try {
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'README.md'), [
    '# Weave 桌面应用', '在 Weave 中打开项目', '从 Weave 搜索工作区内容', '查看 Weave 中的文件变更',
  ].join('\n'));
  await writeFile(path.join(folder, 'guide.md'), 'Weave 使用指南\nWeave 的键盘快捷键');
  ({ app, page } = await launchProjectDesktop(folder, profile, 1360, 880));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
    .run(folder, 'Demo', Date.now(), Date.now());
  db.close();
  await page.reload();
  const project = page.locator('.spatial-folder-open').first();
  await project.waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => Object.assign(document.documentElement.dataset, { theme: 'dark', reducedMotion: 'false' }));
  const settle = () => page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const rail = page.locator('.studio-sidebar');
  const grip = rail.locator('.studio-sidebar-grip');
  const width = () => grip.evaluate(el => Number(el.getAttribute('aria-valuenow')));
  const stored = () => page.evaluate(() => localStorage.getItem('studio.sidebar.v6.width'));
  const original = await width();
  const start = await stored();
  const box = await grip.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y, { steps: 12 });
  assert.equal(await stored(), start, 'Do not persist intermediate widths');
  await page.mouse.up();
  await page.waitForFunction(w => Number(localStorage.getItem('studio.sidebar.v6.width')) === w, original + 40);
  assert.equal(await width(), original + 40);
  await rail.locator('.studio-sidebar-toggle').evaluate(async el => {
    el.click();
    await new Promise(requestAnimationFrame);
    el.click();
  });
  await settle();
  assert.equal(await rail.getAttribute('data-closed'), 'false');
  assert.equal(await width(), original + 40);
  console.log('Rail drag, release and double toggle passed');
  for (const [trigger, selector] of [['.cc-launcher', '.cc-dialog'], ['.spatial-inbox-btn', '.needs-you-dialog']]) {
    await page.locator(trigger).first().click();
    const dialog = page.locator(selector);
    await dialog.waitFor();
    const motion = await dialog.evaluate(async el => {
      const transitions = () => el.getAnimations().filter(a => a instanceof CSSTransition && a.transitionProperty === 'opacity');
      const enter = transitions();
      await Promise.allSettled(enter.map(a => a.finished));
      const settled = getComputedStyle(el).opacity;
      el.dispatchEvent(new Event('cancel', { cancelable: true }));
      return { entered: enter.length > 0, settled, exiting: transitions().length > 0 };
    });
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(motion, { entered: true, settled: '1', exiting: true }, selector);
    console.log(selector, 'enter + exit');
  }
  await project.click();
  await page.locator('.gallery-project-chip').waitFor();
  await settle();
  await runPaletteCommand(page, '打开项目文件面板');
  const files = page.locator('.spatial-files');
  await files.getByRole('button', { name: '搜索文件内容', exact: true }).click();
  await files.getByRole('searchbox').fill('Weave');
  await files.locator('.explorer-hit').nth(5).waitFor();
  await settle();
  await page.mouse.move(18, 240);
  const stop = record && await recordDesktopRegion(app, output, await files.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height: Math.min(height, 486), viewport: innerWidth };
  }));
  try {
    if (record) await page.waitForTimeout(500);
    for (const sel of ['.explorer-filter-toggle', '.explorer-path']) {
      const trigger = files.locator(sel).first();
      for (let i = 0; i < 2; i++) {
        await checkDisclosure(trigger, sel === '.explorer-path' ? '.explorer-match-group' : '.explorer-fields');
        if (record) await page.waitForTimeout(520);
      }
    }
  } finally { if (stop) await stop(); }
  assert.deepEqual(errors, []);
  if (record) console.log(output);
} finally {
  await app?.close();
  await rm(record ? profile : output, { recursive: true, force: true });
}
