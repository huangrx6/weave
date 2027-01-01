const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setImmediate: tick } = require('node:timers/promises');
const { createDesktopControlService } = require('../../electron/main/domains/desktop-control/service/index.cjs');

const target = { name: 'Fixture', appName: 'Fixture', bundleId: 'com.example.fixture', windowId: 41, sessionId: 'session-a' };
const click = { type: 'click', x: 40, y: 90 };

function fixture(t, overrides = {}) {
  const win = { ...target, pid: 421, bounds: { x: 20, y: 60, width: 300, height: 220 }, visible: true };
  const previews = [];
  const calls = [];
  const permissions = { screenRecording: 'granted', accessibility: true };
  const shot = { data: 'eA==', bounds: win.bounds, windowId: win.windowId, imageWidth: 600, imageHeight: 440 };
  const service = createDesktopControlService({
    platform: 'darwin',
    helperClient: { getPermissions: async () => permissions },
    listRunningApps: async () => [target], listWindows: async () => [win],
    captureScreenshot: async () => shot,
    getWindowFrame: async () => win,
    emitPreview: event => previews.push(event),
    click: async () => { calls.push('click'); return { ok: true, windowId: win.windowId }; },
    scroll: async () => { calls.push('scroll'); return { ok: true, windowId: win.windowId }; },
    stageRelease: async () => { calls.push('release'); return { ok: true, released: true }; },
    launchApp: async () => { calls.push('focus'); return { ok: true }; },
    ...overrides,
  });
  service.setPreferences({ enabled: true, allowAnyApp: false, alwaysAllow: [target] });
  const observers = new Map();
  t.after(() => Promise.all([...observers.values()].map(observer => observer.end())));
  const run = (work, { signal, sessionId = target.sessionId, callId } = {}) =>
    service.withRun(sessionId, observer => {
      observers.set(sessionId, observer);
      return { value: { run: { first: 1 } }, detach() {} };
    }, work, signal, callId);
  const control = (action, event = previews.at(-1)) => service.handoff({ ...event, action });
  return { run, control, win, previews, calls, observers, permissions, service, shot };
}

test('aborting a normal desktop batch halts its wait, suppresses the second click and closes the preview', async t => {
  const controller = new AbortController();
  const started = Promise.withResolvers();
  let clicks = 0;
  const { run, service, previews } = fixture(t, {
    click: async () => { clicks++; started.resolve(); return { ok: true, windowId: 41 }; },
  });
  const batch = run(() => service.act({ ...target, actions: [click, { type: 'wait', ms: 5000 }, click] }),
    { signal: controller.signal, callId: 'call-a' });
  await started.promise;
  await tick();
  controller.abort();
  await assert.rejects(batch, { code: 'desktop_run_ended' });
  assert.equal(clicks, 1);
  assert.equal(previews[0].toolCallId, 'call-a');
  assert.equal(previews.at(-1).status, 'closed');
  assert.equal(previews.at(-1).clearFrame, true);
});

test('a cancellation during target resolution stops dispatch at the last input boundary', async t => {
  const controller = new AbortController();
  const { run, service, calls, win } = fixture(t, {
    getWindowFrame: async () => { controller.abort(); return win; },
  });
  await assert.rejects(run(() => service.click({ ...target, ...click }), { signal: controller.signal }), { code: 'desktop_run_ended' });
  assert.deepEqual(calls, []);
});

