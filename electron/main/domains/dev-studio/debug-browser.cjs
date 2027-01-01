const { randomUUID } = require('node:crypto');
const { browserUrl } = require('./browser-url.cjs');

// Use a new, unprivileged renderer owned by this run. No app preload, shared
// cookies, browser debug port, tab enumeration, or connection to another app.
async function startBrowser(context) {
  const { BrowserWindow } = require('electron');
  const { getWindow } = require('../../core/state.cjs');
  const { createPageDebugger } = require('./debug-page.cjs');
  const { config, log, signal, finish, report } = context;
  const url = browserUrl(config.entry);
  signal.throwIfAborted();
  const view = new BrowserWindow({
    show: false, width: 1050, height: 760, minWidth: 350, minHeight: 300,
    autoHideMenuBar: true, title: 'Dev Studio · ' + url.host,
    webPreferences: {
      partition: 'dev-studio-preview-' + randomUUID(),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
      webSecurity: true, allowRunningInsecureContent: false,
    },
  });
  const contents = view.webContents;
  const session = contents.session;
  const connection = contents.debugger;
  let closed = false;
  let driver;
  let navTimer;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    clearTimeout(navTimer);
    try { driver?.close(); } finally {
      if (!contents.isDestroyed() && connection.isAttached()) connection.detach();
      if (!view.isDestroyed()) view.destroy();
      session.removeListener('will-download', denyDownload);
      void session.clearStorageData().catch(() => {});
    }
  }
  function denyDownload(event) { event.preventDefault(); }
  function fail(message) {
    if (closed) return;
    void finish('failed', new Error(message));
  }
  function checkNavigation(event) {
    if (event.isMainFrame === false) return;
    try {
      const next = new URL(event.url);
      if (next.origin === url.origin && !next.username && !next.password) return;
    } catch { /* malformed navigation */ }
    event.preventDefault();
    report('已阻止离开本次调试的本机站点。');
  }
  function send(method, params = {}) {
    if (closed || contents.isDestroyed() || !connection.isAttached()) return Promise.reject(new Error('调试窗口已关闭'));
    return connection.sendCommand(method, params);
  }
  function onEvent(listener) {
    const handle = (_event, method, params) => {
      if (!closed) listener(method, params);
    };
    connection.on('message', handle);
    return () => connection.removeListener('message', handle);
  }
  function loaded() {
    clearTimeout(navTimer);
    if (!closed) log('[浏览器] 已载入 ' + url.host + '\n');
  }
  signal.addEventListener('abort', close, { once: true });
  try {
    session.setPermissionRequestHandler((_owner, _permission, respond) => respond(false));
    session.setPermissionCheckHandler(() => false);
    session.on('will-download', denyDownload);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', checkNavigation);
    contents.on('will-redirect', checkNavigation);
    contents.on('page-title-updated', event => event.preventDefault());
    contents.on('console-message', ({ level, message }) => {
      if (!closed && contents.getURL() !== 'about:blank') log('[' + level + '] ' + String(message).slice(0, 8192) + '\n', 'browser');
    });
    contents.on('did-fail-load', (_event, code, _description, _failedUrl, mainFrame) => {
      if (mainFrame && code !== -3) fail('无法加载本机页面（' + code + '），请检查开发服务、协议和端口。');
    });
    contents.once('render-process-gone', (_event, detail) => fail('调试页面进程已退出 · ' + detail.reason));
    view.once('closed', () => { if (!closed) void finish('done'); });
    connection.once('detach', () => {
      setImmediate(() => { if (!closed && !view.isDestroyed()) fail('网页调试器已断开，请重新启动调试。'); });
    });
    // Electron can defer creating the initial renderer until the first load.
    // Bootstrap an empty document before waiting for Runtime.enable.
    navTimer = setTimeout(() => fail('浏览器调试器启动超时，请重新启动调试。'), 12000).unref();
    await view.loadURL('about:blank');
    if (closed) throw new Error('已取消启动');
    connection.attach('1.3');
    driver = await createPageDebugger({
      ...context, pageRoot: context.cwd, send, onEvent,
      update(patch) {
        if (closed) return;
        if (patch.paused) {
          clearTimeout(navTimer);
          const owner = getWindow();
          if (!view.isDestroyed() && view.isFocused() && owner && !owner.isDestroyed()) owner.focus();
        }
        context.update(patch);
      },
    });
    if (closed) {
      await driver.close();
      throw new Error('已取消启动');
    }
    clearTimeout(navTimer);
    // The committed document may replace the bootstrap renderer. Track its
    // PID for the "Services" memory sample only. The window owns its lifetime.
    contents.on('did-navigate', () => {
      if (!closed) context.update({ pagePid: contents.getOSProcessId() });
    });
    contents.on('did-finish-load', loaded);
    log('[浏览器] ' + url.href + '\n');
    view.show();
    // A breakpoint can suspend navigation before loadURL resolves. Return the
    // controls first so the user can resume, reload or stop the first script.
    navTimer = setTimeout(() => report('页面仍在加载，请确认开发服务已启动。'), 15000).unref();
    void view.loadURL(url.href).catch(error => {
      if (error.code !== 'ERR_ABORTED') fail('无法打开调试页面，请检查本机开发服务。');
    });
    return {
      change: points => driver.change(points),
      control(action, index) {
        if (closed || view.isDestroyed()) throw new Error('调试窗口已关闭');
        if (action === 'focus') {
          if (view.isMinimized()) view.restore();
          view.show();
          view.focus();
          return;
        }
        if (action === 'reload') {
          contents.reloadIgnoringCache();
          return;
        }
        return driver.control(action, index);
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

module.exports = { startBrowser };
