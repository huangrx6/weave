const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  DEFAULT_NOTIFICATION_PREFERENCES,
  normalizeNotificationPreferences,
} = require('../../electron/main/domains/notifications/settings.cjs');
const {
  isWithinQuietHours,
  createNotificationDispatcher,
} = require('../../electron/main/domains/notifications/dispatcher.cjs');
const {
  listNotificationSounds,
  playNotificationSound,
  resetSoundThrottleForTests,
} = require('../../electron/main/domains/notifications/sound.cjs');
const {
  createNotificationHealthMonitor,
} = require('../../electron/main/domains/notifications/health-monitor.cjs');

test('normalizeNotificationPreferences applies defaults, clamps thresholds, and validates enums', () => {
  const normalized = normalizeNotificationPreferences({
    enabled: false,
    agentCompletedMode: 'invalid-mode',
    focusSuppressionMode: 'window',
    sound: 'NotARealSound',
    urgentSound: 'Hero',
    quietHoursStart: '99:99',
    quietHoursEnd: '07:30',
    lowDiskThresholdGb: 999,
    hiddenBrowserTabsThreshold: 1,
    enabledSources: { local: true, 'host:prod': false, '': false },
  });

  assert.equal(normalized.enabled, false);
  assert.equal(normalized.agentCompletedMode, DEFAULT_NOTIFICATION_PREFERENCES.agentCompletedMode);
  assert.equal(normalized.focusSuppressionMode, 'window');
  assert.equal(normalized.sound, DEFAULT_NOTIFICATION_PREFERENCES.sound);
  assert.equal(normalized.urgentSound, 'Hero');
  assert.equal(normalized.quietHoursStart, '23:00');
  assert.equal(normalized.quietHoursEnd, '07:30');
  assert.equal(normalized.lowDiskThresholdGb, 50);
  assert.equal(normalized.hiddenBrowserTabsThreshold, 3);
  assert.deepEqual(normalized.enabledSources, { local: true, 'host:prod': false });
});

test('isWithinQuietHours handles same-day and overnight schedules accurately', () => {
  const at2330 = new Date(2026, 0, 1, 23, 30, 0).getTime();
  const at0200 = new Date(2026, 0, 2, 2, 0, 0).getTime();
  const at0900 = new Date(2026, 0, 2, 9, 0, 0).getTime();
  assert.equal(isWithinQuietHours(at2330, '23:00', '08:00'), true);
  assert.equal(isWithinQuietHours(at0200, '23:00', '08:00'), true);
  assert.equal(isWithinQuietHours(at0900, '23:00', '08:00'), false);

  const at1430 = new Date(2026, 0, 1, 14, 30, 0).getTime();
  assert.equal(isWithinQuietHours(at1430, '13:00', '16:00'), true);
  assert.equal(isWithinQuietHours(at0900, '13:00', '16:00'), false);
});

test('dispatcher active-item focus suppression skips active session but notifies background session', () => {
  let prefs = { ...DEFAULT_NOTIFICATION_PREFERENCES, suppressWhenFocused: true, focusSuppressionMode: 'active-item' };
  const delivered = [];
  let clock = 10_000;
  let focused = true;

  const dispatcher = createNotificationDispatcher({
    getPreferences: () => prefs,
    isWindowFocused: () => focused,
    deliverNative: (payload) => { delivered.push(payload); return { shown: true }; },
    now: () => clock,
  });

  dispatcher.setActiveContext({ conversationId: 'conv-a', cwd: '/proj-a', section: 'conversations' });

  const resA = dispatcher.dispatch({ category: 'agent-completed', conversationId: 'conv-a', title: 'A 完成' });
  assert.equal(resA.delivered, false);
  assert.equal(resA.reason, 'focused');

  const resB = dispatcher.dispatch({ category: 'agent-completed', conversationId: 'conv-b', title: 'B 完成' });
  assert.equal(resB.delivered, true);
  assert.equal(delivered.length, 1);

  // Window-level suppression skips B too when main window is focused
  prefs = { ...prefs, focusSuppressionMode: 'window' };
  clock += 5_000;
  const resBWindow = dispatcher.dispatch({ category: 'agent-completed', conversationId: 'conv-b', title: 'B 再完成' });
  assert.equal(resBWindow.delivered, false);
  assert.equal(resBWindow.reason, 'focused');

  focused = false;
  clock += 5_000;
  assert.equal(dispatcher.dispatch({ category: 'agent-completed', conversationId: 'conv-b', title: 'B 完成' }).delivered, true);
});

