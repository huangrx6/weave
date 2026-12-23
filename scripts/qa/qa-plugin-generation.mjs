// Exercise the desktop's installed Durable version with a local model response
// and an in-memory power blocker. No network, user database or system settings.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { createRegistry, Harness, MemoryStorage } from '@earendil-works/pi-durable';

if (!process.argv[2]) throw Error('Pass the path to the trusted local weave-plugins checkout');
const load = path => import(pathToFileURL(resolve(process.argv[2], path)));
const { activate } = await load('packages/task-board/extension/extension.mjs');
const { createGenerationHook } = await load('packages/keep-awake/extension/core/generation.mjs');
const { createKeepAwakeEngine } = await load('packages/keep-awake/extension/core/engine.mjs');
const { createBlocker, createMemoryStore, createPowerMonitor } = await load('tests/helpers/keep-awake-fakes.mjs');
const blocker = createBlocker();
const engine = createKeepAwakeEngine({ blocker, powerMonitor: createPowerMonitor(), store: createMemoryStore() });
const generation = createGenerationHook(engine);
const directory = await mkdtemp(join(tmpdir(), 'generation-qa-'));
let board, harness;
try {
  board = activate({ dataDirectory: directory });
  const data = board.dataSources['board-data'];
  const snapshot = () => data.read({}).viewData;
  const registry = createRegistry();
  registry.install(board.durableExtension);
  registry.install({ name: 'studio.keep-awake', hooks: [generation.hook] });
  const model = { provider: 'fixture', id: 'local', api: 'fixture', contextWindow: 32000, maxTokens: 4096 };
  const active = [];
  const started = Promise.withResolvers();
  let hold = false;
  const models = Object.assign(createModels(), {
    getModel: () => model,
    streamSimple(_model, _input, { signal }) {
      active.push(blocker.locks.size);
      return {
        async *[Symbol.asyncIterator]() {
          if (hold) {
            started.resolve();
            if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
          }
        },
        result: async () => ({
          provider: model.provider, api: model.api, model: model.id, role: 'assistant',
          content: [{ type: 'text', text: '- [ ] 复核预算\n- [x] 已经完成' }],
          timestamp: Date.now(), stopReason: signal.aborted ? 'aborted' : 'stop',
          usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        }),
      };
    },
  });
  harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
  const root = await harness.root(context, { agent: { model: { provider: model.provider, modelId: model.id } } });
  const submit = () => root.submit({ type: 'input', content: '- [ ] 用户输入' }, context);
  const run = async () => {
    const result = await (await submit()).wait(context);
    assert.equal(result.status, 'done', JSON.stringify(result));
    // The submission can settle before the generation's afterRun handlers.
    await root.waitForIdle(context);
    assert.equal(blocker.locks.size, 0);
  };
  await run();
  assert.deepEqual(active, [0]);
  assert.equal(snapshot().drafts.length, 0);
  data.invoke({}, 'setAutoSuggestions', { enabled: true });
  engine.invoke('updateOptions', { wakeForAI: true });
  await run();
  await run();
  assert.deepEqual(active, [0, 1, 1]);
  assert.deepEqual(snapshot().drafts.map(d => d.title), ['复核预算']);
  assert.equal(snapshot().total, 0);
  hold = true;
  await submit();
  const timeout = setTimeout(() => started.reject(Error('Local response did not start')), 5000);
  try { await started.promise; } finally { clearTimeout(timeout); }
  assert.equal(blocker.locks.size, 1);
  await root.abort(context);
  assert.equal(blocker.locks.size, 0, 'cancel must release the power blocker');
  assert.equal(snapshot().drafts.length, 1);
  console.log('Verified defaults, draft deduplication, completion and cancellation');
} finally {
  await harness?.close(context);
  generation.close();
  engine.close();
  board?.cleanup?.();
  await rm(directory, { recursive: true, force: true });
}
