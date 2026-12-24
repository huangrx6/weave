const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getStudioDatabase, closeStudioDatabase } = require('../../../electron/main/core/studio-db.cjs');
const { openDurableStorage } = require('../../../electron/main/runtime/durable-storage.cjs');

function fixture() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-thread-branch-'));
  const previous = { PI_STUDIO_USER_DATA: process.env.PI_STUDIO_USER_DATA, PI_STUDIO_DB: process.env.PI_STUDIO_DB };
  const filename = path.join(cwd, 'studio.sqlite');
  process.env.PI_STUDIO_USER_DATA = cwd;
  process.env.PI_STUDIO_DB = filename;
  const db = getStudioDatabase();
  db.upsertWorkspace({ cwd });
  const cleanup = async () => {
    closeStudioDatabase();
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  };
  return { cwd, db, filename, cleanup };
}

async function nativeThread(t) {
  const { cwd, db, filename, cleanup } = fixture();
  const providerId = 'opencode-go';
  const modelId = 'deepseek-v4.1-flash';
  const api = 'openai-completions';
  db.upsertProvider({ id: providerId, name: 'OpenCode Go', baseUrl: 'https://provider.invalid/v1', api, enabled: true });
  db.upsertModel({ providerId, modelId, name: modelId, api, reasoning: true, enabled: true, source: 'custom' });
  const { getStudioModelsRuntime, closeStudioModelsRuntime } = require('../../../electron/main/domains/models/studio-models.cjs');
  const { models } = await getStudioModelsRuntime();
  const durable = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const registry = durable.createRegistry();
  registry.install(require('../../../electron/main/domains/coding/long-task/index.cjs').createLongTaskExtension(durable));
  const storage = await openDurableStorage(filename, { prefix: 'weave_durable_' });
  const harness = await durable.Harness.open(storage, { models, registry }, context);
  harness.resume();
  const source = require('../../../electron/main/runtime/durable-runtime.cjs');
  t.mock.method(source, 'getDurableRuntime', async () => ({ durable, context, storage, harness }));
  t.mock.method(source, 'reconcileRuntimeForWorkspace', async () => {});
  t.mock.method(require('../../../electron/main/domains/tools/tool-selection.cjs'), 'runtimeSelection', async () => ({ extensions: [], tools: [] }));
  require('../../../electron/main/core/app-settings.cjs').saveConversationTitleSettings({ enabled: false });
  const chat = require('../../../electron/main/runtime/conversations.cjs');
  const team = require('../../../electron/main/domains/team/index.cjs');
  t.after(async () => {
    team.setSubagentActiveCounterForTest(null);
    await team.shutdownTeamOrchestrator();
    await chat.closeConversationWatches();
    await harness.close(context);
    await storage.close();
    closeStudioModelsRuntime();
    await cleanup();
  });

  return { cwd, db, models, team, chat, context, harness, providerId, modelId };
}

module.exports = { fixture, nativeThread };
