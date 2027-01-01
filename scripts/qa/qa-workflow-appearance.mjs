// Exercise the built renderer without connecting to a provider or running a real task.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

const output = resolve('.qa/workflow-appearance');
await mkdir(output, { recursive: true });
const dir = await mkdtemp(join(output, 'fixture-'));
const profile = join(dir, 'data');
const workspaces = ['Weave', '移动客户端', '知识库', '设计系统', '产品官网', '数据服务'].map(n => join(dir, n));
let app, page;
const errors = [];
try {
  await Promise.all(workspaces.map(path => mkdir(path)));
  process.env.CODEX_HOME = join(dir, 'codex');
  ({ app, page } = await launchProjectDesktop(dir, profile, 1380, 880));
  const database = join(profile, 'studio.sqlite');
  const capture = async (name, selector) => {
    await page.mouse.move(1, 1);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await page.waitForTimeout(400);
      const overflow = await page.locator(selector).evaluateAll(items =>
        items.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className));
      assert.deepEqual(overflow, [], name);
      if (name === 'answered') {
        assert.equal(await page.locator('.spatial-header .t2-thread-status-pill').count(), 0);
        // The answered fixture is ready for review. Its status lives in the agent summary.
        const summary = page.getByRole('button', { name: '摘要', exact: true });
        await summary.click();
        await page.locator('.thread-summary.is-summary:visible').getByText('待审阅', { exact: true }).waitFor();
        await summary.click();
        await page.locator('.rw-frame').waitFor({ state: 'hidden' });
      }
      if (name === 'project') {
        const status = page.locator('.spatial-board-status').filter({hasText: '待选择'});
        const tone = await status.first().evaluate(el => {
          const sample = document.createElement('span');
          sample.style.color = 'var(--warning)';
          el.append(sample);
          const colors = [getComputedStyle(el).color, getComputedStyle(sample).color];
          sample.remove();
          return colors;
        });
        assert.equal(tone[0], tone[1], name + ' status color in ' + theme);
      }
      await page.screenshot({ path: join(output, name + '-' + theme + '.png'), scale: 'css' });
    }
    console.log('checked', name);
  };
  const resize = (width, height) => app.evaluate(({BrowserWindow}, dims) =>
    BrowserWindow.getAllWindows()[0].setContentSize(...dims), [width, height]);
  const menu = async name => {
    await page.getByRole('button', { name: '切换空间' }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  page.on('pageerror', err => errors.push(err.message));
  const ready = () => page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.locator('.spatial-shell').waitFor();
  await ready();
  console.log(await app.evaluate(({BrowserWindow, nativeTheme}) => ({
    platform: process.platform, reduced: nativeTheme.prefersReducedTransparency,
    backing: BrowserWindow.getAllWindows()[0].getBackgroundColor(),
  })));
  await capture('empty', '.project-desk');
  const now = await seedSpatialPages(page, database, ...workspaces);
  const db = new DatabaseSync(database);
  try {
    db.prepare('UPDATE weave_workspaces SET name = ? WHERE cwd = ?').run('Weave', workspaces[0]);
    db.prepare('UPDATE weave_workspaces SET name = ? WHERE cwd = ?').run('移动客户端', workspaces[1]);
    const add = db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,?,?,?)');
    const board = db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at) VALUES(?,?,1,?,?,?,?,?,?,?)');
    const titles = ['检查移动端配对流程','整理插件开发指南','统一表单控件的间距','更新首页功能介绍','检查数据同步日志'];
    const notes = ['正在核对设备授权与连接状态。','已整理安装步骤和常见问题。','已统一输入框和确认按钮的高度。','已按使用场景分成三个部分。','已核对过去一周的同步记录。'];
    for (const [i, title] of titles.entries()) {
      const cwd = workspaces[i+1];
      if (i) add.run(cwd, cwd.split('/').at(-1), i+1, now, now);
      board.run('demo-'+i, cwd, title, notes[i], i ? 'ready' : 'running', i ? 'ready_for_review' : 'running', 'standalone', now, now - (i+1)*600000);
    }
  } finally { db.close(); }
  await page.reload();
  const card = page.locator('.spatial-folder-open').filter({ hasText: 'Weave' }).first();
  await card.waitFor();
  await ready();
  await page.waitForFunction(() => document.querySelectorAll('.spatial-folder-card').length >= 6);
  assert.equal(await page.locator('.spatial-folder-open img').count(), 0);
  await card.locator('[data-state=needs_you]').waitFor();
  assert.doesNotMatch(await card.textContent(), /选择数据更新策略|何时重建索引/);
  await capture('desk', '.project-desk,.spatial-folder-list,.spatial-folder-open');
  await card.hover();
  await card.locator('time').waitFor({ state: 'hidden' });
  await card.evaluate(button => {
    const folder = button.closest('.spatial-folder-card');
    // Capture the first frame of the actual mouse leave, before a short fade can finish.
    folder.addEventListener('mouseleave', () => {
      requestAnimationFrame(() => {
        const actions = folder.querySelectorAll('.spatial-folder-edit, .spatial-folder-delete');
        const hidden = [...actions].every(el => getComputedStyle(el).opacity === '0');
        button.dataset.qaClear = String(hidden && !!button.querySelector('time')?.offsetWidth);
      });
    }, { once: true });
  });
  await page.mouse.move(1, 1);
  await card.locator('time').waitFor();
  await page.waitForFunction(() => document.querySelector('.spatial-folder-open[data-qa-clear]'));
  assert.equal(await card.getAttribute('data-qa-clear'), 'true', 'actions must disappear before the timestamp returns');
  await card.click();
  const questionCard = page.locator('.spatial-board-card').filter({hasText:'选择数据更新策略'});
  await questionCard.waitFor();
  assert.match(await questionCard.innerText(), /何时重建索引/);
  await capture('project', '.project-gallery,.gallery-header,.spatial-board-grid');
  await resize(980, 660);
  await capture('narrow', '.project-gallery,.gallery-header,.spatial-board-grid');
  const input = page.locator('.gallery-search input');
  await input.fill('没有这条对话');
  await page.getByText('清除筛选', {exact: true}).click();
  await questionCard.click();
  await page.locator('.collab-leader[data-thread-id]').click();
  const decision = page.locator('.t2-chat-feed #turn-choice.thread-decision');
  await decision.waitFor();
  assert.equal(await page.locator('.weave-composer--chat:visible').count(), 0);
  const radio = decision.getByRole('radio').last();
  await radio.click();
  const field = decision.getByRole('textbox');
  await field.fill('自定义答复');
  assert.equal(await radio.getAttribute('aria-checked'), 'false');
  await field.fill('');
  assert.equal(await radio.getAttribute('aria-checked'), 'true');
  await capture('reply-narrow', '.t2-chat-feed .thread-decision,.t2-inbox-reply-row');
  await resize(1380, 880);
  await capture('reply', '.t2-chat-feed .thread-decision');
  await field.fill('保留旧索引');
  await app.evaluate(({ipcMain}, dbPath) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    ipcMain.removeHandler('pi:team-thread-reply-escalation');
    ipcMain.handle('pi:team-thread-reply-escalation', (_, thread, id, options) => {
      if (thread !== 'pick' || id !== 'choice' || !options.resume || options.reply !== '保留旧索引') throw new Error('错误的回复');
      const db = new DatabaseSync(dbPath);
      try {
        db.prepare('UPDATE weave_team_thread_events SET resolved=1, payload_json=? WHERE id=?').run(JSON.stringify(options), id);
        db.prepare('UPDATE weave_team_threads SET display_state=?, internal_substate=? WHERE id=?').run('ready','ready_for_review',thread);
      } finally { db.close(); }
    });
  }, database);
  await decision.getByRole('button', {name:'回复并继续'}).click();
  await page.locator('.weave-composer--chat').waitFor();
  await capture('answered', '.t2-chat-shell,.weave-composer--chat');
  await menu('聊天空间');
  await page.locator('.temporary-chat').waitFor();
  await capture('quick', '.temporary-chat');
  await menu('系统设置');
  await page.locator('[data-settings-page=appearance]').click();
  await page.locator('.theme-mode-picker').waitFor();
  await capture('appearance', '.theme-mode-picker');
  await menu('项目空间');
  await page.locator('.spatial-subnav').getByRole('button', {name: /全部项目/}).click();
  await card.waitFor();
  const rows = await page.evaluate(() => window.piApi.teamThreadsList(undefined, {includeSettled: true}));
  await app.evaluate(({ipcMain, BrowserWindow}, rows) => {
    ipcMain.removeHandler('pi:team-threads-list');
    ipcMain.handle('pi:team-threads-list', () => {
      if (!globalThis.__weaveReadOK) throw new Error('测试读取中断');
      return rows;
    });
    BrowserWindow.getAllWindows()[0].webContents.send('pi:team-state-changed', {kind:'thread'});
  }, rows);
  const warning = page.locator('.spatial-body .spatial-error[role=alert]');
  await warning.getByText(/仍显示上次的内容/).waitFor();
  assert.match(await card.innerText(), /个对话/);
  await page.reload();
  await ready();
  await warning.getByText(/工作空间读取失败/).waitFor();
  assert.match(await card.innerText(), /未同步/);
  assert.doesNotMatch(await card.innerText(), /暂无工作空间/);
  await app.evaluate(() => { globalThis.__weaveReadOK = true; });
  await warning.getByRole('button', { name:'重试' }).click();
  await warning.waitFor({state:'hidden'});
  assert.match(await card.innerText(), /个对话/);
  console.log('checked stale, unavailable, retry');
  assert.deepEqual(errors, []);
} catch (error) {
  await page?.screenshot({path: join(output, 'failure.png'), scale: 'css'}).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  await rm(dir, { recursive: true, force: true });
}
