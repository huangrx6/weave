'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
require('./helpers/isolated-studio-data.cjs');
require('./helpers/electron-safe-storage.cjs').installElectronSafeStorage(test);
const { getEngineSpec, listEngineSpecs } = require('../../electron/main/domains/team/engines/catalog.cjs');
const { setupOptions, managedInstallation, normalizeConnection, installationDirectory } = require('../../electron/main/domains/team/engines/setup-policy.cjs');
const { engineDirectory, runSetup, installEnvironment, install, removeEngine, controlSetup } = require('../../electron/main/domains/team/engines/setup.cjs');
const { cliEnvironment, resolveBinaryPath, probeLocalEngineHealth, probeSingleEngine } = require('../../electron/main/domains/team/engines/discovery.cjs');
const { conversationConnection } = require('../../electron/main/domains/team/engines/connection.cjs');
const { saveTeamSettings } = require('../../electron/main/domains/team/team-store.cjs');
const { configuredSecretUses } = require('../../electron/main/domains/secrets/config-references.cjs');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
test.after(closeStudioDatabase);

const dir = process.env.PI_STUDIO_USER_DATA;
function executable(name, code) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, '#!' + process.execPath + '\n' + code, { mode: 0o755 });
  return file;
}

test('setup uses only registered local engines and does not pass app credentials to installers', async () => {
  for (const spec of listEngineSpecs()) {
    assert.equal(Boolean(setupOptions(spec)), !['custom', 'builtin'].includes(spec.group));
  }
  const env = installEnvironment({ PATH: 'bin', NODE_OPTIONS: '--require x', ANTHROPIC_API_KEY: 'test', NPM_TOKEN: 'key' });
  assert.equal(env.PATH, 'bin');
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.NPM_TOKEN, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  for (const id of ['pi-studio', 'custom-cli', 'codex; echo', '__proto__']) {
    await assert.rejects(runSetup({}, id, 'install'), /无效/);
  }
  await assert.rejects(runSetup({}, 'codex', 'login', { binaryOverride: 'foo' }), /自定义/);
  await assert.rejects(runSetup({}, 'codex', 'shell'), /无效/);
});

test('managed installs verify before switching, keep the last working build on failure, and remove only their own files',
  { skip: process.platform === 'win32' }, async () => {
    const spec = getEngineSpec('codex');
    const env = { PATH: dir };
    const action = async name => {
      const probe = name === 'install' ? spec : await probeSingleEngine(spec, { env });
      const setup = setupOptions(probe, {}, env, resolveBinaryPath);
      return install(probe, name, env, new AbortController().signal, () => {}, setup.removal || setup.choices[0]);
    };
    const signal = new AbortController().signal;
    await assert.rejects(removeEngine(spec, '', env, signal), /无法确认/);
    executable('npm', `
      const fs = require('node:fs');
      if (!process.argv.includes('@openai/codex@latest') || process.env.NPM_TOKEN) process.exit(9);
      fs.mkdirSync('node_modules/.bin', {recursive:true});
      fs.writeFileSync('node_modules/.bin/codex', '#!' + process.execPath + '\\nconsole.log("codex 1.2.3")', { mode: 0o755 });
    `);
    await action('install');
    const first = managedInstallation(spec);
    const probe = await probeSingleEngine(spec, { env });
    assert.equal(probe.binaryPath, first.binary);
    assert.equal(probe.managed, true);
    assert.equal(probe.available, true);
    const { config, removal: stale } = setupOptions(probe);
    assert.equal(config.managed, true);
    assert.equal(config.available, true);
    const skipShell = process.env.PI_STUDIO_SKIP_SHELL_ENV;
    process.env.PI_STUDIO_SKIP_SHELL_ENV = '1';
    try {
      assert.equal(await engineDirectory(spec.id, 'install'), first.folder);
      assert.equal(await engineDirectory(spec.id, 'config'), config.directory);
    } finally {
      if (skipShell === undefined) delete process.env.PI_STUDIO_SKIP_SHELL_ENV;
      else process.env.PI_STUDIO_SKIP_SHELL_ENV = skipShell;
    }
    const profileEnv = cliEnvironment(probe, { CODEX_HOME: '/ignored', HOME: dir });
    assert.equal(profileEnv.CODEX_HOME, fs.realpathSync(config.directory));
    const settingsFile = path.join(config.directory, config.file);
    fs.writeFileSync(settingsFile, 'model = "test-model"');
    assert.equal(stale.source, 'Weave');
    await action('update');
    const second = managedInstallation(spec);
    assert.notEqual(second.folder, first.folder);
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), 'model = "test-model"');
    assert.equal(fs.existsSync(first.folder), false);
    executable('npm', 'console.error("sensitive text");process.exit(1)');
    await assert.rejects(action('update'), e => !e.message.includes('sensitive text') && /安装未完成/.test(e.message));
    assert.deepEqual(managedInstallation(spec), second);
    executable('npm', 'process.exit(0)');
    await assert.rejects(action('update'), /有效的程序入口/);
    assert.equal(fs.readdirSync(installationDirectory(spec.id)).length, 3);
    const updated = await probeSingleEngine(spec, { env });
    await assert.rejects(removeEngine(updated, stale.token, env, signal), /重新扫描/);
    await removeEngine(updated, setupOptions(updated).removal.token, env, signal);
    assert.equal(managedInstallation(spec), null);
    assert.ok(fs.existsSync(path.join(dir, 'npm')));
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), 'model = "test-model"');
    assert.equal(setupOptions(spec).config.directory, config.directory);
  });

