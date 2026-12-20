const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const {
  allowEnvironmentRequest, assertEnvironmentNavigation, bindEnvironment, independentPartition,
  isBoundGuest, isRestrictedGuest, mayAttachBrowserGuest, visibleGrant, clearablePartition, prepareEnvironment, revokeEnvironment,
  revokeProfile, siteOrigin,
} = require('../../electron/main/domains/browser/service/environments.cjs');

test('thread and temporary storage never inherit the saved profile or collide across scopes', () => {
  const keys = ['thread:1', 'thread:2', 'temporary:1', 'temporary:2', 'conversation:1', 'draft:/project', 'studio'];
  const partitions = keys.map(independentPartition);
  assert.equal(new Set(partitions).size, keys.length);
  assert.match(partitions[0], /^persist:pi-chat-[0-9a-f]{64}$/);
  assert.equal(partitions[0], independentPartition(keys[0]));
  assert.match(partitions[2], /^pi-chat-/);
  assert.throws(() => independentPartition(''));
});

test('site authorization uses exact secure origins and loopback development sites', () => {
  assert.equal(siteOrigin('https://EXAMPLE.com:443/a?q=1#b'), 'https://example.com');
  assert.equal(siteOrigin('http://localhost:5180/a'), 'http://localhost:5180');
  for (const url of ['http://example.com', 'http://localhost.test', 'https://user@example.com',
    'file:///test.html', 'about:blank', 'blob:https://example.com/test', 'data:text/html,hello']) {
    assert.equal(siteOrigin(url), '', url);
  }
});

const origin = 'https://app.example.test';
const profiles = [{id: 'work', name: '工作', partition: 'persist:pi-browser-work'}];
let seq = 0;
function fixture(t, props = {}) {
  const host = Object.assign(new EventEmitter(), {isDestroyed: () => false, send() {}});
  const id = 'page-' + ++seq;
  const owner = {key: 'studio', browserOwnerKey: 'thread:demo', canGrant: true, ...props};
  const prepare = input => prepareEnvironment(host, owner, {id, ...input}, profiles, 'work', key => key);
  const makeGuest = (partition, url = 'about:blank') => Object.assign(new EventEmitter(), {
    id: ++seq, session: partition, hostWebContents: host, getType: () => 'webview', getURL: () => url,
    isDestroyed: () => false, isLoadingMainFrame: () => false, stop() {}, setWindowOpenHandler() {},
  });
  const bind = (plan, guest) => {
    bindEnvironment(host, owner, {id, ticket: plan.ticket}, guest);
    t.after(() => guest.emit('destroyed'));
    guest.getURL = () => origin + '/home';
    return guest;
  };
  const initial = prepare();
  const guest = bind(initial, makeGuest(initial.partition));
  const grant = {profileId: 'work', origin, webContentsId: guest.id};
  return { host, id, owner, initial, guest, grant, prepare, bind, makeGuest };
}

test('fresh guest, matching owner, active visible tab and live origin are required at grant time', t => {
  const {host, id, owner, guest, grant, prepare, makeGuest, bind, initial} = fixture(t);
  assert.equal(initial.partition, independentPartition(owner.browserOwnerKey));
  assert.equal(initial.profileId, undefined);
  assert.equal(clearablePartition(host, id), initial.partition);
  assert.throws(() => clearablePartition({}, id));
  assert.throws(() => prepare({...grant, origin: 'https://else.test'}));
  assert.throws(() => prepare({...grant, webContentsId: guest.id + 1}));
  assert.throws(() => prepare({...grant, profileId: 'deleted'}));
  owner.canGrant = false;
  assert.throws(() => prepare(grant));
  owner.canGrant = true;
  assert.equal(isBoundGuest(id, guest), true);
  const plan = prepare(grant);
  assert.equal(mayAttachBrowserGuest(host, plan.partition), true);
  assert.equal(mayAttachBrowserGuest({}, plan.partition), false);
  assert.equal(mayAttachBrowserGuest(host, initial.partition), false);
  assert.equal(isBoundGuest(id, guest), false);
  assert.throws(() => bind(plan, makeGuest(initial.partition)));
  assert.throws(() => bind(plan, makeGuest(plan.partition, origin)));
  assert.throws(() => bind({...plan, ticket: initial.ticket}, makeGuest(plan.partition)));
  const granted = bind(plan, makeGuest(plan.partition));
  assert.equal(mayAttachBrowserGuest(host, plan.partition), false);
  assert.throws(() => bind(plan, makeGuest(plan.partition)));
  guest.emit('destroyed');
  assert.equal(isBoundGuest(id, granted), true);
  assert.equal(isRestrictedGuest(granted.id), true);
  assert.throws(() => clearablePartition(host, id));
  assert.deepEqual(visibleGrant(id), { name: '工作', origin });
  assert.throws(() => assertEnvironmentNavigation(granted, 'https://else.test'));
  assertEnvironmentNavigation(granted, origin + '/next');
});

test('cross-site frames, redirects, subresources and unassigned workers fail closed, ordinary tabs remain usable', t => {
  const personal = fixture(t, {independent:true});
  const {id, grant, prepare, bind, makeGuest} = fixture(t);
  const plan = prepare(grant);
  const guest = bind(plan, makeGuest(plan.partition));
  const allowed = (url, resourceType = 'mainFrame', webContentsId = guest.id) =>
    allowEnvironmentRequest(plan.partition, {url, resourceType, webContentsId});
  assert.equal(allowed(origin + '/settings'), true);
  assert.equal(allowed('https://other.test', 'mainFrame', personal.guest.id), true);
  assert.equal(allowed('https://other.test', 'xhr', null), false);
  for (const type of ['mainFrame', 'subFrame', 'xhr', 'image', 'script', 'webSocket']) {
    for (const url of ['https://app.example.test:8443', 'https://example.test', 'https://app.example.test.other.test',
      'http://app.example.test', 'https://sub.app.example.test', 'blob:https://other.test/id', 'file:///x']) {
      assert.equal(allowed(url, type), false, type + ' ' + url);
    }
  }
  for (const type of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
    let cancelled = false;
    guest.emit(type, {url:'https://other.test', preventDefault() { cancelled = true; }});
    assert.equal(cancelled, true);
  }
  assert.equal(revokeEnvironment(personal.id, {onlyGrant:true}), false);
  assert.equal(revokeEnvironment(id, {onlyGrant:true}), true);
  assert.equal(allowed(origin), false);
  assert.equal(visibleGrant(id), undefined);
  assert.equal(prepare().profileId, undefined);
});

test('removing a profile invalidates a pending grant and a live grant without a fallback to default', t => {
  const a = fixture(t);
  const b = fixture(t);
  const pending = a.prepare(a.grant);
  const plan = b.prepare(b.grant);
  const live = b.bind(plan, b.makeGuest(plan.partition));
  revokeProfile('work');
  assert.throws(() => a.bind(pending, a.makeGuest(pending.partition)));
  assert.equal(isBoundGuest(b.id, live), false);
  assert.equal(allowEnvironmentRequest(plan.partition, {webContentsId:live.id, url:origin}), false);
});
