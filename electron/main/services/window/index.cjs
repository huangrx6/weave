/**
 * 窗口与应用菜单。
 *
 * 窗口创建时要先确定主题偏好（Studio SQLite 里的 theme），
 * 因为窗口的 backgroundColor 必须在创建时就给出，否则启动会闪白。
 */

const { app, BrowserWindow, Menu, dialog, nativeTheme, screen, shell } = require('electron');
const fs = require('node:fs');
const { createWindowWithMaterial, paceWindowZoom, syncMainMaterial } = require('./material.cjs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { DEV, DEV_URL, getWindow, setWindow } = require('../../core/state.cjs');
const { projectDataDirectoryName } = require('../../core/studio-paths.cjs');
const { normalizeExternalHttpUrl } = require('../../core/external-url.cjs');
const { allowExtensionSubframeNavigation } = require('../../domains/extensions/index.cjs');
const {
  isTrustedRendererPermission,
  isTrustedRendererUrl,
  rendererContentSecurityPolicy,
} = require('../../core/web-security.cjs');
const {
  DEFAULT_PALETTE,
  RADIUS_STYLES,
  THEMES,
  VISUAL_STYLES,
  getRadiusStyle,
  getTheme,
  getVisualStyle,
  getMenuBarEnabled,
  getWindowBounds,
  setWindowBounds,
} = require('../../core/app-settings.cjs');
const {
  MIN_WINDOW_SIZE,
  centerWindowBounds,
  resolveWindowBounds,
} = require('../../core/window-bounds.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { themeBackground } = require('../../domains/appearance/index.cjs');
const { publishMenuBarEvent } = require('../menu-bar/events.cjs');
const { mayAttachBrowserGuest } = require('../../domains/browser/index.cjs');
const { installCloseToHide, cancelWindowHide, concealFullscreenWindow } = require('./close-to-hide.cjs');

// Only isolated, unpackaged QA launches can opt out of showing the shell.
const hiddenQA = app?.isPackaged === false && !!process.env.PI_STUDIO_USER_DATA && process.argv.includes('--weave-qa-hidden');
const configuredCspSessions = new WeakMap();
const trustedWebContents = new WeakSet();
const trafficLightPosition = { x: 16, y: 17 };
const companionWindows = new Map();
let awaitingFirstPaint;
let lastAppliedIconKey = '';
let dockIconTimer;

function appIconPath(_visualStyle, dark) {
  const filename = dark ? 'icon.png' : 'icon-light.png';
  return path.join(__dirname, '../../../../assets', filename);
}

function hasSystemAssetCatalogIcon() {
  return Boolean(
    app.dock
    && app.isPackaged
    && Number.parseInt(process.getSystemVersion(), 10) >= 26
    && fs.existsSync(path.join(process.resourcesPath, 'Assets.car')),
  );
}

function syncAppIcon(visualStyle = getVisualStyle(), dark = nativeTheme.shouldUseDarkColors) {
  const iconFile = appIconPath(visualStyle, dark);
  const iconKey = dark ? 'dark' : 'light';
  const win = getWindow();
  if (app.dock) {
    clearTimeout(dockIconTimer);
    if (!hasSystemAssetCatalogIcon() && lastAppliedIconKey !== iconKey && fs.existsSync(iconFile)) {
      const updateIcon = () => {
        app.dock.setIcon(iconFile);
        lastAppliedIconKey = iconKey;
      };
      // setIcon 会同步阻塞 AppKit。启动时立即设置，换色时等窗口过渡结束再更新一次。
      if (lastAppliedIconKey && win && !win.isDestroyed() && win.isVisible()) dockIconTimer = setTimeout(updateIcon, 350);
      else updateIcon();
    }
  }
  if (process.platform !== 'darwin' && win && !win.isDestroyed() && fs.existsSync(iconFile)) {
    win.setIcon(iconFile);
  }
}

function isTrustedStudioWebContents(contents) {
  return Boolean(contents && !contents.isDestroyed?.() && trustedWebContents.has(contents));
}

function installRendererSecurity(contents, rendererUrl) {
  trustedWebContents.add(contents);
  const session = contents.session;
  let trustedUrls = configuredCspSessions.get(session);
  if (!trustedUrls) {
    trustedUrls = new Set();
    configuredCspSessions.set(session, trustedUrls);
    const filter = DEV
      ? { urls: [DEV_URL + '*'] }
      : { urls: ['file://*/*'] };
    session.webRequest.onHeadersReceived(filter, (details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [rendererContentSecurityPolicy({ dev: DEV })],
        },
      });
    });
    const isTrustedPermission = (webContents, requestingOrigin, details) => (
      isTrustedRendererPermission({
        requestingUrl: details?.requestingUrl,
        webContentsUrl: webContents?.getURL?.(),
        requestingOrigin,
        isMainFrame: details?.isMainFrame,
      }, {
        dev: DEV,
        devUrl: DEV_URL,
        productionUrls: [...trustedUrls],
      })
    );
    const isTrustedAudioRequest = (webContents, requestingOrigin, details, mediaTypes) => {
      if (!isTrustedPermission(webContents, requestingOrigin, details)) return false;
      if (Array.isArray(mediaTypes) && mediaTypes.length > 0) {
        return mediaTypes.every((kind) => kind === 'audio');
      }
      return true;
    };
    session.setPermissionRequestHandler((webContents, permission, callback, details) => {
      if (permission === 'media') {
        callback(isTrustedAudioRequest(webContents, '', details, details?.mediaTypes));
        return;
      }
      if (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write') {
        callback(isTrustedPermission(webContents, '', details));
        return;
      }
      callback(false);
    });
    session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      if (permission === 'media') {
        return isTrustedAudioRequest(
          webContents,
          requestingOrigin,
          details,
          details?.mediaType ? [details.mediaType] : undefined,
        );
      }
      if (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write') {
        return isTrustedPermission(webContents, requestingOrigin, details);
      }
      return false;
    });
  }
  trustedUrls.add(rendererUrl);

  contents.on('will-navigate', (event, target) => {
    if (!isTrustedRendererUrl(target, {
      dev: DEV,
      devUrl: DEV_URL,
      productionUrl: rendererUrl,
    })) {
      event.preventDefault();
    }
  });
  contents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) {
      if (!isTrustedRendererUrl(details.url, {
        dev: DEV,
        devUrl: DEV_URL,
        productionUrl: rendererUrl,
      })) {
        details.preventDefault();
      }
      return;
    }
    const currentUrl = typeof details.frame?.url === 'string' ? details.frame.url : '';
    if (!allowExtensionSubframeNavigation({ currentUrl, targetUrl: details.url })) {
      details.preventDefault();
    }
  });
  contents.setWindowOpenHandler(({ url }) => {
    try {
      void shell.openExternal(normalizeExternalHttpUrl(url));
    } catch {
      // Deny malformed and non-HTTP popup targets.
    }
    return { action: 'deny' };
  });
  /**
   * Only the tool panel's browser may attach a guest: it must use Studio's own
   * pre-approved, initially blank partition, carry no preload and stay sandboxed with node disabled. Anything
   * else (a future stray <webview> in extension UI, a model-driven URL) is
   * refused. Only after the bind IPC can the first real navigation begin.
   */
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    const src = String(params?.src || '');
    const trusted = mayAttachBrowserGuest(contents, webPreferences?.partition)
      && !webPreferences?.preload
      && !params?.preload
      && webPreferences?.nodeIntegration !== true;
    const allowedSource = src === 'about:blank';
    if (!trusted || !allowedSource) {
      event.preventDefault();
      return;
    }
    delete webPreferences.preload;
    delete params.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.focusOnNavigation = false;
  });
}

