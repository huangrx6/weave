// The floating window owns one tab strip. Each tab retains its sandbox when hidden.
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BaseWindow, WebContentsView, ipcMain, screen, dialog } = require('electron');
const { DEV, getWindow } = require('../../core/state.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { extensionUiSnapshot } = require('../../domains/extensions/index.cjs');
const { installRendererSecurity, showMainWindow, watchWindowFullscreen, trackCompanionWindow } = require('../window/index.cjs');
const { installCloseToHide, hideWindow, cancelWindowHide } = require('../window/close-to-hide.cjs');

const { applicationBounds, embeddedToolBounds } = require('./bounds.cjs');
const { libraryToolbar, acceptsTool } = require('./library-toolbar.cjs');
const { createIndependentTool, isWorkbenchToggle } = require('./index.cjs');

const sessions = new Map();
const placementKey = 'studio.application.bounds.shared';
let floating;
let fullscreen = false;
let bar;
let active;
let overlay = null;
const titleHeight = 44;
const windowTabs = () => [...sessions.values()].filter(s => s.mode === 'window');
const available = () => [
  ...(require('./settings.cjs').getFloatingWorkspacePreferences().enabled ? [
    { id: 'terminal', extensionId: '', title: '终端' }, { id: 'browser', extensionId: '', title: '浏览器' },
  ] : []),
  ...extensionUiSnapshot().items.filter(i => i.slot === 'tool.view' && i.view?.scope === 'global' && i.view.controlCenter !== 'inline'),
];
const page = DEV ? 'http://127.0.0.1:5180/application.html'
  : pathToFileURL(path.join(__dirname, '../../../../dist/renderer/application.html')).href;

function state() {
  const tabs = [...sessions.values()].filter(s => s.mode === 'tab').map(s => s.item.id);
  const floatingTabs = windowTabs().map(s => ({
    id: s.item.id, tabId: s.tabId, title: s.title || s.item.title, active: active === s,
  }));
  return { tabs, windows: floatingTabs.map(tab => tab.id), floatingTabs };
}

function barState() {
  return { overlay, fullscreen, active: active?.tabId, toolbar: active?.toolbar, pinned: floating?.isAlwaysOnTop(), tabs: windowTabs().map(s => ({
    key: s.tabId, id: s.item.id, icon: s.item.iconDataUrl, title: s.title || s.item.title,
  })) };
}
function publishBar() {
  const contents = bar?.webContents;
  if (contents && !contents.isDestroyed()) contents.send('pi:application-tabs', barState());
}
function syncToolbar(s, action) {
  if (!s.contents.isDestroyed()) s.contents.send('pi:library-toolbar', {
    attached: !!s.toolbar && s.mode === 'window', action,
  });
}
function publish() {
  publishBar();
  const target = getWindow()?.webContents;
  if (target && !target.isDestroyed()) target.send('pi:applications', state());
}

function detach(s) {
  if (s.parent && !s.parent.isDestroyed()) s.parent.contentView.removeChildView(s.view);
  s.parent = null;
}

function leaveWindow(s) {
  if (active !== s) return;
  active = null;
  const next = windowTabs().findLast(other => other !== s);
  if (next) show(next, false);
  else hideWindow(floating);
  s.refresh?.();
}

function park(s) {
  s.mode = 'parked';
  leaveWindow(s);
  detach(s);
  publish();
}

function dispose(s) {
  if (!sessions.delete(s.key)) return;
  leaveWindow(s);
  detach(s);
  if (!s.contents.isDestroyed()) s.contents.close();
  publish();
}

function hostView() {
  const view = new WebContentsView({ webPreferences: {
    preload: path.join(__dirname, '../../../preload/application.cjs'),
    sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true,
  } });
  return view;
}

function create(item, key, itemId, url) {
  const s = { item, key, itemId, tabId: randomUUID(), mode: 'parked' };
  if (item.view && !itemId && key !== item.id) {
    let n = 2;
    while (windowTabs().some(tab => tab.title === item.title + ' ' + n)) n++;
    s.title = item.title + ' ' + n;
  }
  if (item.view) s.view = hostView();
  else Object.assign(s, createIndependentTool(item.id, url, {
    visible: () => active === s && !!floating?.isVisible(),
    title: title => { s.title = title; publish(); },
    open: (id, url) => launch(id, 'window', { newTab: true, url }),
    close: () => dispose(s), hide: () => hideWindow(floating),
  }));
  // Electron clears view.webContents before delivering destroyed. Keep the original handle.
  s.contents = s.view.webContents;
  sessions.set(key, s);
  if (item.view) installRendererSecurity(s.contents, page);
  s.contents.on('page-title-updated', event => event.preventDefault());
  s.contents.on('before-input-event', (event, input) => {
    const main = getWindow();
    if (s.mode !== 'tab' || !main || s.parent !== main || !isWorkbenchToggle(input)) return;
    event.preventDefault();
    if (!input.isAutoRepeat) main.webContents.send('pi:tool-window-action', { kind: 'toggle-workbench' });
  });
  s.contents.once('destroyed', () => dispose(s));
  s.contents.once('render-process-gone', () => dispose(s));
  if (item.view) s.contents.loadURL(page).catch(() => dispose(s));
  return s;
}

function layout() {
  if (!floating || floating.isDestroyed()) return;
  const { width, height } = floating.getContentBounds();
  bar.setBounds({ x: 0, y: 0, width, height: overlay ? height : titleHeight });
  active?.view.setBounds({ x: 0, y: titleHeight, width, height: Math.max(1, height - titleHeight) });
}

function saveWindowBounds() {
  try { getStudioDatabase().setSetting(placementKey, floating.getNormalBounds()); } catch { /* Optional placement. */ }
}

function ensureWindow(item) {
  if (floating) return;
  const saved = getStudioDatabase().getSetting(placementKey);
  const valid = saved && ['x', 'y', 'width', 'height'].every(k => Number.isSafeInteger(saved[k]));
  const display = valid ? screen.getDisplayMatching(saved) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const bounds = applicationBounds(item, valid ? saved : null, display.workArea);
  const trafficLightPosition = { x: 14, y: (titleHeight - 14) / 2 };
  floating = new BaseWindow({ ...bounds, title: 'Weave', show: false, minWidth: Math.min(440, bounds.width),
    minHeight: Math.min(340, bounds.height), ...(process.platform === 'darwin' ?
      { titleBarStyle: 'hidden', trafficLightPosition } : {}) });
  trackCompanionWindow(floating, trafficLightPosition);
  bar = hostView();
  bar.setBackgroundColor('#00000000');
  floating.contentView.addChildView(bar);
  fullscreen = floating.isFullScreen();
  watchWindowFullscreen(floating, value => {
    fullscreen = value;
    publishBar();
  });
  const url = page + '?bar=' + process.platform;
  installRendererSecurity(bar.webContents, url);
  bar.webContents.on('render-process-gone', () => bar?.webContents.reload());
  void bar.webContents.loadURL(url).catch(() => hideWindow(floating));
  floating.on('resize', layout);
  installCloseToHide(floating, () => !app.isQuitting);
  floating.on('hide', () => {
    if (overlay) setOverlay(null);
    saveWindowBounds();
    active?.refresh?.();
  });
  floating.on('show', () => active?.refresh?.());
}

function show(s, focus = true) {
  ensureWindow(s.item);
  if (overlay) setOverlay(null);
  if (active !== s) {
    const previous = active;
    if (previous) detach(previous);
    detach(s);
    active = s;
    previous?.refresh?.();
    s.mode = 'window';
    if (s.toolbar) syncToolbar(s);
    s.parent = floating;
    floating.contentView.addChildView(s.view);
    layout();
  }
  if (focus) {
    cancelWindowHide(floating);
    if (floating.isMinimized()) floating.restore();
    floating.show();
    floating.focus();
    s.contents.focus();
  }
  s.refresh?.();
  publish();
}

function launch(id, mode = 'window', options = {}) {
  const item = available().find(i => i.id === id);
  if (!item || (mode === 'tab' && !item.view)) throw new Error('应用当前不可用，请检查插件状态');
  const itemId = item.view?.controlCenter === 'app' && typeof options.itemId === 'string' ? options.itemId.slice(0, 256) : '';
  const key = itemId ? JSON.stringify([id, itemId]) : options.newTab ? randomUUID() : id;
  const existing = mode === 'window' && !itemId && !options.newTab
    ? [active, ...windowTabs()].find(s => s?.item.id === id) : null;
  const s = existing || sessions.get(key) || create(item, key, itemId, options.url);
  if (itemId && typeof options.title === 'string') s.title = options.title.trim().slice(0, 120);
  if (mode === 'tab') {
    if (s.mode !== 'tab') {
      s.mode = 'tab';
      if (s.toolbar) syncToolbar(s);
      leaveWindow(s);
      detach(s);
    }
    publish();
  } else show(s);
}

function isMain(event) {
  return event.sender === getWindow()?.webContents && event.senderFrame === event.sender.mainFrame;
}

function anchor(s, rect) {
  if (!s || s.mode !== 'tab') return;
  if (!rect || !['x', 'y', 'width', 'height'].every(k => Number.isFinite(rect[k]))) return detach(s);
  const win = getWindow();
  if (rect.width <= 0 || rect.height <= 0) return detach(s);
  const bounds = embeddedToolBounds(win.getContentSize(), win.webContents.getZoomFactor(), rect);
  if (s.parent !== win) {
    detach(s);
    s.parent = win;
    win.contentView.addChildView(s.view);
  }
  s.view.setBounds(bounds);
}

// The tab strip temporarily covers the content without resizing the webview below it.
function setOverlay(next) {
  if (!overlay && !next) return;
  if (!overlay && next) floating.contentView.addChildView(bar);
  overlay = next;
  layout();
  if (next) bar.webContents.focus();
  else if (floating.isFocused()) active?.contents.focus();
  publishBar();
}

function closeTabs(targets) {
  setOverlay(null);
  // Close the active view last so intermediate tabs are never brought to the front.
  for (const tab of targets) if (tab !== active) dispose(tab);
  if (targets.includes(active)) dispose(active);
}

function registerApplicationIpc() {
  ipcMain.handle('pi:application-bar', (event, action, key) => {
    if (event.sender !== bar?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('标签栏已关闭');
    const tabs = windowTabs();
    const s = tabs.find(tab => tab.tabId === key);
    if (action === 'dismiss' || action === 'read') setOverlay(null);
    else if (action === 'appearance') return setOverlay({ type: 'appearance' });
    else if (action === 'preference' && overlay?.type === 'appearance') {
      const field = ['square', 'compact', 'standard', 'soft', 'rounded'].includes(key) ? 'radiusStyle'
        : ['light', 'dark', 'system'].includes(key) ? 'theme' : null;
      if (field) getWindow()?.webContents.send('pi:application-appearance', field, key);
      return setOverlay(null);
    } else if (typeof action === 'string' && action.startsWith('library:')) {
      const tool = action.slice(8);
      if (!overlay && acceptsTool(active, key, tool)) {
        active.contents.focus();
        syncToolbar(active, tool);
      }
      return;
    }
    else if (action === 'confirm' && overlay?.type === 'confirm' && overlay.token === key) {
      closeTabs(tabs.filter(tab => overlay.targets.includes(tab.tabId)));
    } else if (action === 'pin') floating.setAlwaysOnTop(!floating.isAlwaysOnTop());
    else if (action === 'select' && s) show(s);
    else if (action === 'add' || (action === 'context' && s)) {
      const choices = available().map(({ id, title, iconDataUrl }) => ({ id, title, icon: iconDataUrl }));
      return setOverlay({ type: 'menu', key: s?.tabId, choices });
    } else if (action === 'launch') {
      setOverlay(null);
      try { launch(key, 'window', { newTab: true }); }
      catch (err) { setOverlay({ type: 'error', message: err.message }); }
    } else if (s && ['remove', 'others', 'right', 'all'].includes(action)) {
      const targets = action === 'remove' ? [s] : action === 'others' ? tabs.filter(tab => tab !== s)
        : action === 'right' ? tabs.slice(tabs.indexOf(s) + 1) : tabs;
      if (targets.length > 1 || targets.some(tab => tab.item.view || tab.item.id === 'terminal')) {
        const title = targets.length > 1 ? '关闭 ' + targets.length + ' 个标签页？'
          : '关闭“' + (targets[0].title || targets[0].item.title) + '”标签页？';
        return setOverlay({ type: 'confirm', title, token: randomUUID(), targets: targets.map(tab => tab.tabId) });
      }
      closeTabs(targets);
    }
    publish();
  });
  ipcMain.handle('pi:application-command', (event, action, id, rect) => {
    if (!isMain(event)) throw new Error('应用请求来源无效');
    const s = sessions.get(id);
    if (action === 'window' || action === 'tab') launch(id, action, rect);
    else if (action === 'focus') {
      const target = windowTabs().find(tab => tab.tabId === id);
      if (!target) throw new Error('标签页已关闭或已移至右侧工作区');
      show(target);
    } else if (action === 'close' && s?.mode === 'tab') park(s);
    else if (action === 'anchor') return anchor(s, rect);
    else if (action === 'sync' && sessions.size) {
      const items = extensionUiSnapshot().items;
      for (const entry of sessions.values()) {
        if (!entry.item.view) continue;
        const item = items.find(i => i.id === entry.item.id && i.slot === 'tool.view' && i.view?.scope === 'global' && i.view.controlCenter !== 'inline');
        if (!item || item.view.url !== entry.item.view.url || item.view.sourceId !== entry.item.view.sourceId) dispose(entry);
      }
    }
    return state();
  });
  ipcMain.handle('pi:application-view', (event, action, text) => {
    const s = [...sessions.values()].find(entry => entry.contents === event.sender);
    if (!s || event.senderFrame !== event.sender.mainFrame) throw new Error('应用视图已关闭');
    if (action === 'read') {
      const view = { ...s.item.view };
      if (s.itemId) view.url += '#weave-item=' + encodeURIComponent(s.itemId);
      return { title: s.item.title, view };
    }
    if (action === 'close') park(s);
    if (action === 'toolbar') {
      s.toolbar = libraryToolbar(s.item, text);
      syncToolbar(s);
      if (active === s) publishBar();
      return;
    }
    if (action === 'reference' && s.parent && typeof text === 'string') {
      showMainWindow().webContents.send('pi:application-reference', { id: s.item.id, text: text.trim().slice(0, 32000) });
    }
  });
}

async function confirmApplicationQuit() {
  if (![...sessions.values()].some(s => s.item.view)) return true;
  const { response } = await dialog.showMessageBox({
    type: 'question', message: '退出 Weave 将结束应用会话',
    detail: [...sessions.values()].map(s => s.item.title).join('、') + ' 可能有未保存的内容。请确认已保存。',
    buttons: ['取消', '退出 Weave'], defaultId: 0, cancelId: 0, noLink: true,
  });
  return response === 1;
}

function closeApplications() {
  if (floating) {
    saveWindowBounds();
    bar.webContents?.close();
    floating.destroy();
    floating = bar = active = undefined;
  }
  for (const s of sessions.values()) dispose(s);
}

module.exports = { registerApplicationIpc, confirmApplicationQuit, closeApplications };
