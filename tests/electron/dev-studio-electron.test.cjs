require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { createRun } = require('../../electron/main/domains/dev-studio/process.cjs');
const { startElectron } = require('../../electron/main/domains/dev-studio/debug-electron.cjs');

function installedElectron() {
  if (process.platform === 'linux' && (!process.env.DISPLAY || process.getuid() === 0)) return;
  try {
    const binary = require('electron');
    if (typeof binary === 'string' && fs.existsSync(binary)) return binary;
  } catch { /* no local Electron distribution installed */ }
}

const runtime = installedElectron();
const executable = { skip: !runtime && '需要图形会话和项目内的 Electron' };
const config = { id: 'sample', name: '双进程测试', kind: 'electron', entry: '.', dir: '.', args: ['--sample'], runtime };
const mainPoint = { path: 'main.cjs', line: 5 };
const pagePoint = { path: 'renderer.js', line: 3 };

async function wait(predicate, details) {
  const limit = Date.now() + 20000;
  while (!predicate()) {
    if (Date.now() > limit) assert.fail('超时 ' + details());
    await delay(25);
  }
}

function project(t, args) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-electron-sample-')));
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text);
  write('package.json', JSON.stringify({ name: 'weave-debug-sample', version: '1.0.0', main: 'main.cjs' }));
  write('main.cjs', [
    "const { app, BrowserWindow } = require('electron');",
    'app.dock?.hide();',
    "require('node:fs').writeFileSync('profile.json', JSON.stringify({ profile: app.getPath('userData'), sample: process.argv.includes('--sample') }));",
    'const paid = 120;',
    "console.log('main', paid);",
    'const windows = [];',
    'app.whenReady().then(async () => {',
    "  for (const page of ['first.html', 'second.html']) {",
    '    const win = new BrowserWindow({ show: false });',
    '    windows.push(win);',
    '    await win.loadFile(page);',
    "    console.log('loaded', page);",
    '  }',
    '  app.quit();',
    '});',
  ].join('\n'));
  for (const file of ['first.html', 'second.html']) {
    write(file, '<!doctype html><title>Sample</title><script src="renderer.js"></script>');
  }
  write('renderer.js', [
    'function refund(amount) {',
    '  const total = amount - 4;',
    "  document.title = 'result ' + total;",
    '}',
    'refund(80);',
  ].join('\n'));

  const run = createRun({
    root, config: { ...config, ...args }, debug: true,
    getPoints: () => [mainPoint, pagePoint], changed() {}, assertRoot() {},
  });
  t.after(async () => {
    await run.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const details = () => JSON.stringify(run.snapshot()).slice(0, 2048);
  async function paused(point, count) {
    await wait(() => !run.active || (run.data.state === 'paused' && run.data.stack[0]?.path === point.path && run.data.targets.length === count), details);
    const current = run.snapshot();
    assert.equal(current.state, 'paused', details());
    assert.equal(current.stack[0].line, point.line);
    assert.deepEqual(current.verified, [point]);
    return current;
  }
  async function start() {
    assert.ok(await run.start(), details());
    const main = await paused(mainPoint, 1);
    assert.equal(main.targetId, 'main');
    assert.equal(main.variables.find(item => item.name === 'paid').value, '120');
    const { profile, sample } = JSON.parse(fs.readFileSync(path.join(root, 'profile.json'), 'utf8'));
    assert.equal(sample, true);
    assert.match(path.basename(path.dirname(profile)), /^weave-electron-debug-/);
    assert.notEqual(profile, process.env.PI_STUDIO_USER_DATA);
    return path.dirname(profile);
  }
  return { run, start, paused, details };
}

test('Electron · 主进程和两个窗口都在首屏命中断点，切换目标不串帧，正常退出回收临时配置', executable, async t => {
  const { run, start, paused, details } = project(t);
  const temporary = await start();
  await run.control('resume', 0, 'main');
  const page = await paused(pagePoint, 2);
  assert.doesNotMatch(page.log, /loaded first|ws:\/\//);
  assert.match(page.targets[1].name, /first\.html/);
  assert.equal(page.variables.find(item => item.name === 'total').value, '76');
  assert.deepEqual(page.targets[0].verified, [mainPoint]);
  assert.equal(page.targets[0].variables, undefined);
  run.selectTarget('main');
  assert.equal(run.data.state, 'running');
  assert.deepEqual(run.data.variables, []);
  assert.ok(run.data.targets[1].paused);
  assert.throws(() => run.control('resume', 0, page.targetId), /切换/);
  assert.throws(() => run.selectTarget('unknown'), /不属于/);
  run.selectTarget(page.targetId);
  assert.equal(run.data.state, 'paused');
  await run.control('resume', 0, page.targetId);
  const second = await paused(pagePoint, 3);
  assert.notEqual(second.targetId, page.targetId);
  assert.match(second.log, /loaded first/);
  assert.doesNotMatch(second.log, /loaded second/);
  await run.control('resume', 0, second.targetId);
  await wait(() => !run.active, details);
  assert.equal(run.data.state, 'done', details());
  await wait(() => !fs.existsSync(temporary), details);
});

test('Electron · 停止暂停中的主进程时断开监听并回收临时目录', executable, async t => {
  const { run, start, details } = project(t, { entry: 'main.cjs' });
  const temporary = await start();
  await run.stop();
  assert.equal(run.data.state, 'stopped');
  assert.equal(run.data.targets, undefined);
  await wait(() => !fs.existsSync(temporary), details);
});

test('Electron · 即使子进程打印了有效形状的地址，也不能连接属于其他进程的端口', async t => {
  const { once } = require('node:events');
  const { spawn } = require('node:child_process');
  let connections = 0, child, temporary, failure;
  const listener = require('node:net').createServer(socket => { connections++; socket.destroy(); });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => {
    listener.close();
    child?.kill();
  });
  const banner = 'Debugger listening on ws://127.0.0.1:' + listener.address().port + '/' + require('node:crypto').randomUUID();
  const driver = await startElectron({
    config: { ...config, runtime: process.execPath }, root: __dirname, cwd: __dirname, entry: __dirname,
    points: [], relative: () => '', log() {}, report() {}, update() {},
    spawn(exe, args) {
      temporary = path.dirname(args.find(arg => arg.startsWith('--user-data-dir=')).split('=')[1]);
      child = spawn(exe, ['-e', 'console.error(process.argv[1]); setInterval(() => {}, 1000)', banner], { stdio: 'pipe' });
      return child;
    },
    finish(_state, error) { failure = error; child.kill(); },
  });
  t.after(() => driver.close());
  await wait(() => failure && !fs.existsSync(temporary), () => String(failure));
  assert.match(failure.message, /确认调试端口/);
  assert.equal(connections, 0);
});

test('Electron · 拒绝覆盖监听与用户目录的参数，启动失败也不会遗留临时配置', async () => {
  const context = { root: __dirname, cwd: __dirname, entry: __dirname, spawn: () => assert.fail('不应启动') };
  for (const arg of ['--user-data-dir=other', '--inspect=9229', '--remote-debugging-port=8080', '--no-sandbox']) {
    await assert.rejects(startElectron({ ...context, config: { ...config, args: [arg] } }), /移除/);
  }
  await assert.rejects(startElectron({ ...context, config: { ...config, runtime: '' } }), /找不到项目内/);
  let temporary;
  await assert.rejects(startElectron({
    ...context, config: { ...config, runtime: 'missing' },
    spawn(exe, args) {
      temporary = path.dirname(args.find(arg => arg.startsWith('--user-data-dir=')).split('=')[1]);
      assert.ok(fs.existsSync(temporary));
      throw new Error('取消启动');
    },
  }), /取消启动/);
  assert.equal(fs.existsSync(temporary), false);
});
