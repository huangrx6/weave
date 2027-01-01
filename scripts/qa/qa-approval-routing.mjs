// Exercise the real approval queue, preload bridge and routes. No model or tool runs.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

await mkdir('.qa', { recursive: true });
const dir = await mkdtemp(resolve('.qa/approval-'));
const profile = join(dir, 'data');
const projects = ['Weave', 'Other'].map(name => join(dir, name));
let app, page;
try {
  await Promise.all(projects.map(path => mkdir(path)));
  process.env.CODEX_HOME = join(dir, 'codex');
  const development = process.argv.includes('--dev');
  ({ app, page } = await launchProjectDesktop(dir, profile, 1320, 860, {
    extraArgs: ['--weave-qa-hidden'], development,
  }));
  const viewport = await page.context().newCDPSession(page);
  await viewport.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const ready = async () => {
    await page.locator('.spatial-shell').waitFor({ timeout: development ? 240000 : 30000 });
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  };
  const pending = count => page.waitForFunction(async n =>
    (await window.piApi.pendingConfirmations()).length === n, count);
  const inbox = page.locator('dialog.needs-you-dialog');
  const openSource = async title => {
    await inbox.locator('.ny-row').filter({ hasText: title }).click();
    assert.doesNotMatch(await inbox.innerText(), /pnpm run check|iteration\.md/);
    await inbox.getByRole('button', { name: '打开对话', exact: true }).click();
    await inbox.waitFor({state:'hidden'});
  };
  const capture = async (name, locator) => {
    await page.mouse.move(0, 0);
    if (!process.env.WEAVE_QA_SCREEN) return;
    await mkdir('.qa/approval-routing', { recursive: true });
    await locator.screenshot({ path: '.qa/approval-routing/' + name + '.png', scale: 'css', animations: 'disabled' });
  };
  const misplaced = [];
  const checkLocated = async (locator, tall = false, via = 'inbox') => {
    // A retained member card may become visible before the refreshed snapshot
    // can accept the destination. Require the real handoff, then its stability.
    await locator.and(page.locator(':focus')).waitFor();
    const position = await locator.evaluate(async card => {
      // Check after follow-to-bottom observers and route layout have both run.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const feed = card.closest('.t2-chat-feed, .collab-pane-scroll, .temporary-scroll');
      const view = feed.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      return {
        top: box.top - view.top, bottom: view.bottom - box.bottom, taller: box.height > view.height,
        scrollable: feed.scrollHeight > feed.clientHeight, focused: card === document.activeElement,
        active: [document.activeElement.tagName, document.activeElement.className, document.activeElement.getAttribute('aria-label')],
      };
    });
    assert.equal(position.taller, tall, JSON.stringify(position));
    if (!position.focused || position.top < -1 || (tall ? position.top >= 32 : position.bottom < -1)) {
      misplaced.push({ via, target: locator.toString(), ...position });
    }
    return position;
  };
  await ready();
  const database = join(profile, 'studio.sqlite');
  const now = await seedSpatialPages(page, database, ...projects);
  // The request belongs to an older answer. Jumping to the feed's end would
  // appear to work in a one-turn conversation, but would hide this request.
  const history = new DatabaseSync(database);
  try {
    const add = history.prepare(`INSERT INTO weave_team_thread_events
      (id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,'live',?,?,?,'{}',1,?)`);
    for (let i = 2; i < 12; i++) {
      add.run('follow-q-' + i, i, 'user_message', '补充问题 ' + i, now + i * 100);
      add.run('follow-a-' + i, i, 'agent_turn', '已记录补充内容。', now + i * 100 + 1);
    }
  } finally { history.close(); }
  await app.evaluate(({ app, ipcMain }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { bindThreadExecution } = require('./electron/main/core/conversation-owner.cjs');
    const { requestPolicyConfirmation } = require('./electron/main/domains/permissions/index.cjs');
    // Only the temporary history lives in a separate Durable database.
    ipcMain.removeHandler('pi:temporary-read');
    ipcMain.handle('pi:temporary-read', (_, id) => id === 'panel-test' && {
      modelRef: 'fixture/quick', thinkingLevel: 'low',
      messages: [{ role: 'user', content: [{ type: 'text', text: '帮我核对迭代计划。' }], timestamp: Date.now() }],
    });
    globalThis.decisions = [];
    const release = bindThreadExecution('qa-native', 'live', 'live-a');
    void requestPolicyConfirmation({
      sessionId: 'qa-native', tool: 'bash', title: '允许执行检查命令？', message: '执行命令 · pnpm run check',
      explanation: '检查项目配置与类型声明。', rememberScopes: ['once', 'session'],
    }).then(result => { globalThis.decisions.push(['project', result.accepted]); release(); });
    void requestPolicyConfirmation({
      sessionId: '', tool: 'read', title: '允许读取迭代计划？', message: 'read → iteration.md', rememberScopes: ['once'],
      explanation: Array.from({ length: 42 }, (_, i) => '相关文件 ' + (i + 1) + ' · 只读访问').join('\n'),
    }, undefined, { temporaryConversationId: 10001 }).then(result => globalThis.decisions.push(['temporary', result.accepted]));
  });
  await pending(2);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  await pending(2);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send(
    'pi:notification-navigate', { kind: 'team', view: 'inbox' }));
  await inbox.waitFor();
  await inbox.locator('.ny-row').filter({hasText:'梳理工作区文档'}).click();
  await capture('inbox', inbox);
  await openSource('梳理工作区文档');
  const project = page.locator('.t2-chat-feed #turn-live-a .tool-confirm-card');
  if (development) await page.locator('.t2-chat-feed:visible').waitFor({ timeout: 240000 });
  assert.ok((await checkLocated(project)).scrollable);
  assert.match(await project.innerText(), /pnpm run check/);
  assert.equal(await page.locator('.tool-confirm-card:visible').count(), 1);
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(async () => (await window.piApi.pendingConfirmations()).length), 2);
  await page.keyboard.press('Tab');
  assert.ok(await project.evaluate(card => card.contains(document.activeElement)));
  await capture('project', project);
  await project.locator('.reply-card-action.is-danger').click();
  await pending(1);
  await project.waitFor({state:'hidden'});
  await page.locator('.spatial-inbox-btn').click();
  await openSource('梳理迭代计划');
  const temporary = page.locator('.temporary-scroll .tool-confirm-card');
  if (development) await page.locator('.temporary-scroll:visible').waitFor({ timeout: 240000 });
  await checkLocated(temporary, true);
  assert.match(await temporary.innerText(), /iteration\.md/);
  await temporary.locator('.reply-card-action.is-primary').click();
  await pending(0);
  await temporary.waitFor({state:'hidden'});
  assert.deepEqual(await app.evaluate(() => globalThis.decisions), [['project',false],['temporary',true]]);
  await page.locator('.spatial-inbox-btn').click();
  await openSource('选择数据更新策略');
  await checkLocated(page.locator('.t2-chat-feed #turn-choice.thread-decision'));
  // A team member needs approval while the user is reading the lead's reply.
  const db = new DatabaseSync(database);
  try {
    db.prepare("UPDATE weave_team_thread_events SET payload_json=? WHERE id='first'").run(JSON.stringify({launchMode:'plan'}));
    db.prepare("UPDATE weave_team_thread_events SET resolved=1 WHERE id='plan'").run();
    db.prepare("UPDATE weave_team_threads SET display_state='running',internal_substate='running' WHERE id='a'").run();
    db.prepare("UPDATE weave_team_threads SET parent_thread_id='a',kind='worker' WHERE id='live'").run();
    db.prepare("INSERT INTO weave_team_collaboration_rooms(root_thread_id, created_at) VALUES('a', ?)").run(now);
  } finally { db.close(); }
  // Direct SQL bypasses the notification the team service sends when a member joins.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send(
    'pi:team-state-changed', { kind: 'thread', id: 'a' }));
  await app.evaluate(({app}) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { bindThreadExecution } = require('./electron/main/core/conversation-owner.cjs');
    const { requestPolicyConfirmation } = require('./electron/main/domains/permissions/index.cjs');
    for (const [thread,answer] of [['a','reply'],['live','live-a']]) {
      const sessionId = 'qa-' + thread;
      const release = bindThreadExecution(sessionId, thread, answer);
      void requestPolicyConfirmation({
        sessionId, tool: 'read', title: '允许阅读项目说明？', message: 'read → ' + thread + '/README.md',
      }).then(() => release());
    }
  });
  await pending(2);
  await page.locator('.spatial-inbox-btn').click();
  await openSource('优化空间桌面的导航体验');
  const lead = page.locator('.t2-chat-feed #turn-reply .tool-confirm-card');
  await lead.waitFor();
  const roster = page.locator('.collab-nav');
  const pendingRow = roster.getByRole('button', { name: /· 待授权$/ });
  const leadRow = pendingRow.and(roster.locator('.collab-leader'));
  const memberRow = pendingRow.and(roster.locator('.collab-choose'));
  await leadRow.waitFor();
  await memberRow.waitFor();
  assert.equal(await roster.locator('.collab-nav-heading').first().innerText(), '团队');
  for (const row of [leadRow, memberRow]) {
    assert.doesNotMatch(await row.innerText(), /待授权/);
    await row.locator('.collab-nav-status svg').waitFor();
  }
  const leadDraft = page.getByRole('textbox', { name: '继续对话', exact: true });
  await leadDraft.fill('尚未发送的项目经理草稿');
  await page.locator('.spatial-inbox-btn').click();
  await openSource('梳理工作区文档');
  const member = page.locator('.collab-pane:visible .tool-confirm-card');
  assert.ok((await checkLocated(member)).scrollable);
  assert.ok(await member.evaluate(card => Boolean(card.closest('.t2-msg-agent'))));
  assert.match(await member.innerText(), /live\/README\.md/);
  assert.equal(await lead.isVisible(), false);
  await member.evaluate(card => {
    const feed = card.closest('.collab-pane-scroll');
    feed.scrollTop = feed.scrollHeight;
  });
  await leadRow.click();
  await lead.waitFor();
  assert.equal(await leadDraft.innerText(), '尚未发送的项目经理草稿');
  await memberRow.click();
  assert.ok((await checkLocated(member, false, 'roster')).scrollable);
  await leadRow.press('Enter');
  await checkLocated(lead, false, 'roster-keyboard');
  await memberRow.press('Enter');
  await checkLocated(member, false, 'roster-keyboard');
  const canvas = page.getByRole('tab', { name: '画板', exact: true });
  const space = page.getByRole('region', { name: '工作空间画板', exact: true });
  await canvas.click();
  await page.getByRole('tab', { name: '画板', exact: true, selected: true }).waitFor();
  await pending(2);
  await page.locator('.spatial-inbox-btn').click();
  await openSource('梳理工作区文档');
  await checkLocated(member, false, 'board-inbox');
  assert.match(await member.innerText(), /live\/README\.md/);
  assert.equal(await roster.locator('[aria-current=page]').getAttribute('data-thread-id'), 'live');
  await pending(2);
  await capture('member', page.locator('.spatial-shell'));
  await member.locator('.reply-card-action.is-danger').click();
  await pending(1);
  await memberRow.waitFor({ state: 'detached' });
  await leadRow.click();
  await checkLocated(lead);
  await lead.locator('.reply-card-action.is-danger').click();
  await pending(0);
  await leadRow.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  assert.deepEqual(misplaced, []);
  console.log('PASS · 并发授权、刷新恢复、通知进入收件箱、深层定位、超高卡片、键盘焦点、逐项响应、问题定位、项目经理与成员待办切换');
} catch (error) {
  console.error('Approval locations', await page?.locator('.tool-confirm-card').evaluateAll(cards =>
    cards.map(card => [card.closest('.conversation-reply')?.id, card.closest('[data-thread-feed]')?.dataset.threadFeed,
      card.offsetWidth, card.offsetHeight])).catch(() => []));
  console.error((await page?.locator('body').innerText().catch(() => ''))?.slice(-680));
  throw error;
} finally {
  await app?.close().catch(() => {});
  await rm(dir, { recursive: true, force: true });
}
