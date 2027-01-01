// Render the less common and destructive prompts without a live backend or any writes.
import { build } from 'vite';
import { materialFileTheme } from '../icons/material-file-theme.ts';
import { chromium } from 'playwright-core';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { recordSpacing } from './fixtures/spacing.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const capture = process.env.WEAVE_QA_CAPTURE;
const themes = process.env.WEAVE_QA_THEME ? [process.env.WEAVE_QA_THEME] : ['light', 'dark'];
assert.ok(themes.every(theme => ['light', 'dark'].includes(theme)));
const sizes = [[1280, 800], [1920, 1080], [1200, 620], [720, 560], [520, 740]];
const requested = process.argv.slice(2);
const internals = {
  'WorktreeSettings.tsx': 'CreateTreeDialog, RemoveTreeDialog',
  'RoleMemoryPanel.tsx': 'MemoryEditor',
  'TeamTemplatesView.tsx': 'ExtractFromBotDialog',
  'SkillHub.tsx': 'SkillInstallPreviewDialog',
  'CliMemoryReview.tsx': 'Review',
};

// Bundle in memory. Only this test entry can mount private dialog components directly.
const { output } = await build({
  root, configFile: false, publicDir: false, logLevel: 'error',
  esbuild: { jsx: 'automatic' },
  plugins: [materialFileTheme(), {
    name: 'dialog-fixtures',
    enforce: 'pre',
    transform(code, id) {
      const names = internals[basename(id)];
      if (names && id.startsWith(resolve(root, 'web/src') + '/')) return code + '\nexport { ' + names + ' };';
    },
  }],
  build: { target: 'esnext', write: false, minify: false, cssCodeSplit: false,
    rollupOptions: { input: resolve(root, 'scripts/qa/fixtures/dialog-cases.jsx') } },
});
const assets = new Map(output.map(item => ['/' + item.fileName, item]));
const script = output.find(item => item.isEntry).fileName;
const css = output.find(item => item.fileName.endsWith('.css')).fileName;
const html = `<!doctype html><html lang="zh-CN" data-platform="darwin"><meta charset="utf-8">
  <link rel="stylesheet" href="/${css}"><div id="root"></div><script type="module" src="/${script}"></script></html>`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
});
const failures = [];
try {
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => { console.error(error.message); failures.push(error.message); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://weave.test') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    const item = assets.get(url.pathname);
    if (!item) return route.abort();
    const type = { css: 'text/css', js: 'application/javascript', svg: 'image/svg+xml' }[item.fileName.split('.').pop()];
    return route.fulfill({ contentType: type, body: item.code ?? item.source });
  });
  await page.goto('http://weave.test');
  const ids = await page.evaluate(() => window.dialogIds);
  assert.equal(ids.filter(id => /^\d+$/.test(id)).length, 40);
  assert.deepEqual(ids.filter(id => !/^\d+$/.test(id)).sort(), [
    '19-empty', '20-empty', '35-long', '41-tunnels', '43-empty', 'excerpt',
  ]);
  for (const id of requested) assert.ok(ids.includes(id), 'Unknown dialog case ' + id);
  for (const id of requested.length ? requested : ids) {
    try {
      const panel = page.locator('dialog[open]').last();
      const viewports = id === '45' ? [[500, 480]] : sizes;
      const resize = async ([width, height]) => page.setViewportSize({ width, height });
      await resize(viewports[0]);
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, themes[0]);
      const steps = await page.evaluate(id => window.showDialog(id), id);
      for (const step of steps) {
        if (step.startsWith('css=')) await page.locator(step).first().click();
        else await page.getByText(step, { exact: true }).first().click();
      }
      await panel.waitFor();
      await panel.evaluate(async el => {
        await document.fonts.ready;
        await Promise.allSettled(el.getAnimations({ subtree: true })
          .filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished));
      });
      for (const theme of themes) {
        await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
        for (const [width, height] of viewports) {
          await resize([width, height]);
          const metrics = await panel.evaluate(async el => {
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            const card = el.querySelector(':scope > [data-dialog-size], :scope > .git-review') || el;
            const box = card.getBoundingClientRect();
            const issues = [];
            if (!box.width || !box.height) issues.push('empty dialog');
            const excerpt = card.querySelector('textarea[aria-label="摘录"]');
            if (excerpt) {
              const fields = card.querySelectorAll('.settings-field');
              for (const field of fields) {
                const gap = field.lastElementChild.getBoundingClientRect().top - field.firstElementChild.getBoundingClientRect().bottom;
                if (gap < 6) issues.push('missing field label gap');
              }
              const bottomGap = card.querySelector('footer').getBoundingClientRect().top - excerpt.getBoundingClientRect().bottom;
              if (bottomGap > 24) issues.push('blank space below excerpt: ' + bottomGap);
            }
            const memory = card.querySelector('.role-memory-tabs');
            if (memory && memory.scrollWidth > memory.clientWidth + 1) issues.push('clipped memory categories');
            const tabs = card.querySelector('.ds-config-sections');
            if (tabs && tabs.scrollHeight > tabs.clientHeight + 1) issues.push('clipped launch tabs');
            if (box.left < -1 || box.right > innerWidth + 1 || box.top < -1 || box.bottom > innerHeight + 1)
              issues.push('outside viewport');
            const frames = card.querySelectorAll('header, footer, .dialog-body, .detail-body, .confirm-body, .confirm-actions, .settings-form-grid, .settings-form-section');
            for (const node of [card, ...frames]) {
              if (node.scrollWidth > node.clientWidth + 1 && node.offsetHeight) issues.push(node.className + ' overflow ' + (node.scrollWidth - node.clientWidth));
            }
            return { title: el.getAttribute('aria-label') || card.querySelector('h2')?.innerText, w: card.offsetWidth, h: card.offsetHeight, issues };
          });
          if (width === viewports[0][0] && theme === themes[0]) console.log(id, metrics.title, metrics.w, metrics.h);
          await recordSpacing(page, 'dialog-' + id, 'dialog[open]:not(:has(~ dialog[open]))');
          if (metrics.issues.length) failures.push([id, theme, width, metrics.issues]);
          if (capture && theme === themes[0] && (width === viewports[0][0] || width === 520)) {
            const frame = panel.locator(':scope > [data-dialog-size], :scope > .git-review').first();
            await (await frame.count() ? frame : panel).screenshot({ path: resolve(capture, id + '-' + theme + '-' + width + '.png'), animations: 'disabled' });
          }
        }
      }
      if (id === '35-long') {
        const catalog = panel.locator('.skill-catalog-dialog');
        assert.equal(await catalog.getAttribute('data-dialog-size'), 'lg');
        await catalog.getByRole('textbox', { name: '搜索技能' }).fill('发布检查 23');
        assert.equal(await catalog.locator('.skill-hub-item').count(), 1);
        assert.equal(await catalog.getAttribute('data-dialog-size'), 'lg');
      }
    } catch (error) {
      console.error(id, error.message.slice(0, 380));
      failures.push([id, error.message.split('\n')[0]]);
      await page.reload();
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual(failures, []);
