// Run against a built renderer with node scripts/qa/qa-dev-studio-layout.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const out = path.resolve('.qa/dev-studio-layout');
await mkdir(out, { recursive: true });
const sandbox = await mkdtemp(path.join(out, 'desktop-'));
const profile = path.join(sandbox, 'profile');
const cwd = path.join(sandbox, 'atlas-commerce');
const write = (file, text) => writeFile(path.join(cwd, file), text);
const git = (...args) => execFileSync('git', [
  '-c', 'core.hooksPath=' + path.join(sandbox, 'no-hooks'),
  '-c', 'user.name=Weave QA', '-c', 'user.email=qa@example.invalid',
  '-c', 'commit.gpgsign=false', ...args,
], {
  cwd, encoding: 'utf8',
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(sandbox, 'no-gitconfig') },
});

async function prepareProject() {
  for (const dir of [profile, cwd, ...['src', 'tests', 'docs'].map(dir => path.join(cwd, dir))]) await mkdir(dir);
  git('init', '-q', '-b', 'dev');
  const server = `import { createServer } from 'node:http';
import { lookupOrder } from './routes.ts';

const port = Number(process.env.PORT ?? 3000);

const server = createServer((request, response) => {
  const { pathname } = new URL(request.url ?? '/', 'http://localhost');
  const order = lookupOrder(pathname);

  response.setHeader('Content-Type', 'application/json');
  if (!order) {
    response.writeHead(404);
    response.end(JSON.stringify({ error: 'Order not found' }));
    return;
  }

  response.writeHead(200);
  response.end(JSON.stringify(order));
});

server.listen(port, '127.0.0.1', () => {
  console.log('Order service ready on port', port);
});
`;
  await write('server.ts', server);
  await write('routes.ts', `import { orders } from './src/orders.ts';

export function lookupOrder(path: string) {
  const match = /^\\/orders\\/(\\d+)$/.exec(path);
  return match ? orders.get(Number(match[1])) : undefined;
}
`);
  await write('src/orders.ts', "export const orders = new Map([[111, { id: 111, status: 'paid', total: 12900 }]]);\n");
  await write('tests/routes.test.ts', `import assert from 'node:assert/strict';
import { lookupOrder } from '../routes.ts';

assert.equal(lookupOrder('/orders/111')?.status, 'paid');
assert.equal(lookupOrder('/orders/999'), undefined);
`);
  await write('docs/api.md', '# 订单查询\n\nGET /orders/111\n');
  await write('README.md', '# Atlas Commerce\n\n本地订单服务。使用 npm run dev 启动。\n');
  await write('package.json', JSON.stringify({
    name: 'atlas-commerce', private: true, type: 'module',
    scripts: { dev: 'node server.ts', test: 'node --test tests/routes.test.ts' },
  }, null, 2) + '\n');
  await Promise.all(Array.from({ length: 80 }, (_, i) => write('docs/endpoint-' + i + '.md', 'Sample ' + i)));
  git('add', '.');
  git('commit', '-qm', 'Add order lookup endpoint');
  await write('server.ts', server.replace("  if (!order)", "  response.setHeader('Cache-Control', 'no-store');\n  if (!order)"));
  await write('docs/api.md', '# 订单查询\n\nGET /orders/111\n\n订单查询响应禁止缓存。\n');
  assert.equal(git('branch', '--show-current').trim(), 'dev');
  assert.equal(git('diff', '--name-only').trim(), 'docs/api.md\nserver.ts');
}

function prepareConversation() {
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    const now = Date.now();
    db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
      .run(cwd, 'Atlas Commerce', now, now);
    db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,isolation,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run('layout', cwd, 111, '111', '', 'ready', 'answered', 'standalone', 'worktree', now, now);
    const post = db.prepare('INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,?,?,?,?,?,?,?)');
    post.run('question', 'layout', 1, 'user_message', '订单状态会变，查询接口不要缓存响应。也更新一下接口文档。', '{}', 1, now);
    const steps = ['server.ts', 'docs/api.md'].map(file => ({
      kind: 'tool', id: file, name: 'edit', status: 'completed', arguments: { path: file }, patch: git('diff', '--', file),
    }));
    post.run('answer', 'layout', 2, 'agent_turn', '已为订单查询接口添加 `Cache-Control: no-store`，并更新了接口文档。正常响应和订单不存在时的响应都会带上这个头。',
      JSON.stringify({ userEventId: 'question', steps }), 1, now + 1);
    db.exec('COMMIT');
  } finally { db.close(); }
}

