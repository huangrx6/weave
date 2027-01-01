/** Exercise actual developer tools in Chromium, with desktop data isolated in the fixture. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { materialFileTheme } from '../icons/material-file-theme.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/page-audit-tools');
await mkdir(output, { recursive: true });
const cacheDir = await mkdtemp(path.join(output, 'cache-'));
const server = await createServer({
  root, configFile: false, cacheDir, esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { include: ['react/jsx-dev-runtime'], entries: ['scripts/qa/fixtures/tool-pages.tsx'] },
  plugins: [materialFileTheme(), {
    name: 'tool-pages-qa',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end('<!DOCTYPE html><html data-platform="darwin" data-reduced-motion="true" data-theme="light"><link rel="icon" href="data:,"><div id="root"></div><script type="module" src="/scripts/qa/fixtures/tool-pages.tsx"></script></html>');
      });
    },
  }],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined), headless: true });
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => { console.error(error.message); errors.push(error.message); });
  page.on('console', line => { if (line.type() === 'error') console.error(line.text().slice(0, 300)); });
  await page.goto(server.resolvedUrls.local[0], { timeout: 60000, waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.showExample, {}, { timeout: 60000 });
  for (const [name, width, height, theme, empty] of [
    ['history', 960, 612, 'light'],
    ['tree', 233, 496, 'light'], ['tree', 244, 500, 'dark', true],
    ['studio', 278, 420, 'light'], ['studio', 381, 590, 'dark'], ['studio', 822, 526, 'light', true],
    ['files', 238, 510, 'light'], ['files', 378, 520, 'dark'],
    ['changes', 486, 576, 'dark'], ['changes', 630, 534, 'light'], ['changes', 1080, 715, 'dark'],
    ['changes', 975, 687, 'light', true], ['push', 668, 540, 'dark'], ['pull', 668, 540, 'light'],
  ]) {
    await page.mouse.move(0, 0);
    await page.setViewportSize({ width, height });
    await page.evaluate(args => window.showExample(...args), [name, !!empty, theme]);
    if (name === 'history') await page.locator('.git-commit-diff-stats').waitFor();
    else if (name === 'tree') await page.locator(empty ? '.explorer-tree-note' : '.explorer-row[aria-level="2"]').first().waitFor();
    else if (name === 'files') {
      await page.getByRole('button', { name: '搜索文件内容' }).click();
      await page.locator('.explorer-search input').fill('showPanel');
      await page.locator('.explorer-summary').waitFor();
    } else if (name === 'changes') await page.locator(empty ? '.git-review-empty' : '.git-commit-diff-stats').first().waitFor();
    else if (name === 'studio') await page.locator(empty ? '.dev-welcome-message[role=status]' : '.dev-welcome-file').first().waitFor();
    else await page.locator('.git-sync-row').first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    if (process.env.WEAVE_QA_SCREENSHOTS) {
      await page.screenshot({ animations: 'disabled', path: path.join(output, name + '-' + width + '.png') });
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name);
    if (name === 'history') {
      await page.getByRole('button', { name: '下一个文件' }).click();
      assert.equal(await page.locator('.git-commit-diff-pathbar code').textContent(), 'src/components/search/SearchResults.tsx');
    }
    if (name === 'tree' && !empty) {
      // Keep the tree mounted. A different cwd must invalidate the previous directory and selection.
      await page.evaluate(() => window.showExample('tree', false, 'light', 'other-project'));
      const retry = page.getByRole('button', { name: '重试' });
      await retry.waitFor();
      assert.equal(await page.getByRole('treeitem').count(), 0);
      assert.ok(await retry.evaluate(button => button.getBoundingClientRect().right <= innerWidth));
      await retry.click();
      await page.getByRole('treeitem', { name: /README/ }).waitFor();
    }
    if (name === 'studio' && !empty) {
      await page.locator('.dev-welcome-more').click();
      assert.equal(await page.locator('.dev-welcome-file').count(), 25);
      await page.getByRole('combobox').fill('index.ts');
      await page.getByRole('option').first().waitFor();
      assert.equal(await page.getByRole('option').count(), 2);
      await page.getByRole('combobox').press('ArrowDown');
      assert.equal(await page.getByRole('option').last().getAttribute('aria-selected'), 'true');
    }
    if (name === 'files') {
      assert.ok(await page.locator('.explorer-search input').evaluate(input => input.clientWidth >= 120));
      assert.ok(await page.locator('.explorer-dirname').first().evaluate(dir => dir.clientWidth > 30));
      await page.getByRole('button', { name: '筛选文件范围' }).click();
      await page.getByPlaceholder('例如 src/**/*.ts').waitFor();
    }
    if (name === 'changes' && empty) {
      assert.equal(await page.locator('.git-review-clean').count(), 1);
      assert.equal(await page.getByLabel('提交说明').count(), 0);
    }
    if (name === 'changes' && !empty) {
      assert.ok(await page.locator('.git-commit-diff-pathbar > span').first().evaluate(label =>
        label.offsetHeight <= label.parentElement.clientHeight && label.clientWidth >= 30));
      assert.ok(await page.locator('.git-review .detail-heading h2').evaluate(title => title.scrollWidth <= title.clientWidth));
      await page.getByRole('searchbox').fill('missing.ts');
      assert.equal(await page.locator('.git-review-clean').count(), 0);
      await page.getByLabel('提交说明').fill('测试草稿');
      await page.getByRole('searchbox').fill('index.ts');
      assert.equal(await page.locator('.git-review-row').count(), 2);
      // A refresh can clear the file list independently of the user's local draft.
      await page.evaluate(() => {
        const read = window.piApi.gitWorkspaceRead;
        window.piApi.gitWorkspaceRead = async (...args) => ({ ...await read(...args), files: [] });
      });
      await page.getByLabel('刷新 Git 状态').click();
      await page.getByText('当前没有可显示的文件差异').waitFor();
      assert.equal(await page.getByLabel('提交说明').inputValue(), '测试草稿');
    }
    console.log('✓', name, width, theme, empty ? 'empty' : '');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
  await rm(cacheDir, { recursive: true, force: true });
}