test('only a verified global npm entry can uninstall its exact package from its own Node prefix',
  { skip: process.platform === 'win32' }, async () => {
    const prefix = path.join(fs.realpathSync(dir), 'node-test');
    const bin = path.join(prefix, 'bin');
    const pkg = path.join(prefix, 'lib/node_modules/opencode-ai');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
    const binaryPath = path.join(bin, 'opencode');
    const probe = { ...getEngineSpec('opencode'), binaryPath };
    const signal = new AbortController().signal;
    executable('node-test/lib/node_modules/opencode-ai/bin/opencode.exe', 'process.exit(0)');
    executable('node-test/bin/npm', `
      const args = process.argv.slice(2);
      const prefix = require('node:path').dirname(__dirname);
      if (args[0] !== 'uninstall' || !args.includes('--global') || !args.includes('--ignore-scripts')
        || args[args.indexOf('--prefix') + 1] !== prefix || args.at(-1) !== 'opencode-ai') process.exit(7);
      require('node:fs').unlinkSync(__dirname + '/opencode');
    `);
    const manifest = name => fs.writeFileSync(path.join(pkg, 'package.json'),
      JSON.stringify({ name, bin: { opencode: './bin/opencode.exe' } }));
    fs.symlinkSync('../lib/node_modules/opencode-ai/bin/opencode.exe', binaryPath);
    manifest('different-package');
    assert.equal(setupOptions(probe).removal, undefined);
    manifest('opencode-ai');
    const { removal } = setupOptions(probe);
    assert.equal(removal.source, 'npm');
    assert.equal(setupOptions(probe, { binaryOverride: binaryPath }).removal, undefined);
    await assert.rejects(removeEngine(probe, undefined, {}, signal), /重新扫描/);
    assert.ok(fs.existsSync(binaryPath));
    await removeEngine(probe, removal.token, {}, signal);
    assert.equal(fs.existsSync(binaryPath), false);
    assert.ok(fs.existsSync(path.join(bin, 'npm')));
  });