let app, page;
const errors = [];
const views = { board: '画板', code: '开发', diff: '变更' };
const settle = async () => {
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
};
async function capture(name) {
  await page.mouse.move(8, 8);
  await settle();
  await page.screenshot({ scale: 'css', animations: 'disabled', path: path.join(out, name + '.png') });
}

// Keep sampling throughout each switch so a rail that closes and reopens also fails.
async function watchLayout(closed) {
  await settle();
  await page.evaluate(({ closed, labels }) => {
    const rail = document.querySelector('.studio-sidebar');
    const selectors = ['.studio-sidebar-toggle', '.spatial-header', '.spatial-projects-switch',
      '.spatial-boards-switch', '.spatial-header .statusbar-git-trigger'];
    if (!closed) selectors.push('.studio-sidebar-header', '.studio-sidebar', ...labels.map(name => '.t2-thread-tabs [aria-label="' + name + '"]'));
    const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect();
    const initial = selectors.map(selector => {
      const box = rect(selector);
      if (!box?.width || !box.height) throw new Error('Missing layout anchor ' + selector);
      return box;
    });
    let frame, failure;
    function check() {
      if (rail.dataset.closed !== String(closed) || !rail.isConnected) failure = 'Sidebar replaced or toggled';
      selectors.forEach((selector, index) => {
        const box = rect(selector);
        for (const key of ['x', 'y', 'width', 'height']) {
          const baseline = initial[index][key];
          if (!box || Math.abs(box[key] - baseline) > 1) {
            failure ??= selector + '.' + key + ' moved from ' + baseline + ' to ' + box?.[key];
          }
        }
      });
      if (!failure) frame = requestAnimationFrame(check);
    }
    check();
    window.layoutCheck = stop => {
      if (stop) cancelAnimationFrame(frame);
      return failure;
    };
  }, { closed, labels: Object.values(views) });
}
async function checkLayout(step, stop = false) {
  await settle();
  const failure = await page.evaluate(stop => window.layoutCheck(stop), stop);
  assert.ok(!failure, step + ': ' + failure);
}

async function quickOpen() {
  const welcome = page.locator('.dev-welcome');
  const input = welcome.getByRole('combobox', { name: '快速打开文件' });
  const options = welcome.getByRole('option');
  const focused = () => input.evaluate(el => el === document.activeElement);
  await page.locator('.ds-toolbar [aria-label="更多开发操作"]').focus();
  await page.keyboard.press('ControlOrMeta+p');
  await page.waitForFunction(() => document.activeElement?.matches('.dev-welcome [aria-label="快速打开文件"]'));
  await input.fill('definitely-no-such-file-9730');
  const empty = welcome.getByText('没有匹配的文件');
  await empty.waitFor();
  assert.equal(await options.count(), 0);
  await page.keyboard.press('Escape');
  await empty.waitFor({ state: 'hidden' });
  assert.equal(await input.inputValue(), '');
  assert.ok(await focused(), 'Escape clears quick search without leaving it');
  assert.ok(await page.locator('.dev-studio .dev-tree').isVisible());

  // Check actual selection movement, even if the server query has a single match.
  await input.fill('.ts');
  await options.nth(1).waitFor();
  const checkSelection = async index => {
    const option = options.nth(index);
    assert.ok(await focused(), 'combobox retains keyboard focus');
    assert.equal(await option.getAttribute('aria-selected'), 'true');
    const id = await option.getAttribute('id');
    assert.ok(id && await input.getAttribute('aria-activedescendant') === id, 'active option is announced');
  };
  await checkSelection(0);
  await page.keyboard.press('ArrowDown');
  await checkSelection(1);
  await page.keyboard.press('ArrowUp');
  await checkSelection(0);
  await input.fill('server');
  await options.nth(1).waitFor({ state: 'hidden' });
  await options.filter({ hasText: 'server.ts' }).waitFor();
  await checkSelection(0);
  await capture('search');
  await page.keyboard.press('Enter');
  await welcome.waitFor({ state: 'hidden' });
}

async function chooseTool(name) {
  await page.locator('.ds-toolbar [aria-label="更多开发操作"]').click();
  const menu = page.getByRole('menu').filter({ hasText: '带回对话' });
  await menu.locator('[role^="menuitem"]').filter({ hasText: name }).click();
  await menu.waitFor({ state: 'hidden' });
}

