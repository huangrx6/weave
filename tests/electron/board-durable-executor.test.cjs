'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, before, after } = require('node:test');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { closeStudioModelsRuntime, getStudioModelsRuntime } = require('../../electron/main/domains/models/index.cjs');
const { createBoardDurableExecutor, createBoardService, migrateBoardV1 } = require('../../electron/main/domains/board/index.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-board-durable-'));
const previous = { PI_STUDIO_USER_DATA: process.env.PI_STUDIO_USER_DATA, PI_STUDIO_DB: process.env.PI_STUDIO_DB };
let ai, db, runtime;
before(async () => {
  process.env.PI_STUDIO_USER_DATA = root;
  process.env.PI_STUDIO_DB = path.join(root, 'studio.sqlite');
  ai = await import('@earendil-works/pi-ai');
  db = getStudioDatabase();
  runtime = await getStudioModelsRuntime();
});
after(() => {
  closeStudioModelsRuntime();
  closeStudioDatabase();
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

// Exercise the real Studio model lookup, Durable scheduler, storage, telemetry
// and usage ledger. Only the network provider is replaced by Pi's offline faux.
async function fixture(provider, options = {}) {
  const registration = { id: provider, name: provider, api: 'openai-completions', baseUrl: 'https://offline.invalid', enabled: true };
  db.upsertProvider(registration);
  db.upsertModel({ providerId: provider, modelId: 'local', name: 'Local', enabled: true, source: 'custom' });
  const faux = ai.fauxProvider({ provider, models: [{ id: 'local' }], ...options });
  runtime.models.setProvider(faux.provider);
  const executor = createBoardDurableExecutor();
  const model = provider + '/local';
  const config = await executor.resolveModel({ model });
  assert.equal(config?.model, model);
  assert.doesNotMatch(JSON.stringify(config), /localhost|baseUrl|headers|apiKey/);
  const input = {
    roomId: 'room', boardId: 'board', requestId: provider, targetId: 'target', versionId: 'v1',
    model, configurationId: config.configurationId, prompt: 'only this material', system: 'independent',
  };
  return { executor, faux, registration, input };
}

test('isolated Durable request sends only the preview, charges once, and reopens without a scheduler', async () => {
  const { executor, faux, input } = await fixture('isolated');
  const { roomId, boardId, requestId } = input;
  const identity = { roomId, boardId, requestId };
  const events = [];
  let messages, maxRetries;
  faux.setResponses([(context, options) => {
    messages = context.messages;
    maxRetries = options.maxRetries;
    return ai.fauxAssistantMessage([ai.fauxThinking('PRIVATE'), ai.fauxText('visible')]);
  }]);
  input.attachments = [{ type: 'image', mimeType: 'image/png', data: 'YWJj' }];
  const before = db.usageTotals().requests;
  const pending = executor.start(input, event => events.push(event));
  assert.equal(executor.start(input), pending);
  const result = await pending;
  assert.equal(result.state, 'complete');
  assert.equal(result.text, 'visible');
  assert.deepEqual(events.map(event => event.seq), events.map((_, i) => i + 1));
  assert.deepEqual(events.at(-1), result);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE|thinking|sessionId|provider/);
  assert.deepEqual(messages.map(message => message.role), ['system', 'user']);
  assert.deepEqual(messages[0].sections, { instructions: '<instructions>\nindependent\n</instructions>' });
  assert.equal(messages[0].toolsAdded, undefined);
  assert.deepEqual(messages[1].content, [{ type: 'text', text: input.prompt }, ...input.attachments]);
  assert.equal(maxRetries, 0);
  const reopened = createBoardDurableExecutor();
  assert.deepEqual(await reopened.inspect({ ...identity, seq: result.seq }), { ...result, seq: result.seq + 1 });
  assert.equal((await reopened.start(input)).text, 'visible');
  assert.equal((await reopened.inspect({ ...identity, roomId: 'other' })).state, 'unknown');
  assert.equal((await reopened.inspect({ ...identity, boardId: 'other' })).text, '');
  assert.equal(await reopened.purge(identity), true);
  assert.equal((await reopened.inspect(identity)).state, 'unknown');
  assert.equal(faux.state.callCount, 1);
  assert.equal(db.usageTotals().requests, before + 1);
  const rows = db.db.prepare('SELECT * FROM weave_request_events WHERE provider_id = ?').all('isolated');
  assert.equal(rows.length, 1);
  assert.match(rows[0].request_id, /^board:/);
  assert.equal(rows[0].source_kind, 'other');
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|visible|only this material/);
});

