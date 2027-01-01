'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { compactionStatus } = require('../../electron/main/runtime/compaction-status.cjs');

test('manual compaction reports actual Durable placement and distinguishes a no-op', async () => {
  const { Harness, MemoryStorage, createRegistry } = await import('@earendil-works/pi-durable');
  const { createModels } = await import('@earendil-works/pi-ai');
  const { fauxAssistantMessage, fauxProvider, fauxText } = await import('@earendil-works/pi-ai/providers/faux');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const faux = fauxProvider({ tokensPerSecond: 10000, models: [{ id: 'local', reasoning: true }] });
  let summaryOptions, nextTurn;
  faux.setResponses([
    fauxAssistantMessage('回答一'), fauxAssistantMessage('回答二'),
    (_input, options) => {
      summaryOptions = options;
      return fauxAssistantMessage([fauxText('请保留这个摘要')]);
    },
    (input) => {
      nextTurn = input.messages;
      return fauxAssistantMessage('继续回答');
    },
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const storage = new MemoryStorage();
  const harness = await Harness.open(storage, {
    registry: createRegistry(), models, settings: { compaction: { keepRecentTokens: 1, reserveTokens: 2048 } },
  }, context);
  const runtime = { harness, storage, context };
  try {
    const conversation = await harness.createConversation({
      ownership: { kind: 'ownerless' },
      agent: { model: { provider: faux.provider.id, modelId: 'local' }, thinkingLevel: 'high' },
    }, context);
    const compact = () => conversation.compact(undefined, context);
    assert.equal(await compactionStatus(runtime, conversation.id, await compact(), 5000), 'skipped');
    for (const content of ['问题一', '问题二']) {
      const submitted = await conversation.submit({
        type: 'input', requestId: content, entry: { kind: 'studio.user' }, content,
      }, context);
      assert.equal((await submitted.wait(context)).status, 'done');
    }
    const id = await compact();
    assert.equal(await compactionStatus(runtime, conversation.id, id, 5000), 'completed');
    assert.equal(await compactionStatus(runtime, conversation.id, id), 'completed');
    assert.equal(await compactionStatus(runtime, conversation.id + 1, id), 'pending');
    // The compaction threshold must not cap the provider's thinking + summary budget.
    assert.equal(summaryOptions.reasoning, 'high');
    assert.equal(summaryOptions.maxTokens, undefined);
    const followUp = await conversation.submit({ type: 'input', content: '继续' }, context);
    assert.equal((await followUp.wait(context)).status, 'done');
    assert.match(JSON.stringify(nextTurn), /请保留这个摘要/);
    assert.doesNotMatch(JSON.stringify(nextTurn), /问题一/);
  } finally {
    await harness.close(context);
  }
});

test('waiting for a queued summary is bounded and never infers success from task closure', async () => {
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const task = { conversationId: 5, kind: 'pi.compaction', state: {
    status: 'terminal', outcome: { status: 'completed', result: { submissionId: 11 } },
  } };
  const write = { conversationId: 5, type: 'write', status: 'queued' };
  const storage = { task: () => task, submission: () => write };
  const harness = { waitForTask: () => task, submission: () => ({ wait: () => new Promise(() => {}) }) };
  const runtime = { context, storage, harness };
  assert.equal(await compactionStatus(runtime, 5, 6), 'pending');
  assert.equal(await compactionStatus(runtime, 5, 6, 20), 'pending');
  write.status = 'unanswered';
  write.reason = 'stale';
  assert.equal(await compactionStatus(runtime, 5, 6), 'skipped');
  task.state.outcome = { status: 'aborted' };
  assert.equal(await compactionStatus(runtime, 5, 6), 'cancelled');
  task.state.outcome = { status: 'faulted', error: { message: 'private' } };
  assert.equal(await compactionStatus(runtime, 5, 6), 'failed');
});
