const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRegistry } = require('@earendil-works/pi-durable');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');

installElectronSafeStorage({ after });

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-mcp-reload-'));
process.env.PI_STUDIO_USER_DATA = path.join(temporary, 'user-data');
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');
process.env.PI_STUDIO_MCP_LEAK_FIXTURE = 'must-not-reach-child';

const {
  closeStudioDatabase,
  getStudioDatabase,
} = require('../../electron/main/core/studio-db.cjs');
const { composerCapabilityCatalog, resolveCapabilityReferences } = require('../../electron/main/runtime/composer-capabilities.cjs');
const {
  __test,
  closeMcpRuntime,
  mcpSnapshot,
  refreshMcpForSecret,
  reloadMcpServers,
  testMcpConnection,
  toolName,
  waitForMcpRequest,
} = require('../../electron/main/domains/mcp/index.cjs');

const serverFile = path.join(temporary, 'mcp-server.mjs');
fs.writeFileSync(serverFile, String.raw`
import readline from 'node:readline';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

if (process.env.GATE) {
  while (!fs.existsSync(process.env.GATE)) await sleep(25);
}
if (process.env.RETRY_MARKER && !fs.existsSync(process.env.RETRY_MARKER)) {
  fs.writeFileSync(process.env.RETRY_MARKER, 'started');
  process.exit(1);
}

if (process.argv.includes('-slim')) {
  process.stderr.write('Unknown arguments: -slim\n');
  process.exit(2);
}

let listCount = 0;
let announced = false;

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'reload-fixture', version: '1.0.0' },
        instructions: process.env.VAULT_TEST
          ? (process.env.VAULT_TEST.startsWith('rotated') ? 'new ' : 'initial ') + process.env.VAULT_TEST
          : 'MCP reload fixture.',
      },
    });
    return;
  }
  if (message.method === 'tools/list') {
    listCount += 1;
    const name = listCount === 1 ? 'old_tool' : 'new_tool';
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        tools: [{
          name,
          description: name + ' description',
          inputSchema: { type: 'object', properties: {} },
        }],
      },
    });
    if (!announced) {
      announced = true;
      setTimeout(() => send({
        jsonrpc: '2.0',
        method: 'notifications/tools/list_changed',
        params: {},
      }), 300).unref();
    }
    return;
  }
  if (message.id !== undefined) {
    send({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: 'Method not found' },
    });
  }
});

process.stderr.write('fixture token ' + (process.env.TOKEN || '') + '\n');
process.stderr.write('fixture private env ' + (process.env.PI_STUDIO_MCP_LEAK_FIXTURE || 'missing') + '\n');
input.on('close', () => process.exit(0));
`);

getStudioDatabase().upsertMcpServer({
  name: 'reload',
  transport: 'stdio',
  command: process.execPath,
  args: [serverFile],
  cwd: temporary,
  url: '',
  description: 'Runtime reload fixture',
  env: { TOKEN: 'mcp-reload-secret' },
  headers: {},
  exposure: 'deferred',
  toolExposure: {},
  timeoutSeconds: 5,
  enabled: true,
});

