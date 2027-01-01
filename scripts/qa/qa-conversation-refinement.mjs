/**
 * pnpm run qa:conversation after building the desktop renderer.
 * The spatial shell uses a project gallery, command palette and inline thread
 * titles. The old sidebar's pin, hover-prefetch and rename dialog no longer
 * exist. Completed project threads remain searchable. Archived temporary
 * conversations belong in their history drawer, outside global search.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { composerValue } from './fixtures/composer-editor.mjs';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const profile = await mkdtemp(path.join(root, 'conversation-refinement-'));
const alpha = path.join(profile, 'alpha');
const beta = path.join(profile, 'beta-docs');
const title = '精准目标 · 组件可读性审查';
const prompt = '请核对当前对话界面的可读性。';
const answer = '正文保持可读，详细记录可以按需展开。';
const note = '筛选和查看记录时，请保留这段草稿。';
const count = 125;
const activeDraft = '春季评审草稿';
const archivedDraft = '春季评审归档';
let app, db;

function seed() {
  const now = Date.now();
  const project = db.prepare('INSERT OR REPLACE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,?,?,?)');
  project.run(alpha, 'Alpha 项目', 0, now, now);
  project.run(beta, 'Beta 文档', 1, now, now);
  const board = db.prepare(`INSERT INTO weave_team_threads
    (id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,'standalone',?,?)`);
  for (let i = 1; i <= count; i++) {
    const at = now - i * 60_000;
    const [label, state, substate] = ({
      1: ['运行中的构建检查', 'running', 'running'],
      2: ['待确认的发布说明', 'needs_you', 'awaiting_answer'],
      123: ['已完成的文档清单', 'settled', 'archived'],
      124: [title, 'ready', 'ready_for_review'],
      125: ['跨项目文档核对', 'ready', 'ready_for_review'],
    })[i] ?? ['历史记录 ' + String(i).padStart(3, '0'), 'settled', 'merged'];
    board.run('qa-' + i, i === count ? beta : alpha, i, label, i === 124 ? prompt : label, state, substate, at, at);
  }
  db.prepare("INSERT INTO weave_team_collaboration_rooms(root_thread_id,created_at) VALUES('qa-124',?)").run(now);
  const message = db.prepare(`INSERT INTO weave_team_thread_events
    (id,thread_id,turn_no,kind,content,payload_json,resolved,created_at)
    VALUES(?,'qa-124',1,?,?,'{}',1,?)`);
  message.run('qa-question', 'user_message', prompt, now - 124 * 60_000 - 1000);
  message.run('qa-answer', 'agent_turn', answer, now - 124 * 60_000);
  const scratch = db.prepare(`INSERT INTO weave_temporary_chats
    (id,durable_id,title,created_at,updated_at,model_ref,thinking_level,archived)
    VALUES(?,?,?,?,?,'fixture/quick','low',?)`);
  scratch.run('active', 10001, activeDraft, now, now, 0);
  scratch.run('archived', 10002, archivedDraft, now, now, 1);
}

try {
  await mkdir(alpha);
  await mkdir(beta);
  const desktop = await launchProjectDesktop(alpha, profile, 1440, 920, { extraArgs: ['--weave-qa-hidden'] });
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  const viewport = await page.context().newCDPSession(page);
  await viewport.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  seed();
  await page.evaluate(() => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'desktop' })));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const button = name => page.getByRole('button', { name, exact: true });
  const key = value => page.keyboard.press(value);
  const focused = async el => assert.ok(await el.evaluate(node => node === document.activeElement));
  const openAlpha = () => page.locator('.spatial-folder-open').filter({ hasText: 'Alpha 项目' }).click();
  const switchSpace = async name => {
    await page.getByRole('button', { name: /^切换空间/ }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  };
  const panel = page.locator('dialog.command-palette');
  const input = panel.getByRole('combobox');
  const rows = panel.locator('.command-palette-title');
  const selected = panel.locator('[aria-selected=true] .command-palette-title');
  const searchPalette = async query => {
    await key('ControlOrMeta+k');
    await input.fill(query);
  };
  await openAlpha();
  const cards = page.locator('.spatial-board-card');
  const titles = cards.locator('.gallery-caption strong');
  const search = page.getByRole('searchbox', { name: '搜索工作空间' });
  const draft = page.getByRole('textbox', { name: '继续对话', exact: true });
  const openRoom = async name => {
    await button('打开工作空间 ' + name).click();
    await draft.waitFor();
    assert.equal(await page.locator('.collab-leader').getAttribute('aria-current'), 'page');
  };
  const returnToGallery = async () => {
    await page.locator('.spatial-boards-switch').click();
    await button('返回项目').click();
    await search.waitFor();
  };
  const filter = page.getByRole('button', { name: /^筛选工作空间状态/ });
  const choose = async name => {
    await filter.click();
    await page.getByRole('option', { name }).click();
  };
  await cards.nth(count - 2).waitFor({ state: 'attached' });
  assert.equal(await cards.count(), count - 1);
  assert.ok(await cards.evaluateAll(list => list.every(el => el.scrollWidth <= el.clientWidth + 1)));
  await openRoom(title);
  await draft.fill(note);
  await returnToGallery();
  for (const term of ['精准目标', '界面的可读性', '#124']) {
    await search.fill(term);
    assert.deepEqual(await titles.allTextContents(), [title], term);
  }
  await search.fill('跨项目文档核对');
  await button('清除筛选').click();
  await focused(search);
  assert.equal(await search.inputValue(), '');
  await choose(/^进行中 1$/);
  assert.deepEqual(await titles.allTextContents(), ['运行中的构建检查']);
  assert.equal(await cards.getAttribute('data-card-state'), 'running');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const glyph = cards.locator('.spatial-board-status .live-glyph');
  await glyph.waitFor();
  assert.equal(await glyph.evaluate(el => el.getAnimations({ subtree: true })
    .filter(animation => animation.playState === 'running').length), 0);
  await search.fill('精准目标');
  await page.getByText('没有匹配的工作空间或对话', { exact: true }).waitFor();
  assert.equal(await cards.count(), 0);
  await button('清除筛选').click();
  assert.equal(await cards.count(), count - 1);
  await choose(/^已完成 121$/);
  assert.equal(await cards.count(), 121);
  await search.fill('已完成的文档清单');
  assert.deepEqual(await titles.allTextContents(), ['已完成的文档清单']);
  await search.fill('');
  await choose('全部状态');
  await filter.press('Enter');
  await page.getByRole('option', { name: '全部状态' }).waitFor();
  await key('ArrowDown');
  await key('Escape');
  await focused(filter);
  assert.equal(await cards.count(), count - 1);
  await openRoom(title);
  assert.equal(await composerValue(draft), note);
  await returnToGallery();
  console.log('Gallery search, status intersections, reset, keyboard focus and draft passed.');

  await searchPalette('历史记录');
  await input.press('Tab');
  assert.equal(await panel.locator('[data-scope="boards"]').getAttribute('aria-pressed'), 'true');
  assert.ok(await rows.count() >= 2);
  await input.press('End');
  assert.equal(await selected.textContent(), await rows.last().textContent());
  await input.press('ArrowDown');
  assert.equal(await selected.textContent(), await rows.first().textContent());
  await input.press('ArrowUp');
  assert.equal(await selected.textContent(), await rows.last().textContent());
  await input.press('Home');
  assert.equal(await selected.textContent(), await rows.first().textContent());
  for (const term of ['Beta 文档', beta]) {
    await input.fill(term);
    assert.deepEqual(await rows.allTextContents(), ['跨项目文档核对'], term);
  }
  await input.fill('精准目标');
  assert.equal(await selected.textContent(), title);
  await input.press('Enter');
  const reply = page.locator('#turn-qa-answer .t2-msg-markdown');
  await reply.waitFor();
  assert.equal(await reply.innerText(), answer);
  assert.equal(await page.locator('#turn-qa-question .conversation-prompt').innerText(), prompt);
  console.log('Command palette keyboard navigation and cross-project name/path search passed.');

  const more = button('更多线程操作');
  const menu = page.getByRole('menu', { name: '工作空间操作', exact: true });
  await more.press('Enter');
  await menu.waitFor();
  await key('Escape');
  await menu.waitFor({ state: 'hidden' });
  await focused(more);
  const editor = page.getByRole('textbox', { name: '编辑工作空间名称' });
  const savedTitle = () => db.prepare("SELECT title FROM weave_team_threads WHERE id='qa-124'").get().title;
  for (const commit of [false, true]) {
    await more.press('Space');
    await menu.getByRole('menuitem', { name: '重命名工作空间', exact: true }).click();
    await editor.fill('已复核的阅读体验');
    await editor.press(commit ? 'Enter' : 'Escape');
    await editor.waitFor({ state: 'detached' });
    if (commit) await page.getByText('已复核的阅读体验', { exact: true }).first().waitFor();
    assert.equal(savedTitle(), commit ? '已复核的阅读体验' : title);
  }
  await switchSpace('项目空间');
  await openAlpha();
  await openRoom('已复核的阅读体验');
  assert.equal(await composerValue(draft), note);
  await returnToGallery();
  assert.equal(await cards.count(), count - 1);
  console.log('Conversation open, menu Escape, inline rename cancellation and persistence passed.');

  await switchSpace('聊天空间');
  const history = page.locator('.temp-history-row-shell .session-title');
  await history.filter({ hasText: activeDraft }).waitFor();
  assert.deepEqual(await history.allTextContents(), [activeDraft]);
  await page.getByRole('button', { name: /^已归档/ }).click();
  await page.getByText(archivedDraft, { exact: true }).waitFor();
  assert.deepEqual(await history.allTextContents(), [activeDraft, archivedDraft]);
  await searchPalette('春季评审');
  assert.deepEqual(await rows.allTextContents(), [activeDraft]);
  await key('Escape');
  await panel.waitFor({ state: 'hidden' });
  const scratch = page.getByRole('textbox', { name: '聊天消息' });
  await scratch.fill(note);
  await switchSpace('系统设置');
  await page.locator('.spatial-settings-page').waitFor();
  // Settings now uses the global command palette. Clearing its input retains
  // focus, and Escape closes the overlay before leaving the settings page.
  await searchPalette('模型配置');
  await panel.locator('[data-scope="settings"]').click();
  await rows.filter({ hasText: '模型配置' }).first().waitFor();
  await panel.getByRole('button', { name: '清空搜索', exact: true }).click();
  assert.equal(await input.inputValue(), '');
  await focused(input);
  await key('Escape');
  await panel.waitFor({ state: 'hidden' });
  await page.locator('.spatial-settings-page').waitFor();
  await key('Escape');
  await scratch.waitFor();
  assert.equal(await composerValue(scratch), note);
  assert.deepEqual(errors, []);
  console.log('Conversation QA passed for ' + count + ' threads, archived draft exclusion and settings return.');
} finally {
  db?.close();
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
