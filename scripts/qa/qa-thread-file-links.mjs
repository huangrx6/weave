// Replay replies in the built desktop app and verify the file actually read by the preview.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop, openThreadFiles, runPaletteCommand } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';

const files = ['electron/main/index.cjs', 'electron/main/core/startup-gate.cjs', 'web/src/main.tsx', 'web/src/App.tsx'];
const topics = [
  ['应用如何启动', [files[0], files[0]]],
  ['界面如何组织', [files[3], files[3]], ['SpatialStudioShell.tsx', 'web/src/shell/spatial/SpatialStudioShell.tsx']],
  ['前后端如何通信', ['preload/index.cjs', 'electron/preload/index.cjs'], ['ipc/index.cjs', 'electron/main/ipc/index.cjs']],
  ['智能体如何运行', ['runtime/durable-runtime.cjs', 'electron/main/runtime/durable-runtime.cjs']],
  ['消息如何执行与回放', ['runtime/conversations.cjs', 'electron/main/runtime/conversations.cjs'], ['view.cjs', 'electron/main/runtime/view.cjs']],
  ['数据如何保存', ['core/studio-db.cjs', 'electron/main/core/studio-db.cjs'], ['core/db/migrations.cjs', 'electron/main/core/db/migrations.cjs']],
  ['工具与扩展如何加载', ['runtime/builtin-registry.cjs', 'electron/main/runtime/builtin-registry.cjs'], ['studio-extensions.cjs', 'electron/main/domains/extensions/studio-extensions.cjs']],
  ['团队如何协作', ['team-thread-orchestrator.cjs', 'electron/main/domains/team/team-thread-orchestrator.cjs']],
  ['工作树与交付', ['team-worktree.cjs', 'electron/main/domains/team/team-worktree.cjs'], ['team-group-acceptance.cjs', 'electron/main/domains/team/team-group-acceptance.cjs']],
];
const entries = topics.flatMap(([, ...pairs]) => pairs);
const hosts = ['electron/main/domains/remote-hosts', 'web/src/features/remote-hosts'];
const control = 'electron/main/domains/remote-control';
const table = [
  '| 顺序 | 阅读主题 | 核心入口 |',
  '| --- | --- | --- |',
  ...topics.map(([topic, ...pairs], index) =>
    `| ${index + 1} | ${topic} | ${pairs.map(([token]) => '`' + token + '`').join('、')} |`),
  '| 10 | 远程通信 | `remote-control/`、`remote-hosts/`、`remote/` |',
].join('\n');
const marker = file => 'preview_' + file.replace(/\W/g, '_');
await mkdir('.qa', { recursive: true });
const output = await mkdtemp(path.resolve('.qa/thread-file-links-'));
const screens = process.env.WEAVE_QA_SCREEN ? await mkdtemp(path.resolve('.qa/thread-short-paths-')) : undefined;
if (screens) console.log('Screenshots', screens);
// User data is intentionally excluded from Markdown previews.
const profile = path.join(output, 'profile');
const cwd = path.join(output, 'pi-studio-demo');
const other = path.join(output, 'secondary');
const outside = '../secondary/other.ts';
const plainTokens = [
  'missing.ts', './view.cjs', 'wrong/view.cjs', 'web/src/App.tsx/', 'index.cjs',
  'load(view.cjs)', 'cat view.cjs, SpatialStudioShell.tsx',
];
const answer = [
  '关键入口包括：',
  files.map(file => '- `' + file + '`').join('\n'),
  '普通正文 ' + files[0],
  '[查看启动逻辑](' + files[1] + ')',
  '[查看存储入口](core/studio-db.cjs)',
  '[查看主进程通信](./electron/main/ipc/index.cjs)',
  '[打开入口](' + pathToFileURL(path.join(cwd, files[2])).href + ')',
  '其他引用 `' + outside + '` 和 ' + plainTokens.map(token => '`' + token + '`').join('、'),
  table,
].join('\n\n');

