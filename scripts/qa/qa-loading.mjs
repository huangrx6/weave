/**
 * Exercise the launch animation and loading layouts offline.
 * NODE_ENV=production node scripts/qa/qa-loading.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium } from 'playwright-core';
import { build, createServer } from 'vite';

mkdirSync('.qa', { recursive: true });
const output = mkdtempSync(resolve('.qa/loading-'));
const render = (Component, props, label) => renderToStaticMarkup(createElement(Component, props, label));
let vite, browser;
try {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
    cacheDir: resolve(output, 'vite'), esbuild: { jsx: 'automatic' }, optimizeDeps: { noDiscovery: true } });
  const { LoadingIndicator, LoadingState } = await vite.ssrLoadModule('/web/src/shared/ui/LoadingState.tsx');
  const { PageLoading } = await vite.ssrLoadModule('/web/src/shared/ui/PageLoading.tsx');
  const index = readFileSync('web/index.html', 'utf8');
  const launch = index.match(/<section\b[^>]*id="launch-screen"[^>]*>[\s\S]*?<\/section>/)?.[0];
  assert.ok(launch, 'The launch screen must be present before React mounts');
  const bundle = await build({
    configFile: false, publicDir: false, logLevel: 'error', cacheDir: resolve(output, 'vite'),
    build: { target: 'es2022', write: false, rollupOptions: {
      input: resolve('web/src/shell/launch/launch-screen.ts'), output: { inlineDynamicImports: true },
    } },
  });
  const script = bundle.output.find(item => item.isEntry).code;
  const logo = readFileSync('assets/pi-mark.svg').toString('base64');
  const css = ['styles/typography', 'styles/icon-sizes', 'styles/tokens', 'styles/palette', 'shared/styles/pi-mark',
    'shell/styles/launch-screen', 'styles/loading', 'shared/styles/page-loading']
    .map(name => readFileSync('web/src/' + name + '.css', 'utf8')).join('\n')
    .replace(/^@import .*$/gm, '').replaceAll('../../../../assets/pi-mark.svg', 'data:image/svg+xml;base64,' + logo);
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 840, height: 660 }, reducedMotion: 'no-preference' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent(`<!doctype html><html lang="zh-CN" data-theme="light"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Weave · 加载动效</title>
<style>${css}
*{box-sizing:border-box}body{margin:0;background:var(--surface-chrome);color:var(--text);font:var(--font-body)}
main{max-width:840px;margin:auto;padding:32px}header,nav,button{display:flex;align-items:center;gap:10px}
header{justify-content:space-between;flex-wrap:wrap;margin-bottom:24px}
h1{font:var(--font-title);margin:0}button{font:var(--font-label);padding:8px 12px;border-radius:var(--radius-control);cursor:pointer;color:inherit;background:var(--surface-canvas);border:1px solid var(--border)}
main>section{display:grid;grid-template-columns:1.4fr 1fr;gap:14px}article{position:relative;background:var(--surface-canvas);border:1px solid var(--border);border-radius:var(--radius-card);display:grid;place-items:center;min-height:170px}
#launch-screen{position:absolute}
article:first-child{grid-row:span 2}small{position:absolute;left:16px;top:12px;font:var(--font-description);color:var(--muted);z-index:6}
footer{display:flex;align-items:center;gap:26px}footer button{background:var(--button-bg);color:var(--on-button);cursor:default}
@media(max-width:650px){main{padding:16px}main>section{grid-template-columns:1fr}article:first-child{min-height:250px}}
</style><main><header><h1>Weave · 加载动效</h1><nav><button id="theme">切换深浅色</button><button id="motion">减少动态效果</button></nav></header><section>
<article><small>页面</small>${render(PageLoading, {}, '正在读取计划…')}</article>
<article>${launch}</article>
<article><small>侧栏</small>${render(LoadingState, { variant: 'panel' }, '正在打开文件…')}</article>
<article><small>内容区</small>${render(LoadingState, { variant: 'section' }, '正在读取模型…')}</article>
<article><small>行内与按钮</small><footer>${render(LoadingState, {}, '正在连接…')}<button disabled>${render(LoadingIndicator, { size: 14 })}保存中</button></footer></article>
</section></main><script>
const root = document.documentElement.dataset;
document.querySelector('#theme').onclick = () => root.theme = root.theme === 'light' ? 'dark' : 'light';
document.querySelector('#motion').onclick = e => {
  root.reducedMotion = String(root.reducedMotion !== 'true');
  e.target.textContent = root.reducedMotion === 'true' ? '恢复动态效果' : '减少动态效果';
};
</script><script type="module">${script.replace(/<\/script/gi, '<\\/script')}</script></html>`);
  await page.locator('#launch-screen[data-visible=true] canvas').waitFor();
  await page.locator('#launch-screen[data-status=true] #launch-status').waitFor();
  const canvas = page.locator('#launch-screen canvas');
  const capture = () => canvas.evaluate(el => {
    const data = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
    const pixels = new Uint32Array(data.buffer);
    if (!pixels.some(pixel => pixel !== pixels[0])) throw new Error('Empty launch artwork');
    return el.toDataURL();
  });
  async function checkMotion(expected) {
    // Let attribute observers and media-query listeners draw their resting frame.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const first = await capture();
    await page.waitForTimeout(250);
    assert.equal(first !== await capture(), expected, expected ? 'Waiting animation stalled' : 'Reduced motion still animates');
  }
  const marks = page.locator('.loading-weave,.loading-indicator');
  const counts = () => marks.evaluateAll(els => els.map(el => el.getAnimations({ subtree: true }).filter(a => a.animationName === 'weave-thread').length));
  const boxes = () => marks.evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
  const centered = (actual, expected, name) =>
    assert.ok(Math.abs(actual - expected) <= 1, name + ' offset by ' + (actual - expected) + 'px');
  async function bounds(selector) {
    return page.locator(selector).evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { cx: x + width / 2, cy: y + height / 2, left: x, right: x + width, top: y, bottom: y + height };
    });
  }
  const initial = await boxes();
  assert.deepEqual(initial.map(b => b.width), [48, 31, 24, 15, 14]);
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.click('#theme');
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    assert.deepEqual(await counts(), Array(5).fill(3));
    await checkMotion(true);
    assert.deepEqual(await boxes(), initial);
    for (const variant of ['section', 'panel']) {
      const state = '.loading-state--' + variant;
      const area = await bounds('article:has(' + state + ')');
      const mark = await bounds(state + ' .loading-weave');
      const label = await bounds(state + ' .loading-state-label');
      centered(mark.cx, area.cx, variant + ' mark');
      centered(label.cx, area.cx, variant + ' label');
      centered((mark.top + label.bottom) / 2, area.cy, variant + ' content');
    }
    const footer = await bounds('footer');
    for (const selector of ['.loading-state--inline .loading-indicator', '.loading-state-label', 'button .loading-indicator']) {
      centered((await bounds('footer ' + selector)).cy, footer.cy, selector);
    }
    await page.click('#motion');
    assert.deepEqual(await counts(), Array(5).fill(0));
    await checkMotion(false);
    await page.click('#motion');
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual(await counts(), Array(5).fill(0));
  await checkMotion(false);
  // Check when the discovery result can be dismissed. No provider requests are made.
  const { ModelSettings } = await vite.ssrLoadModule('/web/src/features/models/ModelSettings.tsx');
  const settings = (discovery, catalog) => render(ModelSettings, {
    providers: [{ id: 'sample', name: 'OpenAI', enabled: true, api: 'openai-responses', baseUrl: '', auth: 'api-key' }],
    models: [], enabledModels: [], defaultModelSelection: { modelRef: '', label: '', thinkingLevels: ['default'] },
    providerModels: { sample: catalog }, providerCatalogState: {}, providerDiscovery: { sample: discovery },
    expandedProvider: 'sample', modelView: 'all', modelQuery: '', actions: {},
  });
  const settingsCss = ['styles/app/01-shell-foundation', 'shared/styles/buttons', 'styles/app/17-settings-surface',
    'features/models/styles/model-settings'].map(name => readFileSync('web/src/' + name + '.css', 'utf8')).join('\n');
  const showDiscovery = (discovery, catalog = []) => page.setContent(`<!doctype html><html lang="zh-CN"><style>${css}
${settingsCss}</style><body>${settings(discovery, catalog)}</body></html>`);
  const dismiss = page.getByRole('button', { name: '关闭模型发现结果' });
  await showDiscovery({ loading: true });
  assert.equal(await dismiss.count(), 0);
  assert.equal(await page.locator('.model-stage :is(.loading-indicator, .loading-weave)').count(), 1);
  assert.ok(await page.getByRole('button', { name: '获取模型', exact: true }).isDisabled());
  assert.equal(await page.locator('.model-stage-empty-box').count(), 0);
  const panel = '.model-stage-loading';
  for (const [theme, width] of [['dark', 1080], ['light', 340], ['dark', 140]]) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.setViewportSize({ width, height: 800 });
    const area = await bounds(panel);
    const mark = await bounds(panel + ' .loading-indicator');
    const label = await bounds(panel + ' .loading-state-label');
    if (width === 140) assert.ok(label.bottom - label.top > 1.5 * (mark.bottom - mark.top), 'Narrow label should wrap');
    centered((mark.left + label.right) / 2, area.cx, 'discovery message');
    centered(mark.cy, area.cy, 'discovery indicator');
    centered(label.cy, area.cy, 'discovery label');
    assert.ok(mark.left >= area.left && label.right <= area.right, 'Discovery message overflows');
  }
  await page.setViewportSize({ width: 840, height: 660 });
  await showDiscovery({ loading: true }, [{ id: 'sample/saved', model: 'saved', name: 'Saved', provider: 'sample' }]);
  assert.ok(await page.locator('.model-stage [data-model-id="sample/saved"]').isVisible());
  assert.ok(await page.locator(panel).isVisible());
  assert.equal(await dismiss.count(), 0);
  for (const result of [{ models: [{ id: 'example', name: 'Example' }] }, { models: [] }, { error: '读取失败' }]) {
    await showDiscovery(result);
    assert.equal(await page.locator(panel).count(), 0);
    assert.ok(await dismiss.isVisible() && await dismiss.isEnabled());
  }
  assert.deepEqual(errors, []);
  console.log('Launch artwork, 6 loading surfaces, alignment, both themes and reduced motion passed');
} finally {
  try { await Promise.all([browser?.close(), vite?.close()]); }
  finally { rmSync(output, { recursive: true, force: true }); }
}
