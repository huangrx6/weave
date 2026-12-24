// Long-thread navigation in an isolated desktop. Timings include the first painted frame.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const out = path.resolve('.qa/thread-navigation');
await mkdir(out, { recursive: true });
const profile = await mkdtemp(path.join(out, 'profile-'));
const workspace = path.join(profile, 'Studio');
await mkdir(workspace);
const errors = [];
let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1410, 940, { development: process.argv.includes('--dev') }));
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
  const now = Date.now();
  db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
    .run(workspace, 'Studio', now, now);
  const board = db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  const event = db.prepare('INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,?,?,?,?,?,?,?)');
  function turn(thread, i, question, answer, parent, data = {}) {
    const id = thread + i;
    const from = { parentAnswerEventId: parent ? thread + parent + 'a' : null };
    event.run(id, thread, i * 2, 'user_message', question, JSON.stringify(from), 1, now + 2 * i);
    event.run(id + 'a', thread, i * 2 + 1, 'agent_turn', answer,
      JSON.stringify({ ...from, userEventId: id, ...data }), data.streaming ? 0 : 1, now + 2 * i + 1);
  }
  const add = (key, i, name, live = false) => board.run(key, workspace, i, name, name,
    live ? 'running' : 'ready', live ? 'running' : 'answered', 'standalone', now, now);
  const tool = (name, summary, id, status = 'done') => ({ kind: 'tool', id, name, summary, status });

  const count = 24;
  add('long', 1, '长会话定位');
  const paragraph = '两位成员同时提交后，个人状态和总任务状态需要保持一致。再次改派时要保留已有的成员。';
  for (let i = 1; i <= count; i++) {
    const steps = Array.from({ length: 36 }, (_, j) => tool(j % 2 ? 'read' : 'bash', 'src/task-' + j + '.ts', String(j)));
    turn('long', i, '## 第 ' + i + ' 轮复审\n\n' + paragraph.repeat(10),
      '## 复审结果\n\n' + paragraph + '\n\n### 具体变更\n\n- 核对状态\n- 保留人员\n- 任务汇总\n\n### 验证\n\n' + paragraph.repeat(i === count ? 52 : 6),
      i - 1, { steps });
  }
  db.exec('COMMIT');
  db.close();
  const open = async (name, theme) => {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    if (!await page.locator('.spatial-folder-open').count()) {
      await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
      await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
    }
    await page.locator('.spatial-folder-open').filter({ hasText: 'Studio' }).click();
    await page.locator('.spatial-board-card').filter({ hasText: name }).click();
    await page.locator('.t2-chat-feed').first().waitFor();
  };

  await open('长会话定位', 'light');
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const timings = [];
  const switchView = async (name, view) => {
    const elapsed = await page.evaluate(async ([name, view]) => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await frame();
      const start = performance.now();
      document.querySelector('.t2-thread-tabs [aria-label="' + name + '"]').click();
      while (!document.querySelector('.t2-thread-body[data-view="' + view + '"]')) {
        await frame();
        if (performance.now() - start > 5000) throw new Error('Tab switch timed out');
      }
      await frame();
      await frame();
      return Math.round(performance.now() - start);
    }, [name, view]);
    timings.push([view, elapsed]);
    assert.equal(await page.locator('.t2-thread-tabs [aria-selected=true]').getAttribute('aria-label'), name);
    assert.equal(await page.locator('.t2-chat-feed').isVisible(), view === 'chat' || view === 'board');
    assert.equal(await page.locator('.t2-chat-shell.is-board').isVisible(), view === 'board');
    await page.waitForTimeout(220);
  };
  await switchView('对话', 'chat');
  const feed = page.locator('.t2-chat-feed');
  await feed.waitFor();
  assert.equal(await feed.locator('.t2-msg-user').count(), count);
  const firstBubble = feed.locator('.t2-msg-user-bubble').first();
  const before = await firstBubble.elementHandle();
  assert.ok(await feed.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 2));
  for (let i = 0; i < 3; i++) {
    await switchView('画板', 'board');
    await switchView('对话', 'chat');
  }
  console.log('Tab switch ms', timings);
  assert.ok(await before.evaluate(el => el.isConnected), 'Chat history should survive a board visit');
  // With more than 20 prompts the leading cluster changes after a jump.
  const cluster = page.locator('.outline-tick.is-cluster').first();
  await cluster.focus();
  await page.locator('.outline-preview.is-cluster').waitFor();
  await cluster.press('ArrowRight');
  const clusterRows = page.locator('.outline-cluster-row');
  assert.ok(await clusterRows.first().evaluate(row => row === document.activeElement));
  await page.keyboard.press('ArrowDown');
  assert.ok(await clusterRows.nth(1).evaluate(row => row === document.activeElement));
  await page.keyboard.press('Escape');
  assert.ok(await cluster.evaluate(row => row === document.activeElement));
  await page.locator('.outline-preview').waitFor({ state: 'hidden' });
  await page.keyboard.press('ArrowRight');
  assert.ok(await clusterRows.first().evaluate(row => row === document.activeElement));
  await page.keyboard.press('ArrowLeft');
  assert.ok(await cluster.evaluate(row => row === document.activeElement));
  await page.keyboard.press('Escape');
  const firstDot = page.locator('.outline-tick.is-dot').first();
  const selectedLabel = await firstDot.getAttribute('aria-label');
  const selected = feed.locator('.t2-msg-user-bubble').nth(Number(selectedLabel.match(/\d+/)[0]) - 1);
  await firstDot.click();
  const highlight = feed.locator('.is-jump-highlight');
  await highlight.waitFor();
  const measured = await highlight.evaluate(el => {
    const row = el.closest('.t2-msg-user');
    const bubble = row.querySelector('.t2-msg-user-bubble');
    return { target: el.className, row: row.clientWidth, bubble: bubble.clientWidth, width: el.clientWidth };
  });
  console.log('Highlight', measured);
  assert.equal(measured.width, measured.bubble);
  assert.ok(measured.width < measured.row);
  await highlight.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.outline-tick.is-active').getAttribute('aria-label'), selectedLabel);
  assert.equal(await selected.evaluate(el => el.clientWidth), measured.width);
  const disclosure = selected.locator('.user-text-toggle');
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
  await disclosure.press('Enter');
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
  await page.getByRole('button', { name: '跳转到第 10 条提问' }).click();
  await highlight.waitFor();
  await page.getByRole('button', { name: '跳转到第 12 条提问' }).click();
  assert.equal(await highlight.count(), 1);
  assert.equal(await highlight.evaluate(el => el.closest('[data-chat-outline-idx]').dataset.chatOutlineIdx), '11');
  await highlight.waitFor({ state: 'detached' });
  const position = await feed.evaluate(el => el.scrollTop);
  assert.ok(position > 0);
  await switchView('画板', 'board');
  const rounds = feed.locator('.conversation-round');
  assert.equal(await rounds.count(), count);
  assert.equal(await rounds.locator('.t2-msg-user').count(), count);
  assert.equal(await rounds.locator('.t2-msg-agent').count(), count);
  assert.equal(await rounds.locator('.t2-msg-markdown h2').count(), count);
  if (process.env.WEAVE_QA_SCREEN) await page.screenshot({ path: path.join(out, 'rounds.png'), scale: 'css' });
  await switchView('对话', 'chat');
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
  assert.ok(Math.abs(await feed.evaluate(el => el.scrollTop) - position) < 2, 'Reading position should survive switching tabs');
  await disclosure.press('Space');
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
  await page.locator('.t2-jump-latest button').click();
  await page.waitForFunction(() => {
    const feed = document.querySelector('.t2-chat-feed');
    return feed.scrollHeight - feed.clientHeight - feed.scrollTop < 2;
  });
  await feed.getByRole('button', { name: '在画板中查看' }).last().click();
  await highlight.waitFor();
  const answer = feed.locator('.conversation-round .t2-msg-agent').last();
  assert.ok(await answer.evaluate(el => el.clientHeight > el.closest('.t2-chat-feed').clientHeight));
  await page.waitForFunction(() => {
    const feed = document.querySelector('.t2-chat-feed');
    const answer = Array.from(feed.querySelectorAll('.conversation-round .t2-msg-agent')).at(-1);
    const offset = answer.getBoundingClientRect().top - feed.getBoundingClientRect().top;
    return offset >= 0 && offset <= 24;
  }, null, { timeout: 3000 });
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(errors);
  await page?.screenshot({ path: path.join(out, 'failure.png'), scale: 'css' });
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
