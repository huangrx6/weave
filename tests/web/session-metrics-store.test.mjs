import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionMetricsStore } from '../../web/src/features/usage/session-metrics-store.ts';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test('shares a single fetch and live event subscription across multiple consumers of the same session', async () => {
  let fetchCalls = 0;
  let activeEventSubs = 0;
  let emitEvent = null;
  let pending = deferred();

  const store = createSessionMetricsStore({
    fetchMetrics: () => {
      fetchCalls += 1;
      return pending.promise;
    },
    subscribeRequestEvents: (listener) => {
      activeEventSubs += 1;
      emitEvent = listener;
      return () => {
        activeEventSubs -= 1;
        emitEvent = null;
      };
    },
  });

  let notificationsA = 0;
  let notificationsB = 0;
  const unsubA = store.subscribe('conv-1', () => { notificationsA += 1; });
  const unsubB = store.subscribe('conv-1', () => { notificationsB += 1; });
  assert.equal(activeEventSubs, 1);

  const p1 = store.refresh('conv-1');
  const p2 = store.refresh('conv-1');
  assert.equal(fetchCalls, 1);
  assert.equal(store.getSnapshot('conv-1').loading, true);

  pending.resolve({ conversationId: 'conv-1', hasData: true, compactionCount: 2, steps: 5 });
  await Promise.all([p1, p2]);

  assert.equal(store.getSnapshot('conv-1').loading, false);
  assert.equal(store.getSnapshot('conv-1').summary?.compactionCount, 2);
  assert.equal(notificationsA, notificationsB);

  // An incoming request event silently refreshes subscribed matching sessions once.
  pending = deferred();
  emitEvent({ conversationPublicId: 'conv-1' });
  assert.equal(fetchCalls, 2);
  assert.equal(store.getSnapshot('conv-1').loading, false);
  pending.resolve({ conversationId: 'conv-1', hasData: true, compactionCount: 3, steps: 6 });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(store.getSnapshot('conv-1').summary?.compactionCount, 3);

  // Unrelated conversation event does not trigger a refresh.
  emitEvent({ conversationPublicId: 'conv-other' });
  assert.equal(fetchCalls, 2);

  unsubA();
  assert.equal(activeEventSubs, 1);
  unsubB();
  assert.equal(activeEventSubs, 0);
});

test('a failed read stays distinct from empty history, retries are scoped and preserve the last snapshot', async () => {
  let offline = true;
  const store = createSessionMetricsStore({ fetchMetrics: async conversationId => {
    if (offline) throw Error('offline');
    return { conversationId, steps: 3 };
  } });
  await store.refresh('temp:one');
  assert.equal(store.getSnapshot('temp:one').failed, true);
  offline = false;
  await store.refresh('temp:one', { force: true });
  assert.ok(!store.getSnapshot('temp:one').failed);
  offline = true;
  await store.refresh('temp:one');
  assert.equal(store.getSnapshot('temp:one').summary.steps, 3);
  assert.equal(store.getSnapshot('temp:one').failed, true);
  assert.equal(store.getSnapshot('thread:one').summary, null);
});

test('force refresh ignores stale out-of-order responses', async () => {
  const first = deferred();
  const second = deferred();
  let call = 0;

  const store = createSessionMetricsStore({
    fetchMetrics: () => (++call === 1 ? first.promise : second.promise),
  });

  const unsub = store.subscribe('conv-2', () => {});
  const p1 = store.refresh('conv-2');
  const p2 = store.refresh('conv-2', { force: true });

  second.resolve({ conversationId: 'conv-2', hasData: true, compactionCount: 4, steps: 10 });
  await p2;
  assert.equal(store.getSnapshot('conv-2').summary?.compactionCount, 4);

  first.resolve({ conversationId: 'conv-2', hasData: true, compactionCount: 1, steps: 2 });
  await p1;
  assert.equal(store.getSnapshot('conv-2').summary?.compactionCount, 4);

  unsub();
});

test('request completion notices during an in-flight read coalesce into one follow-up without polling', async () => {
  const first = deferred();
  let notify;
  let reads = 0;
  const store = createSessionMetricsStore({
    fetchMetrics: async () => ++reads === 1 ? first.promise : { latestContextTokens: 75 },
    subscribeRequestEvents: listener => { notify = listener; return () => {}; },
  });
  const unsubscribe = store.subscribe('member', () => {});
  const initial = store.refresh('member');
  notify({ conversationPublicId: 'member' });
  notify({ conversationPublicId: 'member' });
  assert.equal(reads, 1);
  first.resolve({ latestContextTokens: 50 });
  await initial;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.equal(store.getSnapshot('member').summary.latestContextTokens, 75);
  unsubscribe();
});
