/** macOS regression: closed overlays can remain in the system compositor even when
 * webContents.capturePage() is clean. Capture only this isolated window by ID. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

if (process.platform !== 'darwin') {
  console.log('Native sidebar compositing check requires macOS.');
  process.exit(0);
}
await mkdir('.qa', { recursive: true });
const profile = await mkdtemp(path.resolve('.qa/sidebar-overlays-'));
const workspace = path.join(profile, 'demo');
const other = path.join(profile, 'other');
let app;
try {
  await Promise.all([mkdir(workspace), mkdir(other)]);
  const desktop = await launchTestDesktop(workspace, profile, 1396, 874);
  app = desktop.app;
  const { page } = desktop;
  const id = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getMediaSourceId());
  assert.match(id, /^window:[1-9]\d*:/);
  await page.locator('.spatial-shell').waitFor();
  // Let the app register the two disposable folders, without opening a native picker.
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.shift()] });
  }, [workspace, other]);
  await page.evaluate(async () => {
    await window.piApi.chooseWorkspace();
    await window.piApi.chooseWorkspace();
  });
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const rail = page.locator('.studio-sidebar');
  const screenWidth = await page.evaluate(() => innerWidth * devicePixelRatio);
  const switchSpace = async name => {
    await rail.locator('.studio-sidebar-brand-btn').click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  // Move to empty window chrome. A project card can open a second tooltip.
  const leaveRail = () => page.mouse.move(640, 24);
  const rest = async () => {
    await leaveRail();
    await page.waitForTimeout(350);
  };
  async function capture(name) {
    await rest();
    const file = path.join(profile, name + '.png');
    // Stage Manager may supply a scaled thumbnail while switching windows.
    for (let i = 0; i < 8; i++) {
      execFileSync('/usr/sbin/screencapture', ['-x', '-o', '-l', id.split(':')[1], file], { timeout: 5000 });
      const width = await app.evaluate(({ nativeImage }, path) => nativeImage.createFromPath(path).getSize().width, file);
      if (width === screenWidth) return file;
      await page.waitForTimeout(500);
    }
    throw new Error('Keep the test window visible at full size during capture');
  }
  async function checkRail(before, label) {
    const after = await capture('after');
    // Compare the body of the rail, away from traffic lights, toolbar focus and scrollbar.
    const bounds = await rail.evaluate(el => ({ width: el.clientWidth, windowWidth: innerWidth }));
    const changed = await app.evaluate(({ nativeImage }, { before, after, bounds }) => {
      const current = nativeImage.createFromPath(after);
      const { width, height } = current.getSize();
      const b = current.toBitmap();
      const scale = width / bounds.windowWidth;
      function differences(file) {
        const reference = nativeImage.createFromPath(file);
        if (reference.getSize().width !== width || reference.getSize().height !== height) {
          throw new Error('Window resized during capture');
        }
        const a = reference.toBitmap();
        let pixels = 0;
        for (let y = Math.ceil(85 * scale); y < height - 20 * scale; y++) {
          for (let x = Math.ceil(8 * scale); x < (bounds.width - 16) * scale; x++) {
            const i = (y * width + x) * 4;
            if (Math.abs(a[i] - b[i]) > 3 || Math.abs(a[i + 1] - b[i + 1]) > 3 || Math.abs(a[i + 2] - b[i + 2]) > 3) pixels++;
          }
        }
        return pixels;
      }
      return Math.min(...[before].flat().map(differences));
    }, { before, after, bounds });
    console.log(label, changed, 'changed pixels');
    // Allow isolated rasterization differences at glyph edges after scrolling.
    assert.ok(changed <= 12, label + ': residual pixels in sidebar: ' + changed);
  }

  for (const theme of ['light', 'dark']) {
    await switchSpace('系统设置');
    await page.locator('[data-settings-page=appearance]').click();
    await page.getByRole('button', { name: theme === 'light' ? '浅色' : '深色', exact: true }).click();
    await page.waitForFunction(mode => document.documentElement.dataset.theme === mode
      && !document.querySelector(':active-view-transition'), theme);
    await page.locator('[data-settings-page=about]').click();
    const list = rail.locator('.settings-navigation-pages');
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const settings = await capture('settings');
    const center = page.locator('.cc-dialog');
    for (let i = 0; i < 3; i++) {
      await rail.locator('.cc-launcher').click();
      await center.waitFor();
      await rest();
      await page.keyboard.press('Escape');
      await center.waitFor({ state: 'detached' });
      await checkRail(settings, theme + ' Escape ' + i);
    }
    await list.hover();
    await page.mouse.wheel(0, -1200);
    await page.waitForFunction(() => document.querySelector('.settings-navigation-pages').scrollTop === 0);
    await page.mouse.wheel(0, 1200);
    await page.waitForFunction(() => {
      const el = document.querySelector('.settings-navigation-pages');
      return el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
    });
    await checkRail(settings, theme + ' scroll');

    // Reverse every frame by half a row. Each native frame must match one
    // complete position, never a blend of text from two frames.
    const bottom = await list.evaluate(el => el.scrollTop);
    const offsets = [bottom, bottom - 17];
    await list.evaluate((el, y) => { el.scrollTop = y; }, offsets[1]);
    const shifted = await capture('shifted');
    const motion = await list.evaluateHandle((el, positions) => {
      let frame = 0, id;
      function tick() {
        el.scrollTop = positions[frame++ % 2];
        id = requestAnimationFrame(tick);
      }
      tick();
      return () => { cancelAnimationFrame(id); return frame; };
    }, offsets);
    try {
      for (let i = 0; i < 3; i++) {
        await checkRail([settings, shifted], theme + ' fast reversal ' + i);
      }
    } finally {
      const frames = await motion.evaluate(stop => stop());
      await motion.dispose();
      assert.ok(frames > 3, 'expected continuous scrolling during capture');
    }
    await switchSpace('项目空间');
    const rows = rail.locator('section[aria-label="项目列表"] > button');
    await rows.nth(1).waitFor();
    const projects = await capture('projects');
    const tip = page.locator('.title-hint:popover-open');
    const launcher = rail.locator('.cc-launcher');
    // The project rail is translucent even when Settings has an opaque backing.
    for (let i = 0; i < 3; i++) {
      await launcher.click();
      await center.waitFor();
      await page.waitForTimeout(200);
      await page.keyboard.press('Escape');
      await center.waitFor({ state: 'detached' });
      // Closing a modal re-hits the launcher with the pointer still stationary.
      await page.waitForTimeout(600);
      assert.ok(await launcher.evaluate(el => el.matches(':hover')), 'pointer moved off launcher');
      assert.equal(await tip.count(), 0, 'Escape must not reopen the launcher tooltip');
      if (i === 0) await checkRail(projects, theme + ' project Escape');
      // Explicitly leave and return, independent of native screenshot capture.
      await leaveRail();
      assert.equal(await launcher.getAttribute('title'), '控制中心');
      await launcher.hover();
      await tip.waitFor();
      assert.equal(await tip.textContent(), '控制中心');
      await leaveRail();
      await tip.waitFor({ state: 'detached' });
    }
    const names = await rows.evaluateAll(items => items.map(row => row.title));
    for (let i = 0; i < 4; i++) {
      const row = rows.nth(i % 2);
      await row.hover();
      await tip.waitFor();
      const pathHint = tip.locator('.hint-preview .hint-path');
      assert.equal(await pathHint.textContent(), names[i % 2]);
      const { x, y, width, height } = await row.boundingBox();
      await page.mouse.move(x + width - 18, y + height / 2, { steps: 8 });
      await page.mouse.move(x + 18, y + height / 2, { steps: 8 });
      assert.equal(await pathHint.textContent(), names[i % 2]);
      if (i % 2) await page.keyboard.press('Escape');
      else await leaveRail();
      await tip.waitFor({ state: 'detached' });
      // Cross between adjacent projects without pausing long enough to open a hint.
      for (let j = 0; j < 8; j++) {
        const target = await rows.nth(j % 2).boundingBox();
        await page.mouse.move(target.x + 20, target.y + target.height / 2);
      }
      await leaveRail();
      await tip.waitFor({ state: 'detached' });
    }
    await checkRail(projects, theme + ' project tooltips');
    assert.equal(await tip.count(), 0);
  }
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
