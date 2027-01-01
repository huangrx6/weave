// Run after pnpm run build on macOS. All terminal input targets disposable Git fixtures.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop, runPaletteCommand } from './fixtures/isolated-desktop.mjs';
import { checkTabHover } from './fixtures/tab-hover.mjs';

const out = path.resolve(process.env.WEAVE_QA_CAPTURE || '.qa/dev-studio-terminal');
await mkdir(out, { recursive: true });
const sandbox = await mkdtemp(path.join(out, 'desktop-'));
const cwd = path.join(sandbox, 'atlas-commerce');
const profile = path.join(sandbox, 'profile');
const worktree = path.join(profile, 'data', 'worktrees', 'fixture', 'atlas-refund');
const threadId = 'refund';
const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=' + path.join(sandbox, 'no-hooks'), ...args],
  { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(sandbox, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } }).trim();

async function createFixture() {
  await mkdir(path.join(cwd, 'src'), { recursive: true });
  await mkdir(path.join(cwd, 'tests'));
  await mkdir(path.dirname(worktree), { recursive: true });
  // Keep user configuration, command history and identifying information out of this shell.
  await writeFile(path.join(profile, '.zshrc'), [
    'unset HISTFILE', 'bindkey -e', 'export PATH="$QA_NODE_DIR:$PATH"', "PROMPT='%F{green}%1~%f › '", '',
  ].join('\n'));
  await writeFile(path.join(cwd, 'package.json'), JSON.stringify({
    name: 'atlas-commerce', private: true, type: 'module', scripts: { test: 'node tests/refund.test.js' },
  }, null, 2));
  await writeFile(path.join(cwd, 'README.md'), '# Atlas Commerce\n');
  const source = `/**
 * 校验退款申请，返回本次退款后的可退余额。
 */
export function approveRefund(order, amount) {
  const { paid, refunded } = order
  const available = paid - refunded

  if (amount > available) {
    throw new RangeError('退款金额超过可退余额')
  }

  return {
    orderId: order.id,
    amount,
    remaining: available - amount,
    status: 'approved',
  }
}
`;
  await writeFile(path.join(cwd, 'src/refund.js'), source.replace('amount >', 'amount >='));
  await writeFile(path.join(cwd, 'tests/refund.test.js'), `import assert from 'node:assert/strict'
import { approveRefund } from '../src/refund.js'

const order = { id: 'ORD-1024', paid: 120, refunded: 40 }
assert.equal(approveRefund(order, 79).remaining, 1)
console.log('  ✓  部分退款  ·  退 79 元，剩余 1 元')
assert.equal(approveRefund(order, 80).remaining, 0)
console.log('  ✓  全额退款  ·  退 80 元，剩余 0 元')
assert.throws(() => approveRefund(order, 81), RangeError)
console.log('  ✓  超额退款  ·  拒绝 81 元的申请')
console.log('\\n3 项测试全部通过')
`);
  git('init', '-q', '-b', 'dev');
  git('add', '.');
  // An unborn worktree exercises real PTY ownership without creating commits.
  git('worktree', 'add', '--orphan', '-q', '-b', 'fix/refund', worktree);
  for (const file of ['src', 'tests', 'README.md', 'package.json']) {
    await cp(path.join(cwd, file), path.join(worktree, file), { recursive: true });
  }
  await writeFile(path.join(worktree, 'src/refund.js'), source);
}

