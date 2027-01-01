/**
 * Serial per-tab action queue with user takeover pause, continuous session
 * lifecycle tracking, and live activity broadcast.
 *
 * A browser session spans from the first browser_* tool call in a conversation
 * run until the run completes (`afterRun`), is aborted, or the user clicks Stop.
 * That keeps the live frame, Stop button, and virtual cursor steady across LLM
 * thinking gaps instead of flickering disconnect/reconnect between tool calls.
 */
/** One cancellation signal per chain, including work which has not started. */
/** @type {Map<string, { tail: Promise<void>, controller: AbortController }>} */
const tails = new Map();
/** @type {Set<string>} */
const pausedTabs = new Set();
// A stop holds a stronger lock until afterRun. Expiring an idle session must
// not allow that same run to resume input when the next tool call arrives.
const stoppedTabs = new Map();
const previewActions = new Set([
  'open', 'navigate', 'viewport', 'click', 'type', 'select', 'press', 'drag',
  'hover', 'scroll', 'dialog', 'evaluate', 'cdp', 'extract_pages', 'highlight',
]);
let globalPaused = false;
/** @type {Set<(state: object) => void>} */
const listeners = new Set();
/** @type {Map<number, { tabId: string, action: string, label: string, step?: number, total?: number, startedAt: number }>} */
const activeOps = new Map();
/** @type {Map<string, { tabId: string, tabIds: Set<string>, ownerKey: string, selectedAt: number, startedAt: number, timer: NodeJS.Timeout | null }>} */
const activeSessions = new Map();
/**
 * Per-tab rich agent state projection (Section 3.8):
 * `{ state, step, total, action, label, needsYou, error, updatedAt }`
 * @type {Map<string, { state: string, step: number, total: number, action: string, label: string, needsYou: string, error: string, updatedAt: number }>}
 */
const tabStates = new Map();
const SESSION_SAFETY_TTL_MS = 120_000;
let opSequence = 0;
let idleTimer = null;
let appNapBlockerId = null;
let powerSaveBlockerOverride = null;
let lastActivity = {
  active: false,
  thinking: false,
  tabId: '',
  action: '',
  label: '',
  startedAt: 0,
};

function resolvePowerSaveBlocker() {
  if (powerSaveBlockerOverride !== null) return powerSaveBlockerOverride;
  try {
    return require('electron')?.powerSaveBlocker || null;
  } catch {
    return null;
  }
}

/**
 * Hold macOS App Nap suspension blocker while any AI browser session/action is
 * active so backgrounded tabs stay responsive; release immediately when idle.
 */
function syncPowerSaveBlocker() {
  const blocker = resolvePowerSaveBlocker();
  if (!blocker || typeof blocker.start !== 'function' || typeof blocker.stop !== 'function') return;
  const shouldHold = hasActiveBrowserSession();
  if (shouldHold && appNapBlockerId === null) {
    try {
      appNapBlockerId = blocker.start('prevent-app-suspension');
    } catch {
      appNapBlockerId = null;
    }
  } else if (!shouldHold && appNapBlockerId !== null) {
    const id = appNapBlockerId;
    appNapBlockerId = null;
    try {
      if (typeof blocker.isStarted !== 'function' || blocker.isStarted(id)) {
        blocker.stop(id);
      }
    } catch {
      // Best effort.
    }
  }
}

function isPowerSaveBlockerActive() {
  return appNapBlockerId !== null;
}

function _setPowerSaveBlockerForTest(mock) {
  if (appNapBlockerId !== null) {
    const prev = resolvePowerSaveBlocker();
    try { prev?.stop?.(appNapBlockerId); } catch { /* ignore */ }
    appNapBlockerId = null;
  }
  powerSaveBlockerOverride = mock === undefined ? null : mock;
}

function notify(payload) {
  for (const listener of listeners) {
    try { listener(payload); } catch { /* ignore */ }
  }
}