test('takeover waits for native acknowledgement and requires observation after returning control', async t => {
  const dispatch = Promise.withResolvers();
  const ack = Promise.withResolvers();
  const { run, service, control, calls, previews, win } = fixture(t, {
    stageAct: options => { dispatch.resolve(options); return ack.promise; },
  });
  const batch = run(() => service.act({ ...target, actions: [click, { type: 'wait', ms: 500 }, click] }), { callId: 'call-b' });
  const { signal } = await dispatch.promise;
  const event = previews.at(-1);
  const take = control('take', event);
  assert.equal(signal.aborted, true);
  assert.equal(previews.at(-1).control, 'taking');
  await tick();
  assert.deepEqual(calls, []);
  ack.resolve({ ok: true, staged: true, steps: [] });
  assert.deepEqual(await take, { ok: true, control: 'manual' });
  assert.deepEqual(calls, ['release', 'focus']);
  assert.equal(previews.at(-1).toolCallId, 'call-b');
  assert.equal(await Promise.race([batch, tick('pending')]), 'pending');
  await assert.rejects(run(() => service.click({ ...target, ...click }), { sessionId: 'session-b' }), { code: 'desktop_manual_control' });
  win.pid++;
  const stale = await control('resume', event);
  assert.equal(stale.control, 'manual');
  assert.equal(stale.code, 'desktop_window_mismatch');
  assert.equal(stale.clearFrame, true);
  win.pid--;
  assert.deepEqual(await control('resume', event), { ok: true, control: 'running' });
  await assert.rejects(batch, { code: 'desktop_interrupted' });
  await assert.rejects(run(() => service.click({ ...target, ...click })), { code: 'desktop_observation_required' });
  await run(() => service.screenshot(target));
  await run(() => service.scroll({ ...target, dx: 1 }));
  assert.equal(calls.at(-1), 'scroll');
});

test('only the active execution session and window can stop a run, and new turns are independent', async t => {
  const { run, service, control, previews, calls, observers } = fixture(t);
  await run(() => service.screenshot(target));
  const event = previews.at(-1);
  for (const wrong of [{ runId: 'stale' }, { windowId: 42 }, { sessionId: 'other' }, { bundleId: 'other' }, { appName: 'other' }]) {
    assert.equal((await control('take', { ...event, ...wrong })).ok, false);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await control('stop', event), { ok: true, control: 'stopped' });
  await assert.rejects(run(() => service.click({ ...target, ...click })), { code: 'desktop_stopped' });
  await assert.rejects(service.previewCapture(event), { code: 'desktop_stopped', clearFrame: true });
  await observers.get(target.sessionId).end();
  await run(() => service.click({ ...target, ...click }));
  assert.deepEqual(calls, ['click']);
  assert.equal((await control('stop', event)).code, 'desktop_run_ended');
});

test('a lost native reply cannot be mistaken for completed takeover or replayed', async t => {
  const pending = Promise.withResolvers();
  const dispatch = Promise.withResolvers();
  const { run, service, control, previews, calls } = fixture(t, {
    stageAct: () => { dispatch.resolve(); return pending.promise; },
  });
  const batch = run(() => service.act({ ...target, actions: [click] }));
  await dispatch.promise;
  const take = control('take');
  pending.reject(Object.assign(new Error('ack lost'), { code: 'desktop_action_outcome_unknown' }));
  await assert.rejects(batch, { code: 'desktop_interrupted' });
  const failure = await take;
  assert.equal(failure.code, 'desktop_action_outcome_unknown');
  assert.equal(failure.control, 'uncertain');
  assert.equal(previews.some(event => event.control === 'manual'), false);
  assert.deepEqual(calls, []);
  assert.equal((await control('stop')).control, 'stopped');
});

test('revocation clears the last frame and suppresses an already pending preview', async t => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  let reads = 0;
  const { run, service, permissions, previews, shot } = fixture(t, {
    captureScreenshot: async () => { if (++reads === 1) return shot; started.resolve(); return pending.promise; },
  });
  await run(() => service.screenshot(target));
  const event = previews.at(-1);
  const capture = service.previewCapture(event);
  await started.promise;
  permissions.screenRecording = 'denied';
  pending.resolve(shot);
  await assert.rejects(capture, { code: 'desktop_screen_permission', clearFrame: true });
  assert.equal(previews.at(-1).clearFrame, true);
  permissions.screenRecording = 'granted';
  await run(() => service.screenshot(target));
  service.setPreferences({ enabled: false });
  assert.equal(previews.at(-1).clearFrame, true);
  await assert.rejects(service.previewCapture(event), { code: 'desktop_disabled', clearFrame: true });
});
