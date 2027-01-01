/** Exercise global diff preferences and project-level Git entry points in an isolated desktop. Build first. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDisclosure } from './fixtures/check-disclosure.mjs';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

const qa = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(qa, { recursive: true });
const output = await mkdtemp(path.join(qa, 'git-settings-'));
console.log(output);
// Keep the empty workspace outside the checkout so Git cannot find a parent repository.
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'weave-git-')));
const workspace = path.join(root, 'learning-scout');
const profile = path.join(root, 'profile');
let app, page;
try {
  await mkdir(workspace);
  await mkdir(profile);
  ({ app, page } = await launchProjectDesktop(workspace, profile, 1396, 872));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const settings = page.locator('.settings-preference-page.git-settings');
  const preview = settings.locator('.git-diff-preview');
  const button = name => settings.getByRole('button', { name, exact: true });
  const wrap = settings.getByRole('switch', { name: '长行自动换行' });
  const summary = settings.locator('.git-diff-example > summary');
  const assertPreferencesOnly = async () => {
    await settings.getByRole('group', { name: '默认差异布局' }).waitFor();
    await wrap.waitFor();
    assert.equal(await settings.locator('.settings-preference-card').count(), 1);
    assert.equal(await settings.locator('.git-workspace-card, .git-worktree-card, .git-create-tree-btn').count(), 0);
    assert.equal(await settings.getByRole('button', { name: /打开工作区|刷新 Git 状态|打开 Git 面板/ }).count(), 0);
    assert.equal(await settings.locator('.git-diff-example').evaluate(node => node.open), false);
    assert.equal(await preview.count(), 0);
  };
  async function open(theme) {
    await page.locator('.spatial-shell').waitFor();
    await page.evaluate(theme => {
      const key = 'pi-studio:preferences';
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) || '{}'), theme }));
    }, theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
    await page.locator('.studio-sidebar-space-menu').getByText('系统设置', { exact: true }).click();
    await page.locator('.settings-nav-row[data-settings-page="git"]').click();
    await assertPreferencesOnly();
  }
  async function capture(name) {
    await page.mouse.move(0, 0);
    await settings.evaluate(async node => {
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(node.getAnimations({ subtree: true })
        .filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished));
    });
    const { x, y, width, height } = await settings.boundingBox();
    await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled',
      clip: { x: x - 20, y: y - 16, width: width + 40, height: height + 16 } });
  }
  await open('dark');
  await capture('dark');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await checkDisclosure(summary, '.git-diff-example');
  await preview.locator('.diff-columns').waitFor();
  const y = async () => (await wrap.boundingBox()).y;
  const top = await y();
  await button('单列').click();
  await preview.locator('.diff-unified').waitFor();
  assert.equal(await preview.locator('.diff-line').count(), 6);
  assert.equal(await y(), top);
  await button('左右对照').click();
  await preview.locator('.diff-hscroll-row').waitFor();
  const scrollBar = preview.locator('.diff-hscroll').first();
  await preview.hover();
  await scrollBar.evaluate(node => { node.scrollLeft = 36; });
  await page.waitForFunction(() => document.querySelector('.git-diff-preview .diff-pane').scrollLeft > 0);
  await wrap.click();
  await preview.locator('.diff-paired').waitFor();
  assert.equal(await y(), top);
  assert.ok(await preview.locator('.diff-code').evaluateAll(lines => lines.some(el => el.offsetHeight > 24)));
  await checkDisclosure(summary, '.git-diff-example');
  await preview.waitFor({ state: 'detached' });
  await open('light');
  assert.equal(await button('左右对照').getAttribute('aria-pressed'), 'true');
  assert.equal(await wrap.getAttribute('aria-checked'), 'true');
  await capture('light');
  await summary.press('Enter');
  await preview.locator('.diff-paired').waitFor();
  await capture('preview');
  assert.ok(await preview.evaluate(node => node.getBoundingClientRect().bottom <= node.closest('details').getBoundingClientRect().bottom));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await checkDisclosure(summary, '.git-diff-example');
  await preview.waitFor({ state: 'detached' });
  await checkDisclosure(summary, '.git-diff-example');
  await button('自适应').click();
  await settings.evaluate(node => { node.style.maxWidth = '490px'; });
  await preview.locator('.diff-unified').waitFor();
  assert.ok(await settings.evaluate(node => node.scrollWidth <= node.clientWidth));
  await button('左右对照').click();
  await preview.locator('.diff-paired').waitFor();
  assert.ok(await preview.evaluate(node => node.scrollWidth <= node.clientWidth));

  // Open an actual project after saving the preferences without one.
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: workspace });
  await writeFile(path.join(workspace, 'editor.ts'), 'export const editor = {};\n');
  await app.evaluate(({ app }, entry) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace(entry);
  }, { cwd: workspace, name: 'Git QA' });
  await page.evaluate(() => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'desktop' })));
  await page.reload();
  await page.locator('.spatial-folder-open').filter({ hasText: 'Git QA' }).click();
  const panel = page.getByRole('dialog', { name: 'Git 分支与工作树' });
  const choose = async name => {
    await page.locator('.statusbar-git-trigger').click();
    await panel.getByRole('button', { name, exact: true }).click();
  };
  await choose('变更');
  const review = page.locator('.git-review');
  await review.getByText('editor.ts', { exact: true }).first().waitFor();
  await review.locator('.diff-paired').waitFor();
  await page.keyboard.press('Escape');
  await review.waitFor({ state: 'hidden' });
  await choose('管理工作树');
  const trees = page.locator('.git-worktrees-dialog');
  await trees.locator('.git-worktree-row').first().waitFor();
  await trees.getByRole('button', { name: '创建工作树' }).waitFor();
  await trees.locator('.git-tree-more').first().click();
  const menu = page.getByRole('menu').filter({ hasText: '复制路径' });
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await trees.waitFor({ state: 'hidden' });
  await choose('Git 设置');
  await assertPreferencesOnly();
  assert.equal(await button('左右对照').getAttribute('aria-pressed'), 'true');
  assert.equal(await wrap.getAttribute('aria-checked'), 'true');
  assert.deepEqual(errors, []);
  console.log('Git display settings, preview, motion, persistence and project actions passed');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