function projectTabState(tabId) {
  const key = String(tabId || '');
  if (!key) return null;
  const stored = tabStates.get(key);
  let activeOp = null;
  for (const op of activeOps.values()) {
    if (op.tabId === key) activeOp = op;
  }
  const session = [...activeSessions.values()].find(s => s.tabId === key || s.tabIds.has(key));
  // Project the time of a real selection/action. Re-reading an idle tab's
  // state must never move the preview away from a newer operation.
  const updatedAt = Math.max(stored?.updatedAt || 0,
    session?.tabId === key ? session.selectedAt : session?.startedAt || 0);
  if (stored?.state === 'needs_you') {
    return {
      state: 'needs_you',
      step: stored.step || 0,
      total: stored.total || 0,
      action: stored.action || 'ask_user',
      label: stored.label || stored.needsYou || '需要你处理',
      needsYou: stored.needsYou || stored.label || '需要你处理',
      error: '',
      updatedAt: stored.updatedAt,
    };
  }
  if (globalPaused || pausedTabs.has(key)) {
    return {
      state: 'paused',
      step: activeOp?.step ?? stored?.step ?? 0,
      total: activeOp?.total ?? stored?.total ?? 0,
      action: activeOp?.action || stored?.action || '',
      label: stoppedTabs.has(key) ? '已停止本轮操作' : '已接管此页',
      needsYou: stored?.needsYou || '',
      error: '',
      updatedAt,
    };
  }
  if (stored?.state === 'error' && !activeOp) {
    return {
      state: 'error',
      step: stored.step || 0,
      total: stored.total || 0,
      action: stored.action || '',
      label: stored.label || stored.error || '任务出错',
      needsYou: '',
      error: stored.error || stored.label || '任务出错',
      updatedAt: stored.updatedAt,
    };
  }
  if (activeOp) {
    return {
      state: 'running',
      step: activeOp.step || stored?.step || 0,
      total: activeOp.total || stored?.total || 0,
      action: activeOp.action,
      label: activeOp.label,
      needsYou: '',
      error: '',
      updatedAt: activeOp.startedAt,
    };
  }
  if (session) {
    return {
      state: 'running',
      step: stored?.step || 0,
      total: stored?.total || 0,
      action: 'thinking',
      label: stored?.label || 'AI 思考下一步…',
      needsYou: '',
      error: '',
      updatedAt,
    };
  }
  if (stored) {
    return {
      state: stored.state || 'idle',
      step: stored.step || 0,
      total: stored.total || 0,
      action: stored.action || '',
      label: stored.label || '',
      needsYou: stored.needsYou || '',
      error: stored.error || '',
      updatedAt: stored.updatedAt,
    };
  }
  return null;
}

function getBrowserTabStates() {
  const keys = new Set(tabStates.keys());
  for (const op of activeOps.values()) if (op.tabId) keys.add(op.tabId);
  for (const tabId of pausedTabs) if (tabId) keys.add(tabId);
  for (const session of activeSessions.values()) {
    if (session.tabId) keys.add(session.tabId);
    if (session.tabIds) for (const id of session.tabIds) keys.add(id);
  }
  const result = {};
  for (const key of keys) {
    const projected = projectTabState(key);
    if (!projected) continue;
    const stored = tabStates.get(key);
    if (stored?.previewRevision) projected.previewRevision = stored.previewRevision;
    if (stored?.toolCallId) projected.toolCallId = stored.toolCallId;
    if (isBrowserControlPaused(key) && tails.has(key)) projected.takingOver = true;
    if (stoppedTabs.has(key)) projected.stopped = true;
    result[key] = projected;
  }
  return result;
}

function setBrowserTabStepProgress(tabId, { step = 0, total = 0, action = '', label = '' } = {}) {
  const key = String(tabId || '');
  if (!key) return;
  assertNotPaused(key);
  // Batch preconditions can take several seconds before the first input.
  // The stop command must already know which run owns the selected page.
  selectActivityTab(key);
  const prev = tabStates.get(key) || {};
  tabStates.set(key, {
    previewRevision: prev.previewRevision,
    toolCallId: currentToolCallId(),
    state: 'running',
    step: Number(step) || 0,
    total: Number(total) || 0,
    action: String(action || prev.action || ''),
    label: String(label || prev.label || '').slice(0, 140),
    needsYou: '',
    error: '',
    updatedAt: Date.now(),
  });
  emit();
}

function setBrowserTabAttention(tabId, { state = 'idle', label = '', needsYou = '', error = '', action = '' } = {}) {
  const key = String(tabId || '');
  if (!key) return;
  const normalized = ['idle', 'running', 'paused', 'needs_you', 'done', 'error'].includes(state) ? state : 'idle';
  const prev = tabStates.get(key) || {};
  if (normalized === 'needs_you') {
    assertNotPaused(key);
    pausedTabs.add(key);
    tails.get(key)?.controller.abort();
  }
  tabStates.set(key, {
    previewRevision: prev.previewRevision,
    toolCallId: currentToolCallId(),
    state: normalized,
    step: normalized === 'idle' || normalized === 'done' ? 0 : (prev.step || 0),
    total: normalized === 'idle' || normalized === 'done' ? 0 : (prev.total || 0),
    action: String(action || prev.action || ''),
    label: String(label || needsYou || error || '').slice(0, 140),
    needsYou: normalized === 'needs_you' ? String(needsYou || label || '需要你处理').slice(0, 200) : '',
    error: normalized === 'error' ? String(error || label || '任务出错').slice(0, 200) : '',
    updatedAt: Date.now(),
  });
  emit();
}

