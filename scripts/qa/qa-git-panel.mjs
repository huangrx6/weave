/** Exercise the header Git popover in a disposable Git repository and Electron profile. Build first. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';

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
  git('config', 'user.name', 'Weave');
  git('config', 'user.email', 'qa@example.invalid');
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
  for (const branch of ['main', 'backup/2026-12-24-board-before-redesign-76c843e1', 'backup/content-ui-v1', 'backup/pre-spatial-redesign-20261213',
    'feat/very-long-branch-name-with-a-lot-of-context-that-must-fit-the-panel', 'fix/scroll-anchor', 'pi-team/t10', 'pi-team/t10-3d67',
    'pi-team/t10-4121', 'pi-team/t10-76e4', 'release/preview', 'test/layout']) git('branch', branch);
  git('update-ref', 'refs/remotes/origin/preview', hash);
  git('update-ref', 'refs/remotes/origin/feat/spatial-studio-v3', hash);
  git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  git('config', 'branch.feat/spatial-studio-v3.remote', 'origin');
  git('config', 'branch.feat/spatial-studio-v3.merge', 'refs/heads/feat/spatial-studio-v3');
  git('worktree', 'add', '-q', path.join(root, 'scroll-review'), 'fix/scroll-anchor');
  await writeFile(path.join(cwd, 'draft.md'), 'Draft');
  ({ app, page } = await launchProjectDesktop(cwd, path.join(root, 'profile'), 1320, 810, { extraArgs: ['--weave-qa-hidden'] }));
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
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
  const trigger = page.locator('.spatial-header-left .statusbar-git-trigger');
  await trigger.waitFor();
  await page.mouse.move(750, 200);
  assert.equal(await trigger.innerText(), 'feat/spatial-studio-v3');
  const branchHeight = await trigger.locator('svg.lucide-branch').evaluate(icon => {
    const stroke = parseFloat(getComputedStyle(icon).strokeWidth);
    const label = icon.nextElementSibling;
    return (icon.getBBox().height + stroke) * icon.getScreenCTM().d / parseFloat(getComputedStyle(label).fontSize);
  });
  assert.ok(branchHeight >= 0.65 && branchHeight <= 0.85, 'Visible branch height should be close to cap height');
  assert.equal(await page.locator('.studio-status-bar').count(), 0);
  assert.match(await trigger.getAttribute('title'), /未提交改动/);
  const panel = page.getByRole('dialog', { name: 'Git 分支与工作树' });
  const search = panel.getByRole('searchbox', { name: '筛选分支' });
  const shot = async (name, hoverTarget) => {
    if (hoverTarget) await hoverTarget.hover();
    else await page.mouse.move(750, 200);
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
  const branchAppearance = () => trigger.evaluate(async el => {
    const style = getComputedStyle(el);
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
    const nav = getComputedStyle(el.closest('nav'));
    return {
      background: style.backgroundColor, color: style.color, secondary: nav.color,
      navBackground: nav.backgroundColor, border: style.borderColor,
      height: el.offsetHeight, width: el.offsetWidth,
    };
  });
  for (const mode of ['dark', 'light']) {
    await theme(mode);
    const header = page.locator('.spatial-header');
    await header.screenshot({ path: path.join(output, 'header-' + mode + '.png'), scale: 'css', animations: 'disabled' });
    const idle = await branchAppearance();
    assert.equal(idle.color, idle.secondary);
    assert.equal(idle.border, 'rgba(0, 0, 0, 0)');
    assert.notEqual(idle.background, idle.navBackground, 'The branch has a subtle tint in ' + mode);
    await trigger.hover();
    const hover = await branchAppearance();
    assert.notEqual(hover.background, idle.background);
    assert.equal(hover.height, idle.height);
    assert.equal(hover.width, idle.width);
    await page.mouse.move(750, 200);
    await branchAppearance();
  }
  const inspect = async (name, target) => {
    await target.waitFor();
    await page.mouse.move(650, 60);
    for (const mode of ['dark', 'light']) {
      await theme(mode);
      await target.evaluate(async node => {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const surface = node.closest('.pi-side-drawer, dialog') || node;
        await Promise.allSettled(surface.getAnimations({ subtree: true })
          .filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished));
      });
      const box = await target.boundingBox();
      assert.ok(await target.evaluate(node => node.scrollWidth <= node.clientWidth + 1), name + ' overflow');
      const viewport = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
      assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.width <= viewport.w + 1 && box.y + box.height <= viewport.h + 1, name);
      const x = Math.max(0, box.x - 12), y = Math.max(0, box.y - 12);
      await page.screenshot({ path: path.join(output, name + '-' + mode + '.png'), scale: 'css',
        // Keep local directory prefixes out of screenshots used for visual review.
        mask: [target.locator('.git-tree-destination bdi, .git-tree-fields small:last-of-type, .git-worktree-row .git-path')],
        maskColor: mode === 'dark' ? '#464646' : '#dedede',
        clip: { x, y, width: Math.min(viewport.w - x, box.width + 24), height: Math.min(viewport.h - y, box.height + 24) } });
    }
  };
  const escape = async target => {
    await page.keyboard.press('Escape');
    await target.waitFor({ state: 'hidden' });
  };
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await trigger.click();
  await panel.locator('.statusbar-git-row.is-current').waitFor();
  await theme('light');
  await shot('light');
  const bounds = await panel.boundingBox();
  const anchor = await trigger.boundingBox();
  assert.ok(bounds.y > anchor.y + anchor.height, 'Git opens below the title bar');
  assert.ok(Math.abs(bounds.x - anchor.x) <= 1, 'Git opens aligned to the branch name');
  const field = await search.boundingBox();
  assert.ok(await search.evaluate(node => node === document.activeElement));
  const local = panel.getByRole('button', { name: /^本地分支/ });
  assert.equal(await local.locator('svg.lucide-branch').count(), 1);
  const remote = panel.getByRole('button', { name: /^远程分支/ });
  const changes = panel.getByRole('button', { name: /项未提交更改/ });
  const menu = page.locator('.git-action-menu');
  const rows = panel.getByRole('option');
  const prompt = panel.locator('.statusbar-git-inline-prompt');
  const branch = name => panel.getByRole('option', { name, exact: true });
  const current = rows.first();
  assert.equal(await rows.nth(0).getAttribute('aria-selected'), 'true');
  assert.equal(await rows.nth(0).locator('.git-tracking').textContent(), 'origin/feat/spatial-studio-v3');
  assert.equal(await rows.nth(1).getAttribute('aria-label'), 'main');
  const longName = panel.locator('.statusbar-git-row-name').filter({ hasText: 'very-long' });
  assert.ok(await longName.locator('.git-name-start').evaluate(node => node.scrollWidth > node.clientWidth));
  assert.match(await longName.locator('.git-name-tail').textContent(), /the-panel$/);
  assert.ok(await longName.locator('.git-name-tail').evaluate(node => node.scrollWidth <= node.clientWidth));
  await theme('dark');
  await shot('dark');
  const backup = panel.getByRole('button', { name: 'backup', exact: true });
  const child = branch('backup/content-ui-v1');
  assert.equal(await backup.getAttribute('aria-expanded'), 'false');
  assert.equal(await backup.locator('.statusbar-git-folder-count').textContent(), '3');
  assert.equal(await child.count(), 0);
  const fold = await backup.evaluate(async button => {
    const box = document.getElementById(button.getAttribute('aria-controls'));
    const height = () => box.getBoundingClientRect().height;
    const toggle = async () => {
      button.click();
      await Promise.resolve();
      const transitions = box.getAnimations();
      // Sample real CSS transitions at a fixed point, independent of machine speed.
      for (const motion of transitions) motion.currentTime = motion.effect.getTiming().duration * 0.35;
      return { height: height(), opacity: Number(getComputedStyle(box).opacity), inert: box.inert };
    };
    const finish = () => Promise.all(box.getAnimations().map(motion => motion.finished));
    const closed = height();
    const opening = await toggle();
    await finish();
    const open = height();
    const closing = await toggle();
    button.click();
    await Promise.resolve();
    const reversed = height();
    await finish();
    return { closed, opening, open, closing, reversed, restored: height() };
  });
  assert.equal(fold.closed, 0);
  for (const frame of [fold.opening, fold.closing]) {
    assert.ok(frame.height > 0 && frame.height < fold.open, JSON.stringify(fold));
    assert.ok(frame.opacity > 0 && frame.opacity < 1, JSON.stringify(fold));
  }
  assert.ok(!fold.opening.inert && fold.closing.inert);
  assert.ok(Math.abs(fold.reversed - fold.closing.height) < 1, JSON.stringify(fold));
  assert.equal(fold.restored, fold.open);
  assert.equal(await child.locator('.statusbar-git-row-name').textContent(), 'content-ui-v1');
  assert.deepEqual(await panel.boundingBox(), bounds);
  const children = panel.getByRole('listbox', { name: 'backup', exact: true });
  await children.evaluate(node => node.scrollIntoView({ block: 'nearest' }));
  // Reproduce adjacent keyboard focus and pointer hover without overriding the styles.
  await backup.press('ArrowRight');
  assert.ok(await children.getByRole('option').first().evaluate(node => node === document.activeElement));
  await shot('folders-open', child);
  const assertRowGap = async (first, second) => {
    const a = await first.boundingBox(), b = await second.boundingBox();
    assert.ok(b.y - a.y - a.height >= 2, 'Adjacent Git highlights need a visible gap');
  };
  await assertRowGap(rows.nth(0), rows.nth(1));
  await assertRowGap(backup, children.getByRole('option').first());
  await assertRowGap(child, children.getByRole('option').last());
  await search.fill('content-ui');
  assert.equal(await backup.count(), 0);
  assert.equal(await child.locator('.statusbar-git-row-name').textContent(), 'backup/content-ui-v1');
  await search.press('Escape');
  assert.equal(await backup.getAttribute('aria-expanded'), 'true');
  await child.click();
  await menu.getByText('重命名分支…').click();
  assert.equal(await prompt.getByRole('textbox').inputValue(), 'backup/content-ui-v1');
  await escape(prompt);
  await child.focus();
  await page.keyboard.press('ArrowLeft');
  assert.ok(await backup.evaluate(node => node === document.activeElement));
  await page.keyboard.press('ArrowLeft');
  assert.equal(await backup.getAttribute('aria-expanded'), 'false');
  await panel.locator('.statusbar-git-folder-branches').waitFor({ state: 'detached' });
  await search.fill('backup/');
  assert.equal(await rows.count(), 3);
  await search.press('Escape');
  assert.equal(await backup.getAttribute('aria-expanded'), 'false');
  await changes.click();
  assert.deepEqual(await panel.locator('.statusbar-git-change-counts b').allTextContents(), ['0', '0', '1']);
  await local.click();
  assert.equal(await rows.count(), 2);
  await shot('collapsed');
  await search.fill('preview');
  assert.equal(await rows.count(), 2);
  await search.press('Enter');
  await menu.getByText('切换到此分支', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await search.inputValue(), 'preview');
  await page.keyboard.press('Escape');
  assert.equal(await search.inputValue(), '');
  assert.equal(await local.getAttribute('aria-expanded'), 'false');
  assert.equal(await rows.count(), 2);
  await local.click();
  await remote.click();
  assert.equal(await panel.getByRole('listbox', { name: '远程分支' }).count(), 0);
  await remote.click();
  await changes.click();
  await theme('light');
  await current.click();
  await inspect('menu-current', menu);
  await escape(menu);
  await branch('fix/scroll-anchor').click();
  await inspect('menu-occupied', menu);
  await escape(menu);
  await branch('main').click({ button: 'right' });
  await inspect('menu-local', menu);
  await menu.getByText('基于此分支新建…').click();
  await inspect('new-branch', panel);
  const submit = prompt.locator('button[type=submit]');
  const input = prompt.getByRole('textbox');
  await input.fill('main');
  assert.ok(await submit.isDisabled());
  await input.fill('bad..branch');
  assert.ok(await submit.isDisabled());
  await inspect('invalid-branch', panel);
  await escape(prompt);
  await branch('main').click();
  await menu.getByText('合并到当前分支…').click();
  assert.deepEqual(await prompt.locator('code').allTextContents(), ['main', 'feat/spatial-studio-v3']);
  await inspect('merge', panel);
  await escape(prompt);
  await longName.click();
  await inspect('menu-long', menu);
  await menu.getByText('将当前分支变基到此处…').click();
  assert.equal(await prompt.locator('code').first().textContent(), 'feat/spatial-studio-v3');
  await inspect('rebase', panel);
  assert.ok(await prompt.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await escape(prompt);
  await branch('main').click();
  await menu.getByText('重命名分支…').click();
  await inspect('rename', panel);
  assert.ok(await submit.isDisabled());
  await escape(prompt);
  await branch('main').click();
  await menu.getByText('删除分支…').click();
  await inspect('delete', panel);
  await escape(prompt);
  await panel.locator('.statusbar-git-dirty-stash').click();
  await inspect('stash', panel);
  await escape(prompt);
  await search.fill('preview');
  await panel.getByRole('option', { name: 'origin/preview', exact: true }).waitFor();
  assert.deepEqual(await panel.locator('mark').allTextContents(), ['preview', 'preview']);
  assert.equal(await panel.locator('.statusbar-git-quick-create').count(), 0);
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
  await menu.getByText('检出为本地分支').waitFor();
  await inspect('menu-remote', menu);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await panel.locator('.statusbar-git-row').first().click({ button: 'right' });
  await menu.getByText('切换到此分支', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await search.fill('new-example');
  await panel.getByText('没有匹配的分支').waitFor();
  await search.press('Enter');
  assert.equal(await panel.locator('.statusbar-git-quick-create').count(), 1);
  await panel.locator('.statusbar-git-quick-create').click();
  assert.equal(await input.inputValue(), 'new-example');
  await escape(prompt);
  assert.equal(git('branch', '--show-current'), 'feat/spatial-studio-v3');
  await panel.getByRole('button', { name: '新建分支', exact: true }).click();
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
  await theme('dark');
  await shot('history-dark');
  await theme('light');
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
  const diff = page.locator('.git-commit-diff-dialog');
  await panel.locator('.statusbar-git-file-row').first().click();
  await diff.locator('.git-commit-diff-stats').waitFor();
  assert.ok(await panel.isHidden());
  await inspect('diff', page.locator('.pi-side-drawer').filter({ has: diff }));
  const previous = diff.getByRole('button', { name: '上一个文件' });
  const next = diff.getByRole('button', { name: '下一个文件' });
  assert.ok(await previous.isDisabled());
  await next.click();
  await diff.locator('.git-commit-diff-pathbar').getByText('view-1.md', { exact: true }).waitFor();
  await diff.locator('.git-commit-diff-file').last().click();
  assert.ok(await next.isDisabled());
  await previous.click();
  assert.ok(await next.isEnabled());
  await escape(diff);
  await card.waitFor();
  await panel.locator('.statusbar-git-file-row:focus').waitFor();
  await theme('dark');
  await panel.locator('.statusbar-git-file-row').last().click();
  await diff.locator('.git-commit-diff-stats').waitFor();
  assert.ok(await next.isDisabled());
  await escape(diff);
  await panel.locator('.statusbar-git-file-row:focus').waitFor();
  assert.ok(await panel.locator('.statusbar-git-file-row').last().evaluate(node => node === document.activeElement));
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
  await panel.getByRole('button', { name: /^管理工作树/ }).click();
  const trees = page.locator('.git-worktrees-dialog');
  const treeDrawer = page.locator('.pi-side-drawer').filter({ has: trees });
  await trees.locator('.git-worktree-row').nth(1).waitFor();
  await inspect('worktrees', treeDrawer);
  await trees.locator('.git-tree-more').last().click();
  const treeMenu = page.getByRole('menu').filter({ hasText: '复制路径' });
  await inspect('tree-menu', treeMenu);
  await escape(treeMenu);
  await trees.locator('.git-tree-open').last().click({ button: 'right' });
  await treeMenu.getByText('移除工作树').click();
  const form = page.locator('dialog.settings-dialog[open]');
  await form.getByText('移入回收站').waitFor();
  await inspect('tree-remove', form);
  await escape(form);
  await trees.locator('.git-create-tree-btn').click();
  await form.getByLabel('新分支名称').waitFor();
  await inspect('tree-create', form);
  await form.getByRole('button', { name: '已有分支' }).click();
  await form.locator('.pi-select-trigger').click();
  await page.getByRole('listbox', { name: '本地分支' }).waitFor();
  await inspect('tree-select', page.getByRole('listbox', { name: '本地分支' }));
  await escape(page.getByRole('listbox', { name: '本地分支' }));
  assert.equal(await form.getByLabel('工作树名称').inputValue(), 'workspace-main');
  await form.getByRole('button', { name: '新建分支' }).click();
  await form.getByLabel('新分支名称').fill('main');
  assert.ok(await form.locator('button[type=submit]').isDisabled());
  await form.getByLabel('新分支名称').fill('qa/linked');
  await form.getByLabel('工作树名称').fill('bad/name');
  assert.ok(await form.locator('button[type=submit]').isDisabled());
  await inspect('tree-invalid', form);
  await form.getByText('恢复建议名称').click();
  assert.equal(await form.getByLabel('工作树名称').inputValue(), 'workspace-qa-linked');
  await form.locator('button[type=submit]').click();
  await form.waitFor({ state: 'hidden' });
  await trees.getByText('qa/linked', { exact: true }).waitFor();
  assert.match(git('worktree', 'list', '--porcelain'), /branch refs\/heads\/qa\/linked/);
  await escape(trees);
  await trigger.click();
  await search.waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate(node => node === document.activeElement));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const viewport = await page.context().newCDPSession(page);
  await viewport.send('Emulation.setDeviceMetricsOverride', { width: 960, height: 468, deviceScaleFactor: 1, mobile: false });
  await trigger.click();
  await panel.locator('.statusbar-git-row.is-current').waitFor();
  await backup.click();
  assert.equal(await backup.evaluate(button => document.getElementById(button.getAttribute('aria-controls')).getAnimations().length), 0);
  await backup.click();
  assert.equal(await panel.locator('.statusbar-git-folder-branches').count(), 0);
  await panel.locator('.statusbar-git-new-btn').click();
  await prompt.waitFor();
  const small = await panel.boundingBox();
  assert.ok(small.y >= 0 && small.y + small.height <= 468);
  await shot('small');
  await panel.getByText('取消').click();
  await panel.getByRole('button', { name: '关闭 Git 面板' }).click();
  await viewport.send('Emulation.clearDeviceMetricsOverride');
  await theme('dark');
  await trigger.click();
  await panel.locator('.statusbar-git-dirty-stash').click();
  await input.fill('QA draft');
  assert.equal(await submit.innerText(), '贮藏');
  await submit.click();
  await page.getByText('已贮藏更改', { exact: true }).first().waitFor();
  await prompt.waitFor({ state: 'hidden' });
  assert.match(git('stash', 'list'), /QA draft/);
  assert.equal(git('show', 'stash@{0}^3:draft.md'), 'Draft');
  assert.equal(git('status', '--porcelain'), '');
  await panel.locator('.statusbar-git-dirty-stash').waitFor({ state: 'hidden' });
  await theme('light');
  await panel.locator('.statusbar-git-new-btn').click();
  await input.fill('qa/check');
  await submit.click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(git('branch', '--show-current'), 'qa/check');
  await writeFile(path.join(cwd, 'follow-up.md'), 'Follow-up');
  await trigger.click();
  await panel.getByRole('button', { name: '刷新分支' }).click();
  await changes.waitFor();
  await panel.getByRole('button', { name: 'feat', exact: true }).click();
  await branch('feat/spatial-studio-v3').click();
  await menu.getByText('携带更改切换', { exact: true }).click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(git('status', '--porcelain'), '?? follow-up.md');
  assert.equal(git('stash', 'list', '--format=%gs').split('\n').length, 1);
  assert.equal(git('show', 'stash@{0}^3:draft.md'), 'Draft');
  // With an unborn branch and no dirty files the panel should keep its anchor and use less space.
  const repo = path.join(root, 'minimal');
  git('init', '-q', '-b', 'main', repo);
  await openProject(repo, 'Minimal');
  assert.equal(await trigger.innerText(), 'main');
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
