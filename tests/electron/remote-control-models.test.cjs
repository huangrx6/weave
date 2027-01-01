'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const modelsDomain = require('../../electron/main/domains/models/index.cjs');
const { createRpcRouter } = require('../../electron/main/domains/remote-control/rpc-router.cjs');

function modelRpc(conversations = {}) {
  const router = createRpcRouter({
    store: {
      getDevice: () => ({ id: 'phone', scopes: ['read', 'write'] }),
      appendAudit() {},
    },
    conversations,
  });
  return (method, params = {}) => router.handleRequest({
    deviceId: 'phone',
    req: { t: 'req', id: '1', method, params: { convId: 'session', ...params } },
  });
}

test('remote selection reads the enabled desktop catalog and projects only writable levels and public fields', async t => {
  const entry = {
    id: 'fixture/first', name: 'First', provider: 'fixture', providerName: 'Private label',
    apiKey: 'private', reasoning: true, thinkingLevels: ['low', 'high', 'max'],
  };
  let catalog = [entry];
  t.mock.getter(modelsDomain, 'availableModels', () => async cwd => {
    assert.equal(cwd, '/work');
    return { models: catalog, current: 'private', quotaProviders: [{ id: 'private' }] };
  });
  const rpc = modelRpc({ configureConversation: () => assert.fail('empty catalog must reject stale choices') });
  const listed = await rpc('models.list', { cwd: '/work' });
  assert.deepEqual(listed.result, { models: [{
    ref: entry.id, name: 'First', provider: 'fixture', reasoning: true, thinkingLevels: ['low', 'high'],
  }] });
  catalog = [];
  const stale = await rpc('conversation.setModel', { cwd: '/work', modelRef: entry.id });
  assert.equal(stale.error.code, 'invalid_params');
});

test('remote changes retain compatible host effort, reset incompatible effort and translate auto to the host default', async t => {
  t.mock.getter(modelsDomain, 'availableModels', () => async () => ({
    models: [
      { id: 'fixture/next', reasoning: true, thinkingLevels: ['low', 'max'] },
      { id: 'fixture/plain', reasoning: false, thinkingLevels: [] },
    ],
  }));
  const writes = [];
  let level = 'max';
  const rpc = modelRpc({
    currentThinkingLevel: () => level,
    configureConversation: input => { writes.push(input); },
  });
  const setModel = async modelRef => {
    const result = await rpc('conversation.setModel', { modelRef });
    assert.equal(result.ok, true);
    return writes.pop();
  };
  const next = { id: 'session', modelRef: 'fixture/next' };
  assert.deepEqual(await setModel(next.modelRef), next);
  level = 'high';
  assert.deepEqual(await setModel(next.modelRef), { ...next, thinkingLevel: 'default' });
  level = 'off';
  assert.deepEqual(await setModel('fixture/plain'), { id: 'session', modelRef: 'fixture/plain' });
  const automatic = await rpc('conversation.setThinking', { thinkingLevel: 'auto' });
  assert.equal(automatic.result.thinkingLevel, 'auto');
  assert.deepEqual(writes.pop(), { id: 'session', thinkingLevel: 'default' });
  assert.equal((await rpc('conversation.setThinking', { thinkingLevel: 'max' })).error.code, 'invalid_params');
  assert.deepEqual(writes, []);
});

test('catalog failure neither leaks host details nor permits unchecked model changes', async t => {
  t.mock.getter(modelsDomain, 'availableModels', () => async () => { throw new Error('/private/local/catalog'); });
  const writes = [];
  const rpc = modelRpc({ configureConversation: input => writes.push(input) });
  for (const method of ['models.list', 'conversation.setModel']) {
    const reply = await rpc(method, { modelRef: 'fixture/first' });
    assert.equal(reply.ok, false);
    assert.doesNotMatch(reply.error.message, /private/);
  }
  assert.deepEqual(writes, []);
});
