/** Inspect the real composer renderer at deterministic times, without making a model request. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const { build } = createRequire(import.meta.resolve('vite'))('esbuild');
const bundle = await build({
  entryPoints: ['web/src/shared/ui/motion/render.ts'],
  bundle: true, write: false, globalName: 'companion', loader: { '.webp': 'dataurl' },
});
const output = path.resolve('.qa/streaming-companion');
await mkdir(output, { recursive: true });
const styles = await Promise.all(['styles/typography', 'styles/icon-sizes', 'styles/tokens', 'styles/palette', 'shared/styles/motion-scene']
  .map(name => readFile('web/src/' + name + '.css', 'utf8')));
const css = styles.join('\n').replace(/^@import .*$/gm, '');
const template = await readFile('scripts/qa/fixtures/streaming-companion.html', 'utf8');
const preview = path.join(output, 'preview.html');
const renderer = bundle.outputFiles[0].text;
const roles = {
  sakura: {
    name: '樱庭纸鹤',
    thoughts: { scroll: '展开手卷', ink: '笔下生花', bell: '侧耳听铃', tea: '捧茶吹气' },
    actions: { crane: '纸鹤传书', petals: '花瓣停肩', fan: '折扇舞', wish: '合掌祈愿' },
  },
  pikachu: {
    name: '皮卡丘',
    thoughts: { listen: '竖耳听声', sniff: '闻闻小花', doze: '点头犯困', count: '数小脚印' },
    actions: { ball: '蓄力电球', apple: '抱苹果', tail: '尾巴放电', chase: '追星' },
  },
  gojo: {
    name: '五条悟',
    thoughts: { read: '翻阅手册', cube: '指尖转方块', sweets: '偷看甜点', stargaze: '连星成图' },
    actions: { fusion: '双球合流', blindfold: '轻抬眼罩', infinity: '无下限', domain: '领域展开' },
  },
};
// All three companions are mid-gesture when the first character of text arrives.
const scenario = { roles, starts: [0, 64, 128], duration: 130, fps: 60, initialSeed: 20261344 };
await writeFile(preview, template.replace('/* WEAVE_CSS */', () => css)
  .replace('/* WEAVE_SCENARIO */', JSON.stringify(scenario))
  .replace('/* WEAVE_RENDERER */', () => renderer.replace(/<\/script/gi, '<\\/script')));
