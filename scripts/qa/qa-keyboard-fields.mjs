/** Check composition and keyboard scrolling in Chromium, with desktop data isolated in the fixture. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { materialFileTheme } from '../icons/material-file-theme.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/keyboard-fields');
await mkdir(output, { recursive: true });
const server = await createServer({
  root, configFile: false, cacheDir: path.join(output, 'vite'), esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { entries: ['scripts/qa/fixtures/keyboard-fields.tsx'] },
  plugins: [materialFileTheme(), {
    name: 'keyboard-fields-qa',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end('<!DOCTYPE html><html data-platform="darwin" data-reduced-motion="true" data-theme="light"><link rel="icon" href="data:,"><div id="root"></div><script type="module" src="/scripts/qa/fixtures/keyboard-fields.tsx"></script></html>');
      });
    },
  }],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined), headless: true });
  const errors = [];
  const open = async view => {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => { console.error(error.message); errors.push(error.message); });
    await page.goto(server.resolvedUrls.local[0] + '#' + view);
    return page;
  };
  const diff = await open('diff');
  await diff.getByText('开始').focus();
  for (const name of ['修改前', '修改后', '单列差异']) {
    await diff.keyboard.press('Tab');
    const region = diff.getByRole('region', { name: 'example.ts · ' + name });
    assert.ok(await region.evaluate(el => el === document.activeElement && getComputedStyle(el).outlineStyle !== 'none'));
    await diff.keyboard.press('ArrowRight');
    await diff.waitForFunction(() => document.activeElement.scrollLeft > 0);
  }
  await diff.keyboard.press('Tab');
  assert.equal(await diff.locator(':focus').innerText(), '结束');
  await diff.locator('.diff-pane-inner').evaluateAll(nodes => nodes.forEach(node => node.textContent = 'short'));
  await diff.waitForFunction(() => !document.querySelector('.diff-view [tabindex="0"]'));
  console.log('Split and unified diff keyboard scrolling and non-overflow Tab order passed.');
  for (const [view, label, value] of [
    ['project', '服务器目录路径', '/示例'],
    ['file', '新文件名', '文書.md'],
    ['plan', /额外可读目录/, '/資料'],
  ]) {
    const page = await open(view);
    if (view === 'project') await page.getByText('示例主机', { exact: true }).click();
    if (view === 'file') await page.getByRole('button', { name: '新建文件' }).first().click();
    const input = page.getByRole('textbox', { name: label });
    for (const [text, key] of [['中文', { isComposing: true }], ['日本語', { keyCode: 229 }]]) {
      const candidate = value + text;
      await input.fill(candidate);
      await input.dispatchEvent('compositionstart', { data: text });
      await input.dispatchEvent('keydown', { key: 'Enter', ...key, bubbles: true, cancelable: true });
      if (view === 'file') await input.dispatchEvent('keydown', { key: 'Escape', ...key, bubbles: true });
      await input.dispatchEvent('compositionend', { data: text });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
      assert.deepEqual(await page.evaluate(() => window.calls), []);
      assert.equal(await input.inputValue(), candidate);
      assert.equal(await page.locator('.plan-read-root-chip, .remote-ide-dirty-dot').count(), 0);
    }
    await input.fill(value);
    await input.press('Enter');
    if (view === 'file') await page.locator('.remote-ide-dirty-dot').waitFor();
    if (view === 'project') assert.deepEqual(await page.evaluate(() => window.calls), [value]);
    if (view === 'plan') assert.equal(await page.locator('.plan-read-root-chip span').innerText(), value);
    console.log(view, 'composition, keyCode 229 and normal Enter passed.');
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