function emit() {
  syncPowerSaveBlocker();
  notify({
    type: 'control',
    paused: globalPaused,
    pausedTabs: [...pausedTabs],
    activity: getBrowserActivityState(),
    tabStates: getBrowserTabStates(),
  });
}

function emitActivity() {
  syncPowerSaveBlocker();
  notify({
    type: 'activity',
    ...getBrowserActivityState(),
    tabStates: getBrowserTabStates(),
  });
}

function getBrowserActivityState() {
  const current = [...activeOps.values()].findLast(op => !isBrowserControlPaused(op.tabId));
  if (current) {
    return {
      active: true,
      thinking: false,
      tabId: current.tabId,
      action: current.action,
      label: current.label,
      startedAt: current.startedAt,
    };
  }
  const session = [...activeSessions.values()].findLast(item => !isBrowserControlPaused(item.tabId));
  if (session) {
    return {
      active: true,
      thinking: true,
      tabId: session.tabId || '',
      action: 'thinking',
      label: 'AI 思考下一步…',
      startedAt: session?.startedAt || lastActivity.startedAt || Date.now(),
    };
  }
  return { ...lastActivity, active: false, thinking: false };
}

function hasActiveBrowserSession() {
  return getBrowserActivityState().active;
}

function beginBrowserSession(sessionId, { tabId = '', ownerKey = '' } = {}) {
  const key = String(sessionId || '__default__');
  const existing = activeSessions.get(key);
  if (existing?.timer) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    endBrowserSession(key, { expired: true });
  }, SESSION_SAFETY_TTL_MS);
  timer.unref?.();
  const tabIds = existing?.tabIds ? new Set(existing.tabIds) : new Set();
  const resolvedTabId = String(tabId || existing?.tabId || '');
  if (resolvedTabId) tabIds.add(resolvedTabId);
  const entry = {
    tabId: resolvedTabId,
    tabIds,
    ownerKey: String(ownerKey || existing?.ownerKey || ''),
    selectedAt: tabId ? Date.now() : existing?.selectedAt || 0,
    startedAt: existing?.startedAt || Date.now(),
    timer,
  };
  activeSessions.set(key, entry);
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (!existing || tabId || existing.ownerKey !== entry.ownerKey) emitActivity();
  return key;
}

function endBrowserSession(sessionId, { expired = false } = {}) {
  const endingTabIds = new Set();
  const key = sessionId == null ? null : String(sessionId);
  if (!expired) {
    for (const [tabId, stopped] of stoppedTabs) {
      if (key === null || stopped.sessionId === key || stopped.ownerKey === key) {
        stoppedTabs.delete(tabId);
        endingTabIds.add(tabId);
      }
    }
  }
  if (key === null) {
    for (const entry of activeSessions.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.tabId) endingTabIds.add(entry.tabId);
      if (entry.tabIds) for (const id of entry.tabIds) endingTabIds.add(id);
    }
    activeSessions.clear();
  } else {
    const matchingKeys = [];
    if (activeSessions.has(key)) {
      matchingKeys.push(key);
    } else {
      for (const [candidateKey, entry] of activeSessions.entries()) {
        if (entry.ownerKey && entry.ownerKey === key) matchingKeys.push(candidateKey);
      }
    }
    if (matchingKeys.length === 0 && endingTabIds.size === 0) return;
    for (const matchKey of matchingKeys) {
      const existing = activeSessions.get(matchKey);
      if (!existing) continue;
      if (existing.timer) clearTimeout(existing.timer);
      if (existing.tabId) endingTabIds.add(existing.tabId);
      if (existing.tabIds) for (const id of existing.tabIds) endingTabIds.add(id);
      activeSessions.delete(matchKey);
    }
  }
  for (const tabId of endingTabIds) {
    const cur = tabStates.get(tabId);
    if (cur && cur.state === 'running') {
      tabStates.set(tabId, {
        ...cur,
        state: 'done',
        step: 0,
        total: 0,
        label: cur.label || '已完成',
      });
    }
  }
  if (activeOps.size === 0 && activeSessions.size === 0) {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    lastActivity = { ...lastActivity, active: false, thinking: false };
  }
  emitActivity();
}