const split = pane => page.locator('.ds-split[data-pane="' + pane + '"]');
const splitPanels = { tree: '.dev-tree', inspector: '.ds-inspector', output: '.ds-output' };
const savedSizes = { tree: 266, inspector: 358, output: 212 };
const toggleOutput = () => page.locator('.dev-studio button[aria-label="运行日志"]').click();

async function expectSize(pane, size) {
  const grip = split(pane);
  await grip.waitFor();
  await settle();
  const dim = pane === 'output' ? 'height' : 'width';
  const box = await page.locator('.dev-studio ' + splitPanels[pane]).boundingBox();
  assert.ok(box && Math.abs(box[dim] - size) <= 1, pane + ': expected ' + size + ', rendered ' + box?.[dim]);
  assert.equal(Number(await grip.getAttribute('aria-valuenow')), size, pane + ' separator value');
}

async function dragTo(pane, size) {
  const grip = split(pane);
  const box = await grip.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const d = size - Number(await grip.getAttribute('aria-valuenow'));
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(x + (pane === 'tree' ? d : pane === 'inspector' ? -d : 0),
      y - (pane === 'output' ? d : 0), { steps: 5 });
  } finally {
    await page.mouse.up();
  }
  await settle();
}

async function checkPreferences() {
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('dev-studio.split.v1')));
  for (const [pane, size] of Object.entries(savedSizes)) assert.equal(saved?.[pane], size, pane + ' preference');
}

async function checkSplits() {
  for (const [pane, initial, min, cap] of [
    ['tree', 220, 180, 420], ['inspector', 310, 240, 520], ['output', 150, 96, Infinity],
  ]) {
    const grip = split(pane);
    await expectSize(pane, initial);
    assert.equal(await grip.getAttribute('role'), 'separator');
    assert.equal(await grip.getAttribute('aria-orientation'), pane === 'output' ? 'horizontal' : 'vertical');
    assert.equal(Number(await grip.getAttribute('aria-valuemin')), min);
    await dragTo(pane, min - 28);
    await expectSize(pane, min);
    const max = Number(await grip.getAttribute('aria-valuemax'));
    assert.ok(max > savedSizes[pane] && max <= cap, pane + ': invalid upper bound ' + max);
    await dragTo(pane, max + 28);
    await expectSize(pane, max);
    const source = await page.locator('.dev-editor').boundingBox();
    assert.ok(source.width >= 399 && source.height >= 179, pane + ' crowds out the source editor');
    await grip.dblclick();
    await expectSize(pane, initial);
    await grip.press(pane === 'output' ? 'ArrowUp' : pane === 'tree' ? 'ArrowRight' : 'ArrowLeft');
    await expectSize(pane, initial + 8);
    await dragTo(pane, savedSizes[pane]);
    await expectSize(pane, savedSizes[pane]);
  }
  for (const [pane, size] of Object.entries(savedSizes)) await expectSize(pane, size);
  await checkPreferences();
  await capture('resized');
}

async function checkToolbar(width, frameWidth) {
  await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 870), width);
  await page.waitForFunction(expected => Math.abs(innerWidth - expected) <= 1, width - frameWidth);
  await settle();
  const toolbar = page.locator('.ds-toolbar');
  const button = name => toolbar.getByRole('button', { name, exact: true });
  const size = await toolbar.evaluate(el => [el.scrollWidth, el.clientWidth]);
  assert.ok(size[0] <= size[1] + 1, width + 'px: toolbar overflows (' + size.join(' > ') + ')');

  // Measure before any Playwright click can scroll a clipped button into view.
  assert.equal(await button('停止').count(), 0, 'hide Stop while no process is running');
  const names = ['运行', '调试', '更多开发操作'];
  assert.equal(await page.locator('.spatial-file-trigger:visible, .ds-toolbar [aria-label="项目文件"]').count(), 0);
  for (const control of [toolbar.locator('.pi-select-trigger'), ...names.map(button)]) {
    const { name, visible } = await control.evaluate(el => {
      const bar = el.closest('.ds-toolbar').getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return {
        name: el.getAttribute('aria-label'),
        visible: r.width > 0 && r.height > 0 && r.left >= bar.left - 1 && r.right <= bar.right + 1 &&
          r.top >= bar.top - 1 && r.bottom <= bar.bottom + 1 && el.contains(hit),
      };
    });
    assert.ok(visible, width + 'px: clipped or covered toolbar control ' + name);
  }

  // In the narrow layout Escape also closes the inspector unless the menu owns it.
  await chooseTool('断点和变量');
  const panel = page.locator('.ds-inspector');
  await panel.waitFor();
  const more = button('更多开发操作');
  await more.click();
  const menu = page.getByRole('menu').filter({ hasText: '带回对话' });
  await menu.getByRole('menuitem', { name: /带回对话/ }).waitFor();
  for (const name of ['回到对话', '打开终端', '启动配置', '断点和变量', '服务与资源']) {
    await menu.locator('[role^="menuitem"]').filter({ hasText: name }).waitFor();
  }
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await settle();
  assert.ok(await more.evaluate(el => document.activeElement === el), 'Escape returns focus to the menu trigger');
  assert.ok(await panel.isVisible(), 'Escape only dismisses the menu');
  await checkPreferences();
  await panel.locator('[aria-label="关闭侧栏"]').click();
  await panel.waitFor({ state: 'hidden' });
  console.log('Toolbar passed at', width, 'px, toolbar width', size[1]);
}

