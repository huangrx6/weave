const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-approvals-'));
process.env.PI_STUDIO_USER_DATA = root;
process.env.PI_STUDIO_DB = path.join(root, 'studio.sqlite');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { bindThreadExecution, withTemporaryTool } = require('../../electron/main/core/conversation-owner.cjs');
const { setWindow } = require('../../electron/main/core/state.cjs');
const {
  listPendingConfirmations, registerConfirmationIpc, requestPolicyConfirmation,
  resolveConfirmation, subscribeConfirmations,
} = require('../../electron/main/domains/permissions/confirmations.cjs');

const ipc = new EventEmitter();
const handlers = new Map();
ipc.handle = (name, handle) => handlers.set(name, handle);
registerConfirmationIpc(ipc);

test.before(() => {
  const db = getStudioDatabase();
  db.upsertWorkspace({ cwd: '/demo' });
  for (const id of ['11', '12', '13']) {
    db.insertConversation({ id, publicId: 'branch-' + id, workspace: '/demo', kind: 'conversation', archived: true });
  }
  db.db.exec(`
    INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at,durable_conversation_id)
    VALUES ('alpha','/demo',1,'Alpha','','running','working','standalone',1,1,'branch-12'),
           ('beta','/demo',2,'Beta','','running','working','standalone',1,1,'branch-13');
  `);
  db.createTemporaryChat({ id: 'scratch', durableId: 11, title: '文件 password=for-test-only', modelRef: 'demo', thinkingLevel: 'off', hasImages: false });
});
test.after(() => {
  closeStudioDatabase();
  fs.rmSync(root, { recursive: true, force: true });
});

function desktop(t) {
  const win = new EventEmitter();
  const sent = [];
  win.isDestroyed = () => false;
  win.webContents = Object.assign(new EventEmitter(), {
    mainFrame: {}, isDestroyed: () => false, send: (...args) => sent.push(args),
  });
  setWindow(win);
  t.after(() => { win.emit('closed'); setWindow(undefined); });
  const frame = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
  const snapshot = (event = frame) => handlers.get('pi:pending-confirmations')(event);
  const respond = (id, remember, event = frame) =>
    ipc.emit('pi:confirm-response', event, { id, accepted: true, remember });
  return { win, sent, frame, snapshot, respond };
}

test('an unavailable window cannot be mistaken for an explicit desktop denial', async t => {
  const events = [];
  t.after(subscribeConfirmations(event => events.push(event)));
  const unavailable = { accepted: false, windowClosed: true };
  assert.deepEqual(await requestPolicyConfirmation({}), unavailable);
  const { win, frame, sent, snapshot } = desktop(t);
  win.isDestroyed = () => true;
  assert.deepEqual(await requestPolicyConfirmation({}), unavailable);
  assert.deepEqual(sent, []);
  assert.deepEqual(events, []);
  win.isDestroyed = () => false;
  const pending = requestPolicyConfirmation({ rememberScopes: ['session'] });
  ipc.emit('pi:confirm-response', frame, { id: snapshot()[0].id, accepted: false, remember: 'session' });
  assert.deepEqual(await pending, { accepted: false, remember: undefined, source: 'desktop' });
  assert.equal(events.at(-1).source, 'desktop');
});