test('system uninstall identifies casks and uv receipts, never standalone files or unrelated links',
  { skip: process.platform === 'win32' }, async () => {
    for (const [id, name, program, target, args] of [
      ['cursor-agent', 'cursor-agent', 'brew', 'Caskroom/cursor-cli/1/agent', 'uninstall --cask cursor-cli'],
      ['kimi-cli', 'kimi', 'uv', 'tools/kimi-cli/bin/kimi', 'tool uninstall kimi-cli'],
    ]) {
      const prefix = path.join(dir, id);
      const binaryPath = path.join(prefix, 'bin', name);
      fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
      fs.mkdirSync(path.dirname(path.join(prefix, target)), { recursive: true });
      const probe = { ...getEngineSpec(id), binaryPath };
      executable(id + '/bin/' + program, `
        if (process.argv.slice(2).join(' ') !== '${args}') process.exit(2);
        require('node:fs').unlinkSync(__dirname + '/${name}');
      `);
      const file = executable(id + '/' + target, 'process.exit(0)');
      assert.equal(setupOptions({ ...probe, binaryPath: file }).removal, undefined);
      fs.symlinkSync(file, binaryPath);
      if (program === 'uv') {
        assert.equal(setupOptions(probe).removal, undefined);
        fs.writeFileSync(path.join(prefix, 'tools/kimi-cli/uv-receipt.toml'), '');
      }
      const { removal } = setupOptions(probe);
      assert.equal(removal.source, program === 'uv' ? 'uv' : 'Homebrew');
      await removeEngine(probe, removal.token, {}, new AbortController().signal);
      assert.equal(fs.existsSync(binaryPath), false);
      assert.equal(fs.existsSync(file), true);
    }
  });

test('uv tools use separate tool and executable roots and cancelled builds never become visible',
  { skip: process.platform === 'win32' }, async () => {
    const spec = getEngineSpec('kimi-cli');
    executable('uv', `
      const fs = require('node:fs');
      if(!process.env.UV_TOOL_DIR.startsWith(process.cwd()) || !process.argv.includes('kimi-cli')) process.exit(3);
      fs.mkdirSync(process.env.UV_TOOL_BIN_DIR);
      fs.writeFileSync(process.env.UV_TOOL_BIN_DIR + '/kimi', '#!' + process.execPath + '\\nconsole.log("1.2.3")', { mode: 0o755 });
    `);
    const controller = new AbortController();
    await assert.rejects(install(spec, 'install', { PATH: dir }, controller.signal, () => controller.abort(),
      setupOptions(spec, {}, { PATH: dir }, resolveBinaryPath).choices[0]), /aborted/);
    assert.equal(managedInstallation(spec), null);
    assert.deepEqual(fs.readdirSync(installationDirectory(spec.id)), []);
  });

