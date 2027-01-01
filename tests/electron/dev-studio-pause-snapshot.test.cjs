require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { safeCapture } = require('../../electron/main/domains/dev-studio/pause-capture.cjs');
const { createPauseTrials } = require('../../electron/main/domains/dev-studio/pause-trial.cjs');
const { createRuntime } = require('../../electron/main/domains/dev-studio/runtime.cjs');

const python = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = spawnSync(python, ['-I', '-S', '-c', 'import sys; assert sys.version_info >= (3, 8)']).status === 0;
const field = (name, value, type = 'int') => ({ name, type, value });

function project(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-pause-trial-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('暂停值 · 深拷贝可复现的数据，整体拒绝不完整、敏感或超限的参数', () => {
  const order = { paid: 120, refunds: [40], note: null, enabled: true };
  const hidden = 'hidden-data';
  const raw = {
    method: 'refund', thread: 7,
    params: [
      field('order', order, 'Order'),
      field('id', '9223372036854775807', 'long'),
      field('amount', '80.0000', 'java.math.BigDecimal'),
      field('sessionId', hidden),
      field('customer', { id: 1, account: [{ apiKey: hidden }] }),
      field('headers', { request: hidden }),
      field('payload', 'TOKEN=' + hidden),
      field('unsafe', Number.MAX_SAFE_INTEGER + 1),
      field('bad', Infinity),
      field('huge', 'x'.repeat(4097)),
      field('items', Array(65).fill(1)),
      field('reserved', JSON.parse('{"__proto__":{"value":"hidden-data"}}')),
      { name: 'missing', type: 'int', preview: '42' },
      { ...field('partial', 42), missing: 'partial' },
    ],
    locals: [field('pin', hidden), field('available', 80)],
  };
  raw.entry = raw.params;
  const snapshot = safeCapture(raw);
  order.refunds[0] = 0;
  assert.equal(snapshot.thread, '7');
  assert.doesNotMatch(JSON.stringify(snapshot), /hidden-data/);
  for (const fields of [snapshot.params, snapshot.entry]) {
    assert.deepEqual(fields[0].value, { paid: 120, refunds: [40], note: null, enabled: true });
    assert.equal(fields[1].value, '9223372036854775807');
    assert.equal(fields[2].value, '80.0000');
    for (const item of fields.slice(3)) {
      assert.ok(item.missing, item.name);
      assert.ok(!Object.hasOwn(item, 'value'), item.name);
    }
  }
  assert.ok(snapshot.locals[0].missing);
  assert.equal(snapshot.locals[1].value, 80);
  assert.equal(safeCapture({ ...raw, entry: [] }).entry, undefined);
  assert.equal(safeCapture({ ...raw, method: 'bad\nname' }), undefined);
  assert.equal(safeCapture({ method: 'refund', params: Array(33).fill(field('i', 1)) }), undefined);
});

test('Spring Boot 暂停快照排除混入普通参数、局部变量或嵌套字段的 Jasypt 口令', () => {
  const marker = 'fixture-only-marker';
  const snapshot = safeCapture({
    method: 'configure',
    params: [field('label', 'prefix-' + marker), field('region', 'west')],
    entry: [field('data', { parts: [marker] }), field('region', 'west')],
    locals: [field('map', { [marker]: 1 })],
  }, marker);
  assert.ok(snapshot.params[0].missing && snapshot.entry[0].missing && snapshot.locals[0].missing);
  assert.equal(snapshot.params[1].value, 'west');
  assert.ok(!JSON.stringify(snapshot).includes(marker));
});

test('暂停副本 · 校验当前会话、目标、帧、源码与入口来源，限制跨窗口读取和历史数量', async t => {
  const root = project(t);
  const source = 'class Calc { static int fee(int x) { return x; } }';
  fs.writeFileSync(path.join(root, 'Calc.java'), source);
  const capture = safeCapture({
    method: 'fee', owner: 'Calc', descriptor: '(I)I',
    params: [field('x', 81)], entry: [field('x', 80)], locals: [field('discount', 15)],
  });
  const controls = [];
  const data = { state: 'paused', kind: 'java-attach', capture, pauseId: 2, targetId: 'main',
    frameIndex: 1, stack: [{ path: 'Other.java', line: 4 }, { path: 'Calc.java', line: 1 }] };
  const run = { active: true, data, control(...args) { controls.push(args); } };
  const options = { root, findRun(id) { assert.equal(id, 'id'); return run; }, assertRoot() {} };
  const trials = createPauseTrials(options), other = createPauseTrials(options);
  t.after(() => { trials.close(); other.close(); });
  const request = { action: 'capture', id: 'id', frame: 1, path: 'Calc.java', pauseId: 2, targetId: 'main' };
  for (const mismatch of [{ frame: 0 }, { pauseId: 1 }, { targetId: 'other' }, { path: '../Calc.java' }]) {
    assert.match((await trials.request({ ...request, ...mismatch })).error, /暂停点|调用栈/);
  }
  assert.deepEqual(await trials.request({ ...request, action: 'entry' }), { armed: true });
  assert.deepEqual(controls, [['capture-entry', 1, 'main']]);
  const { snapshot } = await trials.request({ ...request, source: 'forged', params: [], method: 'other' });
  assert.equal(snapshot.source, source);
  assert.equal(snapshot.method, 'fee');
  assert.equal(snapshot.descriptor, '(I)I');
  assert.deepEqual(snapshot.params, [field('x', 81)]);
  assert.equal(snapshot.fromEntry, false);
  assert.ok(!Object.hasOwn(snapshot, 'locals'));
  const fromEntry = await trials.request({ ...request, fromEntry: true });
  assert.deepEqual(fromEntry.snapshot.params, [field('x', 80)]);
  assert.equal(fromEntry.snapshot.fromEntry, true);
  const compare = { action: 'compare', snapshotId: snapshot.id, args: [] };
  assert.match((await other.request(compare)).error, /失效/);
  assert.match((await trials.request(compare)).error, /参数数量/);
  for (let i = 0; i < 2; i++) assert.ok((await trials.request(request)).snapshot);
  assert.match((await trials.request(compare)).error, /失效/);
  const activeId = fromEntry.snapshot.id;
  assert.match((await trials.request({ ...compare, snapshotId: activeId })).error, /参数数量/);
  data.capture = safeCapture({ method: 'fee', params: [field('token', 'hidden-data')] });
  assert.match((await trials.request(request)).error, /无法完整读取/);
  assert.match((await trials.request({ ...request, fromEntry: true })).error, /没有记录/);
  run.active = false;
  assert.match((await trials.request(request)).error, /暂停点|调用栈/);
  trials.close();
  assert.match((await trials.request({ ...compare, snapshotId: activeId })).error, /失效/);
});

const examples = [
  { kind: 'node', file: 'order.cjs', runtime: process.execPath, source: [
    'function refund(order, amount) {',
    '  const available = order.paid - order.refunded;',
    '  if (amount > available) {',
    '    return -1;',
    '  }',
    '  return available - amount;',
    '}',
    'console.log(refund({ paid: 120, refunded: 40 }, 80));',
    'console.log(refund({ paid: 120, refunded: 40 }, 79));',
  ] },
  { kind: 'python', file: 'order.py', runtime: python, source: [
    'def refund(order, amount):',
    '    available = order["paid"] - order["refunded"]',
    '    if amount > available:',
    '        return -1',
    '    return available - amount',
    'print(refund({"paid": 120, "refunded": 40}, 80))',
    'print(refund({"paid": 120, "refunded": 40}, 79))',
  ] },
];

for (const { kind, file, runtime, source } of examples) {
  test(kind + ' · 实际断点采参后修改 B，恢复执行后复用原始副本，不写回 A 或调试进程',
    { skip: kind === 'python' && !hasPython }, async t => {
      const root = project(t);
      const filename = path.join(root, file);
      fs.writeFileSync(filename, source.join('\n'));
      const settings = [];
      const studio = createRuntime({
        cwd: root, changed() {}, assertOpen() {},
        database: { getSetting() { return {}; }, setSetting(key, data) { settings.push(data); } },
      });
      t.after(() => studio.dispose());
      const config = { id: kind, name: 'refund', kind, runtime, entry: file, args: [] };
      await studio.request({ action: 'start', config, debug: true, points: [{ path: file, line: 3 }] });
      async function wait(ready) {
        const end = Date.now() + 15000;
        for (;;) {
          const { runs: [run] } = await studio.request({ action: 'state' });
          if (ready(run)) return run;
          if (run.state === 'failed' || Date.now() > end) assert.fail(run.error || '等待调试状态超时 ' + run.state);
          await delay(20);
        }
      }
      const first = await wait(run => run.state === 'paused');
      const req = { action: 'capture', id: first.id, frame: 0, path: file, pauseId: first.pauseId };
      assert.equal(first.capture.method, 'refund');
      assert.equal(first.capture.locals.find(p => p.name === 'available').value, 80);
      assert.match((await studio.pauseTrial({ ...req, action: 'entry' })).error, /不支持/);
      const { snapshot } = await studio.pauseTrial(req);
      const order = { paid: 120, refunded: 40 };
      assert.deepEqual(snapshot.params.map(p => p.value), [order, 80]);
      const compare = { action: 'compare', snapshotId: snapshot.id, args: [order, 81],
        source: 'forged', baseline: 'forged', original: [order, 10] };
      const result = await studio.pauseTrial(compare);
      assert.equal(result.error, undefined);
      assert.equal(result.base.value, '0');
      assert.equal(result.current.value, '-1');
      assert.equal(result.base.steps.find(s => s.kind === 'branch').value.toLowerCase(), 'false');
      assert.equal(result.current.steps.find(s => s.kind === 'branch').value.toLowerCase(), 'true');
      const resume = { action: 'control', id: first.id, command: 'resume' };
      await studio.request(resume);
      const second = await wait(run => run.state === 'paused' && run.pauseId !== first.pauseId);
      assert.equal(second.capture.params[1].value, 79);
      assert.match((await studio.pauseTrial(req)).error, /暂停点|调用栈/);
      await studio.request(resume);
      const done = await wait(run => run.state === 'done');
      assert.equal(done.capture, undefined);
      assert.equal(done.pauseId, undefined);
      assert.match(done.log, /0\r?\n1/);
      assert.doesNotMatch(JSON.stringify(settings), /paid|refunded|snapshot/);
      // The same case stays reproducible even if the project changes after capture.
      fs.writeFileSync(filename, 'changed after the pause');
      const repeat = await studio.pauseTrial({ ...compare, args: [order, 75] });
      assert.equal(repeat.base.value, '0');
      assert.equal(repeat.current.value, '5');
      await studio.pauseTrial({ action: 'drop', snapshotId: snapshot.id });
      assert.match((await studio.pauseTrial(compare)).error, /失效/);
    });
}
