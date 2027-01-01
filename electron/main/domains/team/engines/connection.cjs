'use strict';

const { recipes, connectionTarget, normalizeConnection } = require('./setup-policy.cjs');
const { createSecretRedactor, resolveProviderCredential } = require('../../secrets/index.cjs');
const { getStudioDatabase } = require('../../../core/studio-db.cjs');

// Main process only. A gateway probe must pass the same binary binding checks
// as a conversation, and can use only the endpoint saved with the secret.
async function boundConnection(spec, bot, probe) {
  const pref = require('../team-store.cjs').getTeamSettings().engines[spec.id];
  if (!pref?.connection) return;
  const custom = bot.customEngine;
  if (pref.binaryOverride || custom?.binaryPath || custom?.args?.length || Object.keys(custom?.env || {}).length
    || (bot.executionHostId && bot.executionHostId !== 'local')) {
    throw new Error('引擎密钥仅适用于本机默认程序，请先移除自定义路径、参数或环境变量');
  }
  if (pref.connection.target !== connectionTarget(probe)) throw new Error('引擎程序来源已变化，请重新绑定密钥');
  const { key, secretName, baseUrl } = normalizeConnection(spec.id, pref.connection);
  const credential = await resolveProviderCredential({ type: 'api_key', secretName }, getStudioDatabase());
  return { key, secretName, baseUrl, value: credential.key };
}

async function conversationConnection(spec, bot, env, probe) {
  const connection = await boundConnection(spec, bot, probe);
  if (!connection) return { env };
  const { key, secretName, baseUrl, value } = connection;
  const next = { ...env, [key]: value };
  const endpoint = recipes.get(spec.id).endpoint;
  if (endpoint) {
    delete next[endpoint];
    if (baseUrl) next[endpoint] = baseUrl;
  }
  if (spec.id === 'claude-code') {
    delete next.ANTHROPIC_AUTH_TOKEN;
    delete next.CLAUDE_CODE_OAUTH_TOKEN;
  }
  if (spec.id === 'gemini-cli' && baseUrl) {
    delete next.GOOGLE_VERTEX_BASE_URL;
    delete next.GOOGLE_GENAI_USE_VERTEXAI;
    delete next.GOOGLE_API_KEY;
  }
  return { env: next, redactor: createSecretRedactor({ [secretName]: value }) };
}

module.exports = { conversationConnection, boundConnection };
