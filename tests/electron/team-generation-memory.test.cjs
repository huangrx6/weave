'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { nativeThread } = require('./helpers/team-thread-runtime.cjs');
const { bindRoleMemory, dispatchGeneration, isPrivateDispatch } = require('../../electron/main/runtime/role-memory.cjs');

test('native role memory reaches only the model, is rechecked after a tool, and stays out of history and traces', async t => {
  const durable = await import('@earendil-works/pi-durable');
  const Type = require('../../electron/main/domains/tools/tool-schema.cjs');
  const { createStudioRequestTraceExtension, onRequestTrace } = require('../../electron/main/domains/coding/request-trace/index.cjs');
  let forgotten = false;
  const probe = durable.defineExtension({
    name: 'probe-tools',
    tools: [durable.defineTool({
      name: 'probe',
      description: 'Finish step one.',
      parameters: Type.Object({}),
      replay: 'safe',
      async execute() {
        forgotten = true;
        return { output: [{ type: 'text', text: 'PROBE_RESULT' }] };
      },
    })],
  });
  const { cwd, db, models, team, chat, harness, context, providerId, modelId } = await nativeThread(t, {
    extensions: [probe, createStudioRequestTraceExtension(durable)],
  });
  const traces = [];
  t.after(onRequestTrace(trace => traces.push(trace)));
  const requests = [];
  const stream = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (model, input, options) => stream(model, input, {
    ...options, apiKey: 'test-key',
    fetch: async (url, init) => {
      requests.push(await new Request(url, init).json());
      const reply = requests.length === 1 ? {
        delta: { tool_calls: [{ index: 0, id: 'test-tool-call', type: 'function', function: { name: 'probe', arguments: '{}' } }] },
        finish_reason: 'tool_calls',
      } : { delta: { content: 'DONE' }, finish_reason: 'stop' };
      const chunk = { choices: [{ index: 0, ...reply }] };
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
  }));
  const { executePiStudioAdapter } = require('../../electron/main/domains/team/engines/adapters/pi-studio-adapter.cjs');
  const thread = team.createThread(cwd, { title: 'probe', engineId: 'pi-studio', isolation: 'workspace' });
  const execute = (id, readRoleMemory, ephemeral = false) => executePiStudioAdapter({
    task: { ...thread, ephemeral, displayText: 'Q' }, bot: { engineId: 'pi-studio', engineModel: providerId + '/' + modelId },
    run: { id }, worktreeInfo: { cwd }, prompt: 'VISIBLE_REQUEST', signal: new AbortController().signal,
    readRoleMemory,
  });
  let reads = 0;
  const answer = await execute('private-memory', async () => {
    reads++;
    return forgotten ? '' : 'MEMORY_MARKER #unknown-role $unknown-skill';
  });
  assert.equal(reads, 2);
  assert.equal(forgotten, true);
  assert.equal(answer.status, 'completed');
  assert.match(JSON.stringify(requests[0].messages), /MEMORY_MARKER/);
  assert.match(JSON.stringify(requests[1].messages), /PROBE_RESULT/);
  assert.deepEqual(requests[0].tools.map(tool => tool.function.name), ['probe']);
  assert.equal(traces.length, 2);
  assert.match(JSON.stringify(traces), /VISIBLE_REQUEST/);
  const session = await harness.conversation(Number(db.getConversation(answer.conversationId).id), context);
  const original = await session.context(context);
  assert.match(JSON.stringify(original.messages), /VISIBLE_REQUEST/);
  const transcript = await chat.fullDisplayMessages(session);
  assert.doesNotMatch(JSON.stringify({ original, transcript, traces, answer }), /MEMORY_MARKER/);
  assert.equal((await execute('reader-error', () => { throw new Error('MEMORY_MARKER'); })).status, 'completed');
  await execute('ephemeral', () => { reads++; return 'MEMORY_MARKER'; }, true);
  assert.equal(reads, 2);
  assert.doesNotMatch(JSON.stringify(requests.slice(1)), /MEMORY_MARKER/);
});

function memoryFixture() {
  const input = { messages: [{ role: 'user', content: 'original' }] };
  const durable = { ProviderDoc: {}, LiveDoc: {} };
  let requestId = 'turn';
  const harness = { snapshot: async token => token === durable.ProviderDoc
    ? { sessionId: 'current' } : { run: { inputs: [2] } } };
  const storage = { submission: async () => ({ status: 'placed', conversationId: 1, requestId }) };
  const runtime = { durable, harness, storage };
  const options = { sessionId: 'current' };
  return { runtime, harness, input, options, setRequest: next => { requestId = next; } };
}

test('a dispatch must match the active runtime, session and turn, including a steer and cancellation', async () => {
  const { runtime, harness, input, options, setRequest } = memoryFixture();
  const piAi = await import('@earendil-works/pi-ai');
  const withRoleMemory = (h, body, opts) => dispatchGeneration(h, body, opts, piAi, async value => value);
  const controller = new AbortController();
  let reads = 0;
  const binding = await bindRoleMemory(runtime, 1, 'turn', () => {
    reads++;
    if (reads === 3) controller.abort();
    return 'reference';
  }, controller.signal);
  setRequest('sibling');
  assert.equal(await withRoleMemory(harness, input, options), input);
  setRequest('turn');
  assert.equal(await withRoleMemory({}, input, options), input);
  assert.equal(await withRoleMemory(harness, input, { sessionId: 'fork' }), input);
  assert.equal(reads, 0);
  assert.notEqual(await withRoleMemory(harness, input, options), input);
  setRequest('steer');
  binding.includeSteer('steer');
  assert.notEqual(await withRoleMemory(harness, input, options), input);
  assert.equal(input.messages[0].content, 'original');
  assert.equal(await withRoleMemory(harness, input, options), input);
  binding.close();
  assert.equal(await withRoleMemory(harness, input, options), input);
  assert.equal(reads, 3);
});

test('provider error echoes are withheld without losing the Durable retry and compaction classifications', async t => {
  const { runtime, harness, input, options } = memoryFixture();
  const piAi = await import('@earendil-works/pi-ai');
  const metrics = require('../../electron/main/domains/usage/index.cjs').createMetricsRuntime();
  t.after(() => metrics.close());
  const binding = await bindRoleMemory(runtime, 1, 'turn', () => 'PRIVATE');
  for (const errorMessage of ['HTTP 503 PRIVATE', 'HTTP 429 insufficient_quota PRIVATE', 'model_context_window_exceeded PRIVATE']) {
    const message = { stopReason: 'error', errorMessage };
    const answer = await dispatchGeneration(harness, input, options, piAi, async (_, forwarded) => {
      assert.equal(forwarded.maxRetries, 0);
      assert.equal(isPrivateDispatch(), true);
      await metrics.telemetry.startSpan({ name: 'pi.ai.request' }, async span => {
        span.setStatus({ status: 'error', error: { message: errorMessage } });
        assert.doesNotMatch(span.record.errorMessage, /PRIVATE/);
      });
      return message;
    });
    assert.doesNotMatch(answer.errorMessage, /PRIVATE/);
    assert.equal(piAi.isContextOverflow(answer), piAi.isContextOverflow(message));
    assert.equal(piAi.isRetryableAssistantError(answer), piAi.isRetryableAssistantError(message));
    assert.equal(isPrivateDispatch(), false);
  }
  binding.close();
});
