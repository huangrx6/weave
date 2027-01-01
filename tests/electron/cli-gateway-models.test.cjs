'use strict';

require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { discoverEngineModels } = require('../../electron/main/domains/team/engines/model-options.cjs');
const { engineModelCatalog } = require('../../electron/main/domains/team/engines/model-catalog.cjs');
const { gatewayModels } = require('../../electron/main/domains/team/engines/gateway-models.cjs');

const home = process.env.PI_STUDIO_USER_DATA;
const token = 'private-credential';
const profile = engine => ({ id: engine, binaryPath: process.execPath, available: true });
const discover = (engine, env, force = false, preference) => discoverEngineModels(engine, () =>
  ({ probe: profile(engine), env: { HOME: home, ...env } }), force, preference);

async function gateway(t, reply) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req);
    res.setHeader('Content-Type', 'application/json');
    const result = reply(req, res, requests.length);
    if (!res.writableEnded) res.end(JSON.stringify(result));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { requests, url: 'http://127.0.0.1:' + server.address().port };
}

test('gateway list wins over saved defaults, follows cursor only on the same endpoint and filters unsafe rows', async t => {
  const { url, requests } = await gateway(t, req => req.url.includes('?') ? { data: [{ id: 'v/b' }] }
    : { data: [{ id: 'v/a', display_name: 'Model A', context_window: 4000, reasoning_levels: ['high', 'low'] },
      { id: 'v/a' }, { id: 'bad id' }, { id: 'hidden', visibility: 'hide' }, { id: 'embed', type: 'embedding' },
      { id: 'https://invalid.test' }, { id: '--flag' }], has_more: true, last_id: 'v/a' });
  const engine = 'claude-code';
  const result = await discover(engine, { ANTHROPIC_BASE_URL: url + '/tenant/v1/', ANTHROPIC_AUTH_TOKEN: token, ANTHROPIC_MODEL: 'old' });
  assert.deepEqual(requests.map(req => req.url), ['/tenant/v1/models', '/tenant/v1/models?after_id=v%2Fa']);
  assert.equal(requests[0].headers.authorization, 'Bearer ' + token);
  assert.equal(requests[0].headers['x-api-key'], undefined);
  const catalog = engineModelCatalog(engine, result, ['saved'], { defaultModel: 'stale' });
  assert.deepEqual(catalog.models.map(m => m.id), ['v/a', 'v/b']);
  assert.equal(catalog.defaultModel, '');
  assert.equal(catalog.models[0].contextWindow, 4000);
  assert.deepEqual(catalog.models[0].thinkingLevels, ['low', 'high']);
  assert.equal(catalog.models[1].thinkingLevels, undefined);
  assert.doesNotMatch(JSON.stringify(catalog), /private-credential|127\.0\.0\.1/);
});

test('coalesces reads, isolates keys, refreshes and falls back to configuration without retaining stale rows', async t => {
  const { url, requests } = await gateway(t, (_req, res, n) => {
    if (n === 3) { res.statusCode = 401; return { error: { message: token } }; }
    return { data: [{ id: 'm-' + n }] };
  });
  const query = (secret, force) => discover('claude-code',
    { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: secret, ANTHROPIC_MODEL: 'local' }, force);
  const first = await Promise.all([query(token), query(token)]);
  assert.ok(first.every(item => item.ids[0] === 'm-1'));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers['x-api-key'], token);
  assert.deepEqual((await query(token)).ids, ['m-1']);
  assert.deepEqual((await query('other-key')).ids, ['m-2']);
  const failed = await query(token, true);
  assert.deepEqual(failed.ids, ['local']);
  assert.equal(failed.live, false);
  assert.deepEqual((await query(token)).ids, ['m-4']);
});

