/**
 * 工具权限确认。
 *
 * Durable 工具 Hook 在执行可能修改工作区的工具前请求确认。桌面端把请求
 * 转发给渲染进程，显示统一样式的风险确认卡片，再把用户的选择回传给 Hook。
 *
 * 不同对话可以同时等待确认。同一对话内按顺序处理，缺少归属的请求共用一个队列。
 */

const { randomUUID } = require('node:crypto');
const { getWindow } = require('../../core/state.cjs');
const { approvalOwner } = require('../../core/conversation-owner.cjs');
const { publishMenuBarEvent } = require('../../services/menu-bar/events.cjs');

/** 用户长时间不处理时按拒绝处理，避免工具调用永久挂起。 */
const CONFIRM_TIMEOUT_MS = 10 * 60 * 1000;

const queues = new Map();
const active = new Map();
const pumping = new Set();
let registered = false;
const listeners = new Set();
const events = [];

// Freeze the issuing branch at admission, before a parallel turn can change the
// thread's resume target. Never interpret a temporary Durable ID in the project DB.
function desktopOwner(sessionId, temporaryConversationId) {
  try {
    const owner = approvalOwner(sessionId, temporaryConversationId);
    if (!owner) return;
    // A generated title can contain part of the first user message.
    const { redactString } = require('../logs/index.cjs');
    const { getCachedSecretValues } = require('../secrets/index.cjs');
    return { ...owner, title: redactString(owner.title, { secretValues: getCachedSecretValues() }) };
  } catch {
    // A missing or obsolete binding must not bypass the existing confirmation.
    return undefined;
  }
}

function serializeConfirmation(req) {
  if (!req) return null;
  return {
    id: req.id,
    sessionId: req.sessionId || '',
    cwd: req.cwd || '',
    tool: req.tool || null,
    decision: req.decision || null,
    explanation: req.explanation || '',
    risk: req.risk || null,
    rememberScopes: Array.isArray(req.rememberScopes) ? [...req.rememberScopes] : [],
    title: req.title || '',
    message: req.message || '',
  };
}

function desktopConfirmation(req) {
  const payload = serializeConfirmation(req);
  if (req.owner) payload.owner = { ...req.owner };
  return payload;
}

function emitConfirmationEvent(event) {
  // A subscriber may resolve synchronously. All observers must see requested
  // before resolved, including when a successor is ready immediately.
  events.push(event);
  if (events.length > 1) return;
  while (events.length) {
    for (const listener of [...listeners]) {
      try { listener(events[0]); } catch { /* isolate subscriber */ }
    }
    events.shift();
  }
}

