/** Native Spaces check. Run on macOS after pnpm run build, with a desktop session. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

if (process.platform !== 'darwin') {
  console.log('Native fullscreen Spaces require macOS.');
  process.exit(0);
}

const root = path.resolve('.qa');
await mkdir(root, { recursive: true });
const dir = await mkdtemp(path.join(root, 'mac-fullscreen-close-'));
let app, page;
try {
  ({ app, page } = await launchTestDesktop(dir, path.join(dir, 'profile'), 1100, 760));
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const main = await app.browserWindow(page);
  const mainId = await main.evaluate(win => win.id);

  // Exercise the actual Electron close handler, not a synthetic fullscreen event.
  const closeFullscreen = async (id, lastTab = false) => {
    const trace = await app.evaluate(async ({ BaseWindow }, { id, lastTab }) => {
      const win = BaseWindow.fromId(id);
      const events = [];
      const record = event => events.push([event, win.isFullScreen()]);
      // AppKit can emit "hide" while switching Spaces even though the window
      // is still visible. Track the real hide request as well as native exit.
      const hide = win.hide;
      win.hide = function () {
        record('hide-request');
        return hide.call(this);
      };
      const waitFor = event => new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Missing ' + event + ': ' + JSON.stringify(events))), 10000);
        win.prependOnceListener(event, () => { clearTimeout(timeout); record(event); resolve(); });
      });
      const entered = waitFor('enter-full-screen');
      win.setFullScreen(true);
      await entered;
      const exited = waitFor('leave-full-screen');
      if (lastTab) {
        const bar = win.contentView.children.find(child => child.webContents?.getURL().includes('application.html?bar='));
        record('close-tab');
        await bar.webContents.executeJavaScript(`document.querySelector('nav [aria-current=true] button[aria-label^="关闭"]').click()`);
      } else {
        win.prependOnceListener('close', () => record('close'));
        win.close();
      }
      await exited;
      await new Promise(resolve => setImmediate(resolve));
      win.hide = hide;
      return { events, visible: win.isVisible(), fullscreen: win.isFullScreen() };
    }, { id, lastTab });
    console.log('Window', id, trace);
    assert.equal(trace.visible, false);
    assert.equal(trace.fullscreen, false);
    assert.deepEqual(trace.events, [
      ['enter-full-screen', true], [lastTab ? 'close-tab' : 'close', true],
      ['leave-full-screen', false], ['hide-request', false],
    ]);
  };

  await closeFullscreen(mainId);
  await app.evaluate(({ app }) => app.emit('activate'));
  assert.deepEqual(await main.evaluate(win => [win.isVisible(), win.isFullScreen()]), [true, false]);
  await page.waitForFunction(() => document.documentElement.dataset.windowFullscreen === 'false');

  const openBrowser = () => page.evaluate(() => window.piApi.applicationCommand('window', 'browser'));
  const initial = await openBrowser();
  const floatingId = await app.evaluate(async ({ BaseWindow }) => {
    for (let i = 0; i < 100; i++) {
      const win = BaseWindow.getAllWindows().find(window => window.contentView.children
        .some(child => child.webContents?.getURL().includes('application.html?bar=')));
      if (win) return win.id;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('The floating tab strip did not load');
  });
  await closeFullscreen(floatingId);
  const reopened = await openBrowser();
  assert.equal(reopened.floatingTabs[0].tabId, initial.floatingTabs[0].tabId);
  assert.deepEqual(await app.evaluate(({ BaseWindow }, id) => {
    const win = BaseWindow.fromId(id);
    return [win.isVisible(), win.isFullScreen()];
  }, floatingId), [true, false]);
  await closeFullscreen(floatingId, true);
  const state = await page.evaluate(() => window.piApi.applicationCommand('read'));
  assert.equal(state.floatingTabs.length, 0);
} finally {
  await app?.close().catch(() => {});
  await rm(dir, { recursive: true, force: true });
}