function currentToolCallId() {
  const id = require('./tabs.cjs').currentBrowserInvocation()?.callId;
  return typeof id === 'string' ? id : '';
}

function selectActivityTab(cleanTabId) {
  // Only associate activity with the conversation which dispatched the tool.
  const ownerKey = require('./tabs.cjs').currentBrowserOwner()?.key;
  for (const [key, session] of activeSessions.entries()) {
    if (ownerKey && ownerKey !== session.ownerKey) continue;
    if (cleanTabId && (ownerKey || !session.tabId || session.tabIds?.has(cleanTabId) || activeSessions.size === 1)) {
      session.tabId = cleanTabId;
      session.selectedAt = Date.now();
      session.tabIds?.add(cleanTabId);
    }
    if (session.timer) clearTimeout(session.timer);
    const timer = setTimeout(() => endBrowserSession(key, { expired: true }), SESSION_SAFETY_TTL_MS);
    timer.unref?.();
    session.timer = timer;
  }
}

function beginBrowserActivity({ tabId = '', action = 'act', label = '', step = 0, total = 0, batch = false } = {}) {
  assertNotPaused(tabId);
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const cleanTabId = String(tabId || '');
  selectActivityTab(cleanTabId);
  opSequence += 1;
  const token = opSequence;
  const prevState = cleanTabId ? tabStates.get(cleanTabId) : null;
  const resolvedStep = Number(step) || (batch && prevState?.step) || 0;
  const resolvedTotal = Number(total) || (batch && prevState?.total) || 0;
  const entry = {
    tabId: cleanTabId,
    action: String(action || 'act'),
    label: String(label || '').slice(0, 140),
    step: resolvedStep,
    total: resolvedTotal,
    startedAt: Date.now(),
  };
  activeOps.set(token, entry);
  if (cleanTabId) {
    tabStates.set(cleanTabId, {
      previewRevision: prevState?.previewRevision,
      toolCallId: currentToolCallId(),
      state: 'running',
      step: resolvedStep,
      total: resolvedTotal,
      action: entry.action,
      label: entry.label,
      needsYou: '',
      error: '',
      updatedAt: entry.startedAt,
    });
  }
  lastActivity = { ...entry, active: true, thinking: false };
  emitActivity();
  return token;
}

function endBrowserActivity(token) {
  const op = activeOps.get(token);
  if (!op) return;
  activeOps.delete(token);
  const stored = tabStates.get(op.tabId);
  if (stored && previewActions.has(op.action)) {
    stored.previewRevision = (stored.previewRevision || 0) + 1;
  }
  if (activeOps.size > 0) {
    emitActivity();
    return;
  }
  if (activeSessions.size > 0 && !globalPaused) {
    // Stay active in "thinking" state until the conversation run finishes.
    emitActivity();
    return;
  }
  if (stored && !activeSessions.size && stored.state === 'running') {
    stored.state = 'done';
    emitActivity();
  }
  if (idleTimer) clearTimeout(idleTimer);
  // Keep the Stop pill steady across rapid consecutive tool calls without flickering.
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (activeOps.size === 0 && activeSessions.size === 0) {
      lastActivity = { ...lastActivity, active: false, thinking: false };
      emitActivity();
    }
  }, 650);
  idleTimer.unref?.();
}

function isBrowserControlPaused(tabId) {
  if (globalPaused) return true;
  if (tabId && pausedTabs.has(String(tabId))) return true;
  return false;
}

function setBrowserControlPaused(paused, tabId, { stop = false } = {}) {
  const key = String(tabId || '');
  if (!paused && (key ? tails.get(key)?.controller.signal.aborted
    : [...tails].some(([id, chain]) => !pausedTabs.has(id) && chain.controller.signal.aborted))) {
    throw new Error('正在交接浏览器，请稍后再试');
  }
  if (key) {
    const stored = tabStates.get(key);
    if (paused) {
      if (pausedTabs.has(key) && stored?.state !== 'needs_you' && (!stop || stoppedTabs.has(key))) {
        return getBrowserControlState();
      }
      pausedTabs.add(key);
      if (stop) {
        for (const [sessionId, session] of activeSessions) {
          if (session.tabIds.has(key)) stoppedTabs.set(key, { sessionId, ownerKey: session.ownerKey });
        }
      }
      if (stored?.state === 'needs_you') stored.state = 'paused';
      tails.get(key)?.controller.abort();
    } else {
      if (stoppedTabs.has(key)) throw new Error('已停止本轮操作，请在本轮结束后再恢复');
      pausedTabs.delete(key);
      if (stored?.state === 'needs_you' || stored?.state === 'paused') {
        Object.assign(stored, { state: 'idle', label: '', action: '', needsYou: '', step: 0, total: 0 });
      }
    }
  } else {
    globalPaused = Boolean(paused);
    if (paused) for (const chain of tails.values()) chain.controller.abort();
  }
  if (paused && activeOps.size === 0) {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    lastActivity = { ...lastActivity, active: false, thinking: false };
  }
  emit();
  return getBrowserControlState();
}

