'use strict';

const definitions = require('../../../../assets/settings/model-capabilities.json');

// Suggestions are used only when first adding a model. Stored assignments always win.
const hints = Object.entries(definitions).flatMap(([key, item]) =>
  (item.modes ?? [item]).filter(mode => mode.pattern).map(mode => ({
    key,
    matcher: new RegExp('(?:^|[-_/. ])(?:' + mode.pattern + ')(?:$|[-_/. ])', 'i'),
    value: mode.value ?? true,
  })),
);

function suggestCapabilities(modelId) {
  // More specific variants follow their default mode in the registry.
  const result = {};
  for (const { key, matcher, value } of hints) {
    if (matcher.test(modelId)) result[key] = value;
  }
  if (Object.keys(result).length) return result;
  if (/(?:^|[-_/. ])(?:embed(?:ding|dings)?|moderation|rerank(?:er)?|sora|veo|realtime|audio)(?:$|[-_/. ])/i.test(modelId)) return {};
  return { chat: true };
}

function validateCapabilities(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('模型能力格式无效。');
  for (const [key, mode] of Object.entries(value)) {
    if (!Object.hasOwn(definitions, key)) throw new Error('未知的模型能力。');
    const { modes } = definitions[key];
    if (modes ? !modes.some(item => item.value === mode) : mode !== true) throw new Error('模型能力选项无效。');
  }
  return value;
}

module.exports = { definitions, suggestCapabilities, validateCapabilities };
