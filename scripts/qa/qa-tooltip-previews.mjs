// Exercise the built desktop's project, conversation and team hints in a disposable workspace.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const output = path.resolve('.qa/tooltip-previews');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const project = 'weave';
const cwd = path.join(profile, project);
const neighbors = ['maas', '知识问答'];
const title = '优化界面视觉风格';
const summary = '一起检查了开发面板、对话终端和右侧工具窗口。切换标签后恢复画面和输入焦点，收起再展开时保留滚动位置。';
const task = '核对浅色和深色主题下的键盘焦点';
const literal = '<em>原样显示</em> **测试**';

function seed() {
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  try {
    const now = Date.now();
    const workspace = db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,?,?,?)');
    [project, ...neighbors].forEach((name, index) => workspace.run(path.join(profile, name), name, index, now, now));
    const insert = db.prepare(`INSERT INTO weave_team_threads
      (id,workspace,seq_no,title,description,display_state,internal_substate,kind,isolation,created_at,updated_at,parent_thread_id)
      VALUES (?,?,?,?,?,?,?,?,'workspace',?,?,?)`);
    const add = (id, seq, name, text, state, kind, parent = null) => {
      const at = now - seq * 3600000;
      insert.run(id, cwd, seq, name, text, state, state === 'running' ? 'working' : 'answered', kind, at, at, parent);
    };
    add('visual', 1, title, summary, 'running', 'orchestrator');
    add('motion', 2, '切换动效', '调整标签切换时的过渡速度。', 'running', 'standalone');
    add('format', 3, '检查文本格式', literal, 'ready', 'standalone');
    add('member', 4, task, task, 'ready', 'worker', 'visual');
    // The sidebar lists plan members. Automatic workers appear only in the summary.
    db.prepare(`INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at)
      SELECT 'visual-plan',id,1,'user_message',description,?,1,created_at FROM weave_team_threads WHERE id='visual'`)
      .run(JSON.stringify({ launchMode: 'plan' }));
  } finally {
    db.close();
  }
}

