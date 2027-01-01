import assert from 'node:assert/strict';
import test from 'node:test';
import { applyModelChoice, effortOptions, modelDirectory, unknownChoice } from '../../remote/client-ui/model-picker.ts';

const models = [
  { ref: 'one/chat', provider: 'One', name: 'Demo Chat', reasoning: false, thinkingLevels: ['medium'] },
  { ref: 'two/pro', provider: 'Two', name: 'Demo Pro', reasoning: true, thinkingLevels: ['max', 'high', 'low'] },
  { ref: 'one/pro', provider: 'One', name: 'Demo Pro', reasoning: true, thinkingLevels: ['off', 'low'] },
];
const conv = { id: 'A', cwd: '/project' };
const current = { modelRef: 'two/pro', thinkingLevel: 'high' };
const next = { modelRef: 'one/pro', thinkingLevel: 'low' };

test('remote directory pins the acknowledged provider and never applies a filtered-out model', () => {
  const all = modelDirectory(models, '', current, next, 'model');
  assert.deepEqual(all.directory.map(([provider, items]) => [provider, items.length]), [['Two', 1], ['One', 2]]);
  assert.equal(all.canApply, true);
  assert.equal(all.selected, models[2]);
  const filtered = modelDirectory(models, 'demo TWO/pro', current, next, 'model');
  assert.deepEqual(filtered.directory, [['Two', [models[1]]]]);
  assert.equal(filtered.canApply, false);
  assert.equal(filtered.selected, undefined);
  assert.deepEqual(filtered.levels, []);
  assert.deepEqual(modelDirectory(models, '', next, next, 'model').directory[0][1], [models[2], models[0]]);
  assert.equal(modelDirectory(models, 'unknown', current, next, 'model').canApply, false);
  assert.equal(modelDirectory(models, '', current, current, 'model').canApply, false);
});

test('only supported RPC levels are offered, even for models with no reasoning or no metadata', () => {
  assert.deepEqual(effortOptions(models[0]), []);
  assert.deepEqual(effortOptions(models[1]), ['auto', 'low', 'high']);
  assert.deepEqual(effortOptions({ ...models[1], thinkingLevels: [] }), []);
  assert.deepEqual(modelDirectory(models, '', unknownChoice, unknownChoice, 'model').levels, []);
  assert.equal(modelDirectory([], '', unknownChoice, { ...unknownChoice, thinkingLevel: 'high' }, 'thinking').canApply, true);
});

test('model selection is only acknowledged after the host responds, retry after partial success only sets effort', async () => {
  const first = Promise.withResolvers();
  const calls = [];
  const client = {
    getPhase: () => 'online',
    rpc: async (name, args) => {
      calls.push([name, args]);
      if (calls.length === 1) return first.promise;
      if (calls.length === 2) throw new Error('连接中断');
      return { result: next };
    },
  };
  const seen = [];
  const save = from => applyModelChoice(client, conv, from, next, () => true, choice => seen.push(choice));
  const pending = save(current);
  assert.deepEqual(seen, []);
  assert.deepEqual(calls, [['conversation.setModel', { convId: 'A', cwd: '/project', modelRef: 'one/pro' }]]);
  first.resolve({ result: { ...next, thinkingLevel: 'off' } });
  await assert.rejects(pending, /模型已切换/);
  assert.deepEqual(seen, [{ ...next, thinkingLevel: 'off' }]);
  await save(seen[0]);
  assert.deepEqual(calls.slice(1), Array(2).fill(['conversation.setThinking', { convId: 'A', thinkingLevel: 'low' }]));
  assert.deepEqual(seen[1], next);
});

test('host default maps to remote auto without an unnecessary second write', async () => {
  const client = {
    getPhase: () => 'online',
    rpc: async method => {
      assert.equal(method, 'conversation.setModel');
      return { result: { ...next, thinkingLevel: 'default' } };
    },
  };
  const draft = { ...next, thinkingLevel: 'auto' };
  const seen = [];
  await applyModelChoice(client, conv, current, draft, () => true, choice => seen.push(choice));
  assert.deepEqual(seen, [draft]);
});

test('offline and stale model selections do not write into another conversation', async () => {
  const offline = { getPhase: () => 'reconnecting', rpc: assert.fail };
  await assert.rejects(applyModelChoice(offline, conv, current, next, () => true, assert.fail), /连接/);
  let active = true;
  const client = { getPhase: () => 'online', rpc: async () => { active = false; return { result: next }; } };
  await assert.rejects(applyModelChoice(client, conv, current, next, () => active, assert.fail));
});