test('Claude profile cannot capture shell credentials and local model restrictions survive gateway discovery', async t => {
  const { url, requests } = await gateway(t, () => ({ data: ['one', 'two'] }));
  const dir = fs.mkdtempSync(path.join(home, 'claude-'));
  const list = async allowed => {
    fs.writeFileSync(path.join(dir,'settings.json'), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: url }, availableModels: allowed, modelPicker: { options: [{ model: 'two', label: 'Second' }] },
    }));
    return discover('claude-code', { CLAUDE_CONFIG_DIR: dir, ANTHROPIC_API_KEY: token });
  };
  const result = await list(['two']);
  assert.deepEqual(result.ids, ['two']);
  assert.equal(result.options.get('two').name, 'Second');
  assert.equal(requests[0].headers['x-api-key'], undefined);
  assert.deepEqual((await list([])).ids, []);
});

test('Gemini and OpenAI adapters keep the route prefix, version, auth scheme and chat modality', async t => {
  const { url, requests } = await gateway(t, (req,res) => {
    if (req.url === '/google/v1/models') { res.statusCode = 404; return {}; }
    if (req.url === '/google/v1beta/models') return { models: [
      { name: 'models/chat', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] },
    ] };
    return { data: ['other/chat'] };
  });
  const result = await discover('gemini-cli', { GEMINI_API_KEY: token, GOOGLE_GEMINI_BASE_URL: url + '/google' });
  assert.deepEqual(result.ids, ['chat']);
  assert.equal(requests[1].headers['x-goog-api-key'], token);
  assert.equal(requests[1].headers.authorization, undefined);
  for (const [id, prefix] of [['qwen-code', 'OPENAI'], ['kimi-cli', 'KIMI']]) {
    const models = await discover(id, { [prefix + '_BASE_URL']: url + '/api/v1', [prefix + '_API_KEY']: token });
    assert.deepEqual(models.ids, ['other/chat']);
    assert.equal(requests.at(-1).url, '/api/v1/models');
    assert.equal(requests.at(-1).headers.authorization, 'Bearer ' + token);
  }
});

test('Codex reads only the active provider and forwards no secret, hooks or unrelated settings', async t => {
  const { url, requests } = await gateway(t, () => ({ data: ['real'] }));
  const dir = fs.mkdtempSync(path.join(home, 'codex-'));
  fs.writeFileSync(path.join(dir, 'config.toml'), [
    'model_provider = "selected"', 'model = "fallback"', '[model_providers.other]', 'base_url = "https://unused.invalid"',
    '[model_providers.selected]', 'base_url = "' + url + '/v1"', 'env_key = "VENDOR_KEY"', 'wire_api = "responses"',
    '[mcp_servers.other]', 'command = "never"',
  ].join('\n'));
  const result = await discover('codex', { CODEX_HOME: dir, VENDOR_KEY: token });
  assert.deepEqual(result.ids, ['real']);
  assert.equal(requests[0].headers.authorization, 'Bearer ' + token);
  assert.match(result.codexArgs.join(' '), /VENDOR_KEY/);
  assert.doesNotMatch(JSON.stringify(result), /unused|never|private-credential/);
});

test('rejects redirects, embedded credentials, arbitrary HTTP hosts, false successes, oversize and key echoes', async t => {
  const { url, requests } = await gateway(t, (req,res) => {
    if (req.url.startsWith('/redirect/')) { res.writeHead(302, { Location: '/leak' }); return {}; }
    if (req.url.startsWith('/big/')) { res.setHeader('Content-Length', 2100000); return {}; }
    if (req.url.startsWith('/echo/')) return { data: [{ id: 'model', name: token }] };
    if (req.url.startsWith('/broken/')) return res.end('<html>');
    return { success: false, data: ['not-valid'] };
  });
  for (const baseUrl of ['http://gateway.test', 'file:///tmp', url + '?key=value', url.replace('://', '://u:p@'),
    ...['redirect', 'big', 'echo', 'broken', 'failure'].map(p => url + '/' + p)]) {
    assert.deepEqual(await gatewayModels('test', { baseUrl, secret: token }), []);
  }
  assert.equal(requests.length, 5);
  assert.equal(requests.some(r => r.url === '/leak'), false);
});

