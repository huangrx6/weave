/** Exercise the actual input listener and the corner renderer in a local, offline preview. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const { build } = createRequire(import.meta.resolve('vite'))('esbuild');
const bundle = await build({
  stdin: {
    resolveDir: path.resolve('web/src/shared/ui/motion'),
    contents: "export { Frame, paint, ready } from './render.ts'; export { bindTypingEvents } from './typing-events.ts';",
  },
  bundle: true, write: false, globalName: 'companion', loader: { '.webp': 'dataurl' },
});
const output = path.resolve('.qa/typing-companion');
await mkdir(output, { recursive: true });
const styles = await Promise.all(['styles/typography', 'styles/icon-sizes', 'styles/tokens', 'styles/palette', 'shared/styles/motion-scene']
  .map(name => readFile('web/src/' + name + '.css', 'utf8')));
const css = styles.join('\n').replace(/^@import .*$/gm, '');
const template = await readFile('scripts/qa/fixtures/typing-companion.html', 'utf8');
const preview = path.join(output, 'preview.html');
const renderer = bundle.outputFiles[0].text;
const roles = { sakura: '樱庭纸鹤', pikachu: '皮卡丘', gojo: '五条悟' };

// Share one schedule between the autoplay and the deterministic contact sheet.
// All times are milliseconds from the start of a fresh demonstration.
const events = [];
let at = 0, text = '';
function edit(interval, ch, kind = 'insert') {
  at += interval;
  text = kind === 'delete' ? text.slice(0, -1) : text + ch;
  events.push({ at, kind, text });
}
for (const ch of '今天傍晚，') edit(460, ch);
const steady = at + 110;
for (const ch of '一起沿着河边慢慢走，去看天边最后一抹') edit(110, ch);
const fast = at - 160, pause = at + 1450;
edit(2400, '晚');
const resume = at + 240;
edit(450, '霞');
edit(420, '。');
for (const delay of [480, 150, 150]) edit(delay, '', 'delete');
const erase = at + 140;
for (const ch of '橘色的云。') edit(290, ch);
edit(650, '记得带上相机。', 'paste');
const paste = at + 180;
const scenario = { roles, events, duration: at + 2600 };
await writeFile(preview, template.replace('/* WEAVE_CSS */', () => css)
  .replace('/* WEAVE_SCENARIO */', JSON.stringify(scenario))
  .replace('/* WEAVE_RENDERER */', () => renderer.replace(/<\/script/gi, '<\\/script')));
console.log(preview);

