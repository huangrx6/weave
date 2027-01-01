'use strict';

const { enabledRuntimeModel, getStudioModelsRuntimeSync } = require('../models/index.cjs');

// Pin each configured source before selection. A provider may keep its ID
// when its endpoint, credentials or adapter changes during a discussion.
function bindGroupModel(db, models, model) {
  const ref = { provider: model.provider, modelId: model.id };
  const provider = models.getProvider(ref.provider);
  const source = db.getProvider(ref.provider);
  const row = db.getModel(ref.provider, ref.modelId);
  const { baseUrl, api } = model;
  const matches = item => item?.provider === ref.provider && item.id === ref.modelId
    && item.baseUrl === baseUrl && item.api === api;
  let changed = false;
  function assertCurrent(catalog = models, requested = model) {
    const current = getStudioModelsRuntimeSync()?.models;
    const resolved = current && enabledRuntimeModel(current, ref);
    // The settings transaction may already have committed while a replacement
    // catalog is being built. Ignore display names, pricing and default choices.
    const liveSource = db.getProvider(ref.provider);
    const liveRow = db.getModel(ref.provider, ref.modelId);
    if (changed || catalog !== models || current !== models || current.getProvider(ref.provider) !== provider
      || liveSource?.baseUrl !== source?.baseUrl || liveSource?.api !== source?.api || liveRow?.api !== row?.api
      || !matches(resolved) || !matches(requested)) {
      changed = true;
      throw new Error('房间模型配置已变化，请确认模型后重新发送。');
    }
  }
  return { models, model, assertCurrent };
}

// pi-ai resolves auth asynchronously. Check again before the provider gets the
// transcript, without reading or storing any credential or header.
function groupRequestOptions(binding, options) {
  // Session IDs belong to the whole room. An automatic continuation could
  // bypass our public-only reconstruction for another speaker or the selector.
  const isolated = { ...options, disableContinuation: true, cacheRetention: 'none' };
  if (!binding.assertCurrent) return isolated;
  return {
    ...isolated,
    async transformHeaders(headers) {
      const result = options.transformHeaders ? await options.transformHeaders(headers) : headers;
      binding.assertCurrent();
      return result;
    },
    async onPayload(...args) {
      // Providers may load lazily and Durable can run async payload hooks.
      const result = await options.onPayload?.(...args);
      binding.assertCurrent();
      return result;
    },
  };
}

// Durable chooses models lazily, after admission, and can also compact before
// generating. Match by the public ProviderDoc session UUID so parallel personal
// chats and other groups remain independent even on the same model.
function guardGroupRequests(models, sessions, compactions) {
  if (!sessions.size && !compactions.size) return models;
  return require('../../runtime/cli-model.cjs').sessionModels(models, sessions, compactions, groupRequestOptions);
}

module.exports = { bindGroupModel, groupRequestOptions, guardGroupRequests };