try {
  await prepareProject();
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1390, 870, { extraArgs: ['--weave-qa-hidden'] }));
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  prepareConversation();
  await page.evaluate(cwd => {
    localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'board', cwd, threadId: 'layout', tab: 'chat' }));
    localStorage.setItem('studio.sidebar.code.closed', 'true');
    localStorage.setItem('studio.sidebar.v6.closed', 'false');
    localStorage.setItem('studio.sidebar.v6.width', '260');
  }, cwd);
  await page.reload();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.locator('.t2-chat-feed').first().waitFor();
  await page.locator('.spatial-boards-switch').filter({ hasText: '111' }).waitFor();
  await page.locator('.studio-sidebar-header').waitFor();
  const headerBranch = page.locator('.spatial-header .statusbar-git-trigger');
  await headerBranch.waitFor();
  assert.equal(await headerBranch.innerText(), 'dev');
  const rail = page.locator('.studio-sidebar');
  const toggle = rail.locator('.studio-sidebar-toggle');
  const grip = rail.locator('.studio-sidebar-grip');
  const tab = view => rail.locator('.t2-thread-tabs [aria-label="' + views[view] + '"]');
  const tree = page.locator('.dev-studio .dev-tree');
  const footer = page.locator('.dev-studio .ds-statusbar');
  const filesButton = footer.locator(':scope > button:first-child');
  async function checkTree(open) {
    await tree.waitFor({ state: open ? 'visible' : 'hidden' });
    assert.equal(await filesButton.getAttribute('aria-label'), open ? '收起项目文件' : '展开项目文件');
    assert.equal(await filesButton.getAttribute('aria-expanded'), String(open));
    assert.equal(await filesButton.getAttribute('aria-controls'), await page.locator('.dev-studio .ds-files').getAttribute('id'));
    assert.equal(await page.locator('.dev-studio').getByRole('button', { name: /^(收起|展开)项目文件$/ }).count(), 1);
  }
  const treeFile = tree.locator('[role=treeitem][title="server.ts"]');
  const editor = async () => {
    await page.locator('.dev-tab[data-active=true]').filter({ hasText: 'server.ts' }).waitFor();
    await page.locator('.dev-source .monaco-editor .view-line').filter({ hasText: 'createServer' }).first().waitFor();
    assert.equal(await page.locator('.dev-tab').filter({ hasText: 'server.ts' }).count(), 1);
  };
  const leader = rail.locator('.collab-leader[data-thread-id]');
  const switchView = async (view, trigger = view === 'chat' ? leader : tab(view)) => {
    await trigger.click();
    await page.locator('.t2-thread-body[data-view=' + view + ']').waitFor();
    if (view === 'chat') assert.equal(await leader.getAttribute('aria-current'), 'page');
    else assert.equal(await tab(view).getAttribute('aria-selected'), 'true');
    if (view === 'code') await page.locator('.ds-toolbar').waitFor();
    await checkLayout(view === 'chat' ? '成员记录' : views[view]);
  };
  const checkWidth = async () => {
    await settle();
    assert.equal(await grip.getAttribute('aria-valuenow'), '276');
    assert.equal(Math.round((await rail.boundingBox()).width), 276);
    assert.equal(await page.evaluate(() => localStorage.getItem('studio.sidebar.v6.width')), '276');
  };

  assert.equal(await rail.locator('.t2-thread-tabs [role=tab]').count(), Object.keys(views).length);
  await grip.press('ArrowRight');
  await checkWidth();
  await watchLayout(false);
  await capture('chat');
  await switchView('code');
  await treeFile.waitFor();
  await page.locator('.dev-welcome').waitFor();
  await checkTree(true);
  assert.ok(!(await footer.innerText()).includes(path.basename(cwd)));
  await filesButton.click();
  await checkTree(false);
  await filesButton.press('Enter');
  await checkTree(true);
  await page.locator('.dev-welcome-file').filter({ hasText: 'api.md' }).waitFor();
  assert.ok(await page.locator('.dev-welcome-file .studio-filename > span').evaluateAll(items =>
    items.length > 0 && items.every(item => item.scrollWidth <= item.clientWidth + 1)), 'short file names should fit including the extension');
  await capture('home');
  await quickOpen();
  await editor();
  await checkLayout('quick open');
  const closeFile = page.getByRole('button', { name: '关闭 server.ts', exact: true });
  await closeFile.click();
  await page.locator('.dev-welcome').waitFor();
  await treeFile.click();
  await editor();
  await capture('editor');
  const bar = await page.locator('.ds-toolbar').boundingBox();
  const tabs = await page.locator('.ds-toolbar .dev-tabs').boundingBox();
  const tools = await page.locator('.dev-crumb').boundingBox();
  assert.ok(tabs.y >= bar.y - 1 && tabs.y + tabs.height <= bar.y + bar.height + 1, 'tabs share the run toolbar');
  assert.ok(tools.y > tabs.y + tabs.height, 'file controls move below the source');
  const line = page.locator('.dev-source .monaco-editor .view-line').first();
  assert.ok(await line.evaluate(el => {
    const css = getComputedStyle(document.documentElement);
    const body = parseFloat(css.getPropertyValue('--text-body'));
    return parseFloat(getComputedStyle(el).fontSize) === body &&
      Math.round(el.getBoundingClientRect().height) === Math.round(body * parseFloat(css.getPropertyValue('--leading-body')));
  }), 'source follows body size and line spacing');
  // The virtual tree and painted rows must agree even many viewports away.
  const fileList = tree.getByRole('tree', { name: '工作区文件' });
  const folder = fileList.getByRole('treeitem').filter({ hasText: /^docs$/ });
  await folder.click();
  await fileList.locator('[title="docs/api.md"]').waitFor();
  await fileList.press('End');
  await settle();
  assert.ok(await fileList.evaluate(tree => {
    const items = [...tree.querySelectorAll('[role=treeitem]')];
    const focused = document.getElementById(tree.getAttribute('aria-activedescendant'));
    const area = tree.getBoundingClientRect();
    const item = focused?.getBoundingClientRect();
    return tree.scrollTop > tree.clientHeight && item && item.top >= area.top - 1 && item.bottom <= area.bottom + 1
      && items.every(row => Math.abs(row.getBoundingClientRect().height - parseFloat(row.style.height)) < 1);
  }), 'End should bring the last focused tree row into view without cumulative drift');
  await fileList.press('Home');
  await settle();
  const home = await fileList.evaluate(tree => {
    const item = document.getElementById(tree.getAttribute('aria-activedescendant'));
    return { top: tree.scrollTop, first: tree.querySelector('[role=treeitem]')?.textContent, focused: item?.textContent,
      root: document.activeElement?.getAttribute('role'), height: tree.clientHeight };
  });
  assert.equal(home.top, 0, 'Home must scroll back to row 1: ' + JSON.stringify(home));
  assert.equal(home.focused, 'docs', JSON.stringify(home));
  await folder.click();
  await treeFile.waitFor();
  const fileMenu = page.locator('.dev-crumb').getByRole('button', { name: '更多文件操作' });
  await fileMenu.click();
  await page.getByRole('menuitem', { name: '配置当前文件启动' }).waitFor();
  await page.keyboard.press('Escape');
  await settle();
  assert.ok(await fileMenu.evaluate(el => el === document.activeElement));
  const filter = tree.locator('button[aria-label="查找项目文件"]');
  await filter.click();
  const mode = tree.getByRole('button', { name: '搜索文件内容' });
  for (const pressed of ['true', 'false']) {
    await mode.click();
    assert.equal(await mode.getAttribute('aria-pressed'), pressed);
  }
  // Mode switches also focus the field, so close it before exercising the shortcut.
  await filter.click();
  assert.equal(await filter.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('ControlOrMeta+p');
  await page.waitForFunction(() => document.activeElement?.matches('.dev-studio .dev-tree input[type=search]'));
  await page.keyboard.press('Escape');
  assert.equal(await filter.getAttribute('aria-expanded'), 'false');
  const buttons = page.locator('.ds-toolbar .ds-run, .ds-toolbar .ds-debug, .ds-toolbar [aria-label="更多开发操作"]');
  const positions = () => buttons.evaluateAll(items => items.map(el => {
    const { x, y } = el.getBoundingClientRect();
    return [x, y];
  }));
  const original = await positions();
  assert.equal(original.length, 3);
  for (const name of ['断点和变量', '服务与资源', '运行日志']) {
    const output = name === '运行日志';
    const pane = page.locator(output ? '.ds-output' : '.ds-inspector');
    if (output) await toggleOutput();
    else await chooseTool(name);
    await pane.waitFor();
    await settle();
    assert.deepEqual(await positions(), original, name + ' toolbar moved');
    await pane.getByRole('button', { name: output ? '收起运行日志' : '关闭侧栏' }).click();
    await pane.waitFor({ state: 'hidden' });
    await checkLayout(name);
  }

  await chooseTool('断点和变量');
  await toggleOutput();
  await checkSplits();
  await checkWidth();
  await tab('code').click();
  await tree.waitFor({ state: 'hidden' });
  assert.equal(await tab('code').getAttribute('aria-expanded'), 'false');
  await tab('code').click();
  await tree.waitFor();
  assert.equal(await tab('code').getAttribute('aria-expanded'), 'true');
  await expectSize('tree', savedSizes.tree);
  await checkLayout('independent panes');
  await page.locator('.ds-inspector [aria-label="关闭侧栏"]').click();
  await toggleOutput();
  for (const view of ['diff', 'board', 'chat', 'code']) await switchView(view);
  await treeFile.click();
  await editor();
  await checkWidth();
  await checkLayout('editor reopened', true);
  await expectSize('tree', savedSizes.tree);
  await chooseTool('断点和变量');
  await toggleOutput();
  await expectSize('inspector', savedSizes.inspector);
  await expectSize('output', savedSizes.output);
  await page.locator('.ds-inspector [aria-label="关闭侧栏"]').click();
  await toggleOutput();

  await toggle.click();
  await page.locator('.studio-sidebar[data-closed=true]').waitFor({ state: 'attached' });
  assert.ok(await headerBranch.isVisible());
  await checkTree(true);
  await watchLayout(true);
  await page.keyboard.press('ControlOrMeta+p');
  await page.waitForFunction(() => document.activeElement?.matches('.dev-tree input[type=search]'));
  await page.locator('.dev-tree:visible [role=treeitem][title="server.ts"]').waitFor();
  await capture('collapsed');
  await page.keyboard.press('Escape');
  await treeFile.waitFor();
  assert.equal(await filter.getAttribute('aria-expanded'), 'false');
  await filesButton.click();
  await checkTree(false);
  await filesButton.click();
  await checkTree(true);
  await expectSize('tree', savedSizes.tree);
  await checkLayout('file list with collapsed navigation');
  await switchView('chat', rail.locator('[aria-label="后退"]'));
  await footer.waitFor({ state: 'hidden' });
  assert.equal(await headerBranch.innerText(), 'dev');
  await switchView('code', rail.locator('[aria-label="前进"]'));
  assert.ok(await headerBranch.isVisible());
  await checkLayout('collapsed history navigation', true);
  await toggle.click();
  await treeFile.waitFor();
  await checkWidth();

  // Resizing and theme changes must not reset the geometry used by the checks above.
  const frameWidth = 1390 - await page.evaluate(() => innerWidth);
  const minimum = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getMinimumSize()[0]);
  for (const width of [minimum, 1100, 1390]) await checkToolbar(width, frameWidth);
  await checkWidth();
  await expectSize('tree', savedSizes.tree);
  await chooseTool('断点和变量');
  await expectSize('inspector', savedSizes.inspector);
  await page.locator('.ds-inspector [aria-label="关闭侧栏"]').click();
  await closeFile.click();
  await page.locator('.dev-welcome').waitFor();
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await capture('dark-home');
  await filesButton.click();
  await checkTree(false);
  await capture('dark-tree-closed');
  assert.deepEqual(errors, []);
  console.log('Dev Studio layout passed. Screenshots:', out);
} finally {
  try { await app?.close(); }
  finally { await rm(sandbox, { recursive: true, force: true }); }
}
