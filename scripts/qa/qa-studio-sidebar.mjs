// Run after the renderer build. WEAVE_RAIL_DEV=1 uses the local Vite server.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';
import { recordSpatialMotion } from './spatial-motion.mjs';

await mkdir('.qa', { recursive: true });
const output = await mkdtemp(path.resolve('.qa/rail-motion-'));
const profile = path.join(output, 'profile');
const workspace = path.join(profile, 'demo');
const other = path.join(profile, 'other');
let app, stopMotion;
try {
  await Promise.all([workspace, other].map(dir => mkdir(dir, { recursive: true })));
  const desktop = await launchProjectDesktop(workspace, profile, 1120, 720, {
    development: process.env.WEAVE_RAIL_DEV === '1', extraArgs: ['--weave-qa-hidden'],
  });
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const database = path.join(profile, 'studio.sqlite');
  await seedSpatialPages(page, database, workspace, other);
  const db = new DatabaseSync(database);
  try {
    const insert = db.prepare('INSERT INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,?,?,?)');
    for (let i = 0; i < 30; i++) {
      const cwd = path.join(profile, 'project-' + i);
      await mkdir(cwd);
      insert.run(cwd, '一个很长的项目名称测试文字对齐和截断-' + i, i + 2, Date.now(), Date.now());
    }
  } finally { db.close(); }

  if (process.env.PI_RECORD_RAIL) stopMotion = await recordSpatialMotion(page, output);
  await page.reload();
  await page.locator('.project-nav').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => Object.assign(document.documentElement.dataset, { theme: 'light', reducedMotion: 'false' }));
  const rail = page.locator('.studio-sidebar');
  const trigger = rail.locator('.studio-sidebar-brand-btn');
  const toggle = rail.locator('.studio-sidebar-toggle');
  const grip = rail.locator('.studio-sidebar-grip');
  const menu = page.locator('.studio-sidebar-space-menu');
  const projects = rail.locator('.project-nav section[aria-label="项目列表"] > button');
  const opener = rail.getByRole('button', { name: '搜索项目' });
  const idle = () => page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  const settle = locator => locator.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
  });
  const resize = async (w, h) => {
    await app.evaluate(({ BrowserWindow }, [width, height]) =>
      BrowserWindow.getAllWindows()[0].setSize(width, height), [w, h]);
    await page.waitForFunction(width => innerWidth === width, w);
  };
  const setClosed = async closed => {
    const before = await toggle.boundingBox();
    await toggle.click();
    await page.locator('.studio-sidebar[data-closed="' + closed + '"]').waitFor({ state: 'attached' });
    await idle();
    assert.deepEqual(await toggle.boundingBox(), before);
    assert.equal(await rail.locator('.studio-sidebar-inner').evaluate(el => el.inert), closed);
  };

  for (const [key, target] of [['Tab', rail.locator('.cc-launcher')], ['Shift+Tab', toggle], ['Escape', trigger]]) {
    await trigger.press('ArrowDown');
    await menu.locator('[aria-checked=true]:focus').waitFor();
    assert.equal(await menu.getByRole('menuitemradio').count(), 4);
    await page.keyboard.press('End');
    assert.equal(await menu.locator(':focus').textContent(), '系统设置');
    await page.keyboard.press(key);
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await focused(target), key + ' should return to the rail');
  }
  await grip.press('Enter');
  await page.locator('.studio-sidebar[data-closed=true]').waitFor({ state: 'attached' });
  await idle();
  assert.ok(await focused(toggle));
  await setClosed(false);
  const nav = rail.locator('.project-nav');
  const scrolled = await nav.evaluate(el => { el.scrollTop = 310; return el.scrollTop; });
  assert.ok(scrolled > 0);
  await setClosed(true);
  await setClosed(false);
  assert.equal(await nav.evaluate(el => el.scrollTop), scrolled);
  await nav.evaluate(el => { el.scrollTop = 0; });

  // The same project picker has two openers. Only the active one owns the popover.
  const checkPicker = async fromRail => {
    const source = fromRail ? opener : page.locator('.spatial-projects-switch');
    await source.click();
    const dialog = page.locator('.spatial-drawer[open]');
    await dialog.waitFor();
    await settle(dialog);
    const box = await dialog.boundingBox(), anchor = await source.boundingBox();
    const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
    assert.ok(box.x + box.width <= viewport[0] && box.y + box.height <= viewport[1]);
    assert.equal(await source.getAttribute('aria-expanded'), 'true');
    if (fromRail) {
      const side = await rail.boundingBox();
      assert.ok(box.x >= side.width && box.x < side.width + 12);
      assert.ok(box.y <= anchor.y + 1 && box.y + box.height > anchor.y);
    } else assert.ok(Math.abs(box.x - anchor.x) < 1 && box.y >= anchor.y + anchor.height);
    const input = dialog.getByRole('combobox');
    await input.fill('no-such-project');
    await dialog.getByRole('status').waitFor();
    assert.deepEqual(await dialog.boundingBox(), box, 'filtering does not move the footer');
    await dialog.getByRole('button', { name: '清空搜索' }).click();
    assert.ok(await focused(input));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await focused(source));
  };
  await checkPicker(true);
  await projects.filter({ hasText: 'pi-studio-demo' }).click();
  await page.locator('.gallery-project-chip').waitFor();
  await idle();
  await checkPicker(true);
  await checkPicker(false);
  await page.locator('.spatial-board-open').filter({ hasText: '优化空间桌面' }).click();
  await page.locator('.studio-sidebar[data-rail=thread]').waitFor();
  await idle();
  const offset = locator => locator.evaluate(el => {
    const box = el.getBoundingClientRect();
    return [innerWidth - box.right, box.top, box.width, box.height];
  });
  const inbox = page.locator('.spatial-inbox-btn:visible');
  const panel = page.locator('.spatial-workbench-btn:visible');
  const toolbar = () => Promise.all([offset(inbox), offset(panel)]);
  const projectTools = await toolbar();
  assert.ok(projectTools[0][0] > projectTools[1][0]);
  const workbench = page.getByRole('button', { name: '摘要', exact: true });
  await workbench.click();
  await page.locator('.rw-frame[data-mode=split]').waitFor();
  await idle();
  assert.deepEqual(await toolbar(), projectTools, 'split view keeps inbox and panel controls fixed');
  const branch = page.locator('.spatial-header .statusbar-git-branch');
  await branch.waitFor();
  assert.equal(await branch.evaluate(el => el.scrollWidth - el.clientWidth), 0, 'short branch still fits in split mode');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await resize(980, 660);
  await page.locator('.rw-frame[data-mode=detail]').waitFor();
  assert.deepEqual(await toolbar(), projectTools, 'compact workbench keeps controls fixed');
  await page.locator('.rw-actions').getByRole('button', { name: '收起右侧面板' }).press('Enter');
  await workbench.waitFor();
  await idle();
  assert.ok(await focused(page.getByRole('button', { name: '展开右侧面板' })));

  // Width preference survives a temporary viewport cap. The first key works from the visible edge.
  await resize(1152, 740);
  for (let i = 0; i < 8; i++) await grip.press('ArrowRight');
  assert.equal((await rail.boundingBox()).width, 380);
  await resize(980, 660);
  await page.waitForFunction(() => +document.querySelector('.studio-sidebar-grip').ariaValueMax < 380);
  const capped = Math.round((await rail.boundingBox()).width);
  assert.equal(Number(await grip.getAttribute('aria-valuenow')), capped);
  await resize(1152, 740);
  assert.equal((await rail.boundingBox()).width, 380);
  await resize(980, 660);
  await page.waitForFunction(() => +document.querySelector('.studio-sidebar-grip').ariaValueMax < 380);
  await grip.press('ArrowLeft');
  assert.equal((await rail.boundingBox()).width, capped - 16);
  await grip.dblclick();
  await grip.press('ArrowRight');
  const width = (await rail.boundingBox()).width;
  const sharedTrigger = await trigger.elementHandle();
  for (const [label, name] of [['系统设置', 'settings'], ['能力中心', 'capabilities'], ['聊天空间', 'scratch'], ['项目空间', 'projects']]) {
    const before = await trigger.boundingBox();
    await trigger.click();
    await menu.getByRole('menuitemradio', { name: label }).click();
    await page.locator('.studio-sidebar[data-rail=' + name + ']').waitFor();
    await idle();
    await menu.waitFor({ state: 'hidden' });
    if (name === 'scratch') assert.deepEqual(await toolbar(), projectTools, 'chat and project use identical controls');
    if (name === 'projects') assert.deepEqual(await offset(inbox), projectTools[0], 'project index keeps the inbox in place');
    assert.ok(await sharedTrigger.evaluate(el => el.isConnected));
    assert.deepEqual(await trigger.boundingBox(), before);
    assert.equal((await rail.boundingBox()).width, width);
    await setClosed(true);
    await setClosed(false);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setClosed(true);
  await setClosed(false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'true'; });
  await setClosed(true);
  await setClosed(false);
  assert.deepEqual(errors, []);
  console.log('Sidebar and workbench focus, anchored search, resize, cross-space navigation and reduced motion passed');
} finally {
  try { await stopMotion?.(); } finally {
    try { await app?.close(); } finally {
      await rm(stopMotion ? profile : output, { recursive: true, force: true });
      if (stopMotion) console.log(output);
    }
  }
}