test('approval focus suppression matches the precise thread or temporary chat in the visible section', () => {
  const dispatcher = createNotificationDispatcher({ isWindowFocused: () => true });
  const send = conversationId => dispatcher.dispatch({ category: 'agent-input', conversationId, cooldownMs: 0 });
  for (const [section, here, other] of [
    ['team', 'thread:123', 'temporary:123'],
    ['temporary', 'temporary:123', 'thread:123'],
  ]) {
    dispatcher.setActiveContext({ section, conversationId: here });
    assert.equal(send(here).reason, 'focused');
    assert.equal(send(here + '4').delivered, true);
    assert.equal(send(other).delivered, true);
    dispatcher.setActiveContext({ section, conversationId: other });
    assert.equal(send(other).delivered, true);
  }
});

test('dispatcher enforces quiet hours, urgent bypass, source filters, hidden workspaces, and throttling', () => {
  const quietTime = new Date(2026, 0, 1, 23, 30, 0).getTime();
  let clock = quietTime;
  const delivered = [];
  const sounds = [];
  const badges = [];
  const bounces = [];

  const prefs = {
    ...DEFAULT_NOTIFICATION_PREFERENCES,
    quietHoursEnabled: true,
    quietHoursStart: '23:00',
    quietHoursEnd: '08:00',
    quietHoursAllowUrgent: true,
    enabledSources: { 'host:muted': false },
    notifyHiddenWorkspaces: false,
    sound: 'Glass',
    urgentSound: 'Ping',
  };

  const dispatcher = createNotificationDispatcher({
    getPreferences: () => prefs,
    isWindowFocused: () => false,
    deliverNative: (payload) => { delivered.push(payload); return { shown: true }; },
    playSound: (id) => { sounds.push(id); return true; },
    onBadgeChange: (count) => badges.push(count),
    onBounce: (level) => bounces.push(level),
    now: () => clock,
  });

  // Regular completion suppressed during quiet hours
  assert.equal(dispatcher.dispatch({ category: 'agent-completed', conversationId: 'c1', title: '完成' }).reason, 'quiet-hours');

  // Urgent approval bypasses quiet hours and uses urgentSound + bounce + badge
  const urgentRes = dispatcher.dispatch({ category: 'agent-input', conversationId: 'c1', title: '需要授权' });
  assert.equal(urgentRes.delivered, true);
  assert.deepEqual(sounds, ['Ping']);
  assert.deepEqual(badges, [1]);
  assert.deepEqual(bounces, ['critical']);

  // Duplicate urgent within cooldown is throttled
  assert.equal(dispatcher.dispatch({ category: 'agent-input', conversationId: 'c1', title: '需要授权' }).reason, 'throttled');

  // Muted remote host source is skipped
  clock += 10_000;
  assert.equal(dispatcher.dispatch({ category: 'agent-input', sourceId: 'host:muted', conversationId: 'c2' }).reason, 'source-muted');

  // Hidden workspace is skipped when notifyHiddenWorkspaces is false
  assert.equal(dispatcher.dispatch({ category: 'agent-input', hiddenWorkspace: true, conversationId: 'c3' }).reason, 'hidden-workspace');

  // Clearing badge resets count
  dispatcher.clearUnreadBadge();
  assert.equal(badges.at(-1), 0);
});