/**
 * 主窗口可用的工作区：主屏优先，其余按系统顺序。菜单栏与 Dock 已经由
 * workArea 扣掉，窗口不会压在它们下面。
 */
function windowWorkAreas() {
  const primary = screen.getPrimaryDisplay().workArea;
  const sameArea = (area) => area.x === primary.x
    && area.y === primary.y
    && area.width === primary.width
    && area.height === primary.height;
  return [
    primary,
    ...screen.getAllDisplays().map((display) => display.workArea).filter((area) => !sameArea(area)),
  ];
}

/** 记住最后一次普通窗口矩形；全屏时保留进入全屏前的位置。 */
function persistWindowBounds(win) {
  if (win.isDestroyed() || win.isFullScreen()) return;
  const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
  setWindowBounds({ ...bounds, maximized: win.isMaximized() });
}

/** 把主窗口放回主屏中央，并忘记保存过的位置。 */
function resetWindowBounds() {
  const win = getWindow();
  if (!win || win.isDestroyed()) return;
  if (win.isFullScreen()) {
    // 全屏过渡期间的 setBounds 会被系统忽略，等退出全屏后再居中。
    win.once('leave-full-screen', () => resetWindowBounds());
    win.setFullScreen(false);
    return;
  }
  if (win.isMaximized()) win.unmaximize();
  const bounds = centerWindowBounds(windowWorkAreas()[0]);
  win.setBounds(bounds);
  setWindowBounds({ ...bounds, maximized: false });
  win.focus();
}

