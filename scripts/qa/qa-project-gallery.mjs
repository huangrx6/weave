import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { assertRoomEntry } from './fixtures/room-launch.mjs';

const screenshots = !process.argv.includes('--no-capture');
const development = process.argv.includes('--dev');
const output = path.resolve(screenshots ? '.qa/gallery' : '.qa');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'project-gallery-'));
const cwd = path.join(profile, 'weave');
let app, page, db;
try {
  await mkdir(cwd);
  await writeFile(path.join(cwd, 'README.md'), '# Weave\n');
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1585, 992, {
    extraArgs: ['--weave-qa-hidden'], development,
  }));
} catch (error) {
  await rm(profile, { recursive: true, force: true });
  throw error;
}
const errors = [];
page.on('pageerror', e => errors.push(e.message));
if (!development) page.setDefaultTimeout(7000);
const shot = async name => {
  await page.waitForTimeout(450);
  if (screenshots) await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
};
const cards = page.locator('.spatial-board-card');
const button = name => page.getByRole('button', { name, exact: true });
const create = button('新建工作空间');
const room = page.getByRole('dialog', { name: '新建工作空间', exact: true });
const roomName = room.getByRole('textbox', { name: '工作空间名称', exact: true });
const header = page.locator('.gallery-header');
const background = () => page.locator('.project-gallery').evaluate(gallery => {
  const scroll = gallery.querySelector('.gallery-scroll');
  const positions = ['.gallery-header', '.gallery-scroll', '.spatial-board-grid', '.spatial-board-card'].map(selector => {
    const { x, y, width, height } = gallery.querySelector(selector).getBoundingClientRect();
    return [x, y, width, height];
  });
  return [scroll.scrollTop, ...positions];
});
const checkModal = async (modal, before) => {
  const box = await modal.evaluate(async dialog => {
    const panel = dialog.querySelector('.detail-dialog');
    await Promise.allSettled([...dialog.getAnimations(), ...panel.getAnimations()]
      .filter(animation => animation.effect.getTiming().iterations === 1).map(animation => animation.finished));
    const { x, y, width, height } = panel.getBoundingClientRect();
    return {
      dx: x * 2 + width - innerWidth, dy: y * 2 + height - innerHeight,
      x, y, overflow: panel.scrollWidth - panel.clientWidth, modal: dialog.matches(':modal'),
    };
  });
  assert.ok(box.modal && Math.abs(box.dx) <= 2 && Math.abs(box.dy) <= 2, JSON.stringify(box));
  assert.ok(box.x >= 12 && box.y >= 12 && box.overflow <= 1, JSON.stringify(box));
  assert.deepEqual(await background(), before, 'The grid and scroll position must stay fixed under a modal');
};
const openRoom = async () => {
  const before = await background();
  await create.click();
  await roomName.and(page.locator(':focus')).waitFor();
  await checkModal(room, before);
  await room.locator('.room-picker-list[aria-busy=false]').waitFor();
  const focusCycle = await room.locator('button:enabled, input:enabled').count();
  for (const direction of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < focusCycle; i++) {
      await page.keyboard.press(direction);
      assert.ok(await room.evaluate(dialog => dialog.contains(document.activeElement)), 'Focus escaped the room form');
    }
    assert.ok(await roomName.evaluate(input => input === document.activeElement));
  }
  return before;
};
const dismiss = async (modal, trigger, before) => {
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  await trigger.and(page.locator(':focus')).waitFor();
  assert.deepEqual(await background(), before);
};
const open = async () => {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.spatial-shell').waitFor({ timeout: development ? 240000 : 25000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    Object.assign(document.documentElement.dataset, { theme: 'dark', reducedMotion: 'false' });
  });
  await page.locator('.spatial-folder-open').first().click();
  await assertRoomEntry(page);
  assert.equal(await room.count(), 0, 'Opening a project must not start workspace creation');
  await page.mouse.move(2, 2);
};
try {
  await page.locator('.spatial-shell').waitFor({ timeout: development ? 240000 : 25000 });
  const viewport = await page.context().newCDPSession(page);
  await viewport.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const resize = (width, height) => viewport.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await resize(1585, 992);
  await page.evaluate(() => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'desktop' })));
  db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  db.prepare('INSERT OR REPLACE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
    .run(cwd, 'weave', Date.now(), Date.now());
  const insert = db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at,parent_thread_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
  const add = (i, title, description, state, sub, minutes, parent = null) => {
    const at = Date.now() - minutes * 60000;
    insert.run('b' + i, cwd, i, title, description, state, sub, 'standalone', at, at, parent);
  };
  const markRoom = (id, branch, engineId, files = 0, added = 0, removed = 0) => {
    db.prepare('INSERT INTO weave_team_collaboration_rooms(root_thread_id, created_at) VALUES(?,?)').run(id, Date.now());
    db.prepare('UPDATE weave_team_threads SET branch_name=?, engine_id=?, changed_files=?, added_lines=?, removed_lines=? WHERE id=?')
      .run(branch, engineId, files, added, removed, id);
  };
  await open();
  await page.getByRole('region', { name: '空白项目' }).waitFor();
  assert.equal(await create.count(), 1);
  assert.equal(await header.getByRole('button', { name: /^新建/ }).count(), 1);
  await shot('empty');
  await button('返回项目空间').click();
  await page.locator('.spatial-folder-open').first().waitFor();
  add(1, '空间切换动效', '正在调整缩放曲线，减少项目切换时的跳动。', 'running', 'working', 8);
  markRoom('b1', 'feat/space-motion', 'codex', 4, 128, 36);
  await open();
  await cards.first().waitFor();
  await shot('single');
  const single = await cards.first().boundingBox();
  const bar = await header.boundingBox();
  const home = page.getByRole('navigation', { name: '空间导航' }).getByRole('button', { name: '返回项目空间' });
  const identity = page.locator('.gallery-identity');
  assert.equal(await identity.locator('img').count(), 0, 'No decorative cover for a new project');
  assert.ok(Math.abs((await identity.locator('h1').boundingBox()).x - bar.x) < 1);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await home.hover();
  await shot('single-back-hover');
  assert.deepEqual(await cards.first().boundingBox(), single);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  assert.ok(single.width < bar.width / 3 && Math.abs(single.x - bar.x) < 1, 'A lone workspace keeps its grid slot');
  assert.equal(await cards.first().locator('.gallery-caption strong').innerText(), '空间切换动效');
  assert.match(await cards.first().locator('.gallery-snippet').innerText(), /缩放曲线/);
  const initial = await openRoom();
  await roomName.fill('正在选词');
  await roomName.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  assert.ok(await roomName.isVisible(), 'IME confirmation must not create a workspace');
  await roomName.fill('   ');
  await button('创建并进入').click();
  await page.getByRole('alert').filter({ hasText: '请输入工作空间名称' }).waitFor();
  assert.equal(await roomName.getAttribute('aria-invalid'), 'true');
  assert.equal(await cards.count(), 1);
  await shot('single-expanded');
  await dismiss(room, create, initial);
  await home.focus();
  await page.keyboard.press('Enter');
  await page.locator('.spatial-folder-open').first().waitFor();
  add(2, '密钥迁移校验', '等待确认旧版配置中的密钥引用是否需要保留。', 'needs_you', 'awaiting_answer', 22);
  markRoom('b2', 'fix/keychain', 'claude-code');
  add(3, '画板缩略图', '已补齐缩略图缓存，分支预览和回归检查均已就绪。', 'ready', 'ready_for_review', 65);
  markRoom('b3', 'feat/canvas-preview', 'pi-studio', 3, 92, 14);
  add(4, '使用量统计', '每日趋势图已完成，支持按来源筛选。', 'settled', 'archived', 1500);
  add(32, '产品体验优化', '', 'ready', 'draft', 130);
  markRoom('b32', '', 'opencode');
  const longTitle = '多智能体协同工作中会话上下文复用、进度同步与异常恢复的回归测试';
  const longBranch = 'feature/agent-runtime/conversation-context-reuse-and-recovery-across-multiple-rooms';
  add(33, longTitle, '已验证任务重试和成员复用，下一步检查应用重启后的状态恢复。', 'ready', 'answered', 375);
  // Ready workspaces with changed files are projected as awaiting review.
  // Keep the long-title fixture idle and cover pending changes on b3.
  markRoom('b33', longBranch, 'codex');
  for (const n of [34, 35]) add(n, '已加入成员 ' + n, '', 'ready', 'waiting_task', 72, 'b3');
  const total = 6;
  await page.evaluate(() => window.piApi.teamSaveBot({ name: '文档负责人', engineId: 'pi-studio', roleKind: 'lead' }));
  const members = await page.evaluate(() => Promise.all(['产品经理', '界面设计师'].map(name =>
    window.piApi.teamSaveBot({ name, engineId: 'pi-studio', roleKind: 'worker' }))));
  const assign = db.prepare('UPDATE weave_team_threads SET bot_preset_id=? WHERE id=?');
  assign.run(members[0].id, 'b34');
  assign.run(members[1].id, 'b35');
  await open();
  await cards.first().waitFor();
  await shot('gallery');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await shot('gallery-light');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await assertRoomEntry(page);
    const before = await openRoom();
    await roomName.fill('优化');
    assert.ok(await button('创建并进入').isEnabled());
    await shot('expanded-mode-' + theme);
    const leader = room.getByRole('button', { name: /^选择项目经理/ });
    await leader.click();
    const entries = page.getByRole('option');
    await entries.filter({ hasText: '文档负责人' }).waitFor();
    assert.ok(await entries.evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1)));
    await page.keyboard.press('ArrowDown');
    await shot('room-leader-' + theme);
    await page.keyboard.press('Escape');
    await entries.first().waitFor({ state: 'hidden' });
    assert.ok(await leader.evaluate(el => el === document.activeElement));
    assert.equal(await roomName.inputValue(), '优化');
    await checkModal(room, before);
    await dismiss(room, create, before);

    const remove = button('删除工作空间 ' + longTitle);
    await button('打开工作空间 ' + longTitle).hover();
    const gallery = await background();
    await remove.click();
    const deletion = page.getByRole('alertdialog', { name: '永久删除工作空间「' + longTitle + '」？' });
    await deletion.getByRole('button', { name: '取消' }).and(page.locator(':focus')).waitFor();
    const layout = await deletion.evaluate(dialog => {
      const title = dialog.querySelector('h2');
      const message = document.getElementById(dialog.getAttribute('aria-describedby'));
      const footer = dialog.querySelector('footer');
      return {
        aligned: title.getBoundingClientRect().left === message.getBoundingClientRect().left,
        wrapped: title.offsetHeight > parseFloat(getComputedStyle(title).lineHeight),
        clipped: [title, message, footer].some(el => el.scrollWidth > el.clientWidth + 1),
        divider: getComputedStyle(footer).borderTopWidth,
      };
    });
    assert.deepEqual(layout, { aligned: true, wrapped: true, clipped: false, divider: '0px' });
    await shot('delete-workspace-' + theme);
    await dismiss(deletion, remove, gallery);
  }
  console.log('Board title, summary and status', await cards.first().locator('.gallery-caption').evaluate(el =>
    Array.from(el.children, item => [getComputedStyle(item).fontSize, getComputedStyle(item).fontWeight])));
  assert.equal(await cards.count(), total);
  assert.equal(await page.getByRole('button', { name: /^打开工作空间 / }).count(), total - 1);
  assert.equal(await page.getByRole('button', { name: /^打开对话 / }).count(), 1);
  const longCard = button('打开工作空间 ' + longTitle);
  assert.equal(await longCard.locator('.spatial-board-status').count(), 0, 'Idle rooms keep the title line clear');
  assert.ok((await longCard.getAttribute('aria-description')).includes('空闲'));
  await longCard.locator('.gallery-snippet').hover();
  await page.getByRole('tooltip').filter({ hasText: longBranch }).waitFor();
  await page.mouse.move(2, 2);
  assert.equal(await longCard.locator('.gallery-caption strong').textContent(), longTitle);
  assert.equal(await cards.locator('.gallery-lead').count(), total);
  const trio = button('打开工作空间 画板缩略图');
  assert.match(await trio.locator('.spatial-board-status').innerText(), /待审阅/);
  assert.deepEqual(await trio.locator('.spatial-diff-stat > span').allTextContents(), ['+92', '−14']);
  assert.equal(await trio.locator('.gallery-lead .team-bot-avatar').count(), 3);
  assert.equal(await trio.locator('.gallery-count').count(), 0);
  await trio.locator('.gallery-lead').hover();
  await page.getByRole('tooltip').filter({ hasText: /产品经理、界面设计师/ }).waitFor();
  await page.mouse.move(2, 2);
  assert.equal(await cards.filter({ hasText: '已加入成员' }).count(), 0);
  const checkCard = async item => {
    const aligned = await item.evaluate(card => {
      const box = selector => card.querySelector(selector).getBoundingClientRect();
      const icon = box('.gallery-lead');
      const label = box('.gallery-executor, .gallery-count');
      const title = box('.gallery-title');
      const summary = box('.gallery-snippet');
      return title.bottom <= summary.top && summary.bottom <= icon.top &&
        Math.abs(title.left - summary.left) < 1 && icon.right <= label.left && label.width > 0 &&
        Math.abs((icon.top + icon.height / 2) - (label.top + label.height / 2)) < 1;
    });
    assert.ok(aligned, 'Title and preview precede the single aligned team row');
  };
  const checkExecutorNames = async () => {
    // Unassigned workspace leads use the shared manager label. The archived
    // standalone conversation still shows its engine.
    for (const [name, count] of [['项目经理', 4], ['Weave', 1]]) {
      const labels = cards.locator('.gallery-executor').filter({ hasText: name });
      assert.equal(await labels.count(), count);
      assert.ok(await labels.evaluateAll(nodes => nodes.every(node =>
        node.clientWidth > 0 && node.scrollWidth <= node.clientWidth + 1)), 'Branch name crowded out ' + name);
    }
  };
  const gridColumns = async () => {
    const cells = await cards.evaluateAll(elements => elements.map(el => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return { left, top, right, bottom };
    }));
    const columns = cells.filter(cell => cell.top === cells[0].top).length;
    for (const [i, cell] of cells.entries()) {
      if (i % columns) assert.ok(cells[i - 1].right < cell.left, 'Cards overlap in a row');
      if (i >= columns) {
        assert.ok(cells[i - columns].bottom < cell.top, 'Rows overlap');
        assert.equal(cells[i - columns].left, cell.left, 'Columns do not align');
      }
    }
    return columns;
  };
  const checkLayout = async () => {
    const first = await cards.first().boundingBox();
    assert.equal(await page.locator('.studio-sidebar[data-rail=projects]').count(), 1);
    const toolbar = await header.boundingBox();
    assert.ok(toolbar.y + toolbar.height < first.y);
    await assertRoomEntry(page);
    const box = await create.boundingBox();
    assert.ok(box.x >= toolbar.x - 1 && box.x + box.width <= toolbar.x + toolbar.width + 1);
    assert.ok(box.y + box.height <= first.y);
    assert.ok(first.height < first.width && Math.abs(first.x - toolbar.x) < 1);
    assert.equal(await gridColumns(), 3);
    await checkExecutorNames();
    await checkCard(longCard);
    assert.ok(await cards.evaluateAll(items => items.every(el =>
      [el, el.querySelector('.spatial-board-open')].every(node =>
        node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1))));
    assert.ok(await longCard.evaluate(el => {
      const box = el.getBoundingClientRect();
      return [...el.querySelectorAll('.gallery-context, strong, .gallery-snippet')].every(node => {
        const field = node.getBoundingClientRect();
        return field.width > 0 && field.left >= box.left && field.right <= box.right && field.bottom <= box.bottom;
      });
    }), 'Long names and branch metadata stay inside the card');
    assert.ok(await page.locator('.project-gallery header').evaluate(el => el.scrollWidth <= el.clientWidth));
  };
  await checkLayout();
  await resize(1290, 810);
  await shot('laptop');
  await checkLayout();
  await resize(1585, 992);
  const nested = await openRoom();
  await roomName.fill('测试草稿内容');
  const invited = room.getByRole('checkbox', { name: '界面设计师', exact: true });
  await invited.click();
  const createBot = room.getByRole('button', { name: '新建 Bot', exact: true });
  await createBot.click();
  const roleEditor = page.getByRole('dialog', { name: '新建 Bot', exact: true });
  await roleEditor.waitFor();
  assert.equal(await room.count(), 0);
  assert.equal(await page.locator('.agents-roles-toolbar [role=tab]').filter({ hasText: /^Bot$/ }).getAttribute('aria-selected'), 'true');
  await page.keyboard.press('Escape');
  await roleEditor.waitFor({ state: 'hidden' });
  await createBot.and(page.locator(':focus')).waitFor({ timeout: 7000 });
  assert.equal(await roomName.inputValue(), '测试草稿内容');
  assert.equal(await invited.getAttribute('aria-checked'), 'true');
  await checkModal(room, nested);
  await dismiss(room, create, nested);
  console.log('Project Bot settings returned to the room draft and restored focus');
  const search = page.getByRole('searchbox', { name: '搜索工作空间' });
  await search.fill('context-reuse');
  assert.equal(await cards.count(), 1);
  assert.ok(await longCard.isVisible());
  assert.ok(Math.abs((await cards.first().boundingBox()).width - single.width) < 1, 'Filtering keeps the card width');
  await longCard.focus();
  await page.keyboard.press('Tab');
  assert.ok(await cards.first().locator('.spatial-board-delete').evaluate(el =>
    el === document.activeElement && getComputedStyle(el.parentElement).opacity === '1'), 'Tab reveals the delete action');
  await search.fill('曲线');
  assert.equal(await cards.count(), 1);
  await search.fill('missing');
  const empty = page.locator('.spatial-filter-empty');
  await empty.getByText('没有匹配的工作空间或对话').waitFor();
  assert.equal(await empty.locator('img').count(), 0);
  await shot('search-empty');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await shot('search-empty-light');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await empty.getByRole('button', { name: '清除筛选' }).click();
  assert.equal(await search.inputValue(), '');
  assert.ok(await search.evaluate(node => node === document.activeElement));
  await page.getByRole('button', { name: /^筛选工作空间状态，/ }).click();
  await page.getByRole('option', { name: /待处理/ }).click();
  assert.equal(await cards.count(), 1);
  await page.getByRole('button', { name: /^筛选工作空间状态，/ }).click();
  await page.getByRole('option', { name: '全部状态' }).click();
  await page.getByRole('button', { name: /^工作空间排序，/ }).click();
  await page.getByRole('option', { name: '最早更新' }).click();
  assert.match(await cards.first().innerText(), /使用量统计/);
  await cards.first().hover();
  await button('删除对话 使用量统计').click({ timeout: 2200 });
  await button('取消').click();
  assert.equal(await cards.count(), total);
  await cards.first().dragTo(cards.last());
  await page.waitForTimeout(400);
  assert.match(await cards.last().innerText(), /使用量统计/);
  const manual = await cards.locator('.gallery-caption strong').allTextContents();
  await button('返回项目空间').click();
  await page.locator('.spatial-folder-open').first().waitFor();
  for (let n = 31; n >= 5; n--) add(n, '工作区变更记录'.repeat(6), '检查每次同步的变更', 'settled', 'merged', n, n < 9 ? 'b9' : null);
  db.prepare('INSERT INTO weave_team_collaboration_rooms(root_thread_id, created_at) VALUES(?,?)').run('b9', Date.now());
  // Three unrelated roots sharing a title must retain their own targets.
  // auto_advance alone does not confer delivery authority.
  db.prepare("UPDATE weave_team_threads SET title='变更核对' WHERE id IN ('b10', 'b11', 'b12')").run();
  db.prepare("UPDATE weave_team_threads SET kind='orchestrator', auto_advance=1 WHERE id='b10'").run();
  db.prepare("UPDATE weave_team_threads SET execution_host_id='offline-host', description='', branch_name=?, changed_files=128, added_lines=128235, removed_lines=23215 WHERE id='b11'").run(longBranch);
  add(36, '待授权成员', '', 'needs_you', 'awaiting_permission', 8, 'b32');
  assign.run(members[0].id, 'b36');
  db.close();
  await open();
  await cards.first().waitFor();
  await shot('many');
  assert.equal(await cards.count(), total + 23);
  assert.equal(await button('打开工作空间 产品体验优化').locator('.gallery-snippet').textContent(), '产品经理 · 待授权');
  for (const kind of ['协作组', '远程执行', '对话']) {
    assert.equal(await button('打开' + kind + ' 变更核对').count(), 1);
  }
  assert.equal(await gridColumns(), 3);
  assert.deepEqual((await cards.locator('.gallery-caption strong').allTextContents()).slice(-total), manual,
    'New cards appear above the saved manual order');
  await resize(900, 730);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await shot('light');
  assert.equal(await gridColumns(), 2);
  const remote = button('打开远程执行 变更核对');
  assert.equal(await remote.locator('.gallery-kind').textContent(), '远程执行');
  assert.equal(await remote.locator('.gallery-branch').textContent(), longBranch);
  assert.ok(await remote.evaluate(el => {
    const branch = el.querySelector('.gallery-branch').getBoundingClientRect();
    const diff = el.querySelector('.spatial-diff-stat').getBoundingClientRect();
    const team = el.querySelector('.gallery-team').getBoundingClientRect();
    const time = el.querySelector('time');
    const counts = [...el.querySelectorAll('.spatial-diff-stat > span')];
    return counts.length === 2 && counts.every(n => n.scrollWidth <= n.clientWidth) &&
      branch.width > 0 && branch.right < diff.left && diff.bottom <= team.top && team.right < time.getBoundingClientRect().left &&
      time.clientWidth > 0 && time.scrollWidth <= time.clientWidth && el.scrollWidth <= el.clientWidth;
  }), 'Long branch, change counts and time must fit without overlap');
  const teamCard = cards.filter({ hasText: '5 人' });
  await teamCard.scrollIntoViewIfNeeded();
  const workers = teamCard.getByRole('button', { name: /^打开工作空间/ }).locator('.gallery-team');
  assert.ok(await workers.evaluate(el => el.offsetHeight <= el.parentElement.clientHeight));
  await cards.first().scrollIntoViewIfNeeded();
  await resize(600, 480);
  await shot('small');
  assert.equal(await gridColumns(), 1);
  await checkCard(teamCard);
  assert.ok((await home.boundingBox()).x + (await home.boundingBox()).width <=
    (await page.locator('.spatial-projects-switch').boundingBox()).x);
  const before = await create.boundingBox();
  await cards.last().scrollIntoViewIfNeeded();
  // Offscreen cards use content-visibility: auto. Let Chromium replace its
  // estimated heights before comparing the scroll position across a dialog.
  await page.locator('.gallery-scroll').evaluate(async viewport => {
    let stable = 0;
    for (let frame = 0; frame < 30 && stable < 3; frame++) {
      const { scrollTop, scrollHeight } = viewport;
      await new Promise(requestAnimationFrame);
      stable = viewport.scrollTop === scrollTop && viewport.scrollHeight === scrollHeight ? stable + 1 : 0;
    }
  });
  assert.ok(await page.locator('.gallery-scroll').evaluate(el => el.scrollTop > 0));
  assert.deepEqual(await create.boundingBox(), before);
  const scrolled = await openRoom();
  await shot('small-compose');
  assert.equal(await page.locator('.title-hint:popover-open').filter({ hasText: cwd }).count(), 0,
    'Project path tooltip must not cover the new room form');
  assert.ok(await page.locator('.gallery-scroll').evaluate(el => el.clientHeight > 100 && el.scrollWidth <= el.clientWidth));
  assert.ok(await roomName.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth));
  await dismiss(room, create, scrolled);
  await assertRoomEntry(page);
  // File references belong to the selected workspace's conversation. Verify
  // the suggestion list is usable above the keyboard at the same small size.
  await button('打开工作空间 画板缩略图').click();
  await page.locator('.spatial-workspace[data-page=board]').waitFor();
  const editor = page.getByRole('textbox', { name: '继续对话', exact: true });
  await editor.fill('@');
  const picker = page.getByRole('listbox', { name: '引用建议' });
  const firstFile = picker.getByRole('option').filter({ hasText: 'README.md' });
  await firstFile.click({ trial: true });
  await editor.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  await editor.fill('');
  await editor.fill('@');
  await firstFile.click();
  await picker.waitFor({ state: 'hidden' });
  assert.match(await editor.innerText(), /README\.md/);
  assert.deepEqual(errors, []);
  console.log('Project gallery passed');
} catch (e) {
  await shot('failure').catch(() => {});
  if (!screenshots) console.error((await page.locator('body').innerText().catch(() => '')).slice(-700));
  throw e;
} finally {
  if (db?.isOpen) db.close();
  try { await app.close(); } finally { await rm(profile, { recursive: true, force: true }); }
}