test('dispatcher privacy mode redacts content while preserving click navigation and recording failure diagnostics', () => {
  const routes = [];
  const nativeCalls = [];

  const dispatcher = createNotificationDispatcher({
    getPreferences: () => ({ ...DEFAULT_NOTIFICATION_PREFERENCES, privacyMode: true, sound: 'system', urgentSound: 'same' }),
    isWindowFocused: () => false,
    deliverNative: (payload) => { nativeCalls.push(payload); return { shown: true }; },
    onNavigate: (route) => routes.push(route),
  });

  const res = dispatcher.dispatch({
    category: 'agent-input',
    title: '机密项目 SECRET_KEY 审批',
    body: 'rm -rf /secret/path',
    route: { kind: 'session', id: 'conv-secret' },
  });

  assert.equal(res.delivered, true);
  assert.equal(nativeCalls[0].silent, false);
  assert.doesNotMatch(nativeCalls[0].title, /SECRET_KEY/);
  assert.doesNotMatch(nativeCalls[0].body, /secret\/path/);

  nativeCalls[0].onClick();
  assert.deepEqual(routes, [{ kind: 'session', id: 'conv-secret' }]);

  nativeCalls[0].onFailed('macOS 通知权限已关闭');
  assert.equal(dispatcher.getStatus().state, 'failed');
  assert.equal(dispatcher.getStatus().lastError, 'macOS 通知权限已关闭');
});

test('sound catalog and playback honor throttling, force preview, and platform fallback', () => {
  resetSoundThrottleForTests();
  const winSounds = listNotificationSounds({ platform: 'win32' });
  assert.deepEqual(winSounds.map((s) => s.id), ['system', 'none']);

  const macSounds = listNotificationSounds({ platform: 'darwin', existsSync: () => true });
  assert.ok(macSounds.some((s) => s.id === 'Glass'));
  assert.ok(macSounds.some((s) => s.id === 'Ping'));

  const spawned = [];
  let beeps = 0;
  let nowMs = 1_000;
  const played1 = playNotificationSound('Glass', {
    platform: 'darwin',
    existsSync: () => true,
    spawnProcess: (cmd, args) => { spawned.push([cmd, args]); return { on() {}, unref() {} }; },
    beep: () => { beeps += 1; },
    now: () => nowMs,
  });
  assert.equal(played1, true);
  assert.equal(spawned.length, 1);

  // Within 600ms throttle window -> skipped unless force: true
  nowMs += 100;
  assert.equal(playNotificationSound('Ping', {
    platform: 'darwin',
    existsSync: () => true,
    spawnProcess: (cmd, args) => { spawned.push([cmd, args]); return { on() {}, unref() {} }; },
    now: () => nowMs,
  }), false);

  assert.equal(playNotificationSound('Ping', {
    platform: 'darwin',
    existsSync: () => true,
    spawnProcess: (cmd, args) => { spawned.push([cmd, args]); return { on() {}, unref() {} }; },
    now: () => nowMs,
    force: true,
  }), true);
  assert.equal(spawned.length, 2);

  // Non-darwin falls back to beep
  nowMs += 1_000;
  assert.equal(playNotificationSound('Glass', {
    platform: 'win32',
    beep: () => { beeps += 1; },
    now: () => nowMs,
  }), true);
  assert.equal(beeps, 1);
  assert.equal(playNotificationSound('Glass', { platform: 'linux', force: true }), false);
});

test('macOS notifications use the system player and fall back only once on spawn failure', () => {
  const child = new EventEmitter();
  let unref = false;
  let beeps = 0;
  let invocation;
  child.unref = () => { unref = true; };
  const played = playNotificationSound('Glass', {
    platform: 'darwin',
    force: true,
    existsSync: () => true,
    spawnProcess: (...args) => { invocation = args; return child; },
    beep: () => { beeps += 1; },
  });
  assert.equal(played, true);
  assert.deepEqual(invocation, [
    '/usr/bin/afplay', ['/System/Library/Sounds/Glass.aiff'], { stdio: 'ignore', windowsHide: true },
  ]);
  assert.equal(unref, true);
  child.emit('error', new Error('missing player'));
  child.emit('error', new Error('duplicate error'));
  assert.equal(beeps, 1);
});

