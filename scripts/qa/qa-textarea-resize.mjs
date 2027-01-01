/** Run against the built desktop. Keep the pointer still over the corner before dragging. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const root = path.resolve('.qa');
await mkdir(root, { recursive: true });
const dir = await mkdtemp(path.join(root, 'textarea-resize-'));
let app, page;
try {
  ({ app, page } = await launchTestDesktop(dir, path.join(dir, 'profile'), 1250, 830, { extraArgs: ['--weave-qa-hidden'] }));
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const main = await app.browserWindow(page);
  await main.evaluate(win => {
    win.cursorChanges = [];
    win.webContents.on('cursor-changed', (_, type) => win.cursorChanges.push(type));
  });

  async function drag(field, dx, dy, distance, steps) {
    await field.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const before = await field.boundingBox();
    const x = before.x + before.width - dx;
    const y = before.y + before.height - dy;
    await page.mouse.move(x - 40, y - 16);
    await page.mouse.move(x, y, { steps: 10 });
    await page.waitForTimeout(300);
    assert.ok(await field.evaluate(el => el.matches(':hover')));
    await main.evaluate(win => { win.cursorChanges = []; });
    const clip = { x: Math.floor(x - 12), y: Math.floor(y - 12), width: 22, height: 22 };
    const frames = [];
    for (let i = 0; i < 4; i++) {
      if (i) await page.waitForTimeout(150);
      frames.push((await page.screenshot({ clip })).toString('base64'));
    }
    // GPU compositing can round an individual channel by one level.
    const stable = await app.evaluate(({ nativeImage }, samples) => {
      const [first, ...rest] = samples.map(png => nativeImage.createFromBuffer(Buffer.from(png, 'base64')).toBitmap());
      return rest.every(frame => frame.every((channel, i) => Math.abs(first[i] - channel) <= 1));
    }, frames);
    assert.ok(stable, 'corner changed with a stationary pointer');
    const changes = await main.evaluate(win => win.cursorChanges);
    assert.ok(await field.evaluate(el => el.matches(':hover')));
    assert.ok(changes.length < 2, 'unstable resize cursor: ' + changes.join(', '));
    await page.mouse.down();
    await page.mouse.move(x + 60, y + distance, { steps });
    assert.equal(await field.getAttribute('data-resizing'), '');
    await page.mouse.up();
    await page.mouse.move(x - 24, y + 35);
    const after = await field.boundingBox();
    assert.equal(after.width, before.width);
    assert.ok(Math.abs(after.height - before.height - distance) <= 1,
      'expected ' + distance + 'px drag, got ' + (after.height - before.height) + 'px');
    assert.equal(await field.getAttribute('data-resizing'), null);
    console.log('Corner', [dx, dy], 'height', before.height, '→', after.height);
  }

  // A short dialog re-centres when the field grows. Fast movements can leave
  // the native hit area and even the field before the next frame.
  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.className = 'settings-dialog';
    dialog.innerHTML = '<div class="dialog-body"><textarea rows="5"></textarea></div>';
    document.body.appendChild(dialog);
    dialog.showModal();
  });
  const sample = page.locator('dialog:modal textarea');
  await drag(sample, 6, 6, 35, 3);
  await sample.evaluate(t => { t.wrap = 'off'; t.blur(); });
  await drag(sample, 10, 5, -24, 1);
  await sample.evaluate(t => {
    t.readOnly = true;
    t.style.removeProperty('height');
  });
  const box = await sample.boundingBox();
  await page.mouse.move(box.x + box.width - 6, box.y + box.height - 6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width, box.y + box.height + 45);
  await page.mouse.up();
  assert.equal(await sample.evaluate(t => t.style.height), '');
  await sample.evaluate(t => t.closest('dialog').remove());

  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  await page.locator('[data-settings-page="agent-profiles"]').click();
  await page.getByText('提示词与运行', { exact: true }).first().click();
  await page.locator('.harness-stage').click();
  await page.locator('.harness-extra-instructions > summary').click();
  const instructions = page.locator('.harness-extra-instructions textarea');
  await instructions.waitFor();
  await instructions.evaluate(async el => {
    await Promise.allSettled(el.closest('dialog').getAnimations({ subtree: true })
      .filter(animation => animation.effect.getTiming().iterations !== Infinity).map(animation => animation.finished));
  });
  await drag(instructions, 5, 10, 66, 12);
  await instructions.fill('One line of text\n'.repeat(20));
  await drag(instructions, 6, 6, -45, 4);
  assert.equal(await instructions.inputValue(), 'One line of text\n'.repeat(20));
} finally {
  try { await app?.close(); }
  finally { await rm(dir, { recursive: true, force: true }); }
}