test('visible requests are independently actionable by owner and survive a renderer remount', async t => {
  const { win, sent, frame, snapshot, respond } = desktop(t);
  const events = [];
  t.after(subscribeConfirmations(event => events.push(event)));
  const unbind = bindThreadExecution('branch-11', 'alpha', 'answer-1');
  t.after(unbind);
  const one = requestPolicyConfirmation({ sessionId: '11', title: 'first', rememberScopes: ['session'] });
  const next = requestPolicyConfirmation({ sessionId: 'branch-12', title: 'next' });
  const two = requestPolicyConfirmation({ sessionId: '13', title: 'second' });
  const scratch = requestPolicyConfirmation({ sessionId: '', rememberScopes: ['once'] }, undefined,
    { temporaryConversationId: 11 });
  const legacy = requestPolicyConfirmation({ sessionId: 'unknown' });
  unbind();
  const visible = snapshot();
  assert.equal(visible.length, 4);
  const [alpha, beta, temporary, other] = visible;
  assert.deepEqual(alpha.owner, { key: 'thread:alpha', title: 'Alpha', cwd: '/demo', answerEventId: 'answer-1' });
  assert.equal(beta.owner.key, 'thread:beta');
  assert.equal(temporary.owner.key, 'temporary:scratch');
  assert.equal(temporary.sessionId, '');
  assert.doesNotMatch(JSON.stringify(temporary), /for-test-only/);
  assert.equal(other.owner, undefined);
  assert.deepEqual(visible, sent.map(([, payload]) => payload));
  assert.deepEqual(visible, JSON.parse(JSON.stringify(visible)));
  assert.deepEqual(listPendingConfirmations(), visible.map(({ owner, ...rest }) => rest));
  assert.deepEqual(events.map(item => item.confirmation), listPendingConfirmations());
  assert.equal(win.listenerCount('closed'), 1);
  for (const foreign of [{ ...frame, senderFrame: {} }, { ...frame, sender: {} }]) {
    assert.deepEqual(snapshot(foreign), []);
    respond(alpha.id, 'session', foreign);
  }
  assert.deepEqual(snapshot(), visible);
  assert.equal(resolveConfirmation(beta.id, { accepted: false }).resolved, true);
  assert.deepEqual(sent.at(-1), ['pi:confirm-dismissed', beta.id]);
  respond(beta.id);
  assert.deepEqual(await two, { accepted: false, remember: undefined, source: 'remote', dismissDesktop: true });
  respond(temporary.id, 'always');
  assert.equal((await scratch).remember, undefined);
  respond(alpha.id, 'session');
  assert.equal((await one).remember, 'session');
  assert.equal(resolveConfirmation(alpha.id, { accepted: false }).resolved, false);
  const successor = snapshot().find(item => item.title === 'next');
  assert.equal(successor.owner.key, 'thread:alpha');
  respond(successor.id);
  respond(other.id);
  assert.ok((await next).accepted && (await legacy).accepted);
  assert.deepEqual(snapshot(), []);
  assert.equal(win.listenerCount('closed'), 0);
});

test('nested approvals use only verified parent links and stop at the first registered conversation', async t => {
  const { snapshot, respond } = desktop(t);
  const db = getStudioDatabase();
  db.insertConversation({ id: '14', publicId: 'standalone', workspace: '/demo', kind: 'conversation' });
  db.db.exec(`
    CREATE TABLE weave_durable_conversations (id INTEGER PRIMARY KEY, owner_conversation_id INTEGER);
    INSERT INTO weave_durable_conversations VALUES
      (11, NULL), (21, 11), (22, 21), (31, 32), (32, 31), (33, 99), (14, 11), (34, 14);
  `);
  t.after(() => db.db.exec('DROP TABLE weave_durable_conversations'));
  t.after(bindThreadExecution('branch-11', 'alpha', 'root-answer'));
  const nested = requestPolicyConfirmation({ sessionId: '22' });
  const [head] = snapshot();
  assert.equal(head.owner.key, 'thread:alpha');
  assert.equal(head.owner.answerEventId, 'root-answer');
  assert.equal(head.sessionId, '22');
  for (const sessionId of ['31', '33', '34', '022']) {
    const fallback = requestPolicyConfirmation({ sessionId });
    const request = snapshot().find(item => item.sessionId === sessionId);
    assert.ok(request && !request.owner);
    respond(request.id);
    await fallback;
  }
  respond(head.id);
  await nested;
});

