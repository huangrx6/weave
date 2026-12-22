/** Native Spaces check. Run on macOS after pnpm run build, with a desktop session. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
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
  await page.evaluate(() => window.piApi.setAppearance('dark'));
  const main = await app.browserWindow(page);
  const darkBackground = await main.evaluate(win => win.getBackgroundColor());
  const mainId = await main.evaluate(win => win.id);

  // Exercise the actual Electron close handler, not a synthetic fullscreen event.
  const closeFullscreen = async (id, lastTab = false) => {
    const trace = await app.evaluate(async ({ BaseWindow }, { id, lastTab }) => {
      const win = BaseWindow.fromId(id);
      const events = [];
      const record = event => events.push([event, win.isFullScreen(), win.getOpacity()]);
      const content = win.contentView;
      const remove = content.removeChildView;
      if (lastTab) content.removeChildView = function (view) {
        record('detach');
        return remove.call(this, view);
      };
      const setFullScreen = win.setFullScreen;
      win.setFullScreen = function (value) {
        if (!value) record('request-exit');
        return setFullScreen.call(this, value);
      };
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
      win.focus();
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
      win.setFullScreen = setFullScreen;
      if (lastTab) content.removeChildView = remove;
      return { events, background: win.getBackgroundColor(), visible: win.isVisible(), fullscreen: win.isFullScreen() };
    }, { id, lastTab });
    console.log('Window', id, trace);
    assert.equal(trace.background, darkBackground);
    assert.equal(trace.visible, false);
    assert.equal(trace.fullscreen, false);
    assert.deepEqual(trace.events, [
      ['enter-full-screen', true, 1], [lastTab ? 'close-tab' : 'close', true, 1],
      ['request-exit', true, 0], ...(lastTab ? [['detach', true, 0]] : []),
      ['leave-full-screen', false, 0], ['hide-request', false, 0],
    ]);
  };

  await closeFullscreen(mainId);
  await app.evaluate(({ app }) => app.emit('activate'));
  assert.deepEqual(await main.evaluate(win => [win.isVisible(), win.isFullScreen(), win.getOpacity()]), [true, false, 1]);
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
  const floatingBackground = () => app.evaluate(({ BaseWindow }, id) => BaseWindow.fromId(id).getBackgroundColor(), floatingId);
  assert.equal(await floatingBackground(), darkBackground);
  await page.evaluate(() => window.piApi.setAppearance('light'));
  assert.notEqual(await floatingBackground(), darkBackground);
  await page.evaluate(() => window.piApi.setAppearance('dark'));
  await closeFullscreen(floatingId);
  const reopened = await openBrowser();
  assert.equal(reopened.floatingTabs[0].tabId, initial.floatingTabs[0].tabId);
  assert.deepEqual(await app.evaluate(({ BaseWindow }, id) => {
    const win = BaseWindow.fromId(id);
    return [win.isVisible(), win.isFullScreen(), win.getOpacity()];
  }, floatingId), [true, false, 1]);
  await closeFullscreen(floatingId, true);
  const state = await page.evaluate(() => window.piApi.applicationCommand('read'));
  assert.equal(state.floatingTabs.length, 0);

  // A confirmed application quit must terminate even with a fullscreen main window.
  await main.evaluate(win => new Promise(resolve => {
    win.focus();
    win.once('enter-full-screen', () => resolve());
    win.setFullScreen(true);
  }));
  const exited = once(app.process(), 'exit');
  await app.evaluate(({ app }) => { setImmediate(() => app.quit()); });
  assert.deepEqual(await exited, [0, null]);
  app = undefined;
} finally {
  await app?.close().catch(() => {});
  await rm(dir, { recursive: true, force: true });
}