function subscribeConfirmations(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function invalidation(request) {
  const { win, contents } = request;
  if (request.closed || win !== getWindow() || win.isDestroyed() || !contents ||
      contents !== win.webContents || contents.isDestroyed() || contents.isCrashed?.()) {
    return { accepted: false, windowClosed: true };
  }
  if (request.signal?.aborted) return { accepted: false, cancelled: true };
  if (performance.now() >= request.deadline) return { accepted: false, timedOut: true };
}

// A delayed timer or another abort listener must not expose an expired action.
function actionableRequests() {
  for (const request of [...active.values()]) {
    const reason = invalidation(request);
    if (reason) settle(request.id, reason);
  }
  return [...active.values()];
}

function listPendingConfirmations() {
  return actionableRequests().map(serializeConfirmation);
}

/**
 * Atomic first-decision-wins resolver usable by non-desktop sources (e.g. Remote Control).
 * Remote callers can only choose allow_once (`accepted: true`) or deny (`accepted: false`);
 * `remember` is intentionally ignored for remote decisions.
 */
function resolveConfirmation(id, { accepted, source = 'remote' } = {}) {
  if (typeof id !== 'string' || !id) return { resolved: false };
  const ok = settle(id, {
    accepted: accepted === true,
    remember: undefined,
    source,
    dismissDesktop: source !== 'desktop',
  });
  return { resolved: ok };
}

/** 注册渲染进程的响应通道；由 ipc 层在启动时调用一次。 */
function registerConfirmationIpc(ipcMain) {
  if (registered) return;
  registered = true;
  function ownsRequest(event, request) {
    const contents = request?.contents;
    return contents && !contents.isDestroyed() && event.sender === contents
      && event.senderFrame !== null && event.senderFrame === contents.mainFrame;
  }
  ipcMain.handle('pi:pending-confirmations', event =>
    actionableRequests().filter(request => ownsRequest(event, request)).map(desktopConfirmation));
  ipcMain.on('pi:confirm-response', (event, payload) => {
    if (!payload || typeof payload.id !== 'string') return;
    const request = active.get(payload.id);
    if (!ownsRequest(event, request)) return;
    settle(payload.id, {
      accepted: payload.accepted === true,
      remember: payload.accepted === true && ['session', 'workspace', 'always'].includes(payload.remember)
        && request.rememberScopes?.includes(payload.remember)
        ? payload.remember
        : undefined,
      source: 'desktop',
    });
  });
}

/**
 * 请求一次带风险上下文的确认，并返回用户是否希望记住此决定。
 * `remember` 只表示用户选择的范围，实际规则仍由权限引擎收窄后写入。
 */
function requestPolicyConfirmation({
  sessionId,
  cwd,
  tool,
  decision,
  explanation,
  risk,
  rememberScopes,
  title,
  message,
}, signal, options = {}) {
  if (signal?.aborted) return Promise.resolve({ accepted: false, cancelled: true });
  const timeoutMs = Number.isFinite(options?.timeoutMs) && options.timeoutMs > 0
    ? Math.min(options.timeoutMs, CONFIRM_TIMEOUT_MS)
    : CONFIRM_TIMEOUT_MS;
  return new Promise((resolve) => {
    const owner = desktopOwner(sessionId, options?.temporaryConversationId);
    const win = getWindow();
    if (signal?.aborted) return resolve({ accepted: false, cancelled: true });
    if (!win || win.isDestroyed()) return resolve({ accepted: false, windowClosed: true });
    const key = owner?.key || '';
    const queue = queues.get(key) || [];
    queues.set(key, queue);
    const request = {
      id: randomUUID(),
      win,
      contents: win.webContents,
      signal,
      owner,
      sessionId,
      cwd,
      tool,
      decision,
      explanation,
      risk,
      rememberScopes: Array.isArray(rememberScopes) ? [...rememberScopes] : [],
      title,
      message,
      timeoutMs,
      resolve(result) {
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      },
    };
    function onAbort() {
      if (active.has(request.id)) { settle(request.id, { accepted: false, cancelled: true }); return; }
      const index = queue.indexOf(request);
      if (index >= 0) queue.splice(index, 1);
      request.resolve({ accepted: false, cancelled: true });
    }
    queue.push(request);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (queue.length === 1) showNext(key);
  });
}

function onWindowClosed() {
  // Mark all affected queues before emitting any events to a remote subscriber.
  for (const queue of queues.values()) {
    for (const request of queue) {
      if (request.win === this || request.contents === this) request.closed = true;
    }
  }
  for (const request of [...active.values()]) {
    if (request.closed) settle(request.id, { accepted: false, windowClosed: true });
  }
}

/** 仅队首请求开始计时。连续取消或 IPC 发送失败时迭代推进，避免重入。 */
function showNext(key) {
  if (pumping.has(key)) return;
  pumping.add(key);
  const queue = queues.get(key);
  try {
    while (queue.length && !active.has(queue[0].id)) {
      const reason = invalidation(queue[0]);
      if (reason) queue.shift().resolve(reason);
      else present(queue[0]);
    }
    if (!queue.length) queues.delete(key);
  } finally {
    pumping.delete(key);
  }
}

function present(request) {
  const { id, owner, sessionId, win, contents } = request;
  if (![...active.values()].some(item => item.win === win)) {
    win.once('closed', onWindowClosed);
    contents.once?.('destroyed', onWindowClosed);
    contents.once?.('render-process-gone', onWindowClosed);
  }
  active.set(id, request);
  request.deadline = performance.now() + request.timeoutMs;
  request.timer = setTimeout(() => settle(id, { accepted: false, timedOut: true }), request.timeoutMs);
  try {
    contents.send('pi:confirm-request', desktopConfirmation(request));
  } catch {
    // No prompt reached the user. Refuse it without publishing a phantom request.
    settle(id, { accepted: false, windowClosed: true });
    return;
  }
  if (!active.has(id)) return;
  if (sessionId || owner) {
    request.attention = true;
    publishMenuBarEvent({
      type: 'attention',
      id: sessionId || owner.key,
      kind: 'approval',
      label: owner ? '等待确认' : request.title || '等待授权',
      ...(owner && { approvalOwner: owner.key, cwd: owner.cwd }),
    });
  }
  if (!active.has(id)) return;
  request.published = true;
  emitConfirmationEvent({ type: 'requested', confirmation: serializeConfirmation(request) });
}

/** 结束当前请求并继续下一个；stale 响应（旧 id）直接忽略。 */
function settle(id, result) {
  const current = active.get(id);
  if (!current) return false;
  const expired = invalidation(current);
  if (expired) result = expired;
  active.delete(id);
  clearTimeout(current.timer);
  current.resolve(result);
  if (![...active.values()].some(item => item.win === current.win)) {
    current.win.removeListener('closed', onWindowClosed);
    current.contents.removeListener?.('destroyed', onWindowClosed);
    current.contents.removeListener?.('render-process-gone', onWindowClosed);
  }
  if (!result.windowClosed && (result.cancelled || result.timedOut || result.dismissDesktop)) {
    try { current.contents.send('pi:confirm-dismissed', id); } catch { /* best effort after settlement */ }
  }
  const key = current.owner?.key || '';
  if (current.attention) publishMenuBarEvent({ type: 'attention-cleared', id: current.sessionId || key });
  if (current.published) emitConfirmationEvent({
    type: 'resolved',
    id: current.id,
    sessionId: current.sessionId || '',
    accepted: Boolean(result?.accepted),
    source: result.source || (result.timedOut ? 'timeout' : 'cancelled'),
  });
  queues.get(key).shift();
  showNext(key);
  return !expired;
}

module.exports = {
  registerConfirmationIpc,
  requestPolicyConfirmation,
  listPendingConfirmations,
  resolveConfirmation,
  subscribeConfirmations,
};