after(async () => {
  await closeMcpRuntime();
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

function deferredNames() {
  return mcpSnapshot().tools
    .filter((tool) => tool.exposure === 'deferred')
    .map((tool) => tool.name);
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`Timed out waiting for ${label}`);
}

async function within(promise, timeoutMs, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

test('MCP tools/list_changed refreshes only the connected catalog and clears stale errors', async () => {
  const runtime = { registry: createRegistry() };
  await reloadMcpServers(runtime);

  assert.deepEqual(deferredNames(), [
    toolName('reload', 'old_tool'),
  ]);
  const catalog = () => composerCapabilityCatalog(temporary, {
    tools: runtime.registry.snapshot().tools().map(entry => entry.tool),
  }, { skills: [] });
  const service = catalog().find(row => row.option.type === 'mcp-server').option;
  assert.deepEqual(service, { type: 'mcp-server', id: JSON.stringify(['', 'reload']), name: 'reload',
    server: 'reload', description: 'Runtime reload fixture', source: '个人配置', methodCount: 1 });
  const serviceToken = '$[mcp-server:' + encodeURIComponent(service.id) + '|reload]';
  assert.match(resolveCapabilityReferences(serviceToken, catalog).context, /mcp__reload__old_tool/);
  await waitFor(
    () => deferredNames().includes(toolName('reload', 'new_tool')),
    'the changed MCP tool catalog',
  );
  assert.deepEqual(deferredNames(), [
    toolName('reload', 'new_tool'),
  ]);
  assert.deepEqual(mcpSnapshot().errors, []);
  const refreshed = resolveCapabilityReferences(serviceToken, catalog);
  assert.equal(refreshed.display, serviceToken);
  assert.match(refreshed.context, /mcp__reload__new_tool/);
  assert.match(refreshed.context, /tool_search/);
  assert.doesNotMatch(refreshed.context, /old_tool/);
  const methodOption = catalog().find(row => row.option.type === 'mcp').option;
  assert.equal(methodOption.serverId, service.id);
  assert.equal(methodOption.id, JSON.stringify(['', 'reload', 'new_tool']));
  assert.throws(() => resolveCapabilityReferences(serviceToken, () =>
    composerCapabilityCatalog(temporary, { tools: [] }, { skills: [] })), /MCP 服务当前不可用/);

  const server = mcpSnapshot().servers.find((item) => item.name === 'reload');
  assert.match(server.stderr, /fixture token/);
  assert.doesNotMatch(server.stderr, /mcp-reload-secret/);
  assert.match(server.stderr, /\[redacted\]/);
  assert.doesNotMatch(server.stderr, /must-not-reach-child/);
  assert.match(server.stderr, /fixture private env missing/);

  const method = toolName('reload', 'new_tool');
  const registered = () => runtime.registry.snapshot().tools().some(({ tool }) => tool.name === method);
  assert.equal(registered(), true);
  getStudioDatabase().setMcpMethodEnabled('reload', 'new_tool', false);
  await reloadMcpServers(runtime);
  assert.equal(registered(), false);
  assert.equal(mcpSnapshot().tools.find(tool => tool.name === method).enabledOverride, false);
  assert.throws(() => resolveCapabilityReferences(serviceToken, catalog), /MCP 服务当前不可用/);
  getStudioDatabase().setMcpMethodEnabled('reload', 'new_tool', true);
  await reloadMcpServers(runtime);
  assert.equal(registered(), true);
});

test('saved MCP connections expose a test result with tools and actionable stderr', async () => {
  const tested = await testMcpConnection({
    name: 'connection-test',
    transport: 'stdio',
    command: process.execPath,
    args: [serverFile],
    cwd: temporary,
    url: '',
    description: 'Connection test fixture',
    env: { TOKEN: 'connection-secret' },
    headers: {},
    exposure: 'deferred',
    toolExposure: {},
    timeoutSeconds: 5,
    enabled: true,
  });
  assert.equal(tested.ok, true);
  assert.equal(tested.capabilities.tools, true);
  assert.equal(tested.capabilities.resources, false);
  assert.equal(tested.capabilities.prompts, false);
  assert.equal(tested.tools.length, 1);
  assert.equal(tested.tools[0].name, 'old_tool');
  assert.equal(tested.tools[0].argumentCount, 0);
  assert.doesNotMatch(tested.stderr, /connection-secret/);
  assert.match(tested.stderr, /\[redacted\]/);

  await assert.rejects(
    testMcpConnection({
      name: 'bad-arguments',
      transport: 'stdio',
      command: process.execPath,
      args: [serverFile, '-slim'],
      cwd: temporary,
      url: '',
      description: 'Invalid argument fixture',
      env: {},
      headers: {},
      exposure: 'deferred',
      toolExposure: {},
      timeoutSeconds: 5,
      enabled: true,
    }),
    /Unknown arguments: -slim/,
  );
});

test('MCP child environments inherit runtime essentials and only explicit configuration', () => {
  const keys = [
    'PROGRAMDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'PROGRAMW6432',
    'COMMONPROGRAMFILES',
  ];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) process.env[key] = `fixture-${key}`;
    const inherited = __test.mcpClientEnvironment({ TOKEN: 'configured' });
    assert.equal(inherited.TOKEN, 'configured');
    assert.equal(inherited.PI_STUDIO_MCP_LEAK_FIXTURE, undefined);
    if (process.env.PATH) assert.equal(inherited.PATH, process.env.PATH);
    for (const key of keys) assert.equal(inherited[key], `fixture-${key}`);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test('runtime reload rejects legacy insecure MCP URLs without blocking healthy servers', async () => {
  const db = getStudioDatabase();
  db.upsertMcpServer({
    name: 'unsafe-legacy',
    transport: 'http',
    command: '',
    args: [],
    cwd: temporary,
    url: 'http://example.com/mcp',
    description: 'legacy invalid URL',
    env: {},
    headers: {},
    exposure: 'deferred',
    toolExposure: {},
    timeoutSeconds: 5,
    enabled: true,
  });
  try {
    await reloadMcpServers({ registry: createRegistry() });
    const snapshot = mcpSnapshot();
    const failure = snapshot.errors.find((item) => item.server === 'unsafe-legacy');
    assert.match(failure?.message || '', /必须使用 HTTPS/);
    assert.equal(
      snapshot.tools.some((tool) => tool.server === 'reload'),
      true,
      'the valid stdio server must remain available',
    );
    assert.equal(
      snapshot.servers.some((server) => server.name === 'unsafe-legacy'),
      false,
    );
  } finally {
    db.removeMcpServer('unsafe-legacy');
    await reloadMcpServers({ registry: createRegistry() });
  }
});

test('runtime handoff disposes the old MCP clients without deadlocking the reload queue', async () => {
  const previous = { registry: createRegistry() };
  const next = { registry: createRegistry() };

  await reloadMcpServers(previous);
  const snapshot = await within(
    reloadMcpServers(next),
    5_000,
    'MCP runtime handoff',
  );

  assert.deepEqual(snapshot.tools.map((tool) => tool.name), [
    toolName('reload', 'old_tool'),
  ]);
  assert.equal(
    previous.registry.snapshot().tools().some(({ extension }) => (
      extension.name.startsWith('studio-mcp:')
    )),
    false,
  );
  assert.equal(
    next.registry.snapshot().tools().some(({ tool }) => (
      tool.name === toolName('reload', 'old_tool')
    )),
    true,
  );
});

test('stdio MCP spawn environment merges login shell PATH, command dir and toolchain dirs without leaking secrets', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-mcp-home-'));
  try {
    fs.mkdirSync(path.join(fakeHome, '.nvm', 'versions', 'node', 'v20.11.0', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.nvm', 'versions', 'node', 'v24.16.0', 'bin'), { recursive: true });

    assert.equal(
      __test.extractMarkedPath('Welcome banner\n__WEAVE_MCP_PATH_START__/custom/bin:/usr/bin__WEAVE_MCP_PATH_END__\ntrailing'),
      '/custom/bin:/usr/bin',
    );
    assert.equal(__test.extractMarkedPath('no markers here'), '');

    const resolved = __test.resolveMcpSpawnEnvironment(
      { PATH: '/user/override/bin', API_KEY: 'secret-value' },
      {
        command: '/opt/custom-node/bin/npx',
        loginShellPath: '/login/shell/bin:/usr/bin',
        procEnv: {
          PATH: '/usr/bin:/bin',
          HOME: fakeHome,
          UNRELATED_SECRET: 'must-not-leak',
        },
        homeDir: fakeHome,
        platform: 'darwin',
      },
    );

    assert.equal(resolved.API_KEY, 'secret-value');
    assert.equal(resolved.UNRELATED_SECRET, undefined);
    const entries = resolved.PATH.split(':');
    assert.equal(entries[0], '/user/override/bin');
    assert.equal(entries[1], '/opt/custom-node/bin');
    assert.equal(entries[2], '/login/shell/bin');
    assert.equal(entries[3], '/usr/bin');
    assert.equal(entries[4], '/bin');
    assert.equal(entries.filter((entry) => entry === '/usr/bin').length, 1);

    const nvm24 = path.join(fakeHome, '.nvm', 'versions', 'node', 'v24.16.0', 'bin');
    const nvm20 = path.join(fakeHome, '.nvm', 'versions', 'node', 'v20.11.0', 'bin');
    assert.ok(entries.includes(nvm24), 'should include latest nvm node bin');
    assert.ok(entries.includes(nvm20), 'should include older nvm node bin');
    assert.ok(entries.indexOf(nvm24) < entries.indexOf(nvm20), 'newer nvm version should precede older version');
    assert.ok(entries.includes('/opt/homebrew/bin'), 'should include homebrew bin');
    assert.ok(entries.includes(path.join(fakeHome, '.volta', 'bin')), 'should include volta bin');
    assert.ok(entries.includes(path.join(fakeHome, '.local', 'bin')), 'should include ~/.local/bin');
    assert.ok(entries.includes(path.join(fakeHome, '.cargo', 'bin')), 'should include ~/.cargo/bin');
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('vault references expand once and rotated MCP connections mask server echoes', async () => {
  const db = getStudioDatabase();
  const ref = '{{secret:MCP_DEMO}}';
  const first = 'synthetic-${MISSING_FIXTURE_VARIABLE}';
  db.writeSecretValue('MCP_DEMO', first);
  const fields = await __test.connectionCredentials({ headers: { Authorization: 'Bearer ' + ref } });
  assert.equal(fields.headers.Authorization, 'Bearer ' + first);
  assert.equal(fields.redact(fields.headers.Authorization), 'Bearer ' + ref);
  await assert.rejects(__test.connectionCredentials({ env: { X: '{{secret:UNSET_TEST}}' } }), /UNSET_TEST/);
  db.writeSecretValue('INVALID', 'test\r\nX: second');
  await assert.rejects(__test.connectionCredentials({ headers: { X: '{{secret:INVALID}}' } }), /控制字符/);
  const config = { name: 'vault', transport: 'stdio', command: process.execPath, args: [serverFile],
    cwd: temporary, env: { VAULT_TEST: ref, TOKEN: ref }, headers: {}, enabled: true, timeoutSeconds: 5 };
  const tested = await testMcpConnection(config);
  assert.equal(tested.instructions, 'initial ' + ref);
  assert.equal(JSON.stringify(tested).includes(first), false);
  db.upsertMcpServer(config);
  await reloadMcpServers({ registry: createRegistry() });
  const server = () => mcpSnapshot().servers.find(item => item.name === 'vault');
  assert.equal(server().instructions, 'initial ' + ref);
  db.writeSecretValue('MCP_DEMO', 'rotated-private-value');
  await refreshMcpForSecret('MCP_DEMO');
  assert.equal(server().instructions, 'new ' + ref);
  assert.doesNotMatch(JSON.stringify(mcpSnapshot()), /rotated-private-value/);
});

test('migrating a live MCP token rebinds the running server and protects subsequent server echoes', async () => {
  const { previewCredentialMigration, commitCredentialMigration } = require('../../electron/main/domains/secrets/credential-migration.cjs');
  const db = getStudioDatabase();
  db.upsertMcpServer({ name: 'migrating', transport: 'stdio', command: process.execPath, args: [serverFile],
    cwd: temporary, env: { VAULT_TEST: 'initial-fixture-token' }, headers: {}, enabled: true, timeoutSeconds: 5 });
  await reloadMcpServers({ registry: createRegistry() });
  const getServer = () => mcpSnapshot().servers.find(item => item.name === 'migrating');
  assert.ok(getServer()?.connected);
  const { revision, items } = await previewCredentialMigration(db);
  const item = items.find(entry => entry.id === 'migrating');
  const result = await commitCredentialMigration(db, { revision, indices: [item.index] });
  assert.deepEqual(result, { migrated: 1, created: 1, reused: 0 });
  assert.equal(getServer().instructions, 'initial {{secret:' + item.name + '}}');
  db.writeSecretValue(item.name, 'rotated-fixture-token');
  await refreshMcpForSecret(item.name);
  assert.equal(getServer().instructions, 'new {{secret:' + item.name + '}}');
});

test('startup publishes a ready server independently and preserves unchanged approvals across catalog refresh', async t => {
  const runtime = { registry: createRegistry() };
  const db = getStudioDatabase();
  const gate = path.join(temporary, 'allow-slow');
  const config = { name: 'slow', transport: 'stdio', command: process.execPath, args: [serverFile], cwd: temporary,
    env: { GATE: gate }, headers: {}, exposure: 'deferred', toolExposure: {}, timeoutSeconds: 15, enabled: true };
  db.upsertMcpServer(config);
  const started = reloadMcpServers(runtime, { startup: true });
  t.after(async () => {
    fs.writeFileSync(gate, '');
    await started;
    db.removeMcpServer('slow');
    await closeMcpRuntime();
  });
  const tool = name => runtime.registry.snapshot().tools().find(x => x.tool.name === toolName('reload', name))?.tool;
  await waitFor(() => tool('new_tool'), 'live fast tool');
  const fast = tool('new_tool');
  await within(waitForMcpRequest('use reload MCP', () => true), 700, 'ready service blocked on slow server');
  const cancel = new AbortController();
  const cancelled = waitForMcpRequest('slow', () => true, cancel.signal);
  cancel.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  let resolved = false;
  const waiting = waitForMcpRequest('mcp__slow__new_tool', () => true).then(() => { resolved = true; });
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(resolved, false);
  fs.writeFileSync(gate, '');
  await Promise.all([started, waiting]);
  assert.ok(mcpSnapshot().tools.some(tool => tool.server === 'slow'));
  assert.equal(tool('new_tool'), fast);
  await reloadMcpServers(runtime);
  assert.equal(tool('new_tool'), fast);
  const entry = __test.currentState().entries.get('reload');
  const raw = entry.tools[0];
  const sibling = { ...raw, name: 'other' };
  await __test.updateServerTools(runtime, 'reload', entry.client, [{ ...raw }, sibling]);
  assert.equal(tool('new_tool'), fast);
  assert.ok(tool('other'));
  const changed = { ...raw, inputSchema: { type: 'object', properties: { id: { type: 'string' } } } };
  await __test.updateServerTools(runtime, 'reload', entry.client, [changed]);
  assert.notEqual(tool('new_tool'), fast);
  assert.equal(tool('other'), undefined);
  await __test.updateServerTools(runtime, 'reload', entry.client, [sibling], -1);
  assert.equal(tool('other'), undefined);
});

test('failed startup and dropped stdio connections recover independently, without reviving stale tools', async t => {
  const db = getStudioDatabase();
  const runtime = { registry: createRegistry() };
  const config = { name: 'retry', transport: 'stdio', command: process.execPath, args: [serverFile], cwd: temporary,
    env: { RETRY_MARKER: path.join(temporary, 'retry-once') }, headers: {}, exposure: 'deferred',
    toolExposure: {}, timeoutSeconds: 10, enabled: true };
  db.upsertMcpServer(config);
  t.after(async () => { db.removeMcpServer('retry'); await closeMcpRuntime(); });
  await reloadMcpServers(runtime, { startup: true });
  const current = __test.currentState();
  assert.ok(current.reconnectTimers.has('retry'));
  await within(waitForMcpRequest('retry MCP', () => true), 6500, 'initial retry');
  const find = (server) => runtime.registry.snapshot().tools().find(x => x.tool.name === toolName(server, 'new_tool'))?.tool;
  await waitFor(() => find('retry') && find('reload'), 'both catalogs');
  const stable = find('reload'), old = find('retry');
  const first = current.entries.get('retry');
  await first.client.close();
  await waitFor(() => current.reconnectTimers.has('retry'), 'disconnect');
  assert.equal(current.reconnectAttempts.get('retry'), 2);
  await within(waitForMcpRequest('retry MCP', () => true), 7500, 'reconnect');
  await waitFor(() => find('retry'), 'reconnected method');
  assert.notEqual(find('retry'), old);
  assert.equal(find('reload'), stable);
  assert.equal(current.errors.some(item => item.server === 'retry'), false);
  await assert.rejects(old.execute({}, {}, {}), /连接已变化/);
  await current.entries.get('retry').client.close();
  db.removeMcpServer('retry');
  await reloadMcpServers(runtime);
  assert.ok(!current.reconnectTimers.has('retry') && !current.entries.has('retry'));
});

test('only the official Context7 stdio client with a known upstream inherits a route', () => {
  const server = { transport: 'stdio', command: '/bin/npx', args: ['-y', '@upstash/context7-mcp@latest'] };
  assert.equal(__test.usesContext7Route(server), true);
  assert.equal(__test.usesContext7Route({ ...server, args: ['unrelated', '@upstash/context7-mcp'] }), false);
  for (const key of ['https_proxy', 'HTTPS_PROXY', 'NO_PROXY', 'CONTEXT7_API_URL']) {
    assert.equal(__test.usesContext7Route({ ...server, env: { [key]: '' } }), false);
  }
});
