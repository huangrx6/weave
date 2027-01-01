/** Rebuild a standalone comparison from the production loading renderer and exercise it offline. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const { build } = createRequire(import.meta.resolve('vite'))('esbuild');
const bundle = await build({
  entryPoints: ['web/src/shared/ui/motion/loading.ts'],
  bundle: true, write: false, globalName: 'companion',
});
const styles = await Promise.all(['typography', 'icon-sizes', 'tokens', 'palette']
  .map(name => readFile('web/src/styles/' + name + '.css', 'utf8')));
const template = await readFile('scripts/qa/fixtures/companion-loading.html', 'utf8');
const preview = template
  .replace('/* WEAVE_CSS */', () => styles.join('\n').replace(/^@import .*$/gm, ''))
  .replace('/* WEAVE_RENDERER */', () => bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script'));
const output = path.resolve('.qa/companion-loading');
await mkdir(output, { recursive: true });
await writeFile(path.join(output, 'preview.html'), preview);

const profile = await mkdtemp(path.join(output, 'profile-'));
let app, page;
try {
  const workspace = path.join(profile, 'workspace');
  await mkdir(workspace);
  ({ app } = await launchTestDesktop(workspace, profile, 1060, 740));
  const pending = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => {
    const win = new BrowserWindow({ width: 1060, height: 740, show: false,
      webPreferences: { partition: 'qa-companion-loading', backgroundThrottling: false, sandbox: true } });
    return win.loadURL('about:blank');
  });
  page = await pending;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setContent(preview);
  assert.deepEqual(errors, []);
  const canvases = page.locator('canvas');
  const capture = () => canvases.evaluateAll(list => list.map(c => {
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    if (!data.some((v, i) => i % 4 === 3 && v > 128)) throw Error('Empty loader');
    return c.toDataURL();
  }));
  const initial = await capture();
  assert.equal(new Set(initial).size, 9, 'distinct artwork in all three sizes');
  assert.deepEqual(await canvases.evaluateAll(list => list.map(c => [c.clientWidth, c.clientHeight])),
    Array(3).fill([[32, 18], [18, 18], [160, 90]]).flat());
  assert.equal(await page.locator('#play').innerText(), '播放');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByRole('button', { name: '暂停' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.narrative-live-duration').textContent.includes(' 1秒'));
  await page.locator('#play').click();
  const frozen = await capture();
  assert.ok(frozen.every((image, i) => image !== initial[i]), 'all nine animations should advance');
  await page.mouse.move(0, 0);
  await page.screenshot({ path: path.join(output, 'preview.png'), scale: 'css' });
  assert.ok((await capture()).every((image, i) => image === frozen[i]), 'pause should freeze all nine animations');
  await page.locator('#theme').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await capture();
  await page.screenshot({ path: path.join(output, 'light.png'), scale: 'css' });
  await page.locator('#theme').click();
  await page.locator('#play').click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('html[data-paused="true"]').waitFor();
  const restored = await capture();
  assert.ok(restored.every((image, i) => image === initial[i]), 'reduced motion restores the resting frame');
  // Sample through both skill releases as well as the compact versions.
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    for (const [suite, period] of [['sakura', 1.85], ['pikachu', 2.65], ['gojo', 3.8]]) {
      for (const dark of [false, true]) for (const w of [18, 32]) {
        canvas.width = 3 * w;
        canvas.height = 54;
        ctx.scale(3, 3);
        for (let i = 0; i < 60; i++) {
          window.companion.paintLoading(ctx, w, 18, suite, period * i / 60, dark);
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let visible = 0;
          for (let p = 3; p < pixels.length; p += 4) if (pixels[p] > 128) visible++;
          if (visible < 9 * 20) throw Error('Illegible ' + suite + ' frame ' + i);
        }
      }
    }
  });
  assert.deepEqual(errors, []);
  console.log('Three loading suites, both sizes, 5× detail, pause, theme and reduced motion passed:', output);
} finally {
  await page?.close().catch(() => {});
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
