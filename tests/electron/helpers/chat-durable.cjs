'use strict';

// Real Pi Durable, a real SQLite driver and an offline model in a disposable profile.
require('./isolated-studio-data.cjs');
const Module = require('node:module');

async function chatDurable(t, { groupOnly = false, extensions = [] } = {}) {
  const durable = await import('@earendil-works/pi-durable');
  const piAi = await import('@earendil-works/pi-ai');
  const { fauxProvider, fauxAssistantMessage, fauxThinking, fauxText } = await import('@earendil-works/pi-ai/providers/faux');
  const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
  const { getStudioDatabase, closeStudioDatabase } = require('../../../electron/main/core/studio-db.cjs');
  const db = getStudioDatabase();
  const runtime = { durable, context: BACKGROUND_CONTEXT, registry: durable.createRegistry(), cleanupSessionResources() {} };
  let models = piAi.createModels();
  const faux = fauxProvider({ tokensPerSecond: 10_000, models: [
    { id: 'faux-1', input: ['text', 'image'] }, { id: 'text-only', input: ['text'] },
  ] });
  models.setProvider(faux.provider);
  const modelRef = faux.provider.id + '/faux-1';
  const splitModelRef = ref => ref && ({ provider: ref.split('/')[0], modelId: ref.split('/').slice(1).join('/') });
  const runtimeModelFor = (catalog, ref) => {
    if (typeof ref === 'string') ref = splitModelRef(ref);
    return ref && catalog.getModel(ref.provider, ref.modelId);
  };
  const original = Module._load;
  Module._load = function load(request, parent, main) {
    if (parent?.filename.includes('domains/temporary-chat/')) {
      if (request === '../../runtime/durable-runtime.cjs') return { getDurableRuntime: async () => runtime, sanitizedShellEnv: () => ({}) };
      if (request === '../models/index.cjs') return {
        getStudioModelsRuntime: async () => ({ models }),
        getStudioModelsRuntimeSync: () => ({ models }),
        splitModelRef, runtimeModelFor,
        modelInfo: async () => ({ modelRef, thinkingLevel: 'off' }),
        enabledRuntimeModel: runtimeModelFor,
        modelInfoFor: (model, _, level, ref) => ({ modelRef: ref, thinkingLevel: level || 'off',
          effectiveThinkingLevel: model.reasoning && level && level !== 'default' ? level : 'off',
          supportsImages: model.input.includes('image') }),
      };
      if (request === '../tools/index.cjs') return {
        async temporaryRuntimeSelection({ filterTool } = {}) {
          if (groupOnly) throw new Error('群聊不应请求工具');
          const toolEntries = extensions.flatMap(extension => extension.tools.map(tool => ({ extension, tool })))
            .filter(entry => !filterTool || filterTool(entry));
          return { profile: { id: 'isolated' }, extensions, tools: toolEntries.map(entry => entry.tool), toolEntries };
        },
      };
    }
    return original.call(this, request, parent, main);
  };
  let service;
  try {
    service = require('../../../electron/main/domains/temporary-chat/temporary-chat.cjs');
  } finally { Module._load = original; }
  t.after(async () => {
    await service.shutdownTemporaryChats();
    closeStudioDatabase();
  });
  require('../../../electron/main/core/app-settings.cjs').saveConversationTitleSettings({ enabled: false });
  return { service, db, faux, modelRef, fauxAssistantMessage, fauxThinking, fauxText,
    get models() { return models; }, replaceModels(next) { models = next; } };
}

module.exports = { chatDurable };