test('disabled, changed and image-incompatible models cannot start a call or fall back', async () => {
  const { executor, faux, input, registration } = await fixture('changes', { models: [{ id: 'local', input: ['text'] }] });
  assert.equal(await executor.resolveModel({ model: 'other/local' }), null);
  assert.equal((await executor.start({ ...input, configurationId: 'old' })).state, 'failed');
  const badImage = { requestId: 'image', attachments: [{ type: 'image', mimeType: 'image/png', data: 'YWJj' }] };
  assert.equal((await executor.start({ ...input, ...badImage })).state, 'failed');
  db.upsertProvider({ ...registration, enabled: false });
  assert.equal(await executor.resolveModel(input), null);
  assert.equal((await executor.start({ ...input, requestId: 'disabled' })).state, 'failed');
  assert.equal(faux.state.callCount, 0);
});

test('a provider tool call has no implementation and cannot generate a second turn', async () => {
  const { executor, faux, input } = await fixture('unoffered');
  faux.setResponses([
    ai.fauxAssistantMessage(ai.fauxToolCall('read', { path: 'PRIVATE' }), { stopReason: 'toolUse' }),
    ai.fauxAssistantMessage('should not run'),
  ]);
  const result = await executor.start(input);
  assert.equal(result.state, 'failed');
  assert.equal(result.text, '');
  assert.equal(faux.state.callCount, 1);
});

test('read-only recovery during a stream does not dispatch, aborting a request preserves partial text and leaves its sibling alone', async () => {
  const { executor, faux, input } = await fixture('abort', { tokensPerSecond: 60, tokenSize: { min: 2, max: 2 } });
  faux.setResponses([ai.fauxAssistantMessage('abcdefghij'.repeat(100)), ai.fauxAssistantMessage('other')]);
  const states = [];
  const partial = Promise.withResolvers();
  const running = executor.start(input, event => {
    states.push(event.state);
    if (event.state === 'running' && event.text) partial.resolve(event);
  });
  const snapshot = await Promise.race([partial.promise, running]);
  assert.equal(snapshot.state, 'running');
  const other = executor.start({ ...input, requestId: 'sibling' });
  const observer = createBoardDurableExecutor();
  const observed = await observer.inspect({ ...input, ...snapshot });
  assert.equal(observed.state, 'unknown');
  assert.ok(observed.text.startsWith(snapshot.text));
  assert.equal((await observer.start(input)).state, 'unknown');
  await executor.stop(input);
  const result = await running;
  assert.equal(result.state, 'stopped');
  assert.deepEqual(states.slice(-2), ['stopping', 'stopped']);
  assert.ok(result.text.startsWith(snapshot.text));
  assert.equal((await observer.inspect(input)).text, result.text);
  assert.equal((await other).text, 'other');
  assert.equal(faux.state.callCount, 2);
});

test('cancelling before admission settles empty without dispatch or an inferred answer after restart', async () => {
  const executor = createBoardDurableExecutor();
  const input = { roomId: 'room', boardId: 'board', requestId: 'early-abort', targetId: 'target',
    versionId: 'v1', model: 'unconfigured/unused', prompt: 'unused', system: 'unused' };
  const before = db.usageTotals().requests;
  const states = [];
  const running = executor.start(input, event => states.push(event.state));
  await executor.stop(input);
  const settled = await running;
  assert.equal(settled.state, 'stopped');
  assert.equal(settled.text, '');
  assert.deepEqual(states, ['queued', 'stopping', 'stopped']);
  // If the terminal projection was lost before there was a Durable submission,
  // the observer cannot prove what happened. Never automatically replay.
  assert.equal((await createBoardDurableExecutor().inspect(input)).state, 'unknown');
  assert.equal(db.usageTotals().requests, before);
});

test('purge during admission blocks late delivery and removes only the requested namespace', async () => {
  const { executor, faux, input } = await fixture('purge');
  const events = [];
  const pending = executor.start(input, event => events.push(event));
  await executor.purge(input);
  assert.equal((await pending).state, 'stopped');
  assert.deepEqual(events.map(event => event.state), ['queued']);
  assert.equal((await executor.inspect(input)).state, 'unknown');
  assert.equal(faux.state.callCount, 0);
});

test('revocation during generation denies pending reads and late callbacks while keeping the ledger content-free', async () => {
  const { executor, faux, input } = await fixture('revoked', { tokensPerSecond: 80 });
  const secret = 'PRIVATE-BODY';
  faux.setResponses([
    ai.fauxAssistantMessage('keep'),
    ai.fauxAssistantMessage(secret.repeat(100), { responseId: '/private/PRIVATE-PATH' }),
  ]);
  const sibling = { ...input, requestId: 'keep' };
  assert.equal((await executor.start(sibling)).text, 'keep');
  const states = [];
  const partial = Promise.withResolvers();
  const running = executor.start(input, event => {
    states.push(event.state);
    if (event.text) partial.resolve(event);
  });
  const snapshot = await Promise.race([partial.promise, running]);
  assert.equal(snapshot.state, 'running');
  const count = states.length;
  const cleanup = executor.purge(input);
  assert.equal(executor.purge(input), cleanup);
  assert.equal((await executor.inspect({ ...input, ...snapshot })).text, '');
  assert.equal(await cleanup, true);
  assert.equal((await running).text, '');
  assert.equal(states.length, count);
  assert.equal((await executor.inspect({ ...input, ...snapshot })).text, '');
  assert.equal((await executor.inspect(sibling)).text, 'keep');
  const rows = db.db.prepare('SELECT * FROM weave_request_events WHERE provider_id = ?').all('revoked');
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|private|only this material/);
  assert.equal(faux.state.callCount, 2);
});

