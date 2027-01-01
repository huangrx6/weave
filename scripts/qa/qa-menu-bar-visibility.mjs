/** macOS desktop check after pnpm run build. Use --skip-fullscreen only if Spaces are unavailable (locked screen). */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

if (process.platform !== 'darwin') {
  console.log('Dock visibility requires macOS.');
  process.exit(0);
}

const root = path.resolve('.qa');
await mkdir(root, { recursive: true });
const dir = await mkdtemp(path.join(root, 'menu-bar-visibility-'));
let app, page;
try {
  ({ app, page } = await launchTestDesktop(dir, path.join(dir, 'profile'), 1100, 760));
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const main = await app.browserWindow(page);
  const mainId = await main.evaluate(win => win.id);
  await page.evaluate(async () => {
    await window.piApi.setMenuBarVisible(true);
    await window.piApi.applicationCommand('window', 'browser');
  });
  const floatingId = await app.evaluate(async ({ BaseWindow }) => {
    for (let i = 0; i < 100; i++) {
      const win = BaseWindow.getAllWindows().find(w => w.isVisible() && w.contentView.children
        .some(child => child.webContents?.getURL().includes('application.html?bar=')));
      if (win) return win.id;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('The standalone browser window did not open');
  });
  const check = async (action, { mainVisible = true, floatingVisible = true, fullscreen = false } = {}) => {
    const state = await app.evaluate(async ({ app, BaseWindow, BrowserWindow }, { action, mainId, floatingId }) => {
      const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
      const menu = require('./electron/main/services/menu-bar/index.cjs');
      const main = BaseWindow.fromId(mainId);
      const floating = BaseWindow.fromId(floatingId);
      const hidden = [];
      // AppKit also sends hide when another window merely covers this one.
      function onHide() { if (!this.isVisible()) hidden.push(this.id); }
      if (main.isVisible()) main.on('hide', onHide);
      floating.on('hide', onHide);
      const opening = action === 'open' ? menu.showMenuBarPopover() : null;
      // The first open configures Spaces synchronously, before the panel loads.
      const dockAtCreation = app.dock.isVisible();
      await opening;
      if (action === 'close') menu.hideMenuBarPopover();
      const panel = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/menubar/index.html'));
      await new Promise(resolve => setTimeout(resolve, 250));
      main.off('hide', onHide);
      floating.off('hide', onHide);
      return {
        dockAtCreation, dock: app.dock.isVisible(),
        appHidden: app.isHidden(),
        main: main.isVisible(),
        floating: floating.isVisible(),
        fullscreen: floating.isFullScreen(),
        hidden,
        panel: Boolean(panel?.isVisible()),
        allSpaces: Boolean(panel?.isVisibleOnAllWorkspaces()),
      };
    }, { action, mainId, floatingId });
    assert.deepEqual(state, {
      dockAtCreation: true, dock: true, appHidden: false, main: mainVisible, floating: floatingVisible, fullscreen, hidden: [],
      panel: action === 'open', allSpaces: action !== 'initial',
    });
    console.log(action, JSON.stringify(state));
  };
  await check('initial');
  await check('open');
  await check('close');
  await check('open');
  await check('close');
  await main.evaluate(win => win.hide());
  await page.evaluate(async () => {
    await window.piApi.setMenuBarVisible(false);
    await window.piApi.setMenuBarVisible(true);
  });
  await check('open', { mainVisible: false });
  await check('close', { mainVisible: false });

  // No document window is visible. A panel must not become the only way back.
  await app.evaluate(({ BaseWindow }, id) => BaseWindow.fromId(id).hide(), floatingId);
  const badge = await app.evaluate(({ app, screen }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const overlay = require('./electron/main/domains/desktop-control/service/overlay.cjs');
    try {
      const shown = overlay.showWindowControlBadge({ bounds: screen.getPrimaryDisplay().workArea });
      return { shown, dock: app.dock.isVisible() };
    } finally { overlay.destroyWindowControlBadge(); }
  });
  assert.deepEqual(badge, { shown: true, dock: true });
  await check('open', { mainVisible: false, floatingVisible: false });
  await check('close', { mainVisible: false, floatingVisible: false });

  const activate = async () => {
    await app.evaluate(({ app }) => app.emit('activate'));
    await page.waitForFunction(() => document.visibilityState === 'visible', null, { polling: 50 });
    assert.deepEqual(await main.evaluate(win => [win.id, win.isVisible(), win.isMinimized()]), [mainId, true, false]);
    assert.equal(await app.evaluate(({ app }) => app.dock.isVisible()), true);
  };
  await activate();
  await main.evaluate(win => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Minimize timed out')), 10000);
    win.once('minimize', () => { clearTimeout(timeout); resolve(); });
    win.minimize();
  }));
  await activate();
  console.log('Dock activation restored the original hidden and minimized window.');

  if (process.argv.includes('--skip-fullscreen')) {
    console.log('Skipped native fullscreen Spaces by request.');
  } else {
    const setFullscreen = enabled => app.evaluate(({ BaseWindow }, { floatingId, enabled }) => {
      const win = BaseWindow.fromId(floatingId);
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(
          `Full screen transition to ${enabled} timed out (visible=${win.isVisible()}, focused=${win.isFocused()})`,
        )), 10000);
        win.once(enabled ? 'enter-full-screen' : 'leave-full-screen', () => { clearTimeout(timeout); resolve(); });
        win.focus();
        win.setFullScreen(enabled);
      });
    }, { floatingId, enabled });
    await main.evaluate(win => win.hide());
    await page.evaluate(() => window.piApi.applicationCommand('window', 'browser'));
    await setFullscreen(true);
    try {
      await check('open', { mainVisible: false, fullscreen: true });
      await check('close', { mainVisible: false, fullscreen: true });
    } finally { await setFullscreen(false); }
  }
} finally {
  await app?.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); }).catch(() => {});
  try { await app?.close(); }
  finally { await rm(dir, { recursive: true, force: true }); }
}
