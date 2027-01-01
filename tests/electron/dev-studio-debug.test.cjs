require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { createDebugger } = require('../../electron/main/domains/dev-studio/debug.cjs');

const jdk = spawnSync('javac', ['-version'], { encoding: 'utf8' });
const hasJdk = jdk.status === 0 && Number((jdk.stdout + jdk.stderr).match(/javac (\d+)/)?.[1]) >= 11;
const python = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = spawnSync(python, ['-c', 'import sys; assert sys.version_info >= (3, 8)']).status === 0;

async function wait(predicate, description, details, timeout = 15000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start >= timeout) assert.fail(description + ' · ' + details());
    await delay(25);
  }
}

function project(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-dev-studio-')));
  const children = [], snapshot = { stack: [], variables: [], verified: [] };
  let output = '', driver, main;
  const write = (file, source) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source + '\n');
  };
  const log = text => { output += text; };
  const details = () => JSON.stringify([snapshot, output]);
  function start(exe, args, { silent = false, ephemeral = false } = {}) {
    const child = spawn(exe, args, { cwd: root, stdio: 'pipe' });
    children.push(child);
    if (!ephemeral) main = child;
    if (!silent) {
      child.stderr.on('data', log);
      child.stdout.on('data', log);
    }
    return child;
  }
  t.after(async () => {
    driver?.close();
    for (const child of children) {
      if (child.exitCode === null && !child.signalCode) child.kill();
    }
    await wait(() => children.every(c => c.exitCode !== null || c.signalCode || !c.pid), '清理调试进程', details, 5000);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    root, start, write, snapshot, details,
    output: () => output,
    async open(config, points) {
      driver = await createDebugger({
        root, cwd: root, points, spawn: start, config: { args: [], ...config }, log,
        update: patch => Object.assign(snapshot, patch),
      });
      return driver;
    },
    async paused(line) {
      await wait(() => snapshot.paused && snapshot.stack[0]?.line === line, '未停在第 ' + line + ' 行', details);
    },
    async exited(detach = false) {
      if (detach) driver.close();
      await wait(() => main.exitCode !== null || main.signalCode, '进程未退出', details);
      assert.equal(main.exitCode, 0, details());
      driver.close();
    },
  };
}

async function checkSession(ctx, config, point, caller, source = point.path) {
  const driver = await ctx.open(config, [point]);
  const { snapshot, details } = ctx;
  await ctx.paused(point.line);
  assert.equal(snapshot.stack[0].path, point.path);
  assert.throws(() => driver.control('evaluate'), /无效的调试操作/);
  assert.throws(() => driver.control('frame', snapshot.stack.length), /调用栈位置无效/);
  assert.throws(() => driver.change({ path: '/invalid' }), /断点/);
  assert.deepEqual(snapshot.verified, [point]);
  assert.equal(snapshot.variables.find(v => v.name === 'amount')?.value, '80', details());
  assert.equal(snapshot.variables.find(v => v.name === 'secretToken')?.value, '[已隐藏]');
  assert.doesNotMatch(JSON.stringify(snapshot), /demo-credential/);
  assert.equal(snapshot.stack[1].line, caller);
  assert.equal(snapshot.stack[1].path, source);
  await driver.control('frame', 1);
  await wait(() => snapshot.frameIndex === 1, '无法切换调用栈', details);
  assert.equal(snapshot.variables.find(v => v.name === 'paid')?.value, '120', details());
  await driver.control('frame', 0);
  await wait(() => snapshot.frameIndex === 0, '返回当前帧失败', details);
  await driver.change([]);
  await wait(() => snapshot.verified.length === 0, '未移除断点', details);
  await driver.control('next');
  await ctx.paused(point.line + 1);
  assert.equal(snapshot.variables.find(v => v.name === 'after')?.value, '79', details());
  await driver.control('resume');
  return driver;
}

for (const ext of ['cjs', 'ts']) test('Dev Studio · Node inspector ' + ext + ' launch, bind, frame, step, continue and exit',
  { skip: ext === 'ts' && !process.features.typescript }, async t => {
    const ctx = project(t);
    const file = 'src/refund sample.' + ext;
    ctx.write(file, [
      'function refund(amount' + (ext === 'ts' ? ': number' : '') + ') {',
      '  const secretToken = "demo-credential";',
      '  const after = amount - 1;',
      '  return after;',
      '}',
      'function processOrder() {',
      '  const paid = 120;',
      '  console.log(refund(paid - 40));',
      '}',
      'processOrder();',
    ].join('\n'));
    await checkSession(ctx, { kind: 'node', entry: file, runtime: process.execPath }, { path: file, line: 3 }, 8);
    await ctx.exited();
    assert.match(ctx.output(), /79/);
  });

test('Dev Studio · stop on entry, add a live breakpoint, step in and out, and reject shifted breakpoints', async t => {
  const ctx = project(t);
  const file = 'index.cjs';
  ctx.write(file, [
    'function value(a) {',
    '  const b = a + 2;',
    '  return b;',
    '}',
    'console.error("Waiting for the debugger to disconnect...");',
    '// no executable code',
    'const amount = value(1);',
    'console.log(amount);',
  ].join('\n'));
  const driver = await ctx.open({ kind: 'node', entry: file, runtime: process.execPath }, []);
  await ctx.paused(5);
  const point = { path: file, line: 7 };
  await driver.change([{ path: file, line: 6 }, point]);
  await wait(() => ctx.output().includes('不是可执行位置'), '断点不能被静默移动', ctx.details);
  assert.deepEqual(ctx.snapshot.verified, [point]);
  await driver.control('resume');
  await ctx.paused(7);
  await driver.control('step');
  await ctx.paused(2);
  await driver.control('out');
  await ctx.paused(8);
  assert.equal(ctx.snapshot.variables.find(v => v.name === 'amount')?.value, '3');
  await driver.control('resume');
  await ctx.exited();
});