test('login queries distinguish signed out, credentials present and unsupported status without broadcasting output',
  { skip: process.platform === 'win32' }, async () => {
    const env = { PATH: dir };
    const check = () => probeLocalEngineHealth('claude-code', { env });
    const cli = action => executable('claude', 'if (process.argv[2] === "--version") console.log("v2.1.0");else { ' + action + ' }');
    cli('console.log(JSON.stringify({ loggedIn:false })); process.exit(1)');
    assert.equal((await check()).authStatus, 'unconfigured');
    cli('console.log(JSON.stringify({ loggedIn:true, email:"private" }))');
    const auth = await check();
    assert.equal(auth.authStatus, 'ready');
    assert.doesNotMatch(JSON.stringify(auth), /private"/);
    cli('console.error("unsupported");process.exit(1)');
    assert.equal((await check()).authStatus, 'unknown');
    const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send() {} });
    const old = process.env.PATH;
    process.env.PATH = dir;
    process.env.PI_STUDIO_SKIP_SHELL_ENV = '1';
    try {
      const pending = runSetup(sender, 'claude-code', 'login');
      await assert.rejects(runSetup(sender, 'claude-code', 'login'), /正在处理中/);
      controlSetup({}, 'claude-code', null);
      controlSetup(sender, 'claude-code', null);
      await assert.rejects(pending, /取消/);
      assert.equal(sender.listenerCount('destroyed'), 0);

      // Exercise the real PTY using only our temporary vendor stand-in.
      cli(`
        if (process.argv.slice(2).join(' ') !== 'auth login' || process.env.WEAVE_FAKE_API_KEY) process.exit(2);
        console.log('access_token=never-forward-this');
        console.log('confirm-login');
        process.stdin.once('data', data => process.exit(String(data).trim() === 'yes' ? 0 : 3));
      `);
      const probe = await probeSingleEngine(getEngineSpec('claude-code'), { env });
      assert.equal(probe.binaryPath, path.join(dir, 'claude'));
      const events = [];
      sender.send = (channel, event) => {
        events.push([channel, event]);
        if (event.data?.includes('confirm-login')) controlSetup(sender, event.id, 'yes\r');
      };
      process.env.WEAVE_FAKE_API_KEY = 'test-only';
      const cancel = setTimeout(() => controlSetup(sender, 'claude-code', null), 10000);
      try {
        await assert.rejects(runSetup(sender, 'claude-code', 'login', {}, { provider: 'openai' }), /服务商/);
        await runSetup(sender, 'claude-code', 'login');
        assert.equal(events[0][0], 'pi:team-engine-progress');
        assert.doesNotMatch(JSON.stringify(events), /never-forward-this/);
        executable('opencode', `
          if (process.argv[2] === '--version') console.log('1.19.6');
          else if (process.argv.slice(2).join(' ') !== 'auth login --provider openai' || process.stdout.columns !== 52) process.exit(1);
        `);
        await assert.rejects(runSetup(sender, 'opencode', 'login', {}, { provider: '--help' }), /服务商/);
        await runSetup(sender, 'opencode', 'login', {}, { provider: 'openai', cols: 52 });
      } finally {
        clearTimeout(cancel);
        delete process.env.WEAVE_FAKE_API_KEY;
      }
    } finally {
      process.env.PATH = old;
      delete process.env.PI_STUDIO_SKIP_SHELL_ENV;
    }
  });

test('engine keys are vault references, validated on save and resolved only for local unmodified CLI launches', async () => {
  const spec = getEngineSpec('claude-code');
  const probe = { ...spec, binaryPath: process.execPath };
  const connection = { target: setupOptions(probe).target, key: 'ANTHROPIC_API_KEY', secretName: 'TEST_KEY', baseUrl: 'https://gateway.example/v1' };
  const save = patch => saveTeamSettings({ engines: { [spec.id]: { connection, ...patch } } });
  for (const baseUrl of ['http://example.org', 'https://user:password@example.org', 'https://example.org?key=foo']) {
    assert.throws(() => normalizeConnection(spec.id, { ...connection, baseUrl }), /服务地址/);
  }
  assert.throws(() => normalizeConnection(spec.id, { ...connection, key: 'NODE_OPTIONS' }), /密钥/);
  assert.throws(() => save({}), /不存在/);
  const db = getStudioDatabase();
  await db.writeSecretValueAsync('TEST_KEY', 'not-a-real-credential');
  assert.throws(() => save({ binaryOverride: 'other' }), /清空/);
  assert.doesNotMatch(JSON.stringify(save({})), /not-a-real/);
  assert.equal((await configuredSecretUses(db)).get('TEST_KEY')[0].kind, 'engine');
  await assert.rejects(conversationConnection(spec, {}, {}, { ...probe, binaryPath: __filename }), /重新绑定/);
  const { env, redactor } = await conversationConnection(spec, {}, { ANTHROPIC_AUTH_TOKEN: 'other' }, probe);
  assert.equal(env.ANTHROPIC_API_KEY, 'not-a-real-credential');
  assert.equal(env.ANTHROPIC_BASE_URL, connection.baseUrl);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(redactor.redact(env.ANTHROPIC_API_KEY), '{{secret:TEST_KEY}}');
  await assert.rejects(conversationConnection(spec, { customEngine: { binaryPath: 'override' } }, {}), /本机默认/);
  await assert.rejects(conversationConnection(spec, { executionHostId: 'remote' }, {}), /本机默认/);
  save({ connection: null });
  assert.equal((await configuredSecretUses(db)).has('TEST_KEY'), false);
});

