'use strict';

const { readFile, realpath, stat } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { normalizeThinkingLevels, THINKING_LEVELS } = require('../../models/index.cjs');
const { profileFor, cliEnvironment } = require('./profile.cjs');
const { MODEL_SOURCES } = require('./model-sources.cjs');
const { environmentGateway, providerGateway, codexGateway, gatewayModels, selectedGateway } = require('./gateway-models.cjs');
const run = promisify(execFile);
const probes = new Map();

function isModelId(id) {
  return typeof id === 'string' && /^[\w][\w.:/@+-]{0,199}$/.test(id);
}

function modelIds(values) {
  return [...new Set(values.filter(isModelId))];
}

function codexModelOptions(text) {
  const { models } = JSON.parse(text);
  return (Array.isArray(models) ? models : [])
    .filter(m => m && m.visibility !== 'hide' && m.visibility !== 'hidden' && isModelId(m.slug))
    .map(m => {
      // The CLI adapter omits "off", so it cannot set that effort explicitly.
      const thinkingLevels = normalizeThinkingLevels(m.supported_reasoning_levels).filter(level => level !== 'off');
      const defaultThinkingLevel = normalizeThinkingLevels(m.default_reasoning_level)[0];
      return { id: m.slug, ...displayFields(m.display_name, m.context_window),
        ...(Array.isArray(m.input_modalities) && { supportsImages: m.input_modalities.includes('image') }),
        ...(Array.isArray(m.supported_reasoning_levels) && { thinkingLevels }),
        ...(thinkingLevels.includes(defaultThinkingLevel) && { defaultThinkingLevel }) };
    });
}

function displayFields(name, contextWindow, maxTokens) {
  return {
    ...(typeof name === 'string' && name.trim() && !/[\x00-\x1f]/.test(name) && { name: name.trim().slice(0, 120) }),
    ...(Number.isSafeInteger(contextWindow) && contextWindow > 0 && { contextWindow }),
    ...(Number.isSafeInteger(maxTokens) && maxTokens > 0 && { maxTokens }),
  };
}

function cliModelOptions(engine, text) {
  if (engine === 'codex') return codexModelOptions(text);
  const lines = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/);
  if (engine === 'kiro-cli') {
    const result = JSON.parse(lines.join('\n'));
    const entries = Array.isArray(result) ? result : result.models || result.availableModels;
    if (!Array.isArray(entries)) return [];
    return entries.flatMap(item => {
      const id = typeof item === 'string' ? item : item?.modelId || item?.id || item?.model_id;
      if (!isModelId(id)) return [];
      const levels = item.supportedEfforts ?? item.supported_efforts ?? item.efforts ?? item.reasoningEfforts;
      return [{ id, ...displayFields(item.name, item.contextWindow ?? item.context_window, item.maxTokens),
        ...(Array.isArray(levels) && { thinkingLevels: normalizeThinkingLevels(levels) }) }];
    });
  }
  if (engine === 'cursor-agent' || engine === 'aider') {
    return lines.flatMap(raw => {
      const line = raw.trim();
      const match = engine === 'aider' ? line.match(/^-\s+([^\s]+)(?:\s+\([^)]*\))?$/)
        : line.match(/^(?:[●*•-]\s+)?([\w./:-]+)(?:\s+[-–—]\s+(.+)|\t+(.+)|)$/);
      if (!match || !isModelId(match[1])) return [];
      if (engine === 'cursor-agent' && !match[2] && !match[3] && !match[1].includes('-') && match[1] !== 'auto') return [];
      return [{ id: match[1], ...displayFields(match[2] || match[3]) }];
    });
  }
  if (engine === 'antigravity-cli') {
    const options = [];
    const families = new Map();
    for (const line of lines) {
      const [id] = line.trim().split(/\s+/, 1);
      if (!id.includes('-') || !isModelId(id)) continue;
      const option = { id, ...displayFields(line.trim().split('\t')[1]) };
      options.push(option);
      const match = id.match(/^(.+)-(low|medium|high|xhigh|max)$/);
      if (!match) continue;
      const family = families.get(match[1]) || [];
      family.push({ option, level: match[2] });
      families.set(match[1], family);
    }
    for (const family of families.values()) {
      const thinkingModelIds = Object.fromEntries(family.map(({ level, option }) => [level, option.id]));
      for (const { option, level } of family) {
        option.defaultThinkingLevel = level;
        option.thinkingLevels = normalizeThinkingLevels(Object.keys(thinkingModelIds));
        option.thinkingModelIds = thinkingModelIds;
      }
    }
    return options;
  }
  if (engine !== 'opencode') return [];

  // "models --verbose" prints an ID line followed by one JSON object. Split
  // on ID lines so a bad object cannot swallow subsequent models. Ignore all
  // other fields, especially headers, model options and provider credentials.
  const options = [];
  let start = -1;
  function flush(end) {
    if (start < 0) return;
    const id = lines[start].trim();
    const entry = { id };
    const json = lines.slice(start + 1, end).join('\n').trim();
    if (json.startsWith('{')) {
      try {
        const m = JSON.parse(json.slice(0, json.lastIndexOf('}') + 1));
        Object.assign(entry, displayFields(m.name, m.limit?.context, m.limit?.output));
        const cap = m.capabilities;
        const reasoning = cap?.reasoning?.supported ?? cap?.reasoning;
        if (typeof reasoning === 'boolean') entry.reasoning = reasoning;
        if (typeof cap?.input?.image === 'boolean') entry.supportsImages = cap.input.image;
        if (reasoning === false) entry.thinkingLevels = [];
        else if (m.variants && typeof m.variants === 'object') {
          const variants = Array.isArray(m.variants) ? m.variants.filter(v => v?.disabled !== true).map(v => v?.id ?? v)
            : Object.keys(m.variants).filter(key => m.variants[key]?.disabled !== true);
          // Only offer names that the run adapter can send back verbatim.
          entry.thinkingLevels = normalizeThinkingLevels(variants.filter(v => v === 'none' || (v !== 'off' && THINKING_LEVELS.includes(v))));
        } else if (Array.isArray(cap?.reasoning?.effort)) {
          entry.thinkingLevels = normalizeThinkingLevels(cap.reasoning.effort);
        }
      } catch { /* The ID is still usable with the public catalog. */ }
    }
    options.push(entry);
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.includes('/') || !isModelId(line)) continue;
    flush(i);
    start = i;
  }
  flush(lines.length);
  return options;
}