test('Dev Studio · Python file execution and scoped values without external modules', { skip: !hasPython }, async t => {
  const ctx = project(t);
  const file = '服务/order.py';
  ctx.write(file, [
    'def refund(amount):',
    '    secretToken = "demo-credential"',
    '    after = amount - 1',
    '    return after',
    'paid = 120',
    'print(refund(paid - 40))',
    'import sys',
    'print("options", sys.flags.optimize, sys.argv[1])',
  ].join('\n'));
  await checkSession(ctx, { kind: 'python', entry: file, runtimeArgs: ['-B', '-O'], args: ['python test'] }, { path: file, line: 3 }, 6);
  await ctx.exited();
  assert.match(ctx.output(), /79/);
  assert.match(ctx.output(), /options 1 python test/);
});

const java = [
  'package example;',
  'public class Refund {',
  '    public static int refund(int amount) {',
  '        String secretToken = "demo-credential";',
  '        int after = amount - 1;',
  '        return after;',
  '    }',
  '    public static void main(String[] args) {',
  '        int paid = 120;',
  '        System.out.println(refund(paid - 40));',
  '    }',
  '}',
].join('\n');

test('Dev Studio · JDI standalone Java compile, launch and stop', { skip: !hasJdk }, async t => {
  const ctx = project(t);
  const file = 'src/example/Refund.java';
  ctx.write(file, java.replace('System.out.println(refund(paid - 40));',
    'System.out.println(refund(paid - 40) + " " + System.getProperty("app.label") + " " + args[0]);'));
  await checkSession(ctx, { kind: 'java', entry: file, vmArgs: ['-Dapp.label=local java'], args: ['debug'] },
    { path: file, line: 5 }, 10);
  await ctx.exited();
  assert.match(ctx.output(), /79 local java debug/);
  assert.deepEqual(fs.readdirSync(path.join(ctx.root, 'src', 'example')), ['Refund.java']);
});

test('Dev Studio · attach to a two-module Java project, then detach without terminating its VM', { skip: !hasJdk }, async t => {
  const ctx = project(t);
  const file = 'billing/src/main/java/example/Refund.java', app = 'web/src/main/java/example/Order.java';
  ctx.write(file, java);
  ctx.write(app, [
    'package example;',
    'class Order {',
    '    public static void main(String[] args) throws Exception {',
    '        int paid = 120;',
    '        System.out.println(Refund.refund(paid - 40));',
    '        Thread.sleep(30000);',
    '    }',
    '}',
  ].join('\n'));
  for (const [dst, src] of [['billing', file], ['web', app]]) {
    const res = spawnSync('javac', ['-g', '-classpath', 'billing', '-d', dst, src], { cwd: ctx.root });
    assert.equal(res.status, 0, String(res.stderr));
  }
  const vm = ctx.start('java', ['-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:0',
    '-cp', ['web', 'billing'].join(path.delimiter), 'example.Order'], { ephemeral: true });
  await wait(() => /address: \d+/.test(ctx.output()), '等待 JVM', ctx.details);
  const port = Number(ctx.output().match(/address: (\d+)/)[1]);
  const driver = await checkSession(ctx, { kind: 'java-attach', port }, { path: file, line: 5 }, 5, app);
  await wait(() => /\n79\r?\n/.test(ctx.output()), '等待程序输出', ctx.details);
  await wait(() => !ctx.snapshot.paused, '等待被调试进程恢复', ctx.details);
  await driver.control('pause');
  await ctx.paused(6);
  assert.equal(ctx.snapshot.stack[0].path, app);
  await ctx.exited(true);
  assert.equal(vm.exitCode, null);
});

test('Dev Studio · debugger will not execute paths outside the project or attach to an invalid port', async t => {
  const ctx = project(t);
  await assert.rejects(ctx.open({ kind: 'node', entry: __filename }, []), /相对路径/);
  await assert.rejects(ctx.open({ kind: 'node', entry: '../other/main.cjs' }, []), /相对路径/);
  await assert.rejects(ctx.open({ kind: 'java-attach', port: -1 }, []), /调试端口/);
  await assert.rejects(ctx.open({ kind: 'java-attach', port: '127.0.0.1:5015' }, []), /调试端口/);
  await assert.rejects(ctx.open({ kind: 'command', entry: 'echo dummy' }, []), /调试器/);
  const external = project(t);
  external.write('main.cjs', 'console.log("external")');
  fs.symlinkSync(external.root, path.join(ctx.root, 'other'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(ctx.open({ kind: 'node', entry: 'other/main.cjs' }, []), /outside workspace/);
  ctx.write('.env.js', 'console.log("sensitive")');
  await assert.rejects(ctx.open({ kind: 'node', entry: '.env.js' }, []), /凭据/);
  ctx.write('src/Refund.java', java);
  await assert.rejects(ctx.open({ kind: 'python', entry: 'src/Refund.java' }, []), /不匹配/);
});
