require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');

const python = process.platform === 'win32' ? 'python' : 'python3';
const helper = readFileSync(require.resolve('../../electron/main/domains/dev-studio/trial-python.py'), 'utf8');
const flags = ['-I', '-S', '-B', '-c'];
const skip = spawnSync(python, [...flags, 'import sys; assert sys.version_info >= (3, 8)']).status !== 0;

function trial(...items) {
  const child = spawnSync(python, [...flags, helper], {
    input: JSON.stringify(items.map(item => ({ path: 'refund.py', ...item }))),
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(child.status, 0, String(child.error || child.stderr));
  const data = JSON.parse(child.stdout);
  assert.equal(data.length, items.length);
  return data;
}

const source = [
  'from nonexistent_module import anything',
  'raise RuntimeError("module was executed")',
  'def refund(order: dict, amount: float = 80):',
  '    available = order["paid"] - order.get("refunded", 0)',
  '    if amount > available:',
  '        raise ValueError("金额过大")',
  '    return {"remaining": round(available - amount, 2)}',
].join('\n');

test('Python 试算从注解、字段和字面量默认值推断参数，不加载模块或调用默认值', { skip }, () => {
  const [a, b] = trial({ source }, { source: [
    'def title(name: str, enabled: bool = True, offset=-1, ids: list = factory()): pass',
    '@decorator()',
    'def wrapped(): pass',
    'def variadic(*args): pass',
    'class Box:',
    '    def method(self): pass',
  ].join('\n') });
  assert.deepEqual(a.functions, [{
    name: 'refund', line: 3, endLine: 7, params: [
      { name: 'order', kind: 'json', initial: { paid: 0, refunded: 0 } },
      { name: 'amount', kind: 'number', initial: 80 },
    ],
  }]);
  assert.deepEqual(b.functions.map(fn => fn.name), ['title']);
  assert.deepEqual(b.functions[0].params.map(p => [p.kind, p.initial]),
    [['string', ''], ['boolean', true], ['number', -1], ['json', []]]);
});

test('Python 同一输入对照两个版本的分支、局部变量和返回或异常', { skip }, () => {
  const request = { source, name: 'refund', args: [{ paid: 120, refunded: 40 }, 80] };
  const [before, after] = trial({ ...request, source: source.replace(' > ', ' >= ') }, request);
  assert.equal(before.thrown, true);
  assert.equal(before.value, 'ValueError: 金额过大');
  assert.deepEqual(before.steps.map(s => [s.kind, s.line]), [['call', 3], ['assign', 4], ['branch', 5], ['throw', 6]]);
  assert.equal(before.steps[2].value, 'True');
  assert.equal(after.value, "{'remaining': 0}");
  assert.equal(after.steps[0].locals.available, undefined);
  assert.equal(after.steps[2].locals.available, '80');
  assert.equal(after.steps[2].label, 'amount > available');
  assert.equal(after.steps[2].value, 'False');
  assert.equal(after.steps[3].kind, 'return');
});

test('Python 试算保留短路逻辑、内建函数和局部变量更新，分别处理版本错误', { skip }, () => {
  const [good, bad] = trial({ source: [
    'def pick(xs, label, enabled):',
    '    total: int = sum(xs)',
    '    total += 2',
    '    return label.strip().lower() if enabled and 0 < total <= max(xs) * 4 else None',
  ].join('\n'), name: 'pick', args: [[2, 4], ' OK ', true] }, { source: 'def invalid(:' });
  assert.equal(good.value, "'ok'");
  assert.equal(good.steps[2].locals.total, '8');
  assert.match(bad.error, /语法/);
});

test('Python 试算阻止文件访问、任意属性、被重定义的内建函数及数据膨胀', { skip }, () => {
  const request = expr => ({ source: 'def probe(): return ' + expr, name: 'probe', args: [] });
  for (const pair of [
    [request('open("refund.py")'), request('str.__class__')],
    [request('round(123, -10000)'), request('[1] * 1000000')],
    [request('"A" * 1000000000'), request('2 ** 10000000')],
    [{ source: 'len = lambda x: 0\ndef probe(): return len([1])', name: 'probe' },
      { source: 'def probe():\n' + '    x = 1\n'.repeat(64), name: 'probe' }],
    [request('"%999999999s" % 0'), request('1 / 0')],
  ]) {
    for (const result of trial(...pair)) assert.ok(result.error, JSON.stringify(result));
  }
});

test('Python 试算隐藏敏感默认值、局部变量和返回对象中的敏感字段', { skip }, () => {
  const script = 'def safe(data, password="hide_me"):\n    token = "hide_me"\n    return data';
  const results = trial({ source: script }, {
    source: script, name: 'safe', args: [{ nested: [{ apiKey: 'hide_me', id: 42 }] }, 'hide_me'],
  });
  assert.doesNotMatch(JSON.stringify(results), /hide_me/);
  assert.match(results[1].value, /42/);
});