// Claude Code has no native list probe here. Keep the ID accepted by --model
// (including aliases), even when the provider maps it to a different deployment.
function claudeModels(config, env = {}) {
  const value = key => config.env?.[key] ?? env[key];
  const aliases = ['OPUS', 'SONNET', 'HAIKU', 'FABLE'].map(name => 'ANTHROPIC_DEFAULT_' + name + '_MODEL');
  const variables = ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_MODEL', ...aliases, 'ANTHROPIC_CUSTOM_MODEL_OPTION'];
  const preferred = value('ANTHROPIC_MODEL') || config.model || value('ANTHROPIC_DEFAULT_MODEL');
  const picker = config.modelPicker;
  const rows = Array.isArray(picker?.options) ? picker.options : [];
  const overrides = config.modelOverrides && typeof config.modelOverrides === 'object' && !Array.isArray(config.modelOverrides)
    ? Object.keys(config.modelOverrides) : [];
  const allowed = Array.isArray(config.availableModels) ? new Set(modelIds(config.availableModels)) : undefined;
  // Use explicit selectors only. Claude itself evaluates managed policies,
  // prefix matching and deployment overrides at invocation.
  const picks = rows.map(row => row?.model);
  const ids = modelIds(picker?.replaceBuiltInOptions ? picks
    : [config.model, ...variables.map(value), ...overrides, ...picks, ...(allowed || [])])
    .filter(id => !id.includes('://') && (!allowed || allowed.has(id)));
  const labels = new Map();
  for (const key of variables) {
    const id = value(key);
    if (isModelId(id) && value(key + '_NAME')) labels.set(id, value(key + '_NAME'));
  }
  for (const row of rows) if (row?.label) labels.set(row.model, row.label);
  const cloud = ['BEDROCK', 'VERTEX', 'FOUNDRY'].some(name => /^(1|true)$/i.test(value('CLAUDE_CODE_USE_' + name)));
  const customModel = config.model && !/^(?:claude-|opus$|sonnet$|haiku$|fable$|opusplan$|default$)/i.test(config.model);
  const custom = !!(value('ANTHROPIC_BASE_URL') || variables.some(value) || cloud || customModel
    || overrides.length || rows.length || picker?.replaceBuiltInOptions || allowed);
  return { ids, custom, selectorsOnly: !!(allowed || picker?.replaceBuiltInOptions),
    defaultModel: ids.includes(preferred) ? preferred : undefined,
    options: ids.map(id => ({ id, ...displayFields(labels.get(id)) })) };
}

