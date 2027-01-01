// Long-thread navigation in an isolated desktop. Timings include the first painted frame.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop, launchTestDesktop, runPaletteCommand } from './fixtures/isolated-desktop.mjs';
import { composerValue } from './fixtures/composer-editor.mjs';
import { assertRoomEntry } from './fixtures/room-launch.mjs';

await mkdir('.qa', { recursive: true });
const out = await mkdtemp(path.resolve('.qa/thread-navigation-'));
const profile = await mkdtemp(path.join(out, 'profile-'));
const workspace = path.join(profile, 'Studio');
await mkdir(workspace);
const errors = [];
const startup = process.argv.includes('--dev') ? { timeout: 240000 } : {};
let app, page;
async function launch(startDesktop) {
  ({ app, page } = await startDesktop(workspace, profile, 1410, 940, {
    development: process.argv.includes('--dev'), extraArgs: ['--weave-qa-hidden'],
  }));
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor(startup);
}
try {
  await launch(launchProjectDesktop);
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
  // Two members share a display name, but have independent IDs, events and drafts.
  board.run('team', workspace, 2, '同名成员回放', '', 'ready', 'answered', 'orchestrator', now, now);
  db.prepare('INSERT INTO weave_team_collaboration_rooms(root_thread_id, created_at) VALUES(?,?)').run('team', now);
  turn('team', 1, '核对文档', '项目经理的记录');
  for (const [i, member] of ['north', 'south'].entries()) {
    board.run(member, workspace, 3 + i, '原始任务 ' + member, '', 'ready', 'answered', 'worker', now, now);
    db.prepare("UPDATE weave_team_threads SET parent_thread_id='team', engine_id='pi-studio' WHERE id=?").run(member);
    for (let n = 1; n <= 2; n++) turn(member, n, member + ' 的问题 ' + n, member + ' 的答复 ' + n, n - 1);
  }
  db.exec('COMMIT');
  db.close();
  const open = async (name, theme) => {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor(startup);
    await page.locator('.launch-screen').waitFor({ ...startup, state: 'hidden' });
    if (!await page.locator('.spatial-folder-open').count()) {
      await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
      await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
    }
    await page.locator('.spatial-folder-open').filter({ hasText: 'Studio' }).click();
    await page.locator('.spatial-board-card').filter({ hasText: name }).click();
    await page.locator('.t2-chat-feed').first().waitFor(startup);
  };

  await open('长会话定位', 'light');
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  assert.equal(await page.getByRole('tab', { name: '画板', exact: true }).count(), 0);
  const feed = page.locator('.t2-chat-feed');
  await feed.waitFor();
  const checkComposerEdge = async () => {
    const { gap, endPadding } = await feed.evaluate(el => {
      const composer = el.closest('.t2-chat-shell').querySelector('.weave-composer--chat');
      return {
        gap: composer.getBoundingClientRect().top - el.getBoundingClientRect().bottom,
        endPadding: parseFloat(getComputedStyle(el).paddingBottom),
      };
    });
    assert.ok(Math.abs(gap) < 1, 'The transcript should scroll up to the composer edge');
    assert.equal(endPadding, 24, 'Keep the space after the last turn inside the scroll area');
  };
  await checkComposerEdge();
  assert.equal(await feed.locator('.t2-msg-user').count(), count);
  assert.ok(await feed.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 2));
  const guide = page.getByRole('navigation', { name: '对话大纲', exact: true });
  assert.equal(await guide.count(), 1);
  assert.equal(await guide.locator('.outline-tick').count(), 20);
  const find = page.getByRole('dialog', { name: '对话大纲', exact: true });
  await page.keyboard.press('ControlOrMeta+f');
  assert.equal(await find.count(), 0);
  await guide.locator('.outline-tick[aria-label^="第 9 轮 ·"]').click();
  assert.equal(await page.getByRole('button', { name: /^(对话大纲|返回阅读位置)$/ }).count(), 0);
  assert.ok(await feed.locator('#turn-long9').evaluate(node => {
    const view = node.closest('.t2-chat-feed').getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    return rect.top < view.bottom && rect.bottom > view.top;
  }));
  const selected = feed.locator('.t2-msg-user-bubble').nth(11);
  await selected.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const disclosure = selected.locator('.user-text-toggle');
  const settleDisclosure = () => selected.locator('.user-text-viewport')
    .evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
  await disclosure.press('Enter');
  await settleDisclosure();
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
  await selected.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await page.waitForFunction(() => document.querySelector('.t2-jump-latest button'));
  await checkComposerEdge();
  const position = await feed.evaluate(el => el.scrollTop);
  assert.ok(position > 0);
  await disclosure.press('Space');
  await settleDisclosure();
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
  await page.locator('.t2-jump-latest button').click();
  await page.waitForFunction(() => {
    const feed = document.querySelector('.t2-chat-feed');
    return feed.scrollHeight - feed.clientHeight - feed.scrollTop < 2;
  });
  const rooms = page.locator('.spatial-boards-switch');
  const switcher = page.getByRole('dialog', { name: '搜索当前项目的工作空间' });
  await rooms.click();
  await switcher.getByRole('option').filter({ hasText: '同名成员回放' }).click();
  const roster = page.getByRole('navigation', { name: '团队', exact: true });
  const row = id => roster.locator('[data-thread-id="' + id + '"]');
  const active = id => row(id).and(page.locator('[aria-current=page]')).waitFor();
  await active('team');
  assert.deepEqual((await roster.locator('.collab-choose .collab-nav-name').allTextContents()).sort(), ['Weave 1', 'Weave 2']);
  await rooms.click();
  await switcher.waitFor();
  assert.equal(await switcher.getByRole('option').count(), 2);
  assert.doesNotMatch(await switcher.innerText(), /原始任务/);
  await page.keyboard.press('Escape');
  const pane = page.locator('.collab-pane:visible');
  const input = pane.getByRole('textbox', { name: /^给Weave [12]发消息$/ });
  const assertMember = async id => {
    await active(id);
    await pane.locator('#member-answer-' + id + '2a').waitFor();
    // Returning to a cached pane reveals its transcript first. The editor
    // becomes writable only after the new member snapshot is synchronized.
    await pane.locator('.weave-composer [contenteditable=true]').waitFor();
    assert.equal(await page.locator('.weave-composer [contenteditable=true]:visible').count(), 1);
    assert.equal(await guide.count(), 1);
    assert.equal(await guide.locator('.outline-tick').count(), 2);
    assert.equal(await rooms.innerText(), '同名成员回放');
  };
  for (const id of ['north', 'south']) {
    await row(id).click();
    await assertMember(id);
    assert.equal(await composerValue(input), '');
    await input.fill('草稿 ' + id);
  }
  await roster.evaluate(nav => {
    for (const id of ['north', 'south', 'north']) nav.querySelector('[data-thread-id="' + id + '"]').click();
  });
  await assertMember('north');
  assert.equal(await composerValue(input), '草稿 north');
  await page.keyboard.press('ControlOrMeta+f');
  assert.equal(await find.count(), 0);
  assert.equal(await composerValue(input), '草稿 north');
  const taskTab = page.getByRole('tab', { name: '任务看板', exact: true });
  await taskTab.click();
  await page.getByRole('region', { name: '任务看板', exact: true }).waitFor();
  assert.equal(await guide.count(), 0);
  assert.equal(await page.locator('.weave-composer:visible').count(), 0);
  await runPaletteCommand(page, '返回成员对话');
  await assertMember('north');
  assert.equal(await composerValue(input), '草稿 north');
  await row('south').click();
  await assertMember('south');
  assert.equal(await composerValue(input), '草稿 south');
  await runPaletteCommand(page, '收起左侧边栏');
  // The rail clips its still-mounted children. Their own bounding boxes
  // survive, but the collapsed controls must occupy no space or accept focus.
  await page.waitForFunction(() => {
    const rail = document.querySelector('.studio-sidebar[data-closed=true]');
    return rail?.getBoundingClientRect().width <= 1 && !!rail.querySelector('.studio-sidebar-inner[inert] .collab-nav');
  });
  assert.equal(await composerValue(input), '草稿 south');
  await runPaletteCommand(page, '展开左侧边栏');
  await page.locator('.studio-sidebar[data-closed=false] .studio-sidebar-inner:not([inert]) .collab-nav').waitFor();
  await assertMember('south');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('studio.workspace.view.team'))),
    { version: 1, rootId: 'team', memberId: 'south', view: 'member' });
  // Restart the application, not just the renderer. Restore the selected
  // member, never the other member's editor or an executable request.
  await app.close();
  // Entering the project list here would navigate away from the restored member.
  await launch(launchTestDesktop);
  await page.locator('.collab-nav [data-thread-id=south][aria-current=page]').waitFor();
  await page.locator('.collab-pane:visible #member-answer-south2a').waitFor();
  const details = await page.evaluate(() => Promise.all(['north','south'].map(id => window.piApi.teamThreadGet(id))));
  assert.deepEqual(details.map(d => d.events.map(e => e.id)),
    ['north','south'].map(id => [id + '1', id + '1a', id + '2', id + '2a']));
  // A saved pre-room member route has priority over the last visited member.
  const openSaved = async threadId => {
    await page.evaluate(({ cwd, threadId }) => localStorage.setItem('pi-studio:spatial-nav:v2',
      JSON.stringify({ level: 'board', cwd, threadId, tab: 'chat' })), { cwd: workspace, threadId });
    await page.reload();
    await page.locator('.spatial-shell').waitFor(startup);
  };
  await openSaved('north');
  await page.locator('.collab-nav [data-thread-id=north][aria-current=page]').waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('pi-studio:spatial-nav:v2')).threadId), 'team');
  await openSaved('deleted-member');
  // Missing member links resolve directly to the owning project.
  await page.getByRole('button', { name: '打开工作空间 同名成员回放', exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('pi-studio:spatial-nav:v2'))),
    { level: 'project', cwd: workspace });
  assert.equal(await page.locator('.spatial-board-card').count(), 2);
  await assertRoomEntry(page);
  assert.equal(await page.locator('.room-create').count(), 0);
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(errors);
  if (process.env.WEAVE_QA_SCREEN) await page?.screenshot({ path: path.join(out, 'failure.png'), scale: 'css' });
  throw error;
} finally {
  try { await app?.close(); }
  finally { await rm(process.env.WEAVE_QA_SCREEN ? profile : out, { recursive: true, force: true }); }
}
