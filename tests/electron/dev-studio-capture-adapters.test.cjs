require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createDebugger } = require('../../electron/main/domains/dev-studio/debug.cjs');

const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
const hasJava = javac.status === 0 && Number((javac.stdout + javac.stderr).match(/javac (\d+)/)?.[1]) >= 11;
const python = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = spawnSync(python, ['-c', 'import sys; assert sys.version_info >= (3, 8)']).status === 0;

// Launch generated programs only. Count pause events, not distinct source
// locations: the next invocation can stop on the same method and line.
async function fixture(t, file, code, line, config) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-paused-values-')));
  const pending = [], children = [];
  let driver, output = '';
  const log = text => { output += text; };
  const start = (exe, args, { silent = false } = {}) => {
    const child = spawn(exe, args, { cwd: root, stdio: 'pipe' });
    if (!silent) { child.stdout.on('data', log); child.stderr.on('data', log); }
    children.push(child);
    return child;
  };
  const wait = async predicate => {
    const end = Date.now() + 20000;
    while (!predicate()) {
      if (Date.now() > end) assert.fail('等待示例程序超时 ' + output.slice(-1024));
      await delay(20);
    }
  };
  t.after(async () => {
    driver?.close();
    await Promise.all(children.map(async c => {
      if (c.pid && c.exitCode === null && !c.signalCode) {
        const done = once(c, 'close');
        c.kill();
        await done;
      }
    }));
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(root, file), code);
  if (config.kind === 'java-attach') {
    const compile = spawnSync('javac', ['-proc:none', '-g:lines,source', file], { cwd: root });
    assert.equal(compile.status, 0, String(compile.stderr));
    start('java', ['-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:0', '-cp', root, 'Order']);
    await wait(() => /address: \d+/.test(output));
    config.port = Number(output.match(/address: (\d+)/)[1]);
  }
  driver = await createDebugger({
    root, cwd: root, points: [{ path: file, line }], spawn: start, log, config: { args: [], entry: file, ...config },
    update(patch) { if (patch.paused) pending.push(patch); },
  });
  return {
    async capture(action, index) {
      if (action) await driver.control(action, index);
      await wait(() => pending.length > 0);
      const data = pending.shift();
      assert.ok(data.capture, '未读到参数 ' + JSON.stringify(data.stack));
      assert.doesNotMatch(JSON.stringify(data), /hidden-value/);
      return data.capture;
    },
    async arm() {
      await driver.control('capture-entry', 0);
      await wait(() => output.includes('已设置记录下次入口参数'));
    },
    async finish() {
      await driver.control('resume');
      await wait(() => output.includes('DONE'));
      assert.doesNotMatch(output, /GETTER_RAN/);
    },
  };
}

function verify(capture) {
  assert.equal(capture.method, 'refund');
  assert.deepEqual(capture.params.map(p => p.name), ['amount', 'order', 'blocked', 'token']);
  assert.equal(capture.params[0].value, 81);
  assert.deepEqual(capture.params[1].value, { paid: 120, lines: [30, 90] });
  assert.ok(capture.params[2].missing);
  assert.ok(capture.params[3].missing);
  assert.equal(capture.locals.find(p => p.name === 'available').value, 80);
}

test('Node · 解析当前 V8 函数的参数，保留真实值，不触发 getter', async t => {
  const ctx = await fixture(t, 'main.cjs', [
    'function refund(amount, order, blocked, token) {',
    '  amount += 1;',
    '  const available = order.paid - 40;',
    '  return amount > available;',
    '}',
    'const blocked = { get value() { console.log("GETTER_RAN"); } };',
    'refund(80, { paid:120, lines:[30,90] }, blocked, "hidden-value");',
    'console.log("DONE");',
  ].join('\n'), 4, { kind: 'node', runtime: process.execPath });
  verify(await ctx.capture());
  await ctx.finish();
});

test('Python · 仅复制内建标量及容器，不调用自定义对象协议', { skip: !hasPython }, async t => {
  const ctx = await fixture(t, 'main.py', [
    'def refund(amount, order, blocked, token):',
    '    amount += 1',
    '    available = order["paid"] - 40',
    '    return amount > available',
    'class Meta(type):',
    '    @property',
    '    def __name__(cls): print("GETTER_RAN")',
    'class Blocked(dict, metaclass=Meta):',
    '    def items(self): print("GETTER_RAN")',
    '    def __repr__(self): print("GETTER_RAN")',
    'refund(80, {"paid":120, "lines":[30,90]}, Blocked(), "hidden-value")',
    'print("DONE")',
  ].join('\n'), 4, { kind: 'python', runtime: python });
  verify(await ctx.capture());
  await ctx.finish();
});

