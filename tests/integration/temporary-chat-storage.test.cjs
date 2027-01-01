const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('temporary chat restores its own transcript, images and model context after Studio restarts', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-temporary-history-'));
  process.env.PI_STUDIO_USER_DATA = root;
  process.env.PI_STUDIO_DB = path.join(root, 'pi-studio.sqlite');
  const durable = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const { createModels, fauxAssistantMessage, fauxProvider } = await import('@earendil-works/pi-ai');
  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'probe', name: 'Probe', input: ['text', 'image'] }] });
  let secondContext;
  faux.setResponses([
    fauxAssistantMessage('First reply'),
    context => { secondContext = context.messages; return fauxAssistantMessage('Second reply'); },
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const studioModels = require('../../electron/main/domains/models/studio-models.cjs');
  t.mock.method(studioModels, 'getStudioModelsRuntime', async () => ({ models }));
  t.mock.method(studioModels, 'getStudioModelsRuntimeSync', () => ({ models }));
  const modelService = require('../../electron/main/domains/models/models.cjs');
  t.mock.method(modelService, 'modelInfo', async () => ({ modelRef: 'faux/probe', thinkingLevel: 'default' }));
  t.mock.method(modelService, 'modelInfoFor', () => ({ modelRef: 'faux/probe', thinkingLevel: 'default', effectiveThinkingLevel: 'off' }));
  const registry = durable.createRegistry();
  t.mock.method(require('../../electron/main/runtime/durable-runtime.cjs'), 'getDurableRuntime',
    async () => ({ durable, context, registry, cleanupSessionResources() {} }));
  const extensionHost = require('../../electron/main/domains/extensions/studio-extensions.cjs');
  const extension = {
    name: extensionHost.runtimeExtensionName('studio.test'), tools: [{
      name: 'summary', description: 'Summarize', parameters: { type: 'object', properties: {} }, replay: 'safe',
      async execute() { return { output: [{ type: 'text', text: 'ok' }] }; },
    }],
  };
  registry.install(extension);
  t.mock.method(extensionHost, 'extensionHostSnapshot', () => ({
    extensions: [{ id: 'studio.test', scope: 'user', enabled: true, trusted: true, available: true }],
  }));
  t.mock.method(extensionHost, 'temporarySafeExtensions', () => [{ extension, toolNames: ['summary'] }]);
  const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const { saveConversationTitleSettings } = require('../../electron/main/core/app-settings.cjs');
  const { saveToolProfile, TEMPORARY_DEFAULT_PROFILE_ID } = require('../../electron/main/domains/tools/tool-profiles.cjs');
  getStudioDatabase().upsertProvider({ id: 'faux', name: 'Faux', enabled: true });
  getStudioDatabase().upsertModel({ providerId: 'faux', modelId: 'probe', enabled: false });
  saveToolProfile({ id: TEMPORARY_DEFAULT_PROFILE_ID, enabled: ['summary'] });
  saveConversationTitleSettings({ enabled: false });
  const chat = require('../../electron/main/domains/temporary-chat/temporary-chat.cjs');
  t.after(async () => {
    await chat.shutdownTemporaryChats();
    closeStudioDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const id = 'restart-test';
  const prompt = { id, text: 'First question', images: [{ data: 'aGVsbG8=', mimeType: 'image/png' }], modelRef: 'faux/probe', thinkingLevel: 'default' };
  const events = [];
  assert.deepEqual(chat.temporaryHistory(), []);
  assert.equal(await chat.temporaryRead('unknown'), null);
  await assert.rejects(chat.temporaryPrompt(1, prompt, () => {}), /请选择一个已配置的模型/);
  assert.deepEqual(chat.temporaryHistory(), []);
  getStudioDatabase().upsertModel({ providerId: 'faux', modelId: 'probe', enabled: true });
  const pending = chat.temporaryPrompt(1, prompt, event => events.push(event));
  await assert.rejects(chat.temporaryPrompt(2, prompt, () => {}), /等待/);
  await pending;
  const { durableId } = getStudioDatabase().getTemporaryChat(id);
  const cwd = path.join(root, 'data', 'chat-work', String(durableId));
  assert.ok(fs.statSync(cwd).isDirectory());
  await chat.closeOwner(1);
  await chat.shutdownTemporaryChats();
  closeStudioDatabase();

  const [summary] = chat.temporaryHistory();
  assert.deepEqual(
    Object.keys(summary).sort(),
    ['archived', 'createdAt', 'id', 'modelRef', 'settings', 'thinkingLevel', 'title', 'titleSource', 'updatedAt'].sort(),
  );
  assert.deepEqual(summary.settings, { modelMode: 'fixed' });
  assert.equal(summary.archived, false);
  assert.equal(summary.id, id);
  assert.equal(summary.title, prompt.text);
  assert.ok(summary.createdAt > 0 && summary.updatedAt >= summary.createdAt);
  const detail = await chat.temporaryRead(id);
  assert.deepEqual(detail.messages.map(message => message.role), ['user', 'assistant']);
  assert.deepEqual(detail.messages[0].content[1], { type: 'image', ...prompt.images[0] });
  assert.deepEqual(detail.messages[1].content, [{ type: 'text', text: 'First reply' }]);
  const accepted = events.find(event => event.message?.role === 'user');
  assert.deepEqual(accepted.message, detail.messages[0]);

  const { pinnedAt } = chat.setTemporaryChatPinned(id, true);
  assert.ok(pinnedAt > 0);
  await chat.temporaryPrompt(2, { ...prompt, text: 'Continue', images: [] }, () => {});
  assert.deepEqual((await chat.temporaryRead(id)).messages.map(message => message.content[0].text),
    ['First question', 'First reply', 'Continue', 'Second reply']);
  assert.match(JSON.stringify(secondContext), /First question/);
  assert.match(JSON.stringify(secondContext), /First reply/);
  assert.match(JSON.stringify(secondContext), /"name":"summary"/);
  // Close the window while the provider is answering. The admitted user input
  // survives cancellation and is still readable with a fresh Harness/SQLite connection.
  const started = Promise.withResolvers();
  faux.setResponses([async (_context, options) => {
    started.resolve();
    await new Promise(resolve => {
      if (options.signal.aborted) resolve();
      else options.signal.addEventListener('abort', resolve, { once: true });
    });
    return fauxAssistantMessage('Cancelled', { stopReason: 'aborted' });
  }]);
  const interrupted = chat.temporaryPrompt(2, { ...prompt, text: 'Interrupted', images: [] }, () => {});
  await started.promise;
  await Promise.all([chat.closeOwner(2), interrupted]);
  await chat.shutdownTemporaryChats();
  closeStudioDatabase();
  assert.equal(chat.temporaryHistory()[0].pinnedAt, pinnedAt);
  assert.equal((await chat.temporaryRead(id)).pinnedAt, pinnedAt);
  assert.ok((await chat.temporaryRead(id)).messages.some(message =>
    message.role === 'user' && message.content[0].text === 'Interrupted'));
  assert.equal(chat.temporaryHistory().length, 1);
  assert.deepEqual(getStudioDatabase().listConversations(), []);
  assert.deepEqual(getStudioDatabase().listWorkspaces(), []);

  // Permanently deleting a temporary chat against real Pi Durable tables must clean
  // up pi_temporary_* rows (including scope_kind/owner_id documents) without SQL errors.
  const deleted = await chat.deleteTemporaryChat(2, id);
  assert.deepEqual(deleted, { ok: true, deleted: true });
  assert.deepEqual(chat.temporaryHistory(), []);
  assert.equal(await chat.temporaryRead(id), null);
  assert.equal(fs.existsSync(cwd), false);
});