test('timeouts advance only their own queue and window close rejects active and queued requests', async t => {
  const { win, sent, snapshot } = desktop(t);
  const sources = [];
  t.after(subscribeConfirmations(event => { if (event.type === 'resolved') sources.push(event.source); }));
  // Snapshot checks the monotonic deadline itself. Drive both clocks together
  // so a busy worker cannot expire the first request during queue setup.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100 });
  t.mock.method(performance, 'now', () => Date.now());
  const pending = sessionId => requestPolicyConfirmation({ sessionId });
  const expiring = requestPolicyConfirmation({ sessionId: '12' }, undefined, { timeoutMs: 15 });
  const rest = [pending('12'), pending('12'), pending('13'), pending('unknown'), pending('')];
  const first = snapshot();
  assert.equal(first.length, 3);
  t.mock.timers.tick(14);
  assert.deepEqual(snapshot().map(item => item.id), first.map(item => item.id));
  t.mock.timers.tick(1);
  assert.deepEqual(await expiring, { accepted: false, timedOut: true });
  assert.deepEqual(sent.at(-2), ['pi:confirm-dismissed', first[0].id]);
  assert.equal(sent.at(-1)[1].owner.key, 'thread:alpha');
  const after = snapshot();
  assert.equal(after.length, 3);
  assert.deepEqual(after.map(item => item.id), [first[1].id, first[2].id, sent.at(-1)[1].id]);
  win.emit('closed');
  for (const result of await Promise.all(rest)) assert.deepEqual(result, { accepted: false, windowClosed: true });
  assert.deepEqual(sources, ['timeout', 'cancelled', 'cancelled', 'cancelled']);
  assert.deepEqual(snapshot(), []);
  assert.equal(sent.length, 5);
});

test('additional approvals from a temporary tool never fall through to colliding project IDs', async t => {
  const { snapshot, respond } = desktop(t);
  t.after(bindThreadExecution('branch-11', 'alpha', 'project-answer'));
  await withTemporaryTool(11, async () => {
    await Promise.resolve();
    const pending = requestPolicyConfirmation({ sessionId: '11' });
    const different = requestPolicyConfirmation({ sessionId: '12' });
    const [temporary, unknown] = snapshot();
    assert.equal(temporary.owner.key, 'temporary:scratch');
    assert.equal(unknown.owner, undefined);
    respond(temporary.id);
    respond(unknown.id);
    await Promise.all([pending, different]);
  });
});

test('a renderer crash or destruction cancels all its queues before callbacks can approve siblings', async t => {
  const { win, snapshot, respond } = desktop(t);
  const contents = win.webContents;
  for (const eventName of ['render-process-gone', 'destroyed']) {
    const pending = ['12', '12', '13', '13'].map(sessionId => requestPolicyConfirmation({ sessionId }));
    const [first, other] = snapshot();
    assert.equal(contents.listenerCount(eventName), 1);
    let competing;
    const off = subscribeConfirmations(event => {
      if (event.id === first.id) competing = resolveConfirmation(other.id, { accepted: true });
    });
    contents.emit(eventName);
    off();
    assert.deepEqual(competing, { resolved: false });
    for (const result of await Promise.all(pending)) assert.deepEqual(result, { accepted: false, windowClosed: true });
    assert.deepEqual(snapshot(), []);
    assert.equal(win.listenerCount('closed'), 0);
    assert.equal(contents.listenerCount('destroyed'), 0);
    assert.equal(contents.listenerCount('render-process-gone'), 0);
  }
  contents.isCrashed = () => true;
  assert.deepEqual(await requestPolicyConfirmation({ sessionId: '12' }), { accepted: false, windowClosed: true });
  contents.isCrashed = () => false;
  const retry = requestPolicyConfirmation({ sessionId: '12' });
  respond(snapshot()[0].id);
  assert.equal((await retry).accepted, true);
});

test('failed IPC for a dismissal or an individual prompt does not block the next request', async t => {
  const { win, sent, snapshot, respond } = desktop(t);
  const events = [];
  t.after(subscribeConfirmations(event => events.push(event.type)));
  const send = win.webContents.send;
  win.webContents.send = (name, payload) => {
    if (name === 'pi:confirm-dismissed' || payload.title === 'broken') throw new Error('send failed');
    send(name, payload);
  };
  const first = requestPolicyConfirmation({ title: 'one' });
  const broken = requestPolicyConfirmation({ title: 'broken' });
  const third = requestPolicyConfirmation({ title: 'three' });
  const id = snapshot()[0].id;
  assert.deepEqual(resolveConfirmation(id, { accepted: true }), { resolved: true });
  assert.equal((await first).accepted, true);
  assert.deepEqual(await broken, { accepted: false, windowClosed: true });
  assert.deepEqual(sent.map(([, payload]) => payload.title), ['one', 'three']);
  assert.deepEqual(events, ['requested', 'resolved', 'requested']);
  respond(snapshot()[0].id);
  assert.equal((await third).accepted, true);
  assert.equal(win.listenerCount('closed'), 0);
});