test('installation choices pin the npm prefix and profile, and system updates stay on that prefix',
  { skip: process.platform === 'win32' }, async () => {
    const spec = getEngineSpec('opencode');
    const prefix = fs.realpathSync(dir) + '/system-node';
    const bin = path.join(prefix, 'bin');
    const env = { HOME: fs.realpathSync(dir), PATH: bin, XDG_CONFIG_HOME: path.join(dir, 'config') };
    fs.mkdirSync(bin, { recursive: true });
    executable('system-node/bin/npm', `
      const args = process.argv.slice(2);
      const fs = require('node:fs');
      const prefix = require('node:path').dirname(__dirname);
      if (!args.includes('--global') || args[args.indexOf('--prefix') + 1] !== prefix) process.exit(4);
      const cli = __dirname + '/opencode';
      if (args[0] === 'uninstall') return fs.unlinkSync(cli);
      if (args.at(-1) !== 'opencode-ai@latest') process.exit(5);
      const pkg = prefix + '/lib/node_modules/opencode-ai';
      fs.mkdirSync(pkg, { recursive: true });
      fs.writeFileSync(pkg + '/package.json', JSON.stringify({ name: 'opencode-ai', bin: { opencode: 'exe' }}));
      fs.writeFileSync(pkg + '/exe', '#!' + process.execPath + '\\nconsole.log("1.2.3")', { mode: 0o755 });
      if (!fs.existsSync(cli)) fs.symlinkSync(pkg + '/exe', cli);
      fs.appendFileSync(prefix + '/calls', '1');
    `);
    const { choices } = setupOptions(spec, {}, env, resolveBinaryPath);
    assert.deepEqual(choices.map(c => c.mode), ['managed', 'system']);
    assert.equal(choices[0].config.managed, true);
    assert.equal(choices[1].config.directory, path.join(env.XDG_CONFIG_HOME, 'opencode'));
    assert.equal(choices[1].directory, path.join(prefix, 'lib/node_modules/opencode-ai'));
    const signal = new AbortController().signal;
    const run = opts => install(spec, 'install', env, signal, () => {}, opts);
    await assert.rejects(run(), /确认/);
    await assert.rejects(run({ ...choices[0], mode: 'system' }), /确认/);
    assert.equal(fs.existsSync(choices[1].directory), false);
    await run(choices[1]);
    const probe = await probeSingleEngine(spec, { env });
    const setup = setupOptions(probe, {}, env, resolveBinaryPath);
    assert.equal(setup.directory, choices[1].directory);
    assert.equal(setup.removal.source, 'npm');
    assert.equal(setup.config.managed, false);
    await assert.rejects(install(probe, 'update', env, signal, () => {}, choices[1]), /重新扫描/);
    await install(probe, 'update', { ...env, PATH: dir }, signal, () => {}, setup.removal);
    assert.equal(fs.readFileSync(prefix + '/calls', 'utf8'), '11');
    await assert.rejects(removeEngine(probe, setup.removal.token, env, signal), /重新扫描/);
    const refreshed = setupOptions(probe, {}, env, resolveBinaryPath);
    await removeEngine(probe, refreshed.removal.token, env, signal);
    assert.equal(fs.existsSync(probe.binaryPath), false);
    await assert.rejects(engineDirectory('opencode', '/tmp'), /无效/);
    await assert.rejects(engineDirectory('../unknown', 'config'), /无效/);
  });

