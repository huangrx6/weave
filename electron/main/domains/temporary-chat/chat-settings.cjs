'use strict';

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { enabledRuntimeModel, getStudioModelsRuntime, modelInfo, modelInfoFor,
  splitModelRef, validateThinkingLevel } = require('../models/index.cjs');

const CHAT_DEFAULT_KEY = 'studio.chat.defaultModel.v1';
const flags = ['toolsDisabled', 'skillsDisabled', 'mcpDisabled', 'memoryDisabled', 'alwaysAsk', 'roomReadOnly'];

// Persist only explicit differences, never the tool list, a computed grant,
// or a one-turn choice. An old caller that names a model means "fixed".
function chatSettings(payload, saved) {
  const requested = payload.settings;
  if (requested !== undefined && (!requested || typeof requested !== 'object' || Array.isArray(requested))) {
    throw new Error('聊天设置无效。');
  }
  const input = requested ?? saved?.settings ?? {};
  const modelMode = (!requested && payload.modelRef) ? 'fixed'
    : input.modelMode ?? (saved?.modelRef || payload.modelRef ? 'fixed' : 'follow');
  if (!['follow', 'fixed'].includes(modelMode)) throw new Error('模型跟随方式无效。');
  const settings = { modelMode };
  for (const key of flags) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') throw new Error('聊天设置项无效。');
    // Room access defaults on for single mentions. Preserve an explicit opt-out on model changes.
    if (key === 'roomReadOnly') {
      const enabled = input[key] ?? saved?.settings?.roomReadOnly;
      if (typeof enabled === 'boolean') settings[key] = enabled;
    } else if (input[key]) settings[key] = true;
  }
  if (payload.noTools !== undefined && typeof payload.noTools !== 'boolean') throw new Error('本轮工具开关无效。');
  return settings;
}

function chatDefaultModel() {
  const value = getStudioDatabase().getSetting(CHAT_DEFAULT_KEY, {});
  return { modelRef: value?.modelRef || '', ...(value?.thinkingLevel && { thinkingLevel: value.thinkingLevel }) };
}

async function setChatDefaultModel(input) {
  const { modelRef, thinkingLevel } = input || {};
  if (typeof modelRef !== 'string') throw new Error('请选择聊天空间的默认模型。');
  if (!modelRef) {
    getStudioDatabase().deleteSetting(CHAT_DEFAULT_KEY);
  } else {
    const runtime = await getStudioModelsRuntime();
    const model = enabledRuntimeModel(runtime.models, splitModelRef(modelRef));
    if (!model) throw new Error('该模型已不可用，请重新选择。');
    if (thinkingLevel !== undefined) validateThinkingLevel(model, thinkingLevel, runtime);
    getStudioDatabase().setSetting(CHAT_DEFAULT_KEY, { modelRef, thinkingLevel });
  }
  return chatDefaultModel();
}

async function resolveModel(payload, saved, bot, { optional = false } = {}) {
  const fixed = chatSettings(payload, saved).modelMode === 'fixed';
  const explicit = fixed && (payload.modelRef || saved?.modelRef);
  if (typeof explicit === 'string' && explicit.startsWith('cli:')) {
    return require('./room-cli-model.cjs').resolveRoomCli(explicit,
      payload.thinkingLevel ?? (!payload.modelRef ? saved?.thinkingLevel : undefined));
  }
  const defaults = explicit || bot?.model ? undefined : chatDefaultModel();
  const inherited = explicit || bot?.model || defaults?.modelRef ? undefined : await modelInfo();
  const modelRef = explicit || bot?.model || defaults?.modelRef || inherited?.modelRef;
  const ref = splitModelRef(modelRef);
  const studioModels = await getStudioModelsRuntime();
  const { models } = studioModels;
  const model = ref && enabledRuntimeModel(models, ref);
  if (!model) {
    if (optional && !defaults?.modelRef) return { models, studioModels };
    throw new Error((explicit ? '会话指定的模型' : bot?.model ? bot.name + ' 的聊天模型' :
      defaults?.modelRef ? '聊天空间默认模型' : '默认模型') + '不可用，请选择一个已配置的模型。');
  }
  // A switch should resolve the new model's own effort, never the old model's.
  const level = explicit ? (payload.thinkingLevel ?? (!payload.modelRef ? saved?.thinkingLevel : undefined))
    : bot?.thinkingLevel || defaults?.thinkingLevel || inherited?.thinkingLevel;
  return { model, models, studioModels, selection: {
    ...modelInfoFor(model, undefined, level, modelRef, studioModels),
    source: explicit ? 'session' : 'default',
  } };
}

module.exports = { chatSettings, chatDefaultModel, setChatDefaultModel, resolveModel };