test('health monitor triggers disk-space and hidden browser tabs notifications with deep links', async () => {
  const dispatched = [];
  const monitor = createNotificationHealthMonitor({
    getTargetPath: () => '/tmp/pi-studio-test',
    getPreferences: () => ({
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      lowDiskSpace: true,
      lowDiskThresholdGb: 10,
      hiddenBrowserTabs: true,
      hiddenBrowserTabsThreshold: 6,
    }),
    dispatch: (event) => dispatched.push(event),
    statfs: async () => ({
      bsize: 4096,
      bavail: Math.round((3.5 * 1024 * 1024 * 1024) / 4096),
      blocks: Math.round((256 * 1024 * 1024 * 1024) / 4096),
    }),
  });

  const summary = await monitor.checkDiskSpace();
  assert.equal(summary.diskFreeGb, 3.5);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].category, 'disk-space');
  assert.deepEqual(dispatched[0].route, { kind: 'settings', tab: 'storage' });

  // Memory saver enabled -> no browser-tabs warning
  monitor.reportBrowserTabsState({ totalTabs: 10, hiddenLoadedTabs: 9, memorySaverEnabled: true });
  assert.equal(dispatched.length, 1);

  // Memory saver disabled & hiddenLoadedTabs >= threshold -> dispatches browser-tabs warning
  monitor.reportBrowserTabsState({ totalTabs: 10, hiddenLoadedTabs: 8, memorySaverEnabled: false });
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].category, 'browser-tabs');
  assert.deepEqual(dispatched[1].route, { kind: 'settings', tab: 'browser' });
});

test('dispatcher handles floating terminal focus, errors-only mode, initialHistory hydration, and markItemRead', () => {
  const badges = [];
  const delivered = [];
  const dispatcher = createNotificationDispatcher({
    getPreferences: () => ({
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      agentCompletedMode: 'errors-only',
      suppressWhenFocused: true,
      focusSuppressionMode: 'active-item',
    }),
    isWindowFocused: () => false,
    deliverNative: (payload) => { delivered.push(payload); return { shown: true }; },
    onBadgeChange: (count) => badges.push(count),
    initialHistory: [
      { id: 'old-1', category: 'agent-input', title: '旧未读', body: '', urgent: true, sourceId: 'local', sourceLabel: '本机', createdAt: 1, read: false, route: null },
      { id: 'old-2', category: 'agent-completed', title: '旧已读', body: '', urgent: false, sourceId: 'local', sourceLabel: '本机', createdAt: 1, read: true, route: null },
    ],
  });

  // Hydrated unread count starts at 1
  assert.equal(dispatcher.getStatus().unreadCount, 1);

  // Floating terminal actively focused suppresses BEL even when mainWindow is not focused
  const bellSuppressed = dispatcher.dispatch({
    category: 'terminal-bell',
    terminalId: 'term-1',
    terminalFocused: true,
  });
  assert.equal(bellSuppressed.delivered, false);
  assert.equal(bellSuppressed.reason, 'focused');

  // Background terminal BEL delivers normally
  const bellBg = dispatcher.dispatch({
    category: 'terminal-bell',
    terminalId: 'term-2',
    terminalFocused: false,
  });
  assert.equal(bellBg.delivered, true);
  assert.equal(dispatcher.getStatus().unreadCount, 2);

  // errors-only skips success completion but delivers error
  assert.equal(dispatcher.dispatch({ category: 'agent-completed', conversationId: 'c-ok' }).reason, 'disabled');
  assert.equal(dispatcher.dispatch({ category: 'agent-error', conversationId: 'c-err' }).delivered, true);

  // Marking a single item read decrements badge count cleanly
  assert.equal(dispatcher.markItemRead('old-1'), true);
  assert.equal(dispatcher.markItemRead('old-1'), false);
  assert.equal(dispatcher.getStatus().unreadCount, 2);
  assert.equal(badges.at(-1), 2);
});