test('system uv and Homebrew use the confirmed destination for installs, updates and removal',
  { skip: process.platform === 'win32' }, async () => {
    for (const id of ['kimi-cli', ...(process.platform === 'darwin' ? ['cursor-agent'] : [])]) {
      const uv = id === 'kimi-cli';
      const spec = getEngineSpec(id);
      const name = spec.binaries[0];
      const root = fs.realpathSync(dir) + '/system-' + id;
      const bin = path.join(root, 'bin');
      fs.mkdirSync(bin, { recursive: true });
      const env = { PATH: bin, HOME: root };
      const manager = uv ? 'uv' : 'brew';
      executable('system-' + id + '/bin/' + manager, `
        const fs = require('node:fs');
        const home = process.env.HOME;
        const args = process.argv.slice(2);
        const uv = ${uv};
        const action = args[uv ? 1 : 0];
        if (args.at(-1) !== (uv ? 'kimi-cli' : 'cursor-cli')) process.exit(1);
        const bin = uv ? process.env.UV_TOOL_BIN_DIR : __dirname;
        const base = uv ? process.env.UV_TOOL_DIR + '/kimi-cli' : home + '/Caskroom/cursor-cli';
        const cli = bin + '/${name}';
        if (action === 'uninstall') return fs.unlinkSync(cli);
        if (action === 'install') {
          fs.mkdirSync(bin, { recursive: true });
          fs.mkdirSync(base + '/bin', { recursive: true });
          if (uv) fs.writeFileSync(base + '/uv-receipt.toml', '');
          fs.writeFileSync(base + '/bin/${name}', '#!' + process.execPath + '\\nconsole.log("1.2.3")', { mode: 0o755 });
          fs.symlinkSync(base + '/bin/${name}', cli);
        } else if (action !== 'upgrade' || !fs.existsSync(cli)) process.exit(2);
        fs.appendFileSync(base + '/calls', action + ' ');
      `);
      const { choices } = setupOptions(spec, {}, env, resolveBinaryPath);
      const system = choices.at(-1);
      assert.equal(system.mode, 'system');
      assert.equal(choices.length, uv ? 2 : 1);
      const signal = new AbortController().signal;
      await install(spec, 'install', env, signal, () => {}, system);
      const binaryPath = path.join(uv ? path.join(root, '.local/bin') : bin, name);
      const probe = { ...spec, binaryPath, available: true };
      const { removal, directory } = setupOptions(probe, {}, env, resolveBinaryPath);
      assert.equal(directory, system.directory);
      await install(probe, 'update', env, signal, () => {}, removal);
      assert.equal(fs.readFileSync(path.join(directory, 'calls'), 'utf8'), 'install upgrade ');
      await removeEngine(probe, removal.token, env, signal);
      assert.equal(fs.existsSync(binaryPath), false);
    }
  });

test('profiles respect existing CLI settings, keep Pi separate and never expose config contents', () => {
  const env = { HOME: dir, CLAUDE_CONFIG_DIR: path.join(dir, 'existing'), PI_CODING_AGENT_DIR: '/ignored' };
  const legacy = { ...getEngineSpec('claude-code'), managed: true, binaryPath: '/test/claude' };
  assert.equal(setupOptions(legacy, {}, env).config.directory, env.CLAUDE_CONFIG_DIR);
  assert.equal(cliEnvironment(legacy, env), env);
  const pi = getEngineSpec('pi-cli');
  assert.ok(cliEnvironment(pi, env).PI_CODING_AGENT_DIR.endsWith(path.join('data', 'pi-cli', 'agent')));
  const probe = { ...getEngineSpec('opencode'), managed: true, binaryPath: '/test/opencode' };
  const profile = cliEnvironment(probe, { ...env, OPENCODE_CONFIG: '/ignored', OPENCODE_CONFIG_CONTENT: 'overlay' }, { installing: true });
  assert.equal(profile.OPENCODE_CONFIG, undefined);
  assert.equal(profile.OPENCODE_CONFIG_CONTENT, 'overlay');
  const { config } = setupOptions(probe, {}, env);
  assert.equal(path.join(profile.XDG_CONFIG_HOME, 'opencode'), fs.realpathSync(config.directory));
  fs.writeFileSync(path.join(config.directory, config.file), '{"token":"never forward"}');
  assert.doesNotMatch(JSON.stringify(setupOptions(probe, {}, env)), /never forward/);
});
