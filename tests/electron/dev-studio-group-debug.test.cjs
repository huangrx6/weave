require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createRuntime } = require('../../electron/main/domains/dev-studio/runtime.cjs');

const web = { id: 'web', kind: 'command', name: 'Web', entry: '"' + process.execPath + '" web.cjs' };
const api = { id: 'api', kind: 'node', name: 'API', entry: 'api.cjs', runtime: process.execPath, args: [] };
const jar = { id: 'jar', kind: 'java-jar', name: 'Worker', entry: 'worker.jar', args: [] };
const group = { id: 'all', kind: 'group', name: '前后端', members: ['api', 'web'] };

function fixture(t, configs) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-group-debug-')));
  const database = { getSetting: () => ({ configs }), setSetting() {} };
  const runtime = createRuntime({ cwd, database, changed() {}, assertOpen() {} });
  t.after(async () => {
    await runtime.dispose();
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  const { request } = runtime;
  async function wait(until) {
    const deadline = Date.now() + 15000;
    for (;;) {
      const { runs } = await request({ action: 'state' });
      if (until(runs)) return runs;
      if (Date.now() >= deadline || runs.some(run => run.state === 'failed')) {
        assert.fail(JSON.stringify(runs).slice(0, 1200));
      }
      await delay(25);
    }
  }
  return { request, wait, cwd };
}

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

for (const debug of [true, false]) {
  test(debug ? '组合调试命中源码断点时，命令服务仍独立运行，恢复后可整组停止' :
    '普通运行同一组合仍等待服务端口就绪，已保存的断点不会启动调试器', async t => {
    const { cwd, request, wait } = fixture(t, [{ ...api, port: await freePort() }, web]);
    fs.writeFileSync(path.join(cwd, 'api.cjs'), [
      'const port = Number(process.env.PORT);',
      'process.stdin.once("data", () => {',
      '  require("node:net").createServer().listen(port, "127.0.0.1", () => console.log("listening"));',
      '});',
      'console.log("waiting");',
    ].join('\n'));
    fs.writeFileSync(path.join(cwd, 'web.cjs'), 'console.log("client"); setInterval(() => {}, 1000);');
    const point = { path: api.entry, line: 2 };
    const { runs } = await request({ action: 'start', config: group, debug, points: [point] });
    const groupId = runs[0].groupId;
    assert.ok(groupId && runs.every(run => run.groupId === groupId && run.groupConfigId === group.id));
    assert.deepEqual(runs.map(run => [run.configId, run.debug]), [['api', debug], ['web', false]]);
    if (debug) {
      const [backend, frontend] = await wait(([a, b]) => a.state === 'paused' && b.log.includes('client'));
      assert.deepEqual(backend.verified, [point]);
      assert.equal(backend.stack[0].line, point.line);
      assert.equal(frontend.state, 'running');
      await assert.rejects(request({ action: 'control', id: frontend.id, command: 'pause' }), /调试器/);
      await request({ action: 'control', id: backend.id, command: 'resume' });
    }
    const [backend, frontend] = await wait(([a]) => a.log.includes('waiting'));
    if (!debug) assert.equal(frontend.pid, undefined);
    await request({ action: 'input', id: backend.id, text: 'start\n' });
    await wait(([a, b]) => a.log.includes('listening') && b.log.includes('client') && a.state === 'running');
    const stopped = await request({ action: 'stop', id: groupId });
    assert.deepEqual(stopped.runs.map(run => run.state), ['stopped', 'stopped']);
    for (const run of stopped.runs) assert.throws(() => process.kill(run.pid, 0), { code: 'ESRCH' });
  });
}

test('组合停止在服务忽略 SIGTERM 时也必须等到进程真正退出', async t => {
  const { cwd, request, wait } = fixture(t, [api, web]);
  fs.writeFileSync(path.join(cwd, api.entry), [
    'process.on("SIGTERM", () => {});',
    'console.log("ready");',
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  fs.writeFileSync(path.join(cwd, 'web.cjs'), 'console.log("client"); setInterval(() => {}, 1000);');
  await request({ action: 'start', config: group });
  const [backend, frontend] = await wait(([a, b]) => a.log.includes('ready') && b.log.includes('client'));
  const stopped = await request({ action: 'stop', id: backend.groupId });
  assert.deepEqual(stopped.runs.map(run => run.state), ['stopped', 'stopped']);
  for (const run of [backend, frontend]) assert.throws(() => process.kill(run.pid, 0), { code: 'ESRCH' });
});

for (const [kind, entry] of [['node', 'api.cjs'], ['python', 'api.py']]) {
  test('组合调试找不到 ' + kind + ' 解释器时不执行后续命令', async t => {
    const { cwd, request, wait } = fixture(t, [web]);
    fs.writeFileSync(path.join(cwd, entry), '');
    fs.writeFileSync(path.join(cwd, 'web.cjs'), 'require("node:fs").writeFileSync("started", "unexpected");');
    const runtime = path.join(cwd, 'missing-interpreter');
    await request({ action: 'save', config: { ...api, kind, entry, runtime } });
    await request({ action: 'start', config: group, debug: true });
    const [backend, frontend] = await wait(([first, next]) => first.state === 'failed' && next.state !== 'starting');
    assert.match(backend.error, /找不到/);
    assert.equal(frontend.pid, undefined);
    assert.equal(frontend.state, 'failed');
    assert.match(frontend.error, /前序服务.*未就绪/);
    assert.ok(!fs.existsSync(path.join(cwd, 'started')));
  });
}

test('在调试解释器启动期间停止整组，回收已创建的进程且不启动下一项', async t => {
  const { cwd, request } = fixture(t, [api, web]);
  fs.writeFileSync(path.join(cwd, api.entry), 'setInterval(() => {}, 1000);');
  const { runs: [first] } = await request({ action: 'start', config: group, debug: true });
  assert.ok(first.pid);
  const { runs } = await request({ action: 'stop', id: first.groupId });
  assert.deepEqual(runs.map(run => run.state), ['stopped', 'stopped']);
  assert.equal(runs[1].pid, undefined);
  assert.throws(() => process.kill(first.pid, 0), { code: 'ESRCH' });
});

test('组合调试保留命令服务的端口等待，按每个成员能力分配调试器', async t => {
  const { cwd, request, wait } = fixture(t, [
    { ...web, port: await freePort() }, jar, api,
    { ...api, id: 'python', kind: 'python', entry: 'main.py' },
    { ...api, id: 'java', kind: 'java', entry: 'App.java' },
    { ...api, id: 'spring', kind: 'spring-boot', entry: 'pom.xml', mainClass: 'example.App' },
  ]);
  fs.writeFileSync(path.join(cwd, 'web.cjs'), 'console.log("starting"); setInterval(() => {}, 1000);');
  const members = ['web', 'jar', 'api', 'python', 'java', 'spring'];
  await request({ action: 'start', config: { ...group, members }, debug: true });
  const runs = await wait(([first]) => first.log.includes('starting'));
  assert.deepEqual(runs.map(run => run.debug), [false, false, true, true, true, true]);
  assert.ok(runs.slice(1).every(run => run.pid === undefined && run.state === 'starting'));
  const stopped = await request({ action: 'stop', id: runs[0].groupId });
  assert.ok(stopped.runs.every(run => run.state === 'stopped'));
});

test('仅命令和 JAR 的组合拒绝调试，浏览器、Electron 和附加 JVM 不能加入组合', async t => {
  const { request } = fixture(t, [web, jar, api,
    { id: 'page', name: 'Page', kind: 'browser', entry: 'http://localhost:5173' },
    { id: 'app', name: 'App', kind: 'electron', entry: '.', args: [] },
    { id: 'attach', name: 'JVM', kind: 'java-attach', port: 5005 },
  ]);
  const start = config => request({ action: 'start', config, debug: true });
  await assert.rejects(start({ ...group, members: ['web', 'jar'] }), /没有可调试/);
  for (const config of [web, jar]) await assert.rejects(start(config), /不支持调试/);
  for (const id of ['page', 'app', 'attach']) {
    await assert.rejects(start({ ...group, members: ['api', id] }), /无效目标/);
  }
  assert.deepEqual((await request({ action: 'state' })).runs, []);
});
