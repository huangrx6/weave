'use strict';

const { createHash } = require('node:crypto');
const { fetchGatewayModels } = require('../../models/index.cjs');

const cache = new Map();
const lifetime = 30_000;

function endpoint(value) {
  if (typeof value !== 'string' || /[\x00-\x20\\?#]/.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.hostname.endsWith('.invalid') || (url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '[::1]', '127.0.0.1'].includes(url.hostname)))) return;
  return url.href.replace(/\/+$/, '');
}

function listUrls(route) {
  const base = endpoint(route.baseUrl);
  if (!base) return [];
  if (/\/models$/i.test(base)) return [base];
  if (/\/v\d+(?:beta\d*|alpha\d*)?$/i.test(base)) return [base + '/models'];
  const urls = [base + '/v1/models', base + '/models'];
  if (route.api === 'google') urls.splice(1, 0, base + '/v1beta/models');
  // DeepSeek publishes its model list on the same origin as its Claude adapter.
  if (base === 'https://api.deepseek.com/anthropic') urls.push('https://api.deepseek.com/v1/models');
  return urls;
}

// The endpoint and its auth must come from the same source. In particular a
// settings.json containing only a URL cannot capture a login-shell API key.
function environmentGateway(engine, env, settings = {}) {
  if (engine === 'claude-code') {
    const source = settings.env?.ANTHROPIC_BASE_URL ? settings.env : env;
    if (!source.ANTHROPIC_BASE_URL) return;
    return { baseUrl: source.ANTHROPIC_BASE_URL, api: 'anthropic',
      bearer: !!source.ANTHROPIC_AUTH_TOKEN, secret: source.ANTHROPIC_AUTH_TOKEN || source.ANTHROPIC_API_KEY };
  }
  if (engine === 'gemini-cli') {
    if (env.GOOGLE_VERTEX_BASE_URL) return { baseUrl: env.GOOGLE_VERTEX_BASE_URL, api: 'google', secret: env.GOOGLE_API_KEY };
    if (env.GOOGLE_GEMINI_BASE_URL) return { baseUrl: env.GOOGLE_GEMINI_BASE_URL, api: 'google', secret: env.GEMINI_API_KEY };
  }
  if (engine === 'qwen-code' && env.OPENAI_BASE_URL) return { baseUrl: env.OPENAI_BASE_URL, secret: env.OPENAI_API_KEY };
  if (engine === 'kimi-cli' && env.KIMI_BASE_URL) return { baseUrl: env.KIMI_BASE_URL, secret: env.KIMI_API_KEY };
}

// Some CLIs take a local alias, not an arbitrary upstream ID. Only query the
// selected route. Never fan out credentials to every provider in a config.
function providerGateway(engine, config, env) {
  if (engine === 'qwen-code') {
    const auth = config.security?.auth;
    const provider = auth?.selectedType || 'openai';
    const models = config.modelProviders?.[provider];
    const selected = Array.isArray(models) && models.find(m => m?.id === config.model?.name);
    if (selected?.baseUrl) {
      const secret = typeof selected.envKey === 'string' && /^[A-Z][A-Z0-9_]*(KEY|TOKEN)$/.test(selected.envKey)
        ? env[selected.envKey] : undefined;
      return { baseUrl: selected.baseUrl, secret, api: provider === 'gemini' ? 'google' : provider };
    }
    return environmentGateway(engine, env) || (auth?.baseUrl && { baseUrl: auth.baseUrl, secret: auth.apiKey });
  }
  if (engine === 'kimi-cli') {
    const selected = config.models?.[config.default_model]?.provider;
    const provider = config.providers?.[selected];
    const gateway = environmentGateway(engine, env) || (provider?.base_url && {
      baseUrl: provider.base_url, secret: provider.api_key, api: provider.type === 'gemini' ? 'google' : provider.type,
    });
    if (!gateway || !selected) return gateway;
    const aliases = new Map();
    for (const [name, model] of Object.entries(config.models)) {
      if (model?.provider !== selected || typeof model.model !== 'string') continue;
      const names = aliases.get(model.model) || [];
      names.push(name);
      aliases.set(model.model, names);
    }
    return { ...gateway, aliases };
  }
}

// Preserve just the selected Responses provider under --ignore-user-config.
// Do not forward arbitrary headers, hooks, commands, auth.json or token values.
function codexGateway(config, env) {
  const id = config.model_provider;
  const provider = id && id !== 'openai' ? config.model_providers?.[id] : undefined;
  const baseUrl = provider?.base_url || (!id || id === 'openai') && (config.openai_base_url || env.OPENAI_BASE_URL);
  if (!baseUrl) return id && id !== 'openai' ? { blocked: true } : undefined;
  const key = provider?.env_key || (!provider && !config.openai_base_url && env.OPENAI_API_KEY ? 'OPENAI_API_KEY' : '');
  if (!endpoint(baseUrl) || provider?.requires_openai_auth || provider?.experimental_bearer_token ||
      provider?.http_headers || provider?.env_http_headers || provider?.query_params ||
      (provider?.wire_api && provider.wire_api !== 'responses') ||
      (key && !/^[A-Z][A-Z0-9_]{0,95}(?:KEY|TOKEN)$/.test(key))) return { blocked: true };
  return { baseUrl, secret: key ? env[key] : undefined, args: codexArguments(baseUrl, key) };
}

function codexArguments(baseUrl, key) {
  const args = ['-c', 'model_provider="weave_gateway"', '-c', 'model_providers.weave_gateway.name="Weave gateway"',
    '-c', 'model_providers.weave_gateway.base_url=' + JSON.stringify(baseUrl),
    '-c', 'model_providers.weave_gateway.wire_api="responses"'];
  if (key) args.push('-c', 'model_providers.weave_gateway.env_key=' + JSON.stringify(key));
  return args;
}

async function selectedGateway(engine, preference, probe, local, env) {
  if (!preference.connection) return local.gateway || environmentGateway(engine, env);
  // An explicitly selected default connection takes precedence over inherited
  // environment variables. Never send a vault key to a native config URL.
  if (!preference.connection.baseUrl) return;
  if (!probe?.available || !probe.binaryPath || preference.enabled === false) return { blocked: true };
  const { boundConnection } = require('./connection.cjs');
  const connection = await boundConnection({ id: engine }, {}, probe);
  if (connection?.baseUrl !== preference.connection.baseUrl) return { blocked: true };
  return { baseUrl: connection.baseUrl, secret: connection.value,
    api: engine === 'claude-code' ? 'anthropic' : engine === 'gemini-cli' ? 'google' : 'openai',
    ...(engine === 'codex' && { args: codexArguments(connection.baseUrl, connection.key) }) };
}

async function fetchList(route, urls) {
  const secret = route.secret;
  const headers = { Accept: 'application/json' };
  if (route.api === 'anthropic') headers['anthropic-version'] = '2023-06-01';
  if (secret) {
    if (typeof secret !== 'string' || /[\r\n]/.test(secret)) return [];
    if (route.api === 'anthropic' && !route.bearer) headers['x-api-key'] = secret;
    else if (route.api === 'google') headers['x-goog-api-key'] = secret;
    else headers.Authorization = 'Bearer ' + secret;
  }
  const signal = AbortSignal.timeout(5000);
  for (const url of urls) {
    const { status, models } = await fetchGatewayModels(url, { headers, secret, signal });
    if (!status) return models;
    if (![404, 405, 501].includes(status)) break;
  }
  return [];
}

async function gatewayModels(engine, route, force) {
  const urls = listUrls(route);
  if (!urls.length) return [];
  // Keys, addresses and response bodies never enter logs, disk or the renderer.
  const key = createHash('sha256').update(JSON.stringify([engine, urls, route.api, route.bearer, route.secret])).digest('hex');
  const previous = cache.get(key);
  if (previous && (previous.pending || (!force && previous.until > Date.now()))) return previous.promise;
  const entry = { pending: true, promise: fetchList(route, urls).catch(() => []) };
  if (cache.size >= 32) cache.delete(cache.keys().next().value);
  cache.set(key, entry);
  const rows = await entry.promise;
  entry.pending = false;
  entry.until = Date.now() + lifetime;
  if (!rows.length && cache.get(key) === entry) cache.delete(key);
  return rows;
}

module.exports = { gatewayModels, environmentGateway, providerGateway, codexGateway, selectedGateway };