let app, page;
try {
  await mkdir(cwd);
  for (const name of neighbors) await mkdir(path.join(profile, name));
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1320, 820, { extraArgs: ['--weave-qa-hidden'] }));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  seed();
  await page.evaluate(() => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'desktop' })));
  await page.reload();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const viewport = await page.context().newCDPSession(page);
  await viewport.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const tip = page.locator('.title-hint:popover-open');
  const card = tip.locator('.hint-preview');
  const leave = async () => {
    await page.mouse.move(5, 5);
    await tip.waitFor({ state: 'detached' });
  };
  async function quiet(trigger) {
    await trigger.hover();
    await page.waitForTimeout(550);
    assert.equal(await tip.count(), 0, 'Readable text should not produce a hint');
    assert.ok(await trigger.evaluate(el => !el.closest('[title]:not([title=""])')), 'Native title is also suppressed');
    await leave();
  }
  async function checkRail(trigger) {
    const row = await trigger.boundingBox();
    const rail = await page.locator('.studio-sidebar').boundingBox();
    const box = await tip.boundingBox();
    assert.ok(box.x >= rail.x + rail.width + 7, 'Leave the entire navigation rail readable');
    assert.ok(box.y < row.y + row.height && box.y + box.height > row.y, 'Align beside the active row');
  }
  async function checkPlacement(trigger, side) {
    const row = await trigger.boundingBox();
    const box = await tip.boundingBox();
    assert.ok(box.x >= row.x - 1 && box.x + box.width <= row.x + row.width + 1,
      'Preview stays inside the horizontal bounds of the hovered row');
    const above = box.y + box.height <= row.y - 7;
    const below = box.y >= row.y + row.height + 7;
    assert.ok(above || below, 'Keep the row visible with a gap above or below');
    if (side) assert.equal(above ? 'above' : 'below', side);
  }
  async function check(...parts) {
    await card.filter({ hasText: parts[0] }).waitFor();
    await tip.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
    const value = await card.textContent();
    for (const part of parts) assert.ok(value.includes(part), `Expected "${part}" in "${value}"`);
    assert.equal(await tip.count(), 1);
    assert.ok(await tip.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 7 && box.top >= 7 && box.right <= innerWidth - 7 && box.bottom <= innerHeight - 7
        && el.scrollWidth <= el.clientWidth + 1;
    }), 'The complete preview fits in the window');
  }

  const rail = page.locator('.project-nav');
  const row = rail.locator('section[aria-label="项目列表"] > button').filter({ hasText: project });
  await rail.getByRole('button', { name: '搜索项目' }).hover();
  await tip.filter({ hasText: '搜索项目' }).waitFor();
  await leave();
  await row.hover();
  await check(project);
  assert.equal(await card.locator('.hint-path').textContent(), cwd);
  await checkRail(row);
  assert.ok((await card.textContent()).replace(cwd, '').includes(project), 'The project name appears separately from its path');
  await leave();
  assert.equal(await row.getAttribute('title'), cwd);
  await row.evaluate(el => { el.title = '/workspace/projects/weave'; });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await row.hover();
  await check(project, '/workspace/projects/weave');
  await checkRail(row);
  const bounds = await row.boundingBox();
  const preview = await tip.boundingBox();
  await page.screenshot({ path: path.join(output, 'sidebar.png'), clip: {
    x: 0, y: bounds.y - 78, width: preview.x + preview.width + 28, height: 184,
  } });
  await leave();
  await row.evaluate((el, path) => { el.title = path; }, cwd);
  await viewport.send('Emulation.setDeviceMetricsOverride', { width: 480, height: 720, deviceScaleFactor: 1, mobile: false });
  await row.hover();
  await check(project);
  await checkPlacement(row);
  await leave();
  await viewport.send('Emulation.clearDeviceMetricsOverride');

  const folder = page.locator('.spatial-folder-open[aria-description=' + JSON.stringify(cwd) + ']');
  await folder.locator('[data-state=running]').waitFor();
  assert.ok(!(await folder.textContent()).includes(summary));
  const copy = folder.locator('.spatial-folder-title strong');
  const previous = await copy.textContent();
  await quiet(copy);
  await quiet(folder.locator('.spatial-folder-footer'));
  await copy.evaluate((el, value) => { el.textContent = value; }, literal.repeat(20));
  await copy.hover();
  await tip.waitFor();
  assert.equal(await tip.textContent(), literal.repeat(20));
  assert.equal(await tip.locator('em, a, img, .hint-preview').count(), 0);
  await copy.evaluate(el => { el.textContent = '实时更新'.repeat(60); });
  await tip.filter({ hasText: '实时更新' }).waitFor();
  await copy.evaluate(el => { el.textContent = '完成'; });
  await tip.waitFor({ state: 'detached' });
  await leave();
  await copy.evaluate((el, value) => { el.textContent = value; }, previous);

  await rail.getByRole('button', { name: '运行中', exact: true }).click();
  const recent = page.locator('.project-recent-list > button');
  const current = recent.filter({ hasText: title });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(mode => { document.documentElement.dataset.theme = mode; }, theme);
    await current.hover();
    await check(title, summary.slice(0, 12), project, '本地');
    await checkPlacement(current, 'below');
    const { x, y, width, height } = await tip.boundingBox();
    await page.screenshot({ path: path.join(output, theme + '.png'), clip: {
      x: x - 24, y: y - 24, width: width + 48, height: height + 48,
    } });
    await current.evaluate(el => { el.dataset.hintSummary = '正在更新预览'; });
    await check(title, '正在更新预览');
    await current.evaluate((el, value) => { el.dataset.hintSummary = value; }, summary);
    await check(title, summary);
    await leave();
  }

  await current.focus();
  await page.keyboard.press('Tab');
  await check('切换动效', project, '本地');
  await checkPlacement(recent.nth(1));
  await page.keyboard.press('Escape');
  await tip.waitFor({ state: 'detached' });
  assert.ok(await recent.nth(1).evaluate(el => el === document.activeElement));

  await row.click();
  const board = name => page.locator('.spatial-board-card').filter({ hasText: name }).locator('.spatial-board-open');
  await quiet(board(title).locator('strong'));
  const caption = board('检查文本格式').locator('.gallery-executor');
  await quiet(caption);
  await viewport.send('Emulation.setDeviceMetricsOverride', { width: 600, height: 490, deviceScaleFactor: 1, mobile: false });
  await caption.evaluate((el, value) => { el.textContent = value; }, literal.repeat(20));
  await caption.hover();
  // Chromium may deliver the list's last scroll after the pointer has settled.
  const notifyScroll = () => caption.evaluate(el => el.closest('.gallery-scroll').dispatchEvent(new Event('scroll')));
  await notifyScroll();
  await tip.waitFor();
  assert.equal(await tip.textContent(), literal.repeat(20));
  assert.equal(await tip.locator('em, a, img, .hint-preview').count(), 0);
  await notifyScroll();
  await tip.waitFor({ state: 'detached' });
  await leave();
  await viewport.send('Emulation.clearDeviceMetricsOverride');
  await board(title).click();
  const member = page.locator('.collab-nav-row.collab-choose[data-thread-id="member"]');
  await member.hover();
  await check(task, await member.locator('.collab-nav-name').innerText());
  await checkRail(member);
  await leave();
  const status = member.locator('.collab-nav-status');
  const position = await status.boundingBox();
  await status.hover();
  await tip.waitFor();
  assert.equal(await tip.innerText(), '已回复');
  assert.deepEqual(await status.boundingBox(), position);
  await leave();

  // A floating list near the bottom right must flip up even with ample room on its left.
  await page.evaluate(() => {
    const item = document.createElement('button');
    item.id = 'bottom-row';
    item.title = item.textContent = '底部对话';
    item.dataset.hintSummary = '摘要'.repeat(40);
    Object.assign(item.style, { position: 'fixed', right: '12px', bottom: '12px', zIndex: 9999, width: '190px', height: '34px' });
    document.body.append(item);
  });
  const bottom = page.locator('#bottom-row');
  await quiet(bottom);
  assert.equal(await bottom.getAttribute('title'), '底部对话');
  await bottom.evaluate(el => { el.dataset.hintHeading = el.title; });
  await bottom.hover();
  await check('底部对话');
  await checkPlacement(bottom, 'above');
  await leave();
  assert.deepEqual(errors, []);
  console.log('Rail placement, narrow fallback, duplicate suppression, clipped fields, icons and keyboard previews passed.');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