console.log(preview);
const profile = await mkdtemp(path.join(output, 'profile-'));
let app;
try {
  const workspace = path.join(profile, 'workspace');
  await mkdir(workspace);
  const desktop = await launchTestDesktop(workspace, profile, 1000, 900);
  app = desktop.app;
  const { page } = desktop;
  await page.locator('.spatial-shell').waitFor();
  const viewport = await page.context().newCDPSession(page);
  await viewport.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1220, deviceScaleFactor: 2, mobile: false });
  await page.setContent(`<!doctype html><html lang="zh-CN" data-theme="dark"><style>
    ${css}
    body { margin: 0; background: var(--surface-canvas); color: var(--muted); font: 10px system-ui; }
    main { display: grid; width: max-content; grid-template-columns: 34px repeat(3, 174px); gap: 4px; text-align: center; padding-block: 6px; }
    span { align-self: center; }
    b { padding-top: 5px; color: var(--text); }
    strong { color: var(--text); font-size: 12px; }
    .motion-scene { height: 82px; background: linear-gradient(to bottom, transparent 44px, var(--border) 44px 45px, var(--composer-surface) 45px); }
  </style><main id="timeline"></main><main id="handoff"></main></html>`);
  await page.evaluate(renderer + '\nwindow.companion = companion; void 0;');
  const handoffRows = await page.evaluate(async ({ roles, starts, fps, initialSeed }) => {
    const { Frame, paint, ready } = window.companion;
    for (const image of await ready) if (image.status === 'rejected') throw image.reason;
    const label = (grid, text, tag = 'span') => {
      const node = document.createElement(tag);
      node.textContent = text;
      grid.append(node);
    };
    const capture = frame => {
      const host = document.createElement('div');
      host.className = 'motion-scene';
      host.dataset.motionScene = 'corner';
      const canvas = document.createElement('canvas');
      host.append(canvas);
      canvas.width = 174 * 2.5;
      canvas.height = 82 * 2.5;
      const context = canvas.getContext('2d');
      context.scale(2.5, 2.5);
      paint(context, 174, 82, frame);
      return host;
    };
    const samples = [.25, .48, .68];
    const start = starts[1] * fps;
    const offsets = [-36, -1, 0, 6, 12, 18, 24, 36, 60, 90];
    const columns = Object.entries(roles).map(([suite, { name, thoughts }], index) => {
      const frame = new Frame({ suite, rank: 3, variant: 'corner', busy: true }, initialSeed + index * 17);
      frame.dark = true;
      const shots = new Map(Object.keys(thoughts).map(key => [key, []]));
      const bridge = [];
      // Collect poses from the actual shuffle order, then line up equal stages
      // of each action for comparison regardless of its length and start time.
      for (let tick = 1; tick <= start + offsets.at(-1); tick++) {
        if (tick === start) frame.update({ ...frame.props, streaming: true });
        frame.advance(1 / fps);
        if (offsets.includes(tick - start)) bridge.push(capture(frame));
        if (frame.props.streaming) continue;
        const { action, progress } = frame.reply.thought;
        const rows = shots.get(action);
        if (!rows || rows.length === samples.length || progress < samples[rows.length]) continue;
        rows.push(capture(frame));
      }
      for (const [action, frames] of shots) {
        if (frames.length !== samples.length) throw Error('Missing ' + suite + ' / ' + action);
      }
      return { name, labels: Object.values(thoughts), shots: [...shots.values()], bridge };
    });
    const grid = document.querySelector('#timeline'), handoff = document.querySelector('#handoff');
    for (const panel of [grid, handoff]) {
      label(panel, panel === grid ? '思考' : '首字', 'strong');
      for (const role of columns) label(panel, role.name, 'strong');
    }
    for (let action = 0; action < columns[0].labels.length; action++) {
      label(grid, '');
      for (const role of columns) label(grid, role.labels[action], 'b');
      for (const [i, progress] of samples.entries()) {
        label(grid, Math.round(progress * 100) + '%');
        for (const role of columns) grid.append(role.shots[action][i]);
      }
    }
    for (const [i, offset] of offsets.entries()) {
      label(handoff, (offset / fps).toFixed(2) + 's');
      for (const role of columns) handoff.append(role.bridge[i]);
    }
    return offsets.length;
  }, scenario);
  for (const [id, count] of [['timeline', 36], ['handoff', handoffRows * 3]]) {
    const grid = page.locator('#' + id);
    assert.equal(await grid.locator('canvas').count(), count);
    const file = path.join(output, id + '.png');
    await grid.screenshot({ path: file, scale: 'device' });
    console.log(file);
  }
  // Load the offline page in a clean window, without the desktop preload or its CSP.
  const errors = [];
  const pendingWindow = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => {
    const win = new BrowserWindow({ width: 1180, height: 760, show: false,
      webPreferences: { partition: 'qa-streaming-companion', backgroundThrottling: false, sandbox: true } });
    return win.loadURL('about:blank');
  });
  const demo = await pendingWindow;
  demo.on('pageerror', error => errors.push(error.message));
  await demo.emulateMedia({ reducedMotion: 'no-preference' });
  await demo.setContent(await readFile(preview, 'utf8'));
  assert.deepEqual(errors, []);
  await demo.locator('#scenes canvas').last().waitFor({ timeout: 5000 });
  assert.equal(await demo.locator('#scenes canvas').count(), 3);
  const bar = demo.locator('input[type=range]');
  const phases = demo.locator('#phases button');
  await bar.fill('2.6');
  await demo.locator('#ranks button').last().click();
  assert.equal(await demo.locator('#ranks [aria-pressed=true]').textContent(), '极高');
  assert.equal(await demo.locator('.waiting').count(), 3);
  await demo.screenshot({ path: path.join(output, 'preview.png') });
  const moves = demo.locator('.moves button:visible');
  assert.equal(await demo.locator('.moves button:disabled').count(), 0);
  const firstComposer = demo.locator('.composer').first();
  const bounds = await firstComposer.boundingBox();
  for (const [phase, name] of ['thoughts', 'actions'].entries()) {
    await phases.nth(phase).click();
    const expected = Object.values(roles).flatMap(role => Object.values(role[name]));
    assert.deepEqual(await moves.allTextContents(), expected);
    for (let index = 0; index < expected.length; index++) {
      const button = moves.nth(index);
      await button.click();
      assert.equal(await button.getAttribute('aria-current'), 'true');
    }
    await demo.locator('#shuffle').click();
    assert.equal(await phases.nth(phase).getAttribute('aria-pressed'), 'true');
    assert.equal(await demo.locator('.moves button:disabled').count(), 0);
  }
  await demo.locator('#handoff').click();
  assert.equal(await demo.locator('.waiting').count(), 3);
  await demo.locator('.writing').last().waitFor({ timeout: 7500 });
  for (const at of ['63.98', '64', '64.35', '127.5', '128.6']) {
    await bar.fill(at);
    assert.deepEqual(await firstComposer.boundingBox(), bounds);
    assert.equal(await demo.locator('#play').textContent(), '播放');
  }
  await phases.last().click();
  assert.equal(await demo.locator('.done').count(), 3);
  assert.deepEqual(errors, []);
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