const issues = [];
let app, page;
try {
  await Promise.all([mkdir(other), mkdir(profile)]);
  for (const dir of [...hosts, control, 'nested/remote']) await mkdir(path.join(cwd, dir), { recursive: true });
  for (const file of new Set([...files, outside, 'remote/web/src/App.tsx', ...entries.map(([, target]) => target)])) {
    const target = path.join(cwd, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, 'const ' + marker(file) + ' = true;\n');
  }
  // Keep enough siblings to move the selected file outside the virtual viewport.
  await Promise.all(Array.from({ length: 48 }, (_, n) =>
    writeFile(path.join(cwd, 'web/src', `WorkspacePreviewExample${n}.tsx`), 'export {};\n')));
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1720, 940));
  // Collect directory destinations without launching the system file manager.
  const reveals = await app.evaluateHandle(({ shell }) => {
    const calls = [];
    shell.showItemInFolder = file => { calls.push(file); };
    return calls;
  });
  page.on('pageerror', error => issues.push(error.message));
  const ready = async () => {
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  };
  await ready();
  const database = path.join(profile, 'studio.sqlite');
  const now = await seedSpatialPages(page, database, cwd, other);
  const db = new DatabaseSync(database);
  try {
    db.prepare("UPDATE weave_team_threads SET kind='orchestrator' WHERE id='map'").run();
    db.prepare(`INSERT INTO weave_team_threads(id, workspace, seq_no, title, description, display_state, internal_substate,
      kind, parent_thread_id, created_at, updated_at)
      VALUES ('file-review', ?, 10, '入口复核', '', 'ready', 'answered', 'worker', 'map', ?, ?)`).run(cwd, now, now);
    db.prepare("UPDATE weave_team_thread_events SET payload_json=? WHERE id='map-q'").run(JSON.stringify({ launchMode: 'plan' }));
    const reply = db.prepare('UPDATE weave_team_thread_events SET content=?, resolved=1 WHERE id=?');
    reply.run(answer, 'map-a');
    db.prepare(`INSERT INTO weave_team_thread_events(id, thread_id, turn_no, kind, content, payload_json, resolved, created_at)
      VALUES ('file-links', 'file-review', 1, 'agent_turn', ?, '{}', 1, ?)`)
      .run('成员回复中的入口 `' + files[2] + '`、`view.cjs`', now);
  } finally {
    db.close();
  }
  await page.reload();
  await ready();
  if (!await page.locator('.spatial-folder-open').count()) {
    await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
    await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
  }
  await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).first().click();
  const panel = page.locator('.spatial-files');
  const tree = panel.locator('.spatial-files-tree');
  const grip = panel.getByRole('separator', { name: '调整项目目录宽度' });
  const treeWidth = () => tree.evaluate(el => el.offsetWidth);
  async function dragTree(delta) {
    await grip.hover();
    const edge = await grip.boundingBox();
    const directory = await tree.boundingBox();
    const x = edge.x + edge.width / 2, y = edge.y + edge.height / 4;
    assert.ok(Math.abs(x - directory.x) < 1 && Math.abs(edge.height - directory.height) < 1);
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      assert.equal(await grip.getAttribute('data-dragging'), 'true', 'Pointer down reaches the file tree splitter');
      await page.mouse.move(x + delta, y, { steps: 6 });
    } finally {
      await page.mouse.up();
    }
    await page.waitForFunction(() => {
      const el = document.querySelector('.spatial-files-split');
      return el?.dataset.dragging === 'false' &&
        Number(el.getAttribute('aria-valuenow')) === document.querySelector('.spatial-files-tree').offsetWidth;
    });
  }
  const filesSection = tree.getByRole('button', { name: '所有文件', exact: true });
  const search = tree.getByRole('searchbox', { name: '搜索工作区文件' });
  const locate = tree.getByRole('button', { name: '定位当前文件' });
  const selected = tree.getByRole('treeitem', { selected: true }).filter({ hasText: 'App.tsx' });
  const webFolder = tree.getByRole('treeitem', { name: 'web', exact: true });
  const checkLayout = async () => {
    await tree.waitFor();
    const reading = await panel.locator('.spatial-files-preview').boundingBox();
    const directory = await tree.boundingBox();
    assert.ok(reading && directory.x >= reading.x + reading.width - 1);
    assert.ok(directory.width <= 250 && directory.width >= 204);
  };
  await page.locator('.gallery-project-chip').waitFor();
  await runPaletteCommand(page, '打开项目文件面板');
  await panel.locator('.spatial-files-preview-empty').waitFor();
  await webFolder.waitFor();
  await checkLayout();
  assert.equal(await tree.locator('.project-file-root').textContent(), 'pi-studio-demo');
  assert.equal(await locate.count(), 0);
  if (screens) await panel.screenshot({ path: path.join(screens, 'project.png'), scale: 'css' });
  await filesSection.click();
  await tree.getByRole('tree').waitFor({ state: 'hidden' });
  await filesSection.click();
  await search.fill('App.tsx');
  await tree.locator('.explorer-path').filter({ has: page.getByText('web/src', { exact: true }) }).click();
  await locate.click();
  await selected.waitFor();
  assert.equal(await search.inputValue(), '');
  const list = tree.getByRole('tree');
  await list.focus();
  await list.press('End');
  await selected.waitFor({ state: 'detached' });
  await locate.click();
  await selected.waitFor();
  assert.ok(await selected.evaluate(row => {
    const rect = row.getBoundingClientRect(), bounds = row.closest('[role=tree]').getBoundingClientRect();
    return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
  }));
  await webFolder.click();
  await selected.waitFor({ state: 'hidden' });
  await locate.click();
  await selected.waitFor();
  await panel.getByRole('button', { name: '搜索文件内容' }).click();
  await tree.getByRole('button', { name: '全字匹配' }).waitFor();
  await search.fill(marker(files.at(-1)));
  await tree.locator('.explorer-hit').first().waitFor();
  const initial = await treeWidth();
  const outer = await panel.boundingBox();
  await dragTree(-90);
  const wider = await treeWidth();
  assert.ok(wider > 250 && wider > initial);
  assert.deepEqual(await panel.boundingBox(), outer);
  assert.equal(await search.inputValue(), marker(files.at(-1)));
  await tree.locator('.explorer-hit').first().waitFor();
  await dragTree(40);
  assert.ok(await treeWidth() < wider);
  await grip.dblclick();
  assert.equal(await treeWidth(), initial);
  await locate.click();
  await selected.waitFor();
  await page.getByRole('button', { name: '关闭详情', exact: true }).click();
  await panel.waitFor({ state: 'hidden' });
  await page.locator('.spatial-board-card').filter({ hasText: '了解应用架构' }).first().click();
  await page.getByRole('tab', { name: '开发', exact: true }).waitFor();
  await page.getByRole('button', { name: '更多线程操作', exact: true }).waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const lead = page.locator('#turn-map-a .t2-msg-markdown');
  const tabs = page.getByRole('toolbar', { name: '右侧工作台标签栏' });
  async function checkTabInsets(...selectors) {
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    const measurements = await tabs.evaluate((bar, selectors) => {
      const left = bar.firstElementChild.getBoundingClientRect().left;
      const right = bar.lastElementChild.getBoundingClientRect().right;
      const scale = bar.getBoundingClientRect().width / bar.offsetWidth;
      return selectors.map(selector => {
        const el = bar.parentElement.querySelector(selector);
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return { selector, left: (box.left - left) / scale + parseFloat(style.paddingLeft),
          right: (right - box.right) / scale + parseFloat(style.paddingRight) };
      });
    }, selectors);
    for (const edges of measurements) {
      assert.ok(Math.abs(edges.left) < 1 && Math.abs(edges.right) < 1, 'Tab alignment ' + JSON.stringify(edges));
    }
  }
  const closeTasks = tabs.getByRole('button', { name: '关闭 任务清单', exact: true });
  const summary = page.getByRole('button', { name: '摘要', exact: true });
  const addTool = tabs.getByRole('button', { name: '添加工具', exact: true });
  const closeStart = tabs.getByRole('button', { name: '关闭新标签页' });
  const memberAction = async name => {
    await page.locator('.collab-nav-row[aria-current="page"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  const collapseSummary = async () => {
    await tabs.getByRole('tab', { name: '摘要', exact: true, selected: true }).waitFor();
    assert.equal(await tabs.getByRole('tab').count(), 1);
    assert.ok(await tabs.getByRole('button', { name: '关闭 摘要' }).isVisible());
    await summary.click();
    await page.locator('.rw-frame').waitFor({ state: 'hidden' });
  };
  // Closing a detail via × should return to the remaining summary tab.
  await memberAction('任务清单');
  await page.locator('#thread-todo-drawer').waitFor();
  await checkTabInsets('.t2-todo-bar', '.t2-todo-scroll');
  if (screens) await page.locator('.rw-shell').screenshot({ path: path.join(screens, 'tasks.png'), scale: 'css', animations: 'disabled' });
  await page.getByRole('tab', { name: /^历史任务/ }).click();
  await tabs.getByRole('button', { name: '铺满主区' }).click();
  await tabs.getByRole('button', { name: '退出全屏视图' }).waitFor();
  await checkTabInsets('.t2-todo-bar', '.t2-todo-scroll');
  await tabs.getByRole('button', { name: '退出全屏视图' }).click();
  assert.equal(await tabs.getByRole('tab').count(), 2);
  await closeTasks.click();
  await collapseSummary();
  await memberAction('调用记录');
  await page.locator('.req-thread-filters').waitFor();
  await checkTabInsets('.req-thread-header', '.req-thread-filters', '.req-thread-list-scroll');
  await tabs.getByRole('button', { name: '关闭 调用记录', exact: true }).click();
  await collapseSummary();
  await summary.click();
  await addTool.click();
  await closeStart.click();
  await collapseSummary();

  async function preview(link, file) {
    await link.click();
    await panel.locator('.file-preview-identity strong').filter({ hasText: path.basename(file) }).waitFor();
    await panel.locator('.spatial-files-preview .view-line').filter({ hasText: marker(file) }).first().waitFor();
    assert.equal(await panel.getByRole('button', { name: '在开发中打开', exact: true }).isVisible(), file !== outside);
    console.log('Opened', file);
  }
  async function close() {
    if (await panel.getAttribute('role') === 'tabpanel') {
      await page.locator('.rw-tab.is-active .rw-tab-close').click();
    } else {
      await panel.getByRole('button', { name: '关闭文件栏' }).click();
    }
    await panel.waitFor({ state: 'hidden' });
  }
  // Both the new tab card and a keyboard search should use a single thread file panel.
  const start = page.locator('.rw-start');
  const filesCard = start.getByRole('region', { name: '打开', exact: true }).getByRole('button', { name: '项目文件', exact: true });
  const checkDirectory = async () => {
    await start.waitFor({ state: 'hidden' });
    await webFolder.waitFor();
    await checkTabInsets('.spatial-files .studio-panel-subhead');
    // The menu can leave the pointer over the root. TitleHints temporarily
    // clears the native title while its tooltip owns the path.
    await panel.locator('.studio-panel-subhead').hover();
    assert.equal(await tree.locator('.project-file-root strong').getAttribute('title'), cwd);
    assert.equal(await tabs.getByRole('tab').count(), 2);
    assert.equal(await closeStart.count(), 0);
  };
  await summary.click();
  await addTool.click();
  const openCards = start.getByRole('region', { name: '打开', exact: true }).getByRole('button');
  await filesCard.waitFor();
  await checkTabInsets('.rw-start-inner', '.rw-start-grid');
  if (screens) await page.locator('.rw-shell').screenshot({ path: path.join(screens, 'new-tab.png'), scale: 'css', animations: 'disabled' });
  assert.deepEqual(await openCards.allTextContents(), ['新终端', '浏览器', '项目文件']);
  assert.ok(await openCards.evaluateAll(cards => cards.every(card => card.offsetTop === cards[0].offsetTop)));
  await filesCard.click();
  await checkDirectory();
  const rootPath = panel.locator('.project-file-path');
  await rootPath.hover();
  const pathHint = page.getByRole('tooltip').filter({ hasText: cwd });
  await pathHint.waitFor();
  const slash = await rootPath.boundingBox();
  const bubble = await pathHint.boundingBox();
  assert.ok(bubble.x <= slash.x && bubble.x + bubble.width >= slash.x, 'The path hint sits by the slash');
  await panel.locator('.studio-panel-subhead').hover();
  await pathHint.waitFor({ state: 'hidden' });
  await dragTree(-500);
  const constrained = await treeWidth();
  assert.ok(constrained > 250);
  assert.equal(await panel.locator('.spatial-files-preview').evaluate(el => el.offsetWidth), 280);
  await grip.press('ArrowRight');
  assert.equal(await treeWidth(), constrained - 24);
  await grip.press('ArrowLeft');
  assert.equal(await treeWidth(), constrained);
  await addTool.click();
  const toolSearch = start.getByRole('textbox', { name: '搜索工具或输入网址' });
  await toolSearch.fill('文件');
  await toolSearch.press('Enter');
  await checkDirectory();
  assert.equal(await treeWidth(), constrained);
  await grip.press('Enter');
  await checkLayout();
  await close();
  await collapseSummary();
  for (const file of files) await preview(lead.locator('li a').filter({ hasText: file }), file);
  // The project path and navigation follow the resolved file, even for Markdown links.
  await selected.waitFor();
  await checkLayout();
  if (screens) {
    await page.locator('.rw-tab.is-active .rw-tab-close').hover();
    await page.locator('.rw-shell').screenshot({ path: path.join(screens, 'thread.png'), scale: 'css', animations: 'disabled' });
  }
  await tabs.getByRole('button', { name: '铺满主区' }).click();
  await selected.waitFor();
  assert.equal(await panel.locator('.file-preview-breadcrumb').textContent(), 'pi-studio-demo / web / src');
  await checkLayout();
  const folders = panel.getByRole('button', { name: '项目目录', exact: true });
  // The dock's limit varies with sidebar width and display scaling. Drag
  // beyond the measured limit once the expanded splitter offers that space.
  const targetWidth = constrained + 48;
  await page.waitForFunction(width =>
    Number(document.querySelector('.spatial-files-split')?.getAttribute('aria-valuemax')) >= width, targetWidth);
  await dragTree(await treeWidth() - targetWidth);
  const expandedWidth = await treeWidth();
  assert.ok(expandedWidth > constrained && Math.abs(expandedWidth - targetWidth) <= 1,
    `Expanded tree should reach ${targetWidth}px, measured ${expandedWidth}px (docked limit ${constrained}px)`);
  await folders.click();
  await tree.waitFor({ state: 'hidden' });
  await grip.waitFor({ state: 'hidden' });
  await panel.locator('.spatial-files-preview .view-line').filter({ hasText: marker(files.at(-1)) }).first().waitFor();
  await folders.click();
  await tree.waitFor();
  assert.equal(await treeWidth(), expandedWidth);
  await panel.getByRole('button', { name: '打开方式' }).click();
  const applications = page.getByRole('menu', { name: '打开方式' });
  await applications.getByRole('menuitem', { name: '用默认应用打开' }).waitFor();
  await page.keyboard.press('Escape');
  await applications.waitFor({ state: 'hidden' });
  await tabs.getByRole('button', { name: '退出全屏视图' }).click();
  const resize = width => app.evaluate(({ BrowserWindow }, width) =>
    BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('index.html')).setContentSize(width, 900), width);
  await resize(1180);
  await panel.getByRole('button', { name: '返回文件树' }).waitFor();
  await tree.waitFor({ state: 'hidden' });
  await grip.waitFor({ state: 'hidden' });
  await checkTabInsets('.spatial-files .studio-panel-subhead');
  await resize(1720);
  await grip.waitFor();
  await tabs.getByRole('button', { name: '铺满主区' }).click();
  await checkTabInsets('.spatial-files .studio-panel-subhead');
  assert.equal(await treeWidth(), expandedWidth);
  await grip.dblclick();
  await checkLayout();
  await tabs.getByRole('button', { name: '退出全屏视图' }).click();
  await resize(1500);
  // Keep the file preview when dismissing an explicit new tab and the adjacent task tab.
  await memberAction('任务清单');
  await page.locator('#thread-todo-drawer').waitFor();
  await checkTabInsets('.t2-todo-bar', '.t2-todo-scroll');
  assert.equal(await tabs.getByRole('tab').count(), 3);
  await addTool.click();
  await closeStart.click();
  await tabs.getByRole('tab', { name: '任务清单', selected: true }).waitFor();
  await closeTasks.click();
  await panel.locator('.spatial-files-preview .view-line').filter({ hasText: marker(files.at(-1)) }).first().waitFor();
  assert.equal(await tabs.getByRole('tab').count(), 2);
  await close();
  await collapseSummary();
  console.log('Closing the final detail restores the summary and closing adjacent tabs preserves the preview.');
  await preview(lead.locator('p a').filter({ hasText: files[0] }), files[0]);
  await preview(lead.getByRole('link', { name: '查看启动逻辑' }), files[1]);
  await preview(lead.getByRole('link', { name: '查看存储入口' }), 'electron/main/core/studio-db.cjs');
  await preview(lead.getByRole('link', { name: '查看主进程通信' }), 'electron/main/ipc/index.cjs');
  await preview(lead.getByRole('link', { name: '打开入口' }), files[2]);
  await preview(lead.locator('a').filter({ hasText: outside }), outside);
  await close();
  const grid = lead.locator('table');
  const reference = token => grid.locator('a.md-path-link').filter({ hasText: token });
  await grid.locator('a.md-path-link').nth(16).waitFor();
  assert.deepEqual(await grid.locator('code').allTextContents(),
    [...entries.map(([token]) => token), 'remote-control/', 'remote-hosts/', 'remote/']);
  assert.equal(await grid.locator('a.md-path-link').count(), 17);
  // Standalone index.cjs is ambiguous even though more specific forms in this reply are valid.
  const plain = await lead.locator('code').evaluateAll(nodes => nodes
    .filter(node => !node.closest('a, button, [role="link"], [role="button"]')).map(node => node.textContent));
  for (const token of [...plainTokens, 'remote-hosts/']) assert.ok(plain.includes(token), token);
  if (screens) {
    const screenshot = path.join(screens, 'short-paths.png');
    console.log(screenshot);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await grid.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.mouse.move(20, 32);
    await page.locator('.t2-jump-latest button').waitFor({ state: 'hidden' });
    await grid.screenshot({ path: screenshot, scale: 'css' });
  }
  for (const [token, target] of entries) await preview(reference(token), target);
  await close();
  await reference('remote-control/').click();
  await reference('remote/').click();
  assert.deepEqual(await reveals.jsonValue(), await Promise.all([control, 'remote'].map(dir => realpath(path.join(cwd, dir)))));
  await reveals.dispose();
  await page.locator('.collab-choose[data-thread-id="file-review"]').click();
  const memberLinks = page.locator('.collab-pane:visible .t2-msg-markdown a');
  await memberLinks.first().waitFor();
  await openThreadFiles(page);
  await checkDirectory();
  await preview(memberLinks.filter({ hasText: 'view.cjs' }), 'electron/main/runtime/view.cjs');
  await preview(memberLinks.filter({ hasText: files[2] }), files[2]);
  await panel.getByRole('button', { name: '在开发中打开', exact: true }).click();
  await page.locator('.dev-source .view-line').filter({ hasText: marker(files[2]) }).first().waitFor();
  assert.deepEqual(issues, []);
  console.log('Lead and member file links passed');
} finally {
  try {
    await app?.close();
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}
