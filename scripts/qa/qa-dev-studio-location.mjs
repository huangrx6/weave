// Run with node scripts/qa/qa-dev-studio-location.mjs after building the renderer.
// All Git, SQLite and Electron state is confined to this disposable fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const out = path.resolve('.qa/dev-studio-location');
await mkdir(out, { recursive: true });
const sandbox = await mkdtemp(path.join(out, 'desktop-'));
const cwd = path.join(sandbox, 'weave');
const profile = path.join(sandbox, 'profile');
const managed = path.join(profile, 'data', 'worktrees', 'fixture', 'feature');
const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=' + path.join(sandbox, 'no-hooks'),
  '-c', 'user.name=Weave QA', '-c', 'user.email=qa@example.invalid', '-c', 'commit.gpgsign=false', ...args],
  { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(sandbox, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } }).trim();

let app, page;
const errors = [];
try {
  await mkdir(cwd);
  await mkdir(profile);
  await writeFile(path.join(cwd, 'main.js'), "const workspace = 'main-project';\nconsole.log(workspace);\n");
  git('init', '-q', '-b', 'dev');
  git('add', 'main.js');
  git('commit', '-qm', 'Fixture on dev');
  assert.equal(git('branch', '--show-current'), 'dev');
  const base = git('rev-parse', 'HEAD');
  await mkdir(path.dirname(managed), { recursive: true });
  git('worktree', 'add', '-q', '-b', 'qa-feature', managed, base);
  await writeFile(path.join(managed, 'main.js'), "const workspace = 'isolated-feature';\nconsole.log(workspace);\n");
  ({ app, page } = await launchProjectDesktop(cwd, profile, 1440, 920, { extraArgs: ['--weave-qa-hidden'] }));
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=5000');
    const now = Date.now();
    db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
      .run(cwd, 'weave', now, now);
    const thread = db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,isolation,worktree_id,branch_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
    function seed(id, number, worktreeId = '', branch = '') {
      thread.run(id, cwd, number, String(number), '', 'ready', 'answered', 'standalone', 'worktree', worktreeId, branch, now, now);
    }
    seed('pending', 111);
    seed('missing', 112, 'no-longer-registered', 'qa-deleted');
    seed('managed', 114, 'live-worktree', 'qa-feature');
    db.prepare('INSERT INTO weave_managed_worktrees(id,parent_conversation_id,name,workspace,repository_root,path,base_commit,branch_name,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run('live-worktree', 'managed', 'qa-feature', cwd, cwd, managed, base, 'qa-feature', 'active', now, now);
  } finally { db.close(); }

  const button = name => page.getByRole('button', { name, exact: true });
  const tab = page.locator('.t2-thread-tabs [aria-label="开发"]');
  const studio = page.locator('.dev-studio');
  const capture = async name => {
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.mouse.move(8, 8);
    await page.screenshot({ scale: 'css', animations: 'disabled', path: path.join(out, name + '.png') });
  };
  const view = async (threadId, active = 'code') => {
    await page.evaluate(route => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify(route)),
      { level: 'board', cwd, threadId, tab: active });
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await tab.waitFor();
  };
  const location = id => page.evaluate(async threadId => (await window.piApi.teamThreadGet(threadId)).runtimeLocation, id);
  const checkSource = async (root, marker) => {
    await studio.waitFor();
    const heading = studio.locator('.dev-tree > header strong');
    await heading.waitFor();
    assert.equal(await heading.getAttribute('title'), root);
    if (root === cwd) await studio.getByText(/主工作区/).first().waitFor();
    assert.equal(await page.locator('.spatial-file-trigger').count(), 0, 'the workbench already has a file tree');
    await studio.locator('.dev-tree [role=treeitem][title="main.js"]').click();
    await studio.locator('.monaco-editor .view-line').filter({ hasText: marker }).first().waitFor();
    await button('更多开发操作').waitFor();
  };

  await view('pending', 'chat');
  const first = await location('pending');
  assert.equal(first.kind, 'worktree_pending');
  assert.equal(first.cwd, cwd);
  assert.equal(first.branch, 'dev');
  assert.equal(first.hadMissingWorktree, false);
  console.log('Fixture ready: Git dev, pending with no missing worktree.');
  await tab.click();
  await page.locator('.dev-studio, .t2-empty-state').filter({ visible: true }).first().waitFor();
  if (!await studio.isVisible()) {
    await capture('pending');
    assert.fail('Pending thread incorrectly blocked: ' + await page.locator('.t2-empty-state:visible').first().innerText());
  }
  await checkSource(cwd, 'main-project');
  await capture('pending');
  await button('更多开发操作').click();
  await page.getByRole('menu', { name: '更多开发操作' }).getByRole('menuitem', { name: '回到对话', exact: true }).click();
  await studio.waitFor({ state: 'detached' });
  await view('pending');
  await checkSource(cwd, 'main-project');
  console.log('PASS chat to studio, main workspace file, return and restored code tab.');

  assert.equal((await location('missing')).hadMissingWorktree, true);
  await view('missing');
  const blocked = async () => {
    await button('重新检查').waitFor();
    await button('回到对话').waitFor();
    assert.equal(await studio.count(), 0, 'A missing worktree must not open the project directory');
  };
  await blocked();
  await capture('missing');
  await button('重新检查').click();
  assert.equal((await location('missing')).hadMissingWorktree, true);
  await page.locator('button:enabled').filter({hasText:'重新检查'}).waitFor();
  await blocked();
  await button('回到对话').click();
  await button('重新检查').waitFor({ state: 'detached' });
  console.log('PASS missing worktree blocked initially and on retry.');

  const tree = await location('managed');
  assert.equal(tree.kind, 'worktree');
  assert.equal(tree.cwd, managed);
  // Simulate a temporarily disconnected tree. The same thread must reopen
  // its original working copy on retry once it becomes available again.
  await rename(managed, managed + '-offline');
  await view('managed');
  await blocked();
  await rename(managed + '-offline', managed);
  await button('重新检查').click();
  await checkSource(managed, 'isolated-feature');
  assert.equal((await location('managed')).cwd, managed);
  assert.deepEqual(errors, []);
  console.log('PASS registered worktree opens its own directory and file.');
} catch (error) {
  if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).slice(-1100), errors);
  throw error;
} finally {
  try { await app?.close(); } finally { await rm(sandbox, { recursive: true, force: true }); }
}
