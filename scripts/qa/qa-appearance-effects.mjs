/** Run after pnpm run build. Only the isolated renderer receives the appearance choices. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';
import { assertRoomEntry } from './fixtures/room-launch.mjs';
import { modelChoice } from '../../web/src/types/model-types.ts';

const capture = process.argv.includes('--capture');
const output = path.resolve('.qa/appearance-effects');
await mkdir('.qa', { recursive: true });
const profile = await mkdtemp(path.resolve('.qa/appearance-motion-'));
let app;
try {
  const cwd = path.join(profile, 'studio');
  const other = path.join(profile, 'other');
  await Promise.all([mkdir(cwd), mkdir(other)]);
  if (capture) await mkdir(output, { recursive: true });
  const desktop = await launchProjectDesktop(cwd, profile, 1396, 872);
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.spatial-shell').waitFor();
  await seedSpatialPages(page, path.join(profile, 'studio.sqlite'), cwd, other);
  const model = { id: 'demo/check', provider: 'demo', providerName: '本地示例', model: 'check', name: '示例模型',
    reasoning: true, defaultThinkingLevel: 'high', thinkingLevels: ['low', 'medium', 'high', 'max'] };
  await app.evaluate(({ ipcMain }, { model, selection }) => {
    ipcMain.removeHandler('pi:models');
    ipcMain.handle('pi:models', () => ({ models: [model], current: model.id, selection, defaultSelection: selection, quotaProviders: [] }));
    ipcMain.removeHandler('pi:temporary-model');
    ipcMain.handle('pi:temporary-model', () => selection);
  }, { model, selection: modelChoice(model) });
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const shot = async (name, target) => {
    if (capture) await target.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
  };
  const reload = async () => {
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await frame();
  };
  const space = async name => {
    await page.locator('.studio-sidebar-brand-btn').click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  };
  const open = async () => {
    await space('系统设置');
    await page.locator('[data-settings-page="appearance"]').click();
    await page.locator('.theme-choice').first().waitFor();
  };
  const select = async (name, value) => {
    const input = page.locator('input[name="' + name + '"][value="' + value + '"]');
    await input.locator('..').click();
    assert.ok(await input.isChecked());
    await frame();
  };
  const effect = style => select('celebration-style', style);
  const weather = style => select('composer-atmosphere', style);
  const fields = {};
  const group = page.locator('section.settings-preference-card').filter({ has: page.getByText('加载与动效', { exact: true }) });
  const reduce = group.getByRole('switch', { name: '减少界面动效' });
  const preview = group.getByRole('button', { name: '试播提示' });
  const toast = page.locator('.pi-toast').filter({ hasText: '确认成功 · 动效预览' });
  const burst = toast.locator('.pi-toast-burst');
  const close = async () => {
    await toast.getByRole('button', { name: '关闭提示' }).click();
    await toast.waitFor({ state: 'detached' });
  };
  const animated = el => el.getAnimations({ subtree: true }).filter(a => a.playState === 'running' && a.animationName).length;
  const canvas = page.locator('.general-thinking-live-preview canvas');
  const checkStill = async () => {
    await frame();
    const a = await canvas.evaluate(el => el.toDataURL());
    await frame();
    assert.ok(a === await canvas.evaluate(el => el.toDataURL()), 'Thinking canvas kept animating');
    assert.equal(await group.locator('.is-selected .atmosphere-field').evaluate(animated), 0);
    await preview.click();
    await toast.waitFor();
    assert.equal(await burst.isVisible(), false);
    await close();
  };
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await reload();
  await open();
  await select('live-indicator-style', 'orbit');
  await select('thinking-slider-style', 'drops');
  await weather('silk');
  await effect('comets');
  const selectTheme = async theme => {
    await page.locator('.theme-choice').filter({ hasText: theme === 'dark' ? '深色' : '浅色' }).click();
    await page.waitForFunction(t => document.documentElement.dataset.theme === t && !document.documentElement.matches(':active-view-transition'), theme);
  };
  for (const theme of ['light', 'dark']) {
    await selectTheme(theme);
    await effect('comets');
    const atmosphereGrid = group.getByRole('radiogroup', { name: '输入框氛围' });
    assert.equal(await atmosphereGrid.evaluate(el => new Set([...el.children].map(card => card.offsetTop)).size), 1);
    await group.getByRole('button', { name: '全宽预览' }).click();
    const trial = group.getByRole('textbox', { name: '试用输入框氛围' });
    await trial.fill('输入框动效预览');
    const full = group.locator('.appearance-atmosphere-preview .atmosphere-field');
    assert.ok(await full.evaluate(animated) > 0);
    assert.equal(await full.locator('.atmosphere-glint').evaluate(animated), 1);
    await weather('stars');
    assert.equal(await full.getAttribute('data-weather'), 'stars');
    assert.equal(await trial.inputValue(), '输入框动效预览');
    await weather('silk');
    await group.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.locator('.pi-toast').first().waitFor({ state: 'hidden' });
    await page.mouse.move(10, 20);
    await frame();
    await shot(theme, group);
    await group.getByRole('button', { name: '收起预览' }).click();
    assert.equal(await trial.count(), 0);
    for (const style of ['none', 'confetti', 'sparkles', 'comets', 'petals', 'pixels']) {
      await effect(style);
      await preview.click();
      await toast.waitFor();
      assert.ok(await toast.locator('.pi-toast-icon > svg').isVisible());
      if (style === 'none') assert.equal(await burst.count(), 0);
      else {
        assert.equal(await burst.getAttribute('data-effect'), style);
        assert.ok(await burst.evaluate(animated) > 0, style);
        assert.ok(await burst.evaluate(el => el.getAnimations({ subtree: true }).every(a => a.effect.getTiming().iterations === 1)));
        if (capture && (theme === 'light' || style === 'comets')) {
          await burst.evaluate(el => el.getAnimations({ subtree: true }).forEach(a => { a.pause(); a.currentTime = 385; }));
          const rect = await toast.boundingBox();
          await page.screenshot({ path: path.join(output, (theme === 'dark' ? 'dark-' : '') + style + '.png'), scale: 'css',
            clip: { x: rect.x - 64, y: rect.y - 52, width: rect.width + 72, height: rect.height + 100 } });
        }
      }
      await close();
    }
    await reduce.click();
    await checkStill();
    await reduce.click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await checkStill();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await frame();
    assert.ok(await group.locator('.is-selected .atmosphere-field').evaluate(animated) > 0);
    console.log(theme, 'confirmation effects, static opt-out and both reduced-motion controls passed');
  }
  const styles = ['snow', 'stars', 'rain', 'leaves', 'meteors', 'sakura', 'silk'];
  for (const style of styles) {
    await weather(style);
    assert.ok(await group.locator('.is-selected .atmosphere-field').evaluate(animated) > 0);
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 796, height: 850, deviceScaleFactor: 1, mobile: false });
  await frame();
  assert.ok(await group.evaluate(el => el.scrollWidth <= el.clientWidth));
  await shot('narrow', group);
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await cdp.detach();
  await effect('comets');

  // Suite selections must override all four surfaces without replacing their independent choices.
  const suiteView = group.locator('.appearance-suite-preview');
  const scene = (host, variant, suite) => host.locator(`[data-motion-scene="${variant}"][data-suite="${suite}"] canvas`);
  const checkPaint = async target => {
    await target.scrollIntoViewIfNeeded();
    await page.waitForFunction(canvas => {
      const { width, height } = canvas;
      return width && height && canvas.getContext('2d').getImageData(0, 0, width, height).data.some(byte => byte);
    }, await target.elementHandle(), { timeout: 5000 });
  };
  for (const suite of ['sakura', 'pikachu', 'gojo']) {
    await select('motion-suite', suite);
    assert.equal(await page.locator('input[name="thinking-slider-style"]').count(), 0);
    const loader = scene(suiteView, 'loading', suite);
    await checkPaint(loader);
    assert.deepEqual(await loader.evaluate(el => [el.clientWidth, el.clientHeight]), [32, 18]);
    await checkPaint(scene(group, 'portrait', suite));
    await checkPaint(scene(suiteView, 'rail', suite));
    const slider = suiteView.getByRole('slider', { name: '思考强度' });
    await slider.press('Home');
    assert.equal(await slider.getAttribute('aria-valuenow'), '0');
    if (suite === 'sakura') {
      const { x, y, width, height } = await slider.boundingBox();
      const seek = portion => page.mouse.move(x + width * portion, y + height * 0.8, { steps: 5 });
      await seek(0.1);
      await page.mouse.down();
      await seek(0.7);
      await frame();
      assert.equal(await slider.getAttribute('aria-valuenow'), '3');
      await seek(0.3);
      await page.mouse.up();
      assert.equal(await slider.getAttribute('aria-valuenow'), '1');
    }
    await slider.press('End');
    const header = suiteView.locator('.thinking-effort-head');
    assert.equal(await header.locator(':scope > *').count(), 2);
    assert.equal(await header.getByRole('button', { name: /^重播/ }).count(), 0);
    await suiteView.locator('.thinking-level-tab[aria-pressed="true"]').click();
    assert.equal(await slider.getAttribute('aria-valuenow'), '4');
    if (suite === 'sakura') {
      await slider.press('ArrowLeft');
      assert.equal(await slider.getAttribute('aria-valuenow'), '3');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      for (const theme of ['dark', 'light']) {
        if (theme === 'light') await selectTheme(theme);
        await checkPaint(scene(suiteView, 'rail', suite));
        await frame();
        await shot('suite-sakura-high-' + theme, suiteView.locator('.thinking-effort'));
      }
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await slider.press('End');
    }
    await suiteView.getByRole('textbox').fill('预览草稿');
    await checkPaint(scene(suiteView, 'corner', suite));
    await shot('suite-' + suite, group);
    await suiteView.getByRole('button', { name: '角色动作' }).click();
    const actor = scene(suiteView, 'actor', suite);
    await checkPaint(actor);
    const greeting = { sakura: '眨眨眼', pikachu: '抖耳朵', gojo: '拨眼罩' }[suite];
    for (const name of [greeting, greeting, '跑一圈', '出招', '打个盹']) {
      await suiteView.getByRole('button', { name }).click();
      await frame();
    }
    assert.equal(await suiteView.getByRole('textbox').inputValue(), '预览草稿');
    await suiteView.getByRole('button', { name: '思考滑块' }).click();
  }
  await preview.click();
  await scene(toast, 'success', 'gojo').waitFor();
  await close();
  await reduce.click();
  const staticRail = scene(suiteView, 'rail', 'gojo');
  await checkPaint(staticRail);
  await frame();
  const frozen = await staticRail.evaluate(el => el.toDataURL());
  await frame();
  assert.ok(frozen === await staticRail.evaluate(el => el.toDataURL()), 'Suite preview kept animating');
  await reduce.click();
  await reload();
  assert.equal(await page.locator('html').getAttribute('data-motion-suite'), 'gojo');
  await space('聊天空间');
  const temporary = page.locator('.temporary-composer');
  await temporary.locator('.composer-editor').focus();
  await checkPaint(scene(temporary, 'corner', 'gojo'));
  assert.equal(await temporary.locator('.atmosphere-field').count(), 0);
  const editor = temporary.locator('.composer-editor');
  const corner = scene(temporary, 'corner', 'gojo');
  const box = await corner.boundingBox();
  const target = await temporary.boundingBox();
  const question = await page.locator('.temporary-question').boundingBox();
  assert.ok(question.y + question.height <= box.y, 'The companion should leave room for the title');
  assert.ok(Math.abs(target.y - box.y - 44) < 2, 'The companion must sit on the top border');
  assert.ok(await corner.evaluate(canvas => {
    const rect = canvas.getBoundingClientRect();
    const hit = relativeY => document.elementFromPoint(rect.x + rect.width / 2, rect.y + relativeY)?.closest('.motion-scene');
    return !!hit(28) && !hit(58);
  }), 'Only the part above the editor should capture the pointer');
  await editor.pressSequentially('abc');
  await page.mouse.move(box.x + box.width / 2, box.y + 28);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .8, box.y + 29, { steps: 4 });
  await page.mouse.up();
  assert.ok(await editor.evaluate(el => document.activeElement === el && (el.value ?? el.textContent).includes('abc')));
  await editor.fill('');
  if (capture) await page.screenshot({ path: path.join(output, 'suite-corner.png'), scale: 'css',
    clip: { x: target.x - 12, y: target.y - 115, width: target.width + 24, height: target.height + 130 } });
  await page.locator('.temporary-chat .model-label').click();
  const suitePicker = page.getByRole('dialog', { name: '切换模型' });
  await checkPaint(scene(suitePicker, 'rail', 'gojo'));
  await shot('suite-model-picker', suitePicker);
  await page.keyboard.press('Escape');
  await suitePicker.waitFor({ state: 'hidden' });
  await open();
  await select('motion-suite', 'custom');
  console.log('Suite previews, replay, reduced motion and restored temporary composer passed');

  await reload();
  const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem('pi-studio:preferences')));
  assert.equal(prefs.motionSuite, 'custom');
  assert.equal(prefs.celebrationStyle, 'comets');
  assert.equal(prefs.thinkingSliderStyle, 'drops');
  assert.equal(prefs.liveIndicatorStyle, 'orbit');
  assert.equal(prefs.composerAtmosphere, 'silk');
  await space('项目空间');
  await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).click();
  const verifyEditor = async (selector, style = 'silk') => {
    const box = page.locator(selector);
    const field = box.locator('.atmosphere-field');
    const editor = box.locator('.composer-editor');
    await editor.focus();
    await frame();
    assert.equal(await field.getAttribute('data-weather'), style);
    assert.ok(await field.isVisible(), selector);
    if (selector === '.temporary-composer') {
      const title = await page.locator('.temporary-question').boundingBox();
      assert.ok(title.y + title.height <= (await field.boundingBox()).y, 'Effect overlaps the empty state title');
    }
    assert.equal(await field.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
    assert.ok(await field.evaluate(el => {
      const panel = el.parentElement;
      const veil = getComputedStyle(el, '::before');
      const radius = getComputedStyle(panel).borderTopLeftRadius;
      return el.offsetLeft === 0 && el.offsetWidth === panel.clientWidth && veil.left === '0px' && veil.right === '0px'
        && veil.borderTopLeftRadius === radius && veil.borderTopRightRadius === radius
        && parseFloat(veil.height) >= parseFloat(radius);
    }), selector + ' upper edge follows both corners');
    assert.ok(await field.evaluate(animated) > 0);
    if (style === 'silk') {
      const glint = field.locator('.atmosphere-glint');
      await editor.pressSequentially('abc');
      assert.equal(await glint.evaluate(animated), 1, selector + ' shares a single glint while typing');
      await editor.fill('');
    }
    if (capture && (selector === '.weave-composer--chat' || selector === '.temporary-composer')) {
      fields[style] = await field.evaluate(el => el.outerHTML);
      const rect = await box.boundingBox();
      await page.screenshot({ path: path.join(output, (selector === '.weave-composer--chat' ? 'composer' : style) + '.png'), scale: 'css',
        clip: { x: rect.x - 12, y: rect.y - 38, width: rect.width + 24, height: rect.height + 46 } });
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await field.isVisible(), false);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await editor.blur();
    assert.equal(await field.isVisible(), false);
  };
  await assertRoomEntry(page);
  await page.locator('.spatial-board-card').filter({ hasText: '了解应用架构' }).click();
  await verifyEditor('.weave-composer--chat');
  await space('聊天空间');
  for (const [i, style] of styles.entries()) {
    await open();
    await weather(style);
    const radius = ['圆润', '紧凑', '柔和', '标准'][i % 4];
    await page.locator('.general-radius-options').getByText(radius, { exact: true }).click();
    await space('聊天空间');
    await verifyEditor('.temporary-composer', style);
  }
  if (capture) await writeFile(path.join(output, 'fields.json'), JSON.stringify(fields));
  await page.locator('.temporary-chat .model-label').click();
  const picker = page.getByRole('dialog', { name: '切换模型' });
  await picker.locator('.thinking-bands-canvas').waitFor();
  assert.equal(await picker.locator('.thinking-effort').getAttribute('data-slider-style'), 'drops');
  await shot('thinking', picker.locator('.thinking-effort'));
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  await open();
  await weather('off');
  await space('聊天空间');
  await page.locator('.temporary-composer .composer-editor').focus();
  assert.equal(await page.locator('.temporary-composer .atmosphere-field').count(), 0);
  assert.deepEqual(errors, []);
  console.log('Saved styles and all three composer surfaces passed');
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