test('provider failures never leak diagnostics, restart retries, or advance unchanged inspection cursors', async () => {
  const { executor, faux, input } = await fixture('failed');
  faux.setResponses([ai.fauxAssistantMessage('', {
    stopReason: 'error', errorMessage: '429 Too Many Requests /private/SECRET', responseId: 'SECRET',
  })]);
  const result = await executor.start(input);
  assert.equal(result.state, 'failed');
  assert.equal(result.text, '');
  const next = createBoardDurableExecutor();
  const replay = await Promise.all(Array.from({ length: 3 }, () => next.inspect({ ...input, ...result })));
  for (const item of replay) assert.deepEqual(item, result);
  const rows = db.db.prepare('SELECT * FROM weave_request_events WHERE provider_id = ?').all('failed');
  assert.equal(rows.length, 1);
  assert.doesNotMatch(JSON.stringify(rows), /SECRET|private|only this material/);
  assert.equal(faux.state.callCount, 1);
});

test('BoardClient recovers a lost terminal event from Durable after restart and purges derived answers on revocation', async () => {
  const { executor, faux, input } = await fixture('board-client');
  migrateBoardV1(db.db);
  const before = db.usageTotals().requests;
  const settled = Promise.withResolvers();
  const resolveRoom = ({ roomId }) => ({ roomId });
  const context = { actor: 'user', windowId: 'w1' };
  const service = createBoardService({
    db: db.db, resolveRoom,
    executor: {
      ...executor,
      // Simulate process interruption between Durable's commit and updating
      // the SQLite projection. The request itself runs to completion.
      start(payload, emit) {
        const result = executor.start(payload, event => {
          if (event.state !== 'complete') emit(event);
        });
        settled.resolve(result);
        return result.then(() => undefined);
      },
    },
  });
  let messages;
  faux.setResponses([context => {
    messages = context.messages;
    return ai.fauxAssistantMessage([ai.fauxThinking('PRIVATE'), ai.fauxText('答复')]);
  }]);
  const client = service.client(context);
  const { roomId, boardId } = await client.open({ roomId: 'workroom' });
  const scope = { roomId, boardId };
  const notes = await client.edit({
    ...scope, revision: 0, operationId: 'note',
    cards: [{ id: 'note', kind: 'note', text: '前言\n仅此处\n结尾' }],
  });
  const note = notes.cards[0].source;
  const ref = { ...note, ranges: [{ blockId: 'note', start: 3, end: 6 }] };
  const target = { ...scope, targetId: 'explain', revision: notes.revision, model: input.model,
    purpose: 'explanation', mode: 'plain', anchor: ref };
  const preview = await client.preview(target);
  assert.equal(preview.items[0].text, '仅此处');
  assert.equal(faux.state.callCount, 0);
  const identity = { ...scope, targetId: 'explain', requestId: 'ask' };
  const submit = { ...target, ...identity, previewId: preview.previewId };
  const [first, replay] = await Promise.all([client.submit(submit), client.submit(submit)]);
  assert.equal(first.request.versionId, replay.request.versionId);
  const result = await settled.promise;
  assert.equal(result.state, 'complete');
  assert.equal(messages[1].content[0].text, preview.prompt);
  assert.doesNotMatch(preview.prompt, /前言|结尾/);
  assert.equal(db.db.prepare('SELECT state FROM weave_board_requests WHERE request_id=?').get('ask').state, 'running');
  closeStudioModelsRuntime();
  closeStudioDatabase();
  db = getStudioDatabase();
  const restarted = createBoardDurableExecutor();
  const reopened = createBoardService({ db: db.db, executor: restarted, resolveRoom });
  assert.equal((await reopened.recover()).pending, 0);
  const after = reopened.client(context);
  const snapshot = await after.inspect(identity);
  assert.equal(snapshot.request.state, 'complete');
  assert.equal(snapshot.request.versionId, first.request.versionId);
  assert.equal(snapshot.request.text, '答复');
  assert.equal(snapshot.cards.find(card => card.id === 'explain').y, first.cards.find(card => card.id === 'explain').y);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE/);
  assert.equal((await reopened.revoke(note)).pending, 0);
  await assert.rejects(after.inspect(identity), { code: 'invalidated' });
  assert.equal((await restarted.inspect(identity)).state, 'unknown');
  assert.doesNotMatch(JSON.stringify(await after.open(scope)), /答复|仅此处|PRIVATE/);
  assert.equal(db.usageTotals().requests, before + 1);
  assert.equal(faux.state.callCount, 1);
});
