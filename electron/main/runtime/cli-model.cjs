'use strict';

const { cliTools } = require('./cli-tools.cjs');

async function bindCliModel(source, option, requested = 'default') {
  const { id: modelRef, provider } = option;
  const levels = option.thinkingLevels ?? [];
  if (requested !== 'default' && (!levels.includes(requested) ||
      (option.thinkingModelIds && option.thinkingModelIds[requested] !== modelRef))) {
    throw new Error('该 CLI 模型不支持此思考强度，请重新选择。');
  }
  const fallback = option.defaultThinkingLevel ?? (levels.includes('medium') ? 'medium' : levels[0] ?? 'off');
  const effort = requested === 'default' ? fallback : requested;
  const selection = {
    modelRef, label: option.name, providerName: option.providerName, source: 'session',
    thinkingLevel: requested, thinkingLevels: ['default', ...levels], defaultThinkingLevel: fallback,
    effectiveThinkingLevel: effort, supportsImages: false,
  };
  const model = {
    id: option.model, provider, name: option.name, api: 'weave-cli', input: ['text'],
    contextWindow: option.contextWindow || 0, maxTokens: option.maxTokens || 0, reasoning: levels.length > 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const ai = await import('@earendil-works/pi-ai');
  const request = cliTools(ai);
  function assertCurrent(_catalog, target = model) {
    if (target.provider !== provider || target.id !== model.id) throw new Error('CLI 模型已变化，请重新发送。');
    source.assertCurrent();
  }
  async function runCli(target, context, options = {}) {
    const message = { role: 'assistant', api: model.api, provider, model: model.id, timestamp: Date.now(),
      content: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...model.cost, total: 0 } } };
    try {
      assertCurrent(null, target);
      const timeout = AbortSignal.timeout(options.timeoutMs || 180_000);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      const { input, parse } = await request(context);
      signal.throwIfAborted();
      const { text, usage } = await source.run(model.id, effort, input, signal);
      signal.throwIfAborted();
      assertCurrent();
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens']) {
        if (usage?.[key] !== undefined) message.usage[key] = usage[key];
      }
      let call;
      try { call = parse(text); } catch {
        return { ...message, stopReason: 'error', errorMessage: 'CLI 返回了无效或未授权的工具请求，已阻止执行。' };
      }
      if (call) return { ...message, content: [call], stopReason: 'toolUse' };
      return { ...message, content: [{ type: 'text', text }], stopReason: 'stop' };
    } catch {
      const aborted = options.signal?.aborted;
      return { ...message, stopReason: aborted ? 'aborted' : 'error',
        errorMessage: aborted ? '已停止' : option.providerName + ' 未能完成回复，请检查登录状态、模型权限和 CLI 版本。' };
    }
  }
  function streamCli(...args) {
    const stream = ai.createAssistantMessageEventStream();
    void runCli(...args).then(message => {
      stream.push(['stop', 'toolUse'].includes(message.stopReason)
        ? { type: 'done', reason: message.stopReason, message }
        : { type: 'error', reason: message.stopReason, error: message });
      stream.end();
    });
    return stream;
  }
  // Keep the provider private to this binding. Pi's Models wrapper owns the
  // request span for both streaming and one-shot calls. Only the CLI authenticates.
  const models = ai.createModels();
  models.setProvider({
    id: provider, name: option.providerName, getModels: () => [model],
    auth: { apiKey: { name: option.providerName, resolve: async () => ({ auth: {} }) } },
    stream: streamCli, streamSimple: streamCli,
  });
  return { cli: true, selection, model, models, assertCurrent };
}

// Only resolve an external model while its owning submission is active.
// A model name or a persisted agent alone can never launch a CLI.
function sessionModels(models, sessions, compactions = new Map(), groupOptions) {
  return new Proxy(models, {
    get(target, key) {
      const value = target[key];
      if (key === 'getModel') return (provider, id) => {
        if (!provider.startsWith('cli:')) return target.getModel(provider, id);
        for (const binding of [...sessions.values(), ...compactions.values()]) {
          if (binding.cli && binding.model.provider === provider && binding.model.id === id) return binding.model;
        }
      };
      if (key !== 'streamSimple' && key !== 'completeSimple') {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (model, context, options) => {
        const binding = sessions.get(options?.sessionId);
        if (binding?.cli) {
          binding.assertCurrent(target, model);
          return binding.models[key](model, context, { ...options, reasoning: binding.selection.effectiveThinkingLevel });
        }
        if (model.provider.startsWith('cli:')) throw new Error('CLI 会话已结束。');
        if (!binding) return value.call(target, model, context, options);
        binding.assertCurrent(target, model);
        return value.call(target, model, context, groupOptions(binding, options));
      };
    },
  });
}

module.exports = { bindCliModel, sessionModels };