// Only return allowlisted model fields. CLI settings can also contain credentials,
// so never project the full settings object, environment or parse errors.
function configuredModelIds(engine, text) {
  if (engine === 'codex') {
    const top = text.split(/^\s*\[/m, 1)[0];
    return modelIds([top.match(/^\s*model\s*=\s*["']([^"']+)["']/m)?.[1]]);
  }
  if (engine === 'kimi-cli') {
    const aliases = [...text.matchAll(/^\s*\[models\.(?:"([^"]+)"|'([^']+)'|([\w-]+))\]\s*(?:#.*)?$/gm)];
    return modelIds([text.match(/^default_model\s*=\s*["']([^"']+)["']/m)?.[1],
      ...aliases.map(match => match[1] || match[2] || match[3])]);
  }
  const config = JSON.parse(text);
  if (engine === 'codebuddy-cli') return modelIds(config.availableModels?.length
    ? config.availableModels : (config.models || []).map(item => item?.id));
  if (engine === 'factory-droid') return modelIds([config.model, ...(config.customModels || []).map(item => item?.id)]);
  if (engine === 'copilot-cli') return modelIds([config.model]);
  if (engine === 'claude-code') return claudeModels(config).ids;
  if (engine === 'gemini-cli') return modelIds([config.model?.name]);
  if (engine === 'qwen-code') {
    const providers = Object.values(config.modelProviders || {}).filter(Array.isArray).flat();
    return modelIds([config.model?.name, ...providers.map(m => m?.id)]);
  }
  if (engine === 'opencode') {
    const ids = Object.entries(config.provider || {}).flatMap(([provider, value]) =>
      Object.keys(value?.models || {}).map(model => provider + '/' + model));
    return modelIds([config.model, config.small_model, ...ids]);
  }
  return [];
}

async function readCatalog(file) {
  // A custom CLI config directory must not point into the legacy Pi profile.
  const legacy = path.resolve(os.homedir(), '.pi') + path.sep;
  if (path.resolve(file).startsWith(legacy)) return '';
  const resolved = await realpath(file);
  if (resolved.startsWith(legacy)) return '';
  return readFile(resolved, 'utf8');
}

async function localModels(engine, profile, env) {
  if (engine === 'claude-code' || engine === 'gemini-cli' || engine === 'codex') {
    let config = {};
    if (profile?.file) {
      try {
        const text = await readCatalog(path.join(profile.directory, profile.file));
        config = engine === 'codex' ? require('smol-toml').parse(text) : JSON.parse(text);
        if (!config || typeof config !== 'object' || Array.isArray(config)) return { unavailable: true };
      } catch (error) {
        if (error.code !== 'ENOENT') return { unavailable: true };
      }
    }
    if (engine === 'codex') {
      const gateway = codexGateway(config, env);
      const ids = modelIds([config.model]);
      return { ids, defaultModel: ids[0], gateway, custom: !!gateway };
    }
    if (engine === 'claude-code') return { ...claudeModels(config, env), gateway: environmentGateway(engine, env, config) };
    const ids = modelIds([env.GEMINI_MODEL, config.model?.name]);
    return { ids, defaultModel: ids[0], custom: !!(env.GOOGLE_GEMINI_BASE_URL || env.GOOGLE_VERTEX_BASE_URL || env.GEMINI_MODEL) };
  }
  if (!profile?.file) return {};
  try {
    const text = await readCatalog(path.join(profile.directory, profile.file));
    const ids = configuredModelIds(engine, text);
    if (engine === 'kimi-cli') {
      const config = require('smol-toml').parse(text);
      const gateway = providerGateway(engine, config, env);
      return { ids, gateway, defaultModel: ids.includes(config.default_model) ? config.default_model : undefined };
    }
    const config = JSON.parse(text);
    const preferred = config?.model?.name || config?.model;
    const options = [];
    const entries = engine === 'codebuddy-cli' ? config.models : engine === 'factory-droid' ? config.customModels
      : engine === 'qwen-code' ? Object.values(config.modelProviders || {}).flat() : [];
    for (const item of Array.isArray(entries) ? entries : []) {
      if (!ids.includes(item?.id)) continue;
      options.push({ id: item.id, ...displayFields(item.name || item.displayName, item.maxInputTokens, item.maxOutputTokens),
        ...(typeof item.supportsImages === 'boolean' && { supportsImages: item.supportsImages }) });
    }
    return { ids, options, gateway: providerGateway(engine, config, env), defaultModel: ids.includes(preferred) ? preferred : undefined };
  } catch {
    return {};
  }
}

// Reuse the probe when switching between an agent and its underlying CLI.
// Never cache a failed probe here.
async function probeModels(engine, binaryPath, env = process.env, { force = false, version } = {}) {
  const args = MODEL_SOURCES.get(engine)?.list;
  if (!args) return [];
  const file = await stat(binaryPath);
  const key = JSON.stringify([engine, binaryPath, version, file.mtimeMs, file.size, file.ino,
    env.HOME, env.CODEX_HOME, env.XDG_CONFIG_HOME, env.OPENCODE_CONFIG]);
  const cached = probes.get(key);
  if (!force && cached && cached.until > Date.now()) return cached.promise;
  const invoke = async args => {
    const { stdout } = await run(binaryPath, args, {
      timeout: engine === 'antigravity-cli' ? 15000 : force ? 10000 : 6000, maxBuffer: 8 * 1024 * 1024,
      windowsHide: true, cwd: os.homedir(), env: { ...env, NO_COLOR: '1' },
    });
    return cliModelOptions(engine, stdout);
  };
  const promise = (async () => {
    if (engine === 'opencode') {
      try {
        // Studio refreshes models.dev separately. Asking OpenCode to do the same
        // can block its otherwise local list on the network.
        const options = await invoke(args);
        if (options.length) return options;
      } catch (err) {
        if (err.killed) throw err;
      }
    }
    return invoke(engine === 'opencode' ? ['models'] : args);
  })();
  if (probes.size >= 8) probes.delete(probes.keys().next().value);
  probes.set(key, { until: Date.now() + 30000, promise });
  try {
    const result = await promise;
    if (!result.length && probes.get(key)?.promise === promise) probes.delete(key);
    return result;
  } catch (err) {
    if (probes.get(key)?.promise === promise) probes.delete(key);
    throw err;
  }
}

async function gatewayOptions(engine, gateway, local, force) {
  const configured = new Map(local.options?.map(item => [item.id, item]));
  const selectors = local.selectorsOnly && new Set(local.ids);
  const levels = MODEL_SOURCES.get(engine).effort && require('./catalog.cjs').getEngineSpec(engine).reasoningLevels;
  const options = [];
  const rows = await gatewayModels(engine, gateway, force);
  const aliases = gateway.aliases || local.gateway?.aliases;
  const candidates = aliases ? rows.flatMap(row => (aliases.get(row.id) || []).map(id => ({ ...row, id, name: id }))) : rows;
  for (const item of candidates) {
    if (!isModelId(item.id) || item.id.includes('://') || (selectors && !selectors.has(item.id))) continue;
    const name = configured.get(item.id)?.name || item.name;
    const thinkingLevels = levels && item.thinkingLevels?.filter(level => levels.includes(level));
    options.push({ id: item.id, ...displayFields(name, item.contextWindow, item.maxTokens),
      ...(typeof item.reasoning === 'boolean' && { reasoning: item.reasoning }),
      ...(typeof item.supportsImages === 'boolean' && { supportsImages: item.supportsImages }),
      ...(thinkingLevels?.length && { thinkingLevels }) });
  }
  return options;
}

async function discoverEngineModels(engine, discover, force = false, preference = {}) {
  const source = MODEL_SOURCES.get(engine);
  const probeConfig = source?.providers || source?.list;
  let profile;
  let local = {};
  const options = new Map();
  let unavailable = false;
  let gateway;
  let live = false;
  try {
    if (probeConfig) {
      const { probe, env = process.env } = await discover();
      profile = profileFor(probe || { id: engine }, env);
      if (source.providers) local = await localModels(engine, profile, env);
      gateway = await selectedGateway(engine, preference, probe, local, env);
      const canProbe = !local.unavailable && preference.enabled !== false && probe?.available && probe.binaryPath;
      if (canProbe && gateway && !gateway.blocked) {
        const entries = await gatewayOptions(engine, gateway, local, force);
        for (const option of entries) options.set(option.id, option);
        live = !!options.size;
      } else if (canProbe && !gateway && source.list) {
        const entries = await probeModels(engine, probe.binaryPath, cliEnvironment(probe, env), { force, version: probe.version });
        for (const option of entries) options.set(option.id, option);
        live = !!options.size;
      }
      unavailable = !!local.unavailable || (!gateway && !!source.list && !options.size);
    }
  } catch {
    unavailable = true;
  }
  if (engine === 'codex' && profile && !gateway && !preference.connection?.baseUrl && !local.unavailable && !options.size && !local.ids?.length) {
    try {
      const cache = path.join(profile.directory, 'models_cache.json');
      for (const option of codexModelOptions(await readCatalog(cache))) options.set(option.id, option);
    } catch { /* No cached catalog on a new installation. */ }
  }
  const ids = modelIds(live ? [...options.keys()] : [...(local.ids || []), ...options.keys()]);
  const result = { ids, options, configuredOptions: local.options || [], restricted: !!probeConfig,
    defaultModel: local.defaultModel, custom: !!local.custom || !!gateway, live, unavailable };
  // Keep provider arguments out of the model projection and do not retain the key.
  if (engine === 'codex' && (gateway || preference.connection?.baseUrl)) {
    Object.defineProperty(result, 'codexArgs', { value: gateway?.args || [] });
  }
  return result;
}

module.exports = { discoverEngineModels, probeModels, codexModelOptions, cliModelOptions, configuredModelIds, isModelId, modelIds };