test('abort wins even when an earlier signal listener responds and a queued request shares the signal', async t => {
  const { sent, snapshot } = desktop(t);
  const controller = new AbortController();
  let id, reply;
  controller.signal.addEventListener('abort', () => {
    reply = resolveConfirmation(id, { accepted: true });
  });
  const first = requestPolicyConfirmation({ sessionId: '12' }, controller.signal);
  const queued = requestPolicyConfirmation({ sessionId: '12' }, controller.signal);
  const withdrawn = new AbortController();
  const removed = requestPolicyConfirmation({ sessionId: '12' }, withdrawn.signal);
  withdrawn.abort();
  assert.deepEqual(await removed, { accepted: false, cancelled: true });
  id = snapshot()[0].id;
  controller.abort();
  const late = requestPolicyConfirmation({ sessionId: '12' }, controller.signal);
  assert.deepEqual(reply, { resolved: false });
  for (const result of await Promise.all([first, queued, late])) assert.deepEqual(result, { accepted: false, cancelled: true });
  assert.deepEqual(sent.map(([name]) => name), ['pi:confirm-request', 'pi:confirm-dismissed']);
  assert.deepEqual(snapshot(), []);
});

test('late responses and remount snapshots check the deadline even before the timeout callback runs', async t => {
  const { snapshot, respond } = desktop(t);
  let clock = 10;
  t.mock.method(performance, 'now', () => clock);
  const pending = () => requestPolicyConfirmation({}, undefined, { timeoutMs: 100 });
  const first = pending(), second = pending(), third = pending(), last = pending();
  const [head] = snapshot();
  clock += 101;
  assert.equal(resolveConfirmation(head.id, { accepted: true }).resolved, false);
  const [current] = snapshot();
  clock += 101;
  respond(current.id);
  clock += 101;
  const [successor] = snapshot();
  respond(successor.id);
  assert.equal((await Promise.all([first, second, third])).every(result => result.timedOut), true);
  assert.equal((await last).accepted, true);
});

test('synchronous decisions preserve subscriber event order and cannot revive a stale request', async t => {
  const { snapshot } = desktop(t);
  const events = [];
  t.after(subscribeConfirmations(event => {
    if (event.type === 'requested') resolveConfirmation(event.confirmation.id, { accepted: true });
  }));
  t.after(subscribeConfirmations(event => events.push(event.type)));
  assert.equal((await requestPolicyConfirmation({ sessionId: '13' })).accepted, true);
  assert.deepEqual(events, ['requested', 'resolved']);
  assert.deepEqual(snapshot(), []);
});

test('desktop alerts lead to the inbox without disclosing commands, titles or hidden execution IDs', t => {
  const Module = require('node:module');
  const original = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { app: {}, BrowserWindow: {}, Notification: {} };
    return original.call(this, name, ...args);
  });
  const notifications = require('../../electron/main/domains/notifications/index.cjs');
  const events = [];
  t.mock.method(notifications.dispatcher, 'dispatch', event => events.push(event));
  notifications.initializeNotifications();
  t.after(() => notifications.shutdownNotifications());
  desktop(t);
  const detail = { title: 'private title', message: 'private command' };
  requestPolicyConfirmation({ ...detail, sessionId: 'branch-12' });
  requestPolicyConfirmation(detail, undefined, { temporaryConversationId: 11 });
  assert.deepEqual(events.map(item => item.conversationId), ['thread:alpha', 'temporary:scratch']);
  for (const event of events) {
    assert.equal(event.category, 'agent-input');
    assert.deepEqual(event.route, { kind: 'team', view: 'inbox' });
    assert.equal(event.hiddenWorkspace, false);
    assert.doesNotMatch(JSON.stringify(event), /private|branch-12|Alpha|password/);
  }
});