// Block admission immediately. Only acknowledge takeover once the dispatched
// input (including matching keyUp / mouseReleased) and stale queued work finish.
async function requestBrowserControl(paused, tabId, options) {
  const state = setBrowserControlPaused(paused, tabId, options);
  if (!paused || !(tabId ? tails.has(String(tabId)) : tails.size)) return state;
  await waitForBrowserControl(tabId);
  return getBrowserControlState();
}

async function waitForBrowserControl(tabId) {
  if (tabId) await tails.get(String(tabId))?.tail;
  else await Promise.all([...tails.values()].map(chain => chain.tail));
}

function getBrowserControlState() {
  return {
    paused: globalPaused,
    pausedTabs: [...pausedTabs],
    activity: getBrowserActivityState(),
    tabStates: getBrowserTabStates(),
  };
}

/** Drop a closing tab from the per-tab pause and state projections without touching global pause. */
function releaseBrowserTabControl(tabId) {
  const key = String(tabId || '');
  tails.get(key)?.controller.abort();
  stoppedTabs.delete(key);
  const hadPause = pausedTabs.delete(key);
  const hadState = tabStates.delete(key);
  for (const session of activeSessions.values()) {
    session.tabIds?.delete(key);
    if (session.tabId === key) session.tabId = '';
  }
  if (!hadPause && !hadState) return false;
  emit();
  return true;
}

function subscribeBrowserControl(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function assertNotPaused(tabId) {
  if (isBrowserControlPaused(tabId) || tails.get(String(tabId))?.controller.signal.aborted) {
    const error = new Error('用户已接管浏览器，Agent 操作已暂停');
    error.code = 'paused_by_user';
    throw error;
  }
  require('./tabs.cjs').currentBrowserInvocation()?.signal?.throwIfAborted();
}

function browserActionSignal(tabId, signal) {
  const pause = tails.get(String(tabId))?.controller.signal;
  const caller = signal || require('./tabs.cjs').currentBrowserInvocation()?.signal;
  return pause && caller ? AbortSignal.any([pause, caller]) : pause || caller;
}

function enqueueBrowserAction(tabId, work) {
  const key = String(tabId || '__none__');
  try {
    assertNotPaused(tabId);
  } catch (error) {
    return Promise.reject(error);
  }
  const previous = tails.get(key);
  const controller = previous?.controller || new AbortController();
  const next = (previous?.tail || Promise.resolve()).then(async () => {
    assertNotPaused(tabId);
    try {
      return await work();
    } catch (error) {
      // Convert interrupted timer/capture errors into the same pause boundary
      // as queued input. Keep the batch diagnostic if input may have run.
      if (!error?.details?.results) assertNotPaused(tabId);
      throw error;
    }
  });
  const finish = () => {
    if (tails.get(key)?.tail !== tail) return;
    tails.delete(key);
    if (isBrowserControlPaused(key)) emit();
  };
  const tail = next.then(finish, finish);
  tails.set(key, { tail, controller });
  return next;
}

module.exports = {
  _setPowerSaveBlockerForTest,
  assertNotPaused,
  beginBrowserActivity,
  beginBrowserSession,
  browserActionSignal,
  endBrowserActivity,
  endBrowserSession,
  enqueueBrowserAction,
  getBrowserActivityState,
  getBrowserControlState,
  getBrowserTabStates,
  hasActiveBrowserSession,
  isBrowserControlPaused,
  isPowerSaveBlockerActive,
  releaseBrowserTabControl,
  requestBrowserControl,
  setBrowserControlPaused,
  setBrowserTabAttention,
  setBrowserTabStepProgress,
  subscribeBrowserControl,
  waitForBrowserControl,
};
