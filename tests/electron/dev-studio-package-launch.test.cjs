require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const os = require('node:os');
const path = require('node:path');
const { discoverConfigs, normalizeConfig, resolveLaunch } = require('../../electron/main/domains/dev-studio/configs.cjs');
const { createRuntime } = require('../../electron/main/domains/dev-studio/runtime.cjs');
const { readWorkspaceScripts } = require('../../electron/main/domains/terminal/index.cjs');

const webConfig = { id: 'web', kind: 'command', name: '前端', dir: '.', entry: 'npm run dev', args: [], port: 5173 };

test('仅显式选择后给单个包脚本传递 --port，本次换端口不修改配置', () => {
  for (const entry of ['npm run dev', 'pnpm run dev:mock', 'yarn run dev', 'yarn serve', 'bun run start']) {
    const config = normalizeConfig({ ...webConfig, entry, packagePort: true });
    assert.equal(config.packagePort, true);
    const command = entry.startsWith('npm ') ? entry + ' -- --port ' : entry + ' --port ';
    assert.equal(resolveLaunch(__dirname, config).command, command + '5173');
    assert.equal(resolveLaunch(__dirname, { ...config, port: 4200 }).command, command + '4200');
    assert.equal(config.entry, entry);
    assert.equal(resolveLaunch(__dirname, normalizeConfig({ ...webConfig, entry })).command, entry);
  }
  const custom = 'pnpm run dev --host localhost';
  assert.equal(resolveLaunch(__dirname, normalizeConfig({ ...webConfig, entry: custom, packagePort: false })).command, custom);
  for (const entry of [custom, 'vite', 'npm run dev && echo', 'npm run dev;echo', 'npm run dev\nexit',
    'yarn "serve"', 'npm run --bad', 'pnpm dev', 'bun run dev --port 3000']) {
    assert.throws(() => normalizeConfig({ ...webConfig, entry, packagePort: true }), /单个项目脚本/);
  }
  for (const invalid of [{ port: undefined }, { port: 0 }, { port: 65536 }, { port: '5173' },
    { packagePort: 'true' }, { kind: 'node', entry: 'server.js' }, { kind: 'group', members: ['node'] }]) {
    assert.throws(() => normalizeConfig({ ...webConfig, packagePort: true, ...invalid }), /端口|脚本/);
  }
});

test('实际启动同时传递脚本端口和服务环境变量，仍拒绝脚本调试', { skip: process.platform === 'win32' }, async t => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-package-port-')));
  const { PATH, SHELL } = process.env;
  const runtime = createRuntime({ cwd, database: { getSetting: () => ({}), setSetting() {} }, changed() {}, assertOpen() {} });
  t.after(async () => {
    if (PATH === undefined) delete process.env.PATH;
    else process.env.PATH = PATH;
    if (SHELL === undefined) delete process.env.SHELL;
    else process.env.SHELL = SHELL;
    try { await runtime.dispose(); }
    finally { fs.rmSync(cwd, { force: true, recursive: true }); }
  });
  // Shadow npm with a local argument recorder. No registry access or dependencies.
  fs.writeFileSync(path.join(cwd, 'npm'), '#!/bin/sh\nexec node server.cjs "$@"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(cwd, 'server.cjs'), `
    const args = process.argv.slice(2);
    require('node:net').createServer(socket => socket.end()).listen(+args.at(-1), '127.0.0.1', () => {
      console.log([...args, process.env.PORT, process.env.SERVER_PORT].join(' '));
    });
  `);
  process.env.PATH = [cwd, path.dirname(process.execPath), PATH].join(path.delimiter);
  process.env.SHELL = '/bin/sh';
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const config = { ...webConfig, packagePort: true };
  await runtime.request({ action: 'save', config });
  await assert.rejects(runtime.request({ action: 'start', config, debug: true }), /不支持调试/);
  let state = await runtime.request({ action: 'start', config: { ...config, port } });
  const until = Date.now() + 15000;
  while (Date.now() < until) {
    const [run] = state.runs;
    if (run.state !== 'starting' && (run.state !== 'running' || run.log)) break;
    await delay(50);
    state = await runtime.request({ action: 'state' });
  }
  assert.equal(state.runs[0].state, 'running', state.runs[0].error);
  assert.equal(state.runs[0].log.trim(), 'run dev -- --port ' + [port, port, port].join(' '));
  assert.deepEqual(state.configs.find(item => item.id === config.id), config);
});

test('前端子包继承项目的包管理器，本地声明和锁文件优先，原组合成员保留映射', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-package-launch-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  function manifest(dir, value) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify(value));
  }
  const scripts = { dev: 'vite', 'dev:mock': 'vite --mode mock', 'unsafe;echo': 'ignored' };
  manifest('apps/web portal', { scripts });
  manifest('apps/local', { scripts });
  fs.writeFileSync(path.join(root, 'apps/local/package-lock.json'), '{}');
  manifest('services/api', { packageManager: 'bun@1', scripts });
  const previous = await discoverConfigs(root);
  manifest('.', { packageManager: 'pnpm@9' });
  const found = await discoverConfigs(root);
  assert.equal(found.length, 6);
  const web = found.find(item => item.dir === 'apps/web portal' && item.entry === 'pnpm run dev:mock');
  assert.equal(web.script, scripts['dev:mock']);
  assert.equal(web.legacyId, previous.find(item => item.dir === web.dir && item.entry === 'npm run dev:mock').id);
  assert.ok(found.some(item => item.dir === 'apps/local' && item.entry === 'npm run dev' && !item.legacyId));
  assert.ok(found.some(item => item.dir === 'services/api' && item.entry === 'bun run dev'));
  assert.equal(readWorkspaceScripts(path.join(root, web.dir)).packageManager, 'npm');
  assert.ok((await discoverConfigs(path.join(root, web.dir))).every(item => item.entry.startsWith('npm run ')));
});