function seedThread() {
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  try {
    const now = Date.now();
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
      .run(cwd, 'Atlas Commerce', now, now);
    db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,isolation,worktree_id,branch_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(threadId, cwd, 1, '退款逻辑检查', '', 'ready', 'answered', 'standalone', 'worktree', 'fixture', 'fix/refund', now, now);
    db.prepare('INSERT INTO weave_managed_worktrees(id,parent_conversation_id,name,workspace,repository_root,path,base_commit,branch_name,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run('fixture', threadId, 'fix/refund', cwd, cwd, worktree, '', 'fix/refund', 'active', now, now);
    db.exec('COMMIT');
  } finally { db.close(); }
}

let app, page;
const errors = [];
try {
  await createFixture();
  Object.assign(process.env, { SHELL: '/bin/zsh', ZDOTDIR: profile, QA_NODE_DIR: path.dirname(process.execPath),
    QA_PROJECT: cwd, QA_WORKTREE: worktree });
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1440, 920, { extraArgs: ['--weave-qa-hidden'] }));
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ quitPolicy: 'clear' }));
  seedThread();

  const studio = page.locator('.dev-studio');
  const nav = page.locator('.t2-thread-tabs');
  const dock = studio.locator('.ds-console');
  const head = dock.locator('.ds-output-head:visible');
  const footer = studio.locator('.ds-statusbar');
  const logs = footer.getByRole('button', { name: '运行日志', exact: true });
  const shell = footer.getByRole('button', { name: '终端', exact: true });
  async function expectPanel(current) {
    await dock.waitFor({ state: current ? 'visible' : 'hidden' });
    assert.equal(await logs.getAttribute('aria-expanded'), String(current === logs));
    assert.equal(await shell.getAttribute('aria-expanded'), String(current === shell));
    if (current) {
      await dock.locator(current === logs ? '.ds-log-view' : '.ds-terminal-view').waitFor();
      assert.equal(await head.getByRole('tablist', { name: '底部面板' }).count(), 0);
    }
  }
  const view = dock.locator('.ds-terminal-view');
  const terminal = view.locator('.ds-terminal .xterm:visible');
  const session = n => head.getByRole('tab', { name: n === 1 ? 'zsh' : 'zsh (' + n + ')', exact: true });
  const toggle = () => page.keyboard.press('Control+Backquote');
  const toolbar = () => studio.locator('.ds-toolbar button').evaluateAll(buttons =>
    buttons.map(b => b.getAttribute('aria-label') || b.textContent));
  const focused = () => page.waitForFunction(() => document.activeElement?.matches('.ds-terminal .xterm-helper-textarea'));
  const command = async (line, result) => {
    await focused();
    await page.evaluate(() => { window.qaOutput = ''; });
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    await page.waitForFunction(text => window.qaOutput.includes(text), result);
  };
  async function checkSessions(primary, directory) {
    const add = head.getByRole('button', { name: '新建终端', exact: true });
    await expectPanel(shell);
    await session(1).waitFor();
    assert.equal(await head.getByRole('tab').count(), 1);
    assert.equal(await session(1).getAttribute('aria-selected'), 'true');
    assert.equal(await view.getByRole('button', { name: '新建终端' }).count(), 0);
    await page.evaluate(() => { window.qaOutput = ''; });
    await add.click();
    await session(2).waitFor();
    await page.waitForFunction(() => window.qaOutput.includes('›'));
    assert.equal(await head.locator('.ds-session-menu').count(), 0, 'terminal tabs have no session dropdown');
    assert.equal(await session(2).getAttribute('aria-selected'), 'true');
    assert.equal(await terminal.count(), 1);
    await page.mouse.move(8, 8);
    await page.evaluate(async () => { await document.fonts.ready; });
    const clip = await head.boundingBox();
    clip.width = Math.min(clip.width, 300);
    const theme = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.screenshot({ path: path.join(out, 'tabs-' + theme + '.png'), clip, animations: 'disabled' });
    const tabs = head.getByRole('tab');
    const positions = () => tabs.evaluateAll(items => items.map(item => item.getBoundingClientRect().left));
    const initial = await positions();
    assert.equal(await tabs.locator(':scope > svg').count(), 2);
    assert.ok(await session(2).evaluate(tab => {
      const active = tab.parentElement, inactive = active.previousElementSibling;
      return getComputedStyle(active).backgroundColor !== getComputedStyle(inactive).backgroundColor &&
        parseFloat(getComputedStyle(active).borderRadius) > 0 && getComputedStyle(active, '::after').content === 'none' &&
        inactive.getBoundingClientRect().left >= inactive.parentElement.getBoundingClientRect().left - 1 &&
        !!active.querySelector('button[aria-label="关闭终端"]');
    }), 'active terminal has a rounded background and inline close button, without an underline');
    await command('[[ -z "$session" && "$PWD" -ef "$' + directory + '" ]] && session=second && echo "new:$session"', 'new:second');
    await logs.click();
    await expectPanel(logs);
    await terminal.waitFor({ state: 'hidden' });
    await shell.click();
    await expectPanel(shell);
    await session(2).waitFor();
    assert.equal(await session(2).getAttribute('aria-selected'), 'true');
    await command('echo "back:$session"', 'back:second');
    await session(2).press('ArrowLeft');
    await command('echo "primary:$session"', 'primary:' + primary);
    assert.equal(await session(1).getAttribute('aria-selected'), 'true');
    assert.deepEqual(await positions(), initial, 'switching tabs must not move their neighbours');
    assert.equal(await terminal.count(), 1);
  }
  async function closeSecond(primary) {
    await session(2).click();
    await command('echo "second:$session"', 'second:second');
    await session(1).click();
    await focused();
    const active = head.locator('.ds-session[data-active=true]');
    const inactive = head.locator('.ds-session[data-active=false]');
    await checkTabHover(active, true);
    await checkTabHover(inactive, false);
    if (process.env.WEAVE_QA_CAPTURE) await head.screenshot({ path: path.join(out, primary + '-terminal-tabs.png'), scale: 'css' });
    const close = inactive.locator('.tab-close');
    assert.equal(await close.getAttribute('aria-label'), '关闭终端 zsh (2)');
    assert.ok(await close.evaluate(button => getComputedStyle(button).color === getComputedStyle(button.parentElement).color),
      'the close icon keeps the muted terminal colour');
    await close.click();
    assert.equal(await active.locator('[role=tab]').getAttribute('aria-label'), 'zsh');
    await page.locator('dialog[open]').getByRole('button', { name: '结束会话', exact: true }).click();
    await session(2).waitFor({ state: 'hidden' });
    assert.equal(await session(1).getAttribute('aria-selected'), 'true');
    await terminal.click();
    await command('echo "remaining:$session"', 'remaining:' + primary);
  }
  const capture = async name => {
    await page.mouse.move(8, 8);
    await expectPanel(shell);
    await session(1).waitFor();
    await session(2).waitFor();
    await terminal.waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await page.screenshot({ path: path.join(out, name + '.png'), scale: 'css', animations: 'disabled' });
  };
  async function enter(thread) {
    const location = thread ? { level: 'board', cwd, threadId, tab: 'chat' } : { level: 'project', cwd };
    await page.evaluate(route => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify(route)), location);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    // The first thread terminal and extra project shells use different event streams.
    await page.evaluate(() => {
      window.qaOutput = '';
      const read = event => {
        if (event.type === 'data') window.qaOutput += event.data;
      };
      window.piApi.onTeamThreadTerminalEvent(read);
      window.piApi.onTerminalEvent(read);
    });
    if (thread) {
      await nav.waitFor();
      assert.deepEqual(await nav.getByRole('tab').evaluateAll(tabs => tabs.map(t => t.ariaLabel)), ['画板', '开发', '变更']);
      await nav.getByRole('tab', { name: '开发' }).click();
    } else await runPaletteCommand(page, '打开开发');
    await studio.waitFor();
    await expectPanel();
    assert.equal(await view.locator('.xterm').count(), 0);
  }

  await enter(false);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await logs.click();
  await expectPanel(logs);
  const initialHeight = (await dock.boundingBox()).height;
  assert.equal(await view.locator('.xterm').count(), 0);
  assert.equal(await page.evaluate(() => window.qaOutput), '');
  await logs.click();
  await expectPanel();
  await shell.click();
  await terminal.waitFor();
  await page.waitForFunction(() => window.qaOutput.includes('›'));
  await command('[[ "$PWD" -ef "$QA_PROJECT" ]] && session=project && echo "root:$session"', 'root:project');
  assert.equal((await dock.boundingBox()).height, initialHeight);
  await checkSessions('project', 'QA_PROJECT');
  await shell.click();
  await expectPanel();
  await shell.click();
  await expectPanel(shell);
  await command('echo "tab:$session"', 'tab:project');
  await toggle();
  await expectPanel();
  await toggle();
  await command('echo "shortcut:$session"', 'shortcut:project');
  await closeSecond('project');
  console.log('PASS independent project shells, switching, hiding, Ctrl+Backquote and confirmed close.');

  // Closing the final session collapses the panel. A later click opens one fresh shell.
  await dock.locator('[role=separator][data-pane=output]').press('Shift+ArrowUp');
  const preferred = (await dock.boundingBox()).height;
  await head.getByRole('button', { name: '关闭终端', exact: true }).click();
  await page.locator('dialog[open]').getByRole('button', { name: '结束会话', exact: true }).click();
  await expectPanel();
  await logs.click();
  await expectPanel(logs);
  assert.equal(await view.locator('.xterm').count(), 0);
  assert.equal((await dock.boundingBox()).height, preferred);
  await page.evaluate(() => { window.qaOutput = ''; });
  await shell.click();
  await expectPanel(shell);
  await terminal.waitFor();
  await session(1).waitFor();
  assert.equal(await head.getByRole('tab').count(), 1);
  await page.waitForFunction(() => window.qaOutput.includes('›'));
  await command('[[ -z "$session" ]] && echo "fresh:$((1+1))"', 'fresh:2');
  assert.equal((await dock.boundingBox()).height, preferred);
  await dock.locator('[role=separator][data-pane=output]').dblclick();
  console.log('PASS last-session collapse, fresh shell on reopen and restored panel height.');

  await enter(true);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  const tree = name => studio.locator('.dev-tree [role=treeitem][title="' + name + '"]');
  await tree('src').click();
  await tree('src/refund.js').dblclick();
  await studio.locator('.monaco-editor .view-line').filter({ hasText: 'approveRefund' }).first().waitFor();
  const before = await toolbar();
  await toggle();
  await terminal.waitFor();
  await page.waitForFunction(() => window.qaOutput.includes('›'));
  await command('[[ "$PWD" -ef "$QA_WORKTREE" ]] && session=refund && echo "cwd:$session"', 'cwd:refund');
  await checkSessions('refund', 'QA_WORKTREE');
  // A pending command in one PTY must keep running while another receives input.
  await command('echo "ready:$session"; sleep 1; echo "finished:$session"', 'ready:refund');
  await session(2).click();
  await focused();
  await page.waitForFunction(() => window.qaOutput.includes('finished:refund'));
  await session(1).click();
  await focused();
  const grip = dock.locator('[role=separator][data-pane=output]');
  await grip.press('Shift+ArrowUp');
  await grip.press('Shift+ArrowUp');
  const height = (await dock.boundingBox()).height;
  await head.getByRole('button', { name: '最大化面板' }).click();
  assert.ok((await dock.boundingBox()).height > height);
  await head.getByRole('button', { name: '还原面板' }).click();
  assert.equal((await dock.boundingBox()).height, height);
  await terminal.click();
  await page.keyboard.press('Control+l');
  await command('node tests/refund.test.js', '3 项测试全部通过');
  await page.waitForFunction(() => window.qaOutput.includes('›'));
  assert.deepEqual(await toolbar(), before);
  await capture('worktree');
  // Include the footer and the tabs together, using the current panel height.
  const clip = await dock.boundingBox();
  clip.height += (await footer.boundingBox()).height;
  await page.screenshot({ path: path.join(out, 'terminal-panel.png'), clip, scale: 'css', animations: 'disabled' });
  await page.locator('.studio-sidebar-toggle').click();
  await page.locator('.studio-sidebar[data-closed=true]').waitFor({ state: 'attached' });
  await capture('focus');
  await page.locator('.studio-sidebar-toggle').click();
  await nav.getByRole('tab', { name: '变更' }).click();
  await studio.waitFor({ state: 'hidden' });
  await nav.getByRole('tab', { name: '开发' }).click();
  await studio.waitFor();
  if (!await terminal.isVisible()) await toggle();
  await command('echo "restored:$session"', 'restored:refund');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 720));
  await page.waitForFunction(() => document.querySelector('.ds-shells')?.clientWidth < 580);
  await capture('narrow');
  const more = head.getByRole('button', { name: '更多终端操作' });
  assert.deepEqual(await head.locator('.ds-panel-actions').getByRole('button').evaluateAll(buttons => buttons.map(b => b.ariaLabel)),
    ['最大化面板', '收起终端']);
  for (const control of [logs, shell, more, head.getByRole('button', { name: '新建终端' }), session(1), session(2)]) {
    assert.ok(await control.evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), 'compact terminal action must remain clickable');
  }
  await more.click();
  await page.getByRole('menuitem', { name: '运行快捷命令与项目脚本' }).click();
  await page.getByRole('menuitem', { name: '返回终端操作' }).click();
  await page.getByRole('menuitem', { name: '清屏', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'hidden' });
  await closeSecond('refund');
  const oldRoute = { level: 'board', cwd, threadId, tab: 'terminal' };
  await page.evaluate(route => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify(route)), oldRoute);
  await page.reload();
  await terminal.waitFor();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('pi-studio:spatial-nav:v2'))?.tab === 'code');
  await page.reload();
  await studio.waitFor();
  assert.equal(await view.locator('.xterm').count(), 0);
  console.log('PASS compact menu, one-shot migration and lazy restore.');
  assert.deepEqual(errors, []);
  console.log('PASS worktree shells, actual tests, unchanged toolbar, resize, restore and both sessions after navigation.');
} finally {
  try {
    // Only the disposable test application owns these terminals.
    if (page && !page.isClosed()) {
      await page.waitForLoadState('domcontentloaded');
      await page.evaluate(() => window.piApi.terminalSessionsKillAll());
    }
  } finally {
    try { await app?.close(); } finally { await rm(sandbox, { recursive: true, force: true }); }
  }
}
