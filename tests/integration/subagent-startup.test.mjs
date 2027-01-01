import '../electron/helpers/isolated-studio-data.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as durable from '@earendil-works/pi-durable';
import * as piAi from '@earendil-works/pi-ai';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';

const require = createRequire(import.meta.url);

test('desktop startup restores ownership before a recovered legacy child can spend over budget', { timeout: 10000 }, async t => {
  const modelApi = require('../../electron/main/domains/models/index.cjs');
  const extensions = require('../../electron/main/domains/extensions/index.cjs');
  const { createProtocol, createSubagentExtension } = require('../../electron/main/domains/subagents/index.cjs');
  const { getStudioDatabase, databasePath } = require('../../electron/main/core/studio-db.cjs');
  const { openDurableStorage } = require('../../electron/main/runtime/durable-storage.cjs');
  const { setSubagentConfig } = require('../../electron/main/core/app-settings.cjs');
  const models = piAi.createModels();
  const faux = piAi.fauxProvider({ provider: 'faux', models: [{ id: 'worker' }] });
  const started = Promise.withResolvers();
  let calls = 0;
  let submissionId;
  let parentId;
  faux.setResponses(Array(4).fill(async (_, options) => {
    if (++calls === 1) {
      started.resolve();
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
    }
    return piAi.fauxAssistantMessage('Over budget.');
  }));
  models.setProvider(faux.provider);
  t.mock.getter(modelApi, 'getStudioModelsRuntimeSync', () => () => ({ models }));
  t.mock.getter(modelApi, 'getStudioModelsRuntime', () => async () => ({ models }));
  t.mock.getter(extensions, 'autoUpdateOfficialExtensions', () => async () => ({}));
  t.mock.getter(extensions, 'reloadStudioExtensions', () => async ({ harness, registry, builtinExtensions }) => {
    registry.install(builtinExtensions.get('builtin:studio-subagents'));
    // Model a slow extension installation without waking a paused scheduler.
    if ((await harness.inspect(ctx)).scheduling === 'running') {
      const pending = await harness.submission(submissionId, ctx);
      await pending.wait(ctx);
    }
  });
  const desktop = require('../../electron/main/runtime/durable-runtime.cjs');
  t.after(() => desktop.closeDurableRuntime());
  getStudioDatabase();
  const storage = await openDurableStorage(databasePath(), { prefix: desktop.DURABLE_PREFIX });
  const registry = durable.createRegistry();
  registry.install(createSubagentExtension(durable, piAi).parentExtension);
  const legacy = await durable.Harness.open(storage, { models, registry }, ctx);
  const { Anchor, ChildContext, Subagents } = createProtocol(durable);
  try {
    const parent = await legacy.root(ctx, { agent: { model: { provider: 'faux', modelId: 'worker' } } });
    parentId = parent.id;
    // Older databases have the child link but no provider session-to-owner index.
    const childId = await parent.commit(async tx => {
      const taskId = await tx.createTask(Anchor, null, { ownership: { kind: 'conversation' }, background: true });
      const child = await tx.createConversation({ ownership: { kind: 'task', taskId } });
      await durable.configure(tx, child.id, { model: { provider: 'faux', modelId: 'worker' } });
      Object.assign(await tx.doc(ChildContext, child.id), { parentConversationId: parent.id, name: 'audit' });
      const state = await tx.doc(Subagents, parent.id);
      state.agents.audit = { conversationId: child.id, name: 'audit', mode: 'background' };
      state.supervisorRequests.pending = { requestId: 'pending', childConversationId: child.id,
        childName: 'audit', question: 'Which file?', status: 'pending', createdAt: Date.now() };
      return child.id;
    }, ctx);
    const child = await legacy.conversation(childId, ctx);
    submissionId = (await child.submit({ type: 'input', content: 'Check fees.' }, ctx)).id;
    await started.promise;
  } finally {
    await legacy.close(ctx);
  }
  setSubagentConfig('user', '', { budgetTokens: 1, budgetAction: 'stop' });
  const { harness } = await desktop.initializeDurableRuntime();
  const resumed = await harness.submission(submissionId, ctx);
  const result = await resumed.wait(ctx);
  assert.equal(calls, 1, 'no second provider call should be made after the budget changed');
  assert.equal(result.status, 'unanswered');
  assert.match(result.detail, /预算/);
  const restored = await harness.snapshot(Subagents, parentId, ctx);
  assert.ok(Number.isFinite(restored.supervisorRequests.pending.deadlineAt));
});