test('team reminders follow new items across threads, including replacements at the same count', async t => {
  const { subscribeTeamAttention } = require('../../electron/main/domains/notifications/team-attention.cjs');
  const delivered = [];
  const routes = [];
  let clock = 20_000;
  let reads = 0;
  const dispatcher = createNotificationDispatcher({
    isWindowFocused: () => true, now: () => clock,
    deliverNative: payload => { delivered.push(payload); return { shown: true }; },
    onNavigate: route => routes.push(route),
  });
  const item = (threadId, id) => ({ threadId, id, kind: 'escalation', workspace: '/sample', content: 'private prompt' });
  const snapshot = { needsYou: [item('member', 'historical')], readyForReview: [] };
  let update;
  t.after(subscribeTeamAttention({
    subscribe: listener => { update = listener; return () => {}; },
    isQuitting: () => false,
    read: () => { reads++; return snapshot; },
    dispatch: dispatcher.dispatch,
    includeWorkspace: cwd => cwd !== '/hidden',
  }));
  dispatcher.setActiveContext({ section: 'team', conversationId: 'thread:lead' });
  update({ streaming: true });
  update({ reviewProgress: {} });
  await Promise.resolve();
  assert.equal(reads, 1);
  snapshot.needsYou = [item('lead', 'foreground')];
  await update();
  assert.equal(delivered.length, 0);
  snapshot.needsYou = [item('member', 'new-question')];
  await update();
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].urgent, true);
  assert.doesNotMatch(JSON.stringify(dispatcher.getHistory()), /private prompt|new-question|sample/);
  delivered[0].onClick();
  assert.deepEqual(routes, [{ kind: 'team', view: 'inbox' }]);
  clock += 10_000;
  snapshot.needsYou.push({ ...item('member', 'hidden'), workspace: '/hidden' });
  update();
  await update();
  assert.equal(delivered.length, 1);
  snapshot.needsYou = [];
  snapshot.readyForReview = [item('lead'), item('member')];
  await update();
  assert.equal(delivered.length, 2);
  assert.equal(delivered[1].urgent, false);
  clock += 10_000;
  snapshot.readyForReview.reverse();
  await update();
  assert.equal(delivered.length, 2);
});

test('team notifications coalesce a synchronous burst, skip auto-approved plans and cancel pending work on shutdown', async () => {
  const { subscribeTeamAttention } = require('../../electron/main/domains/notifications/team-attention.cjs');
  const alerts = [], lookups = [];
  const snapshot = { needsYou: [], readyForReview: [] };
  const item = (id, workspace) => ({ kind: 'plan_proposal', id, threadId: id, workspace });
  let emit, reads = 0, notifyHidden = false, fail = false;
  const stop = subscribeTeamAttention({
    subscribe: listener => { emit = listener; return () => { emit = undefined; }; },
    isQuitting: () => false,
    read: () => { reads++; if (fail) throw new Error('busy'); return snapshot; },
    dispatch: event => alerts.push(event),
    includeWorkspace: cwd => { lookups.push(cwd); return cwd !== '/hidden' || notifyHidden; },
  });
  assert.equal(reads, 1);
  snapshot.needsYou = [item('auto', '/a')];
  emit({ workspace: '/a', kind: 'thread' });
  snapshot.needsYou = [];
  emit({ workspace: '/a', kind: 'thread', meta: true });
  await Promise.resolve();
  assert.equal(reads, 2);
  assert.deepEqual(alerts, []);

  // A burst can affect several projects, or arrive without a workspace.
  snapshot.needsYou = [item('hidden', '/hidden'), item('a1', '/a'), item('a2', '/a'), item('b', '/b')];
  for (const item of snapshot.needsYou) emit({ workspace: item.workspace });
  emit({});
  await Promise.resolve();
  assert.equal(reads, 3);
  assert.deepEqual(lookups, ['/hidden', '/a', '/b']);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].conversationId, undefined);
  notifyHidden = true;
  snapshot.needsYou.push(item('hidden-next', '/hidden'));
  fail = true;
  await emit();
  fail = false;
  await emit();
  assert.equal(alerts.length, 2);
  assert.equal(alerts[1].conversationId, 'thread:hidden-next');
  assert.equal(reads, 5);
  snapshot.needsYou.push(item('last', '/b'));
  emit();
  stop();
  await Promise.resolve();
  assert.equal(emit, undefined);
  assert.equal(reads, 5);
});