/**
 * 渲染进程需要知道窗口是否处于原生全屏：全屏时系统隐藏了 macOS 的红黄绿
 * 窗口按钮，标题行不再需要为它们留空。
 */
function windowState(win = getWindow()) {
  return { fullscreen: Boolean(win && !win.isDestroyed() && win.isFullScreen()) };
}

/** 只根据原生全屏状态调整标题栏。全屏空间内的尺寸变化不代表退出全屏。 */
function watchWindowFullscreen(win, onChange) {
  let fullscreen = win.isFullScreen();
  const emit = next => {
    if (win.isDestroyed() || next === fullscreen) return;
    fullscreen = next;
    onChange(fullscreen);
  };
  if (process.platform === 'darwin') {
    // 动画期间原生标记可能先于完成事件变化，及时为窗口按钮让位。
    const sync = () => emit(windowState(win).fullscreen);
    win.on('resize', sync);
    win.on('show', sync);
    win.on('focus', sync);
  }
  win.on('enter-full-screen', () => emit(true));
  win.on('leave-full-screen', () => emit(false));
}

/**
 * 创建主窗口。
 * 开发模式连 Vite dev server，生产模式加载打包后的 dist/renderer。
 */
function createWindow() {
  const existing = getWindow();
  if (existing && !existing.isDestroyed()) return showMainWindow();

  const preference = getTheme();
  nativeTheme.themeSource = preference;
  const restored = resolveWindowBounds(getWindowBounds(), windowWorkAreas());

  if (hiddenQA) app.dock?.hide();
  const win = createWindowWithMaterial(BrowserWindow, {
    ...restored.bounds,
    show: false,
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    ...(process.platform === 'win32'
      ? { autoHideMenuBar: true }
      : { titleBarStyle: 'hiddenInset', trafficLightPosition }),
    backgroundColor: themeBackground(preference, nativeTheme.shouldUseDarkColors),
    ...(process.platform === 'darwin' ? {} : { icon: appIconPath(getVisualStyle(), nativeTheme.shouldUseDarkColors) }),
    webPreferences: {
      ...(hiddenQA && { backgroundThrottling: false }),
      preload: path.join(__dirname, '../../../preload/index.cjs'),
      additionalArguments: [`--weave-project-dir=${projectDataDirectoryName()}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    },
  }, nativeTheme);

  setWindow(win);
  awaitingFirstPaint = win;
  win.once('ready-to-show', () => {
    awaitingFirstPaint = undefined;
    if (win.isDestroyed() || app.isQuitting || hiddenQA) return;
    if (restored.maximized) win.maximize();
    win.show();
  });
  watchWindowFullscreen(win, fullscreen => win.webContents.send('pi:window-state', { fullscreen }));
  paceWindowZoom(win);
  // 拖动和缩放会连续触发事件：去抖后再写 SQLite，窗口隐藏或退出时立即落盘。
  let boundsTimer = null;
  const scheduleBoundsSave = () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => { boundsTimer = null; persistWindowBounds(win); }, 400);
  };
  const flushBounds = () => {
    if (boundsTimer) { clearTimeout(boundsTimer); boundsTimer = null; }
    persistWindowBounds(win);
  };
  win.on('resize', scheduleBoundsSave);
  win.on('move', scheduleBoundsSave);
  win.on('maximize', flushBounds);
  win.on('unmaximize', flushBounds);
  win.on('close', flushBounds);
  const rendererUrl = DEV
    ? DEV_URL
    : pathToFileURL(path.join(__dirname, '../../../../dist/renderer/index.html')).href;
  installRendererSecurity(win.webContents, rendererUrl);
  // Keep active turns reachable from the tray. On Windows without a tray,
  // allow the normal last-window close.
  installCloseToHide(win, () => !app.isQuitting && (process.platform !== 'win32' || getMenuBarEnabled()));
  win.on('closed', () => {
    if (awaitingFirstPaint === win) awaitingFirstPaint = undefined;
    if (boundsTimer) { clearTimeout(boundsTimer); boundsTimer = null; }
    if (getWindow() === win) setWindow(null);
  });
  void win.loadURL(rendererUrl).catch((error) => {
    // 否则未构建的前端只会留下一个空白窗口，主进程看起来一切正常。
    console.error('[pi-studio] 界面加载失败', error);
    try {
      dialog.showErrorBox(
        'Weave 界面加载失败',
        `${error?.message || error}\n\n请重新构建前端资源后重试。`,
      );
    } catch { /* dialog 在极端环境下可能不可用 */ }
    if (!hiddenQA && !win.isDestroyed()) win.show();
  });
  return win;
}

/** Reveal the existing main window or recreate it after a real close. */
function showMainWindow() {
  const win = getWindow();
  if (!win || win.isDestroyed()) return createWindow();
  cancelWindowHide(win);
  if (hiddenQA || win === awaitingFirstPaint) return win;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
  return win;
}

/** 安装应用菜单（macOS 上带应用菜单、检查更新与「设置…」快捷键）。 */
function installMenu({ onCheckForUpdates } = {}) {
  const template = [
    ...(process.platform === 'darwin'
      ? [{
          label: 'Weave',
          submenu: [
            { role: 'about', label: '关于 Weave' },
            { type: 'separator' },
            { label: '检查更新…', click: () => onCheckForUpdates?.() },
            { type: 'separator' },
            { label: '设置…', accelerator: 'CmdOrCtrl+,', click: () => getWindow()?.webContents.send('pi:open-settings') },
            { type: 'separator' },
            { role: 'hide', label: '隐藏 Weave' },
            { role: 'hideOthers', label: '隐藏其他' },
            { role: 'unhide', label: '全部显示' },
            { type: 'separator' },
            { role: 'quit', label: '退出 Weave' },
          ],
        }]
      : []),
    { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: '视图', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { label: '重置窗口位置', click: () => resetWindowBounds() }, { type: 'separator' }, { role: 'front' }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * 切换主题、配色、圆角与全局视觉风格：持久化到 Studio SQLite，同步窗口底色、应用图标并通知菜单栏。
 */
function applyAppearance(theme, palette, radiusStyle, visualStyle) {
  if (!THEMES.has(theme)) throw new Error('无效的主题');
  if (palette !== undefined && palette !== DEFAULT_PALETTE) throw new Error('无效的配色方案');
  if (radiusStyle !== undefined && !RADIUS_STYLES.has(radiusStyle)) {
    throw new Error('无效的圆角风格');
  }
  if (visualStyle !== undefined && !VISUAL_STYLES.has(visualStyle)) {
    throw new Error('无效的视觉风格');
  }
  const db = getStudioDatabase();
  const nextRadiusStyle = radiusStyle === undefined ? getRadiusStyle() : radiusStyle;
  const nextVisualStyle = visualStyle === undefined ? getVisualStyle() : visualStyle;
  db.setSetting('studio.app.theme', theme);
  db.setSetting('studio.app.palette', DEFAULT_PALETTE);
  db.setSetting('studio.app.radiusStyle', nextRadiusStyle);
  db.setSetting('studio.app.visualStyle', nextVisualStyle);
  if (nativeTheme.themeSource !== theme) {
    nativeTheme.themeSource = theme;
    syncWindowAppearance();
  } else syncAppIcon(nextVisualStyle);
  publishMenuBarEvent({
    type: 'appearance',
    theme,
    palette: DEFAULT_PALETTE,
    radiusStyle: nextRadiusStyle,
    visualStyle: nextVisualStyle,
  });
}

function trackCompanionWindow(win, buttonPosition = trafficLightPosition) {
  companionWindows.set(win, buttonPosition);
  win.setBackgroundColor(themeBackground(nativeTheme.themeSource, nativeTheme.shouldUseDarkColors));
  win.once('closed', () => companionWindows.delete(win));
}

// Called only after quit confirmation, before any native views are torn down.
function concealFullscreenWindowsForQuit() {
  // The main window survives asynchronous service cleanup. Release its Space now.
  const main = getWindow();
  if (concealFullscreenWindow(main) && main.isFullScreen()) main.setFullScreen(false);
  for (const win of companionWindows.keys()) concealFullscreenWindow(win);
}

function syncWindowAppearance() {
  for (const [win, position] of [[getWindow(), trafficLightPosition], ...companionWindows]) {
    if (!win || win.isDestroyed()) continue;
    // AppKit 会在外观切换时重排红绿灯。必须在本轮绘制前恢复位置，不能等 updated。
    if (process.platform === 'darwin' && !win.isFullScreen()) {
      win.setWindowButtonPosition(position);
    }
    const fallback = themeBackground(nativeTheme.themeSource, nativeTheme.shouldUseDarkColors);
    if (win === getWindow()) syncMainMaterial(win, nativeTheme, fallback);
    else win.setBackgroundColor(fallback);
  }
  syncAppIcon();
}

function watchSystemTheme() {
  nativeTheme.on('updated', syncWindowAppearance);
  syncWindowAppearance();
}

module.exports = { installRendererSecurity, isTrustedStudioWebContents, createWindow, showMainWindow, installMenu, applyAppearance, watchSystemTheme, watchWindowFullscreen, windowState, trafficLightPosition, trackCompanionWindow, concealFullscreenWindowsForQuit };