const profile = await mkdtemp(path.join(output, 'profile-'));
let app;
try {
  const workspace = path.join(profile, 'workspace');
  await mkdir(workspace);
  ({ app } = await launchTestDesktop(workspace, profile, 1180, 760));
  const pending = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => {
    const win = new BrowserWindow({ width: 1180, height: 760, show: false,
      webPreferences: { partition: 'qa-typing-companion', backgroundThrottling: false, sandbox: true } });
    return win.loadURL('about:blank');
  });
  const page = await pending;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setContent(await readFile(preview, 'utf8'));
  assert.deepEqual(errors, []);
  const editor = page.locator('textarea');
  const phase = name => page.locator('main[data-phase="' + name + '"]').waitFor({ timeout: 10000 });
  await phase('steady');
  assert.equal(await page.locator('#scenes canvas').count(), 3);
  const bounds = await editor.boundingBox();
  await phase('fast');
  await page.screenshot({ path: path.join(output, 'preview.png') });
  assert.equal(await editor.inputValue(), '');
  assert.ok((await page.locator('#sample').textContent()).length > 5);
  await editor.click();
  assert.equal(await page.locator('main').getAttribute('data-mode'), 'manual');
  assert.equal(await page.locator('#sample').textContent(), '');
  await page.keyboard.type('a');
  await phase('steady');
  await page.keyboard.type('bcdefghijkl', { delay: 80 });
  await phase('fast');
  await phase('pause');
  await page.keyboard.type('m');
  await phase('resume');
  await page.keyboard.press('Backspace');
  await phase('erase');
  assert.equal(await editor.inputValue(), 'abcdefghijkl');
  await page.locator('#replay').click();
  await phase('steady');
  assert.equal(await page.locator('main').getAttribute('data-mode'), 'auto');
  await page.locator('#try').click();
  assert.equal(await editor.inputValue(), 'abcdefghijkl');
  assert.equal(await editor.evaluate(el => el === document.activeElement), true);
  assert.deepEqual(await editor.boundingBox(), bounds);

  // Drive Chromium's composition events, retaining the existing test draft.
  const input = await page.context().newCDPSession(page);
  await editor.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  for (const text of ['n', 'ni', 'nih', 'niha', 'nihao']) {
    await input.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    await page.waitForTimeout(80);
  }
  await phase('fast');
  await input.send('Input.insertText', { text: '你好' });
  await input.detach();
  assert.equal(await editor.inputValue(), 'abcdefghijkl你好');
  await page.keyboard.down('Backspace');
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(50);
    await page.keyboard.down('Backspace');
  }
  await page.keyboard.up('Backspace');
  await phase('erase');
  assert.equal(await editor.inputValue(), 'abcdefghi');
  // Exercise a paste without touching the system clipboard.
  await editor.evaluate(el => el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true })));
  await phase('paste');
  assert.equal(await editor.inputValue(), 'abcdefghi');

  // Reproduce holding a letter, then a short hesitation within the burst.
  for (let i = 0; i < 36; i++) {
    await page.keyboard.down('k');
    await page.waitForTimeout(i === 22 ? 260 : 33);
    if (i === 22 || i === 23 || i === 35) {
      assert.equal(await page.locator('main').getAttribute('data-phase'), 'fast');
    }
  }
  await page.keyboard.up('k');
  assert.equal(await editor.inputValue(), 'abcdefghi' + 'k'.repeat(36));
  await phase('pause');

  const samples = [
    ['steady', '慢打', steady], ['fast', '连打', fast], ['pause', '停笔', pause],
    ['resume', '续写', resume], ['erase', '删除', erase], ['paste', '粘贴', paste],
  ];
  await page.evaluate(({ roles, events, samples }) => {
    const { Frame, paint } = window.companion;
    const grid = document.createElement('section');
    grid.id = 'timeline';
    grid.style.cssText = 'display:grid;width:max-content;grid-template-columns:40px repeat(3,174px);gap:6px;text-align:center;align-items:center;padding:10px';
    document.body.prepend(grid);
    const label = name => {
      const el = document.createElement('small');
      el.textContent = name;
      grid.append(el);
    };
    label('');
    const frames = Object.entries(roles).map(([suite, name]) => {
      label(name);
      const frame = new Frame({ suite, rank: 3, variant: 'corner', focused: true, typing: 0 });
      frame.dark = true;
      return frame;
    });
    let index = 0, tick = 0;
    for (const [phase, name, time] of samples) {
      while (tick < Math.round(time * 60 / 1000)) {
        tick++;
        while (events[index]?.at <= tick * 1000 / 60) {
          const { kind, at, text } = events[index++];
          for (const frame of frames) {
            frame.update({ ...frame.props, typing: text.length });
            frame.input(kind, at);
          }
        }
        for (const frame of frames) frame.advance(1 / 60);
      }
      label(name);
      for (const frame of frames) {
        if (phase !== frame.typing.phase) throw Error(frame.choice + ' expected ' + phase + ', got ' + frame.typing.phase);
        const host = document.createElement('div');
        host.className = 'motion-scene';
        host.dataset.motionScene = 'corner';
        host.style.cssText = 'margin:0;height:82px;background:linear-gradient(transparent 44px,var(--border) 44px 45px,var(--composer-surface) 45px)';
        const canvas = document.createElement('canvas');
        host.append(canvas);
        grid.append(host);
        canvas.width = 174 * 3;
        canvas.height = 82 * 3;
        const ctx = canvas.getContext('2d');
        ctx.scale(3, 3);
        paint(ctx, 174, 82, frame);
      }
    }
  }, { roles, events, samples });
  const grid = page.locator('#timeline');
  assert.equal(await grid.locator('canvas').count(), 18);
  await grid.screenshot({ path: path.join(output, 'timeline.png'), scale: 'device' });
  assert.deepEqual(errors, []);
  console.log('Typing, key repeat, brief hesitation, pause, resume, IME, repeated deletion, paste event, retained draft and all 18 poses passed');
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
