/** Exercise the status Git popover in a disposable Git repository and Electron profile. Build first. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = path.resolve('.qa/git-panel');
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(output, 'test-'));
const cwd = path.join(root, 'workspace');
let app, page;
try {
  await mkdir(cwd);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Weave', '-c', 'user.email=qa@example.invalid', ...args],
    { cwd, input: '', encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'feat/spatial-studio-v3');
  await writeFile(path.join(cwd, 'README.md'), '# Weave\n');
  const files = Array.from({ length: 10 }, (_, i) => 'view-' + (i + 1) + '.md');
  for (const file of files) await writeFile(path.join(cwd, file), '# ' + file);
  git('add', 'README.md', ...files);
  const subject = 'feat(spatial,ui): polish Spatial Studio v3, global Command+K and workspace navigation';
  const body = [
    'Refine the desktop, sidebar, settings, and capability hubs.',
    '保留提交说明的换行，并在面板中显示完整的构建标识。',
    '7c8352ad'.repeat(10),
    '', 'Check both the project view and the thread view.',
    'Keep the history filter when returning to the list.',
    'Restore focus after closing the popover.',
    'Preserve the selected branch across refreshes.',
  ].join('\n');
  const hash = git('commit-tree', git('write-tree'), '-m', subject, '-m', body);
  git('update-ref', 'HEAD', hash);
  for (const branch of ['main', 'backup/content-ui-v1', 'backup/pre-spatial-redesign-20261213',
    'feat/very-long-branch-name-with-a-lot-of-context-that-must-fit-the-panel', 'fix/scroll-anchor', 'pi-team/t10', 'pi-team/t10-3d67',
    'pi-team/t10-4121', 'pi-team/t10-76e4', 'release/preview', 'test/layout']) git('branch', branch);
  git('update-ref', 'refs/remotes/origin/preview', hash);
  await writeFile(path.join(cwd, 'draft.md'), 'Draft');
  ({ app, page } = await launchTestDesktop(cwd, path.join(root, 'profile'), 1320, 810));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  const openProject = async (cwd, name) => {
    await app.evaluate(({ app }, entry) => {
      const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
      require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace(entry);
    }, { name, cwd });
    await page.evaluate(() => localStorage.setItem('pi-studio:spatial-nav:v2', JSON.stringify({ level: 'desktop' })));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('.spatial-folder-open').filter({ hasText: name }).click();
  };
  await openProject(cwd, 'Weave');
  const trigger = page.locator('.statusbar-git-trigger');
  const panel = page.getByRole('dialog', { name: 'Git 分支与工作树' });
  const search = panel.getByRole('searchbox', { name: '筛选分支' });
  const shot = async name => {
    await page.mouse.move(750, 200);
    await panel.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(resolve));
      await Promise.allSettled(el.getAnimations({ subtree: true })
        .filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished));
    });
    const { x, y, width, height } = await panel.boundingBox();
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css',
      clip: { x: x - 10, y: y - 12, width: width + 30, height: height + 60 } });
  };
  const theme = value => page.evaluate(theme => document.documentElement.dataset.theme = theme, value);
  await trigger.click();
  await panel.locator('.statusbar-git-row.is-current').waitFor();
  await theme('light');
  await shot('light');
  const bounds = await panel.boundingBox();
  const field = await search.boundingBox();
  assert.ok(await search.evaluate(node => node === document.activeElement));
  assert.ok(await panel.locator('.statusbar-git-row-name').filter({ hasText: 'very-long' })
    .evaluate(node => node.scrollWidth > node.clientWidth));
  await theme('dark');
  await shot('dark');
  await theme('light');
  await search.fill('preview');
  await panel.getByText('origin/preview', { exact: true }).waitFor();
  assert.deepEqual(await panel.boundingBox(), bounds);
  assert.deepEqual(await search.boundingBox(), field);
  await shot('filtered');
  await search.press('ArrowDown');
  const focused = panel.locator('.statusbar-git-row:focus');
  assert.equal(await focused.textContent(), 'release/preview');
  await page.keyboard.press('ArrowUp');
  assert.ok(await search.evaluate(node => node === document.activeElement));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused.textContent(), 'origin/preview');
  await page.keyboard.press('Enter');
  const menu = page.locator('.git-action-menu');
  await menu.getByText('检出为本地分支').waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await panel.locator('.statusbar-git-row').first().click({ button: 'right' });
  await menu.getByText('切换到此分支', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await search.fill('new-example');
  await panel.getByText('没有匹配的分支').waitFor();
  await panel.getByRole('button', { name: '新建分支', exact: true }).click();
  const prompt = panel.locator('.statusbar-git-inline-prompt');
  assert.equal(await prompt.getByRole('textbox').inputValue(), 'new-example');
  assert.equal(await panel.locator('.statusbar-git-quick-create').count(), 0);
  await shot('create');
  await page.keyboard.press('Escape');
  await prompt.waitFor({ state: 'hidden' });
  await panel.locator('.statusbar-git-dirty-stash').click();
  await prompt.getByText('取消').click();
  await search.fill('');
  await panel.getByRole('tab', { name: '提交历史' }).click();
  await panel.locator('.statusbar-git-history-row').first().waitFor();
  assert.deepEqual(await panel.boundingBox(), bounds);
  await shot('history');
  await panel.locator('.statusbar-git-history-row').first().click();
  await panel.locator('.statusbar-git-file-row').first().waitFor();
  await shot('detail');
  const card = panel.locator('.statusbar-git-commit-card');
  assert.equal(await card.locator('h4').textContent(), subject);
  assert.equal(await card.locator('p').textContent(), body);
  const checkDetail = async () => {
    const overflow = await card.evaluate(el => [el, ...el.children].filter(node =>
      node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight
    ).map(node => node.className));
    assert.deepEqual(overflow, []);
  };
  await checkDetail();
  await theme('dark');
  await shot('detail-dark');
  await theme('light');
  await panel.evaluate(el => { el.style.width = '284px'; });
  await checkDetail();
  await shot('detail-narrow');
  const lastFile = panel.locator('.statusbar-git-file-row').last();
  await lastFile.scrollIntoViewIfNeeded();
  assert.ok(await lastFile.evaluate(el => {
    const list = el.closest('.statusbar-git-list');
    return list.scrollTop > 0 && el.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom;
  }));
  await panel.evaluate(el => el.style.removeProperty('width'));
  await panel.getByText('返回列表').click();
  await panel.getByRole('tab', { name: '提交历史' }).press('ArrowLeft');
  await search.waitFor();
  await panel.locator('.statusbar-git-row.is-current').click();
  await menu.getByText('查看提交历史').click();
  await panel.locator('.statusbar-git-branch-chip').waitFor();
  await panel.getByRole('tab', { name: '分支', exact: true }).click();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate(node => node === document.activeElement));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const viewport = await page.context().newCDPSession(page);
  await viewport.send('Emulation.setDeviceMetricsOverride', { width: 960, height: 468, deviceScaleFactor: 1, mobile: false });
  await trigger.click();
  await panel.locator('.statusbar-git-row.is-current').waitFor();
  await panel.locator('.statusbar-git-new-btn').click();
  await prompt.waitFor();
  const small = await panel.boundingBox();
  assert.ok(small.y >= 0 && small.y + small.height <= 468);
  await shot('small');
  await panel.getByText('取消').click();
  await panel.getByRole('button', { name: '关闭 Git 面板' }).click();
  // With an unborn branch and no dirty files the panel should keep its anchor and use less space.
  const repo = path.join(root, 'minimal');
  git('init', '-q', '-b', 'main', repo);
  await viewport.send('Emulation.clearDeviceMetricsOverride');
  await openProject(repo, 'Minimal');
  await trigger.click();
  await panel.getByText('首次提交后，分支会显示在这里').waitFor();
  await shot('empty');
  assert.ok((await panel.boundingBox()).height < bounds.height);
  assert.equal(git('rev-parse', 'HEAD'), hash);
  assert.equal(git('branch', '--show-current'), 'feat/spatial-studio-v3');
  assert.deepEqual(errors, []);
} finally {
  await app?.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
