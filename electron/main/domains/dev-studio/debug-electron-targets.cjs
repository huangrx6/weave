const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { browserUrl } = require('./browser-url.cjs');
const { workspaceFile, assertNotProtected } = require('../workspace/index.cjs');
const { createPageDebugger, pageSetup } = require('./debug-page.cjs');

function localPage(root, address) {
  // A new WebContents is initially blank, before its first loadURL/loadFile.
  if (!address || address === 'about:blank') return true;
  try {
    const url = new URL(address);
    if (url.protocol !== 'file:') {
      browserUrl(url.origin);
      return !url.username && !url.password;
    }
    if (url.host) return false;
    const file = workspaceFile(root, fileURLToPath(url));
    assertNotProtected(file, { projectRoot: root });
    return fs.statSync(file).isFile();
  } catch { return false; }
}

// Each flattened CDP session has its own sources, call frames and debugger.
// Never publish the browser WebSocket, Chromium session IDs or page URLs.
function attachWindows({ context, endpoint, targets, publish, patch, getPoints, ready, fail }) {
  const socket = new WebSocket(endpoint);
  const requests = new Map(), pages = new Map();
  let sequence = 0, number = 0, closed = false;

  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      if (closed || socket.readyState !== 1) return reject(new Error('窗口调试连接已断开'));
      const id = ++sequence;
      const timeout = setTimeout(() => {
        // A paused main process also blocks Chromium control messages.
        // A new blank window may defer its first navigation indefinitely.
        if (targets.get('main')?.state.paused || pages.get(sessionId)?.blank) {
          timeout.refresh();
          return;
        }
        requests.delete(id);
        reject(new Error('等待窗口调试器超时'));
      }, 10000);
      requests.set(id, reply => {
        clearTimeout(timeout);
        if (reply.error) reject(new Error('窗口调试请求失败：' + method));
        else resolve(reply.result);
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  function remove(sessionId) {
    const page = pages.get(sessionId);
    if (!page) return;
    pages.delete(sessionId);
    targets.delete(page.id);
    void page.driver?.close();
    publish();
  }

  function navigation(sessionId, address) {
    const page = pages.get(sessionId);
    if (!page || !address || address === 'about:blank') return;
    page.blank = false;
    if (!localPage(context.root, address)) {
      if (!page.driver) void send('Debugger.disable', {}, sessionId).catch(() => {});
      remove(sessionId);
      context.report('已断开非本机项目页面的调试。');
      return;
    }
    const url = new URL(address);
    // Only display filenames. Do not forward a URL, query, hash or page title.
    const name = url.protocol === 'file:' ? path.basename(fileURLToPath(url)) : path.posix.basename(url.pathname);
    if (name && (url.protocol === 'file:' || /\.html?$/i.test(name))) {
      page.name = page.label + ' · ' + name.slice(0, 72);
      publish();
    }
  }

  async function attach({ sessionId, targetInfo, waitingForDebugger }) {
    const request = (method, params) => send(method, params, sessionId);
    if (targetInfo.type !== 'page' || !localPage(context.root, targetInfo.url) || pages.size >= 16) {
      if (waitingForDebugger) await request('Runtime.runIfWaitingForDebugger');
      return;
    }
    const id = 'window-' + (++number);
    const label = '渲染进程 · 窗口 ' + number;
    const page = {
      id, target: targetInfo.targetId, name: label, label, state: {}, events: [], listener: undefined,
      blank: !targetInfo.url || targetInfo.url === 'about:blank',
    };
    pages.set(sessionId, page);
    navigation(sessionId, targetInfo.url);
    const points = getPoints();
    try {
      // A blank WebContents has no renderer process until its first navigation.
      // Queue CDP setup in protocol order *before* that navigation. Waiting
      // for Page.enable here would deadlock until the first document loads.
      const setup = [['Page.enable'], ...pageSetup(points)];
      const startup = Promise.all(setup.map(([method, params]) => request(method, params)));
      if (waitingForDebugger) void request('Runtime.runIfWaitingForDebugger').catch(() => {});
      const replies = await startup;
      if (closed || !pages.has(sessionId)) return;
      const initial = new Map(setup.map(([method], index) => [method, replies[index]]));
      const driver = await createPageDebugger({
        ...context, points, pageRoot: context.cwd,
        async send(method, params) {
          if (!initial.has(method)) return request(method, params);
          const result = initial.get(method);
          initial.delete(method);
          return result;
        },
        onEvent(listener) {
          page.listener = listener;
          return () => { page.listener = undefined; };
        },
        update(value) { if (!closed && pages.has(sessionId)) patch(page, value); },
      });
      if (!pages.has(sessionId) || closed) { void driver.close(); return; }
      page.driver = driver;
      targets.set(id, page);
      for (const [method, params] of page.events) page.listener?.(method, params);
      page.events = undefined;
      if (points !== getPoints()) await driver.change(getPoints());
      publish();
    } catch (error) {
      if (!closed && pages.has(sessionId)) {
        if (!page.driver) void request('Debugger.disable').catch(() => {});
        remove(sessionId);
        context.report(error.message);
      }
    }
  }

  function event({ id, method, params, sessionId, ...reply }) {
    if (id) {
      requests.get(id)?.(reply);
      requests.delete(id);
    } else if (method === 'Target.attachedToTarget') {
      void attach(params).catch(error => { if (!closed) context.report(error.message); });
    } else if (method === 'Target.targetInfoChanged') {
      for (const [session, page] of pages) {
        if (page.target === params.targetInfo.targetId) navigation(session, params.targetInfo.url);
      }
    } else if (method === 'Target.detachedFromTarget') {
      remove(params.sessionId);
    } else if (sessionId && pages.has(sessionId)) {
      if (method === 'Page.frameNavigated' && !params.frame.parentId) navigation(sessionId, params.frame.url);
      const page = pages.get(sessionId);
      if (!page) return;
      if (page.events) page.events.push([method, params]);
      else page.listener?.(method, params);
    }
  }

  socket.addEventListener('open', async () => {
    try {
      await send('Target.setDiscoverTargets', { discover: true, filter: [{ type: 'page' }] });
      await send('Target.setAutoAttach', {
        autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }],
      });
      // CDP reports existing sessions before acknowledging setAutoAttach.
      // Their initialization commands are queued ahead of first navigation.
      if (!closed) ready();
    } catch (error) { if (!closed) fail(error); }
  });
  socket.addEventListener('message', message => {
    if (closed) return;
    try { event(JSON.parse(message.data)); }
    catch { fail(new Error('无法读取窗口调试器响应')); }
  });
  socket.addEventListener('error', () => { if (!closed) fail(new Error('无法连接 Electron 窗口调试器')); });
  socket.addEventListener('close', () => { if (!closed) fail(new Error('窗口调试器连接已断开')); });

  return function close() {
    closed = true;
    for (const id of pages.keys()) remove(id);
    for (const reject of requests.values()) reject({ error: true });
    requests.clear();
    socket.close();
  };
}

module.exports = { attachWindows };