test('a Weave endpoint and key stay bound to the same local engine at listing and invocation', async t => {
  require('./helpers/electron-safe-storage.cjs').installElectronSafeStorage(t);
  const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const { saveTeamSettings } = require('../../electron/main/domains/team/team-store.cjs');
  const { connectionTarget } = require('../../electron/main/domains/team/engines/setup-policy.cjs');
  const { conversationConnection } = require('../../electron/main/domains/team/engines/connection.cjs');
  t.after(closeStudioDatabase);
  await getStudioDatabase().writeSecretValueAsync('GATEWAY_TEST_KEY', token);
  const { url, requests } = await gateway(t, () => ({ data: ['live'] }));
  for (const [engine, key, address, header] of [
    ['claude-code', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'x-api-key'],
    ['codex', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'authorization'],
    ['gemini-cli', 'GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'x-goog-api-key'],
    ['qwen-code', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'authorization'],
    ['kimi-cli', 'KIMI_API_KEY', 'KIMI_BASE_URL', 'authorization'],
  ]) {
    const probe = profile(engine);
    const connection = { target: connectionTarget(probe), key, secretName: 'GATEWAY_TEST_KEY', baseUrl: url };
    const pref = saveTeamSettings({ engines: { [engine]: { enabled: true, connection } } }).engines[engine];
    const inherited = { [address]: url + '/wrong', [key]: 'wrong-credential' };
    const found = await discover(engine, inherited, true, pref);
    assert.deepEqual(found.ids, ['live']);
    assert.equal(requests.at(-1).url, '/v1/models');
    assert.equal(requests.at(-1).headers[header], header === 'authorization' ? 'Bearer ' + token : token);
    const { env } = await conversationConnection({ id: engine }, {}, inherited, probe);
    assert.equal(env[key], token);
    assert.equal(env[address], url);
    if (engine === 'codex') assert.ok(found.codexArgs.some(item => item.includes('CODEX_API_KEY')));
    assert.doesNotMatch(JSON.stringify(found), /127\.0\.0\.1|private-credential/);
    const before = requests.length;
    const other = await discoverEngineModels(engine, () => ({ probe: { ...probe, binaryPath: __filename },
      env: { HOME: home, ...inherited } }), true, pref);
    assert.equal(other.live, false);
    assert.equal(requests.length, before);
  }
});

test('a stalled response body times out and leaves a usable configured model', { timeout: 15000 }, async t => {
  const server = http.createServer((_req, res) => res.write('{"data":['));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const result = await discover('claude-code', { ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.address().port, ANTHROPIC_MODEL: 'local' });
  assert.equal(result.live, false);
  assert.deepEqual(result.ids, ['local']);
});

test('only the active Qwen or Kimi provider is queried, Kimi selectors use local aliases', async t => {
  const { requests, url } = await gateway(t, () => ({ data: ['vendor/chat', 'vendor/unknown'] }));
  const dir = fs.mkdtempSync(path.join(home, 'providers-'));
  fs.mkdirSync(path.join(dir, '.qwen'));
  fs.writeFileSync(path.join(dir, '.qwen', 'settings.json'), JSON.stringify({
    model: { name: 'vendor/chat' }, modelProviders: { openai: [
      { id: 'vendor/old', baseUrl: url + '/wrong' },
      { id: 'vendor/chat', baseUrl: url + '/selected/v1', envKey: 'VENDOR_API_KEY' },
    ] },
  }));
  const qwen = await discover('qwen-code', { HOME: dir, VENDOR_API_KEY: token });
  assert.deepEqual(qwen.ids, ['vendor/chat', 'vendor/unknown']);
  fs.writeFileSync(path.join(dir, 'config.toml'), [
    'default_model = "work"', '[providers.work]', 'type = "openai"', 'base_url = "' + url + '/selected/v1"',
    'api_key = "' + token + '"', '[models.work]', 'model = "vendor/chat"', 'provider = "work"',
    '[models.other]', 'model = "vendor/chat"', 'provider = "other"',
  ].join('\n'));
  const kimi = await discover('kimi-cli', { KIMI_SHARE_DIR: dir });
  assert.equal(kimi.live, true);
  assert.deepEqual(kimi.ids, ['work']);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(req => req.url === '/selected/v1/models' && req.headers.authorization === 'Bearer ' + token));
  assert.doesNotMatch(JSON.stringify([kimi,qwen]), /private-credential/);
});