test('JDI · 匹配方法、调用层级和暂停帧，入口复制保留 DTO 原值及精确金额', { skip: !hasJava }, async t => {
  const ctx = await fixture(t, 'Order.java', [
    'import java.math.BigDecimal;',
    'class Order {',
    '  int paid = 120;',
    '  public int getPaid() { System.out.println("GETTER_RAN"); return paid; }',
    '  static int refund(String id, int amount, Order order, long serial, BigDecimal price, String token) {',
    '    id += "-current"; amount++; order.paid -= 10;',
    '    if (amount == 81) refund("nested", 11, new Order(), serial, price, token);',
    '    int available = order.paid - 30;',
    '    return amount > available ? 0 : amount;',
    '  }',
    '  public static void main(String[] args) {',
    '    for (int n : new int[]{20, 80, 25})',
    '      refund("ORD", n, new Order(), Long.MAX_VALUE, new BigDecimal("12345678901234567890.1230"), "hidden-value");',
    '    System.out.println("DONE");',
    '  }',
    '}',
  ].join('\n'), 9, { kind: 'java' });
  const first = await ctx.capture();
  assert.equal(first.owner, 'Order');
  assert.equal(first.method, 'refund');
  assert.equal(first.descriptor, '(Ljava/lang/String;ILOrder;JLjava/math/BigDecimal;Ljava/lang/String;)I');
  assert.equal(first.params[1].value, 21);
  assert.equal(first.locals.find(x => x.name === 'available').value, 80);
  assert.equal(first.entry, undefined);
  await ctx.arm();
  const child = await ctx.capture('resume');
  assert.equal(child.params[1].value, 12);
  assert.equal(child.entry, undefined, '递归调用不能套用外层参数');
  const outer = await ctx.capture('frame', 1);
  assert.equal(outer.params[0].value, 'ORD-current');
  assert.equal(outer.params[1].value, 81);
  assert.deepEqual(outer.params[2].value, { paid: 110 });
  assert.deepEqual(outer.entry.slice(0, 5).map(p => p.value),
    ['ORD', 80, { paid: 120 }, '9223372036854775807', '12345678901234567890.1230']);
  assert.ok(outer.entry[5].missing);
  assert.equal((await ctx.capture('frame', 0)).entry, undefined);
  assert.deepEqual((await ctx.capture('frame', 1)).entry, outer.entry);
  assert.equal((await ctx.capture('resume')).params[1].value, 81);
  const last = await ctx.capture('resume');
  assert.equal(last.params[1].value, 26);
  assert.equal(last.entry, undefined);
  await ctx.finish();
});

test('JDI · 无局部变量表时按参数位置读取，缺名不编造业务字段', { skip: !hasJava }, async t => {
  const ctx = await fixture(t, 'Order.java', [
    'class Order {',
    '  static int run(String id, int amount) {',
    '    return amount;',
    '  }',
    '  public static void main(String[] args) { run("ORD", 80); run("ORD2", 42); System.out.println("DONE"); }',
    '}',
  ].join('\n'), 3, { kind: 'java-attach' });
  const capture = await ctx.capture();
  assert.deepEqual(capture.params, [
    { name: 'arg0', type: 'java.lang.String', value: 'ORD' },
    { name: 'arg1', type: 'int', value: 80 },
  ]);
  assert.deepEqual(capture.locals, []);
  await ctx.arm();
  // The user breakpoint and entry probe share the exact instruction.
  const next = await ctx.capture('resume');
  assert.equal(next.params[0].value, 'ORD2');
  assert.deepEqual(next.entry, next.params);
  await ctx.finish();
});

test('JDI · 同一方法的并发请求只匹配首次进入的线程', { skip: !hasJava }, async t => {
  const ctx = await fixture(t, 'Order.java', [
    'class Order {',
    '  static int run(int amount) {',
    '    amount++;',
    '    if (amount == 21) {',
    '      Thread other = new Thread(() -> run(30));',
    '      other.start();',
    '      try { other.join(); } catch (InterruptedException e) { throw new AssertionError(e); }',
    '    }',
    '    return amount;',
    '  }',
    '  public static void main(String[] args) { run(10); run(20); System.out.println("DONE"); }',
    '}',
  ].join('\n'), 9, { kind: 'java' });
  const first = await ctx.capture();
  await ctx.arm();
  const other = await ctx.capture('resume');
  assert.notEqual(other.thread, first.thread);
  assert.equal(other.params[0].value, 31);
  assert.equal(other.entry, undefined);
  const parent = await ctx.capture('resume');
  assert.equal(parent.thread, first.thread);
  assert.equal(parent.params[0].value, 21);
  assert.equal(parent.entry[0].value, 20);
  await ctx.finish();
});
