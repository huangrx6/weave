require('./helpers/isolated-studio-data.cjs');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { trial } = require('../../electron/main/domains/dev-studio/trial.cjs');
const { release } = require('../../electron/main/domains/dev-studio/trial-worker.cjs');

after(release);

function fixture(t, file, source) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-trial-')));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const target = path.join(cwd, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, source);
  return { cwd, path: file, source };
}

test('试算使用编辑器 TS 草稿与 Git HEAD，保留磁盘和暂存区原样', async t => {
  const source = [
    'throw new Error("do not load this module")',
    'export function approve(amount: number) {',
    '  const available = 80',
    '  if (amount > available) throw new Error("超出余额")',
    '  return available - amount',
    '}',
  ].join('\n');
  const file = fixture(t, 'src/退款 [v1].ts', source.replace(' > ', ' >= '));
  const git = (...args) => execFileSync('git', ['-C', file.cwd, ...args], { encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Weave Test');
  git('config', 'user.email', 'test@weave.invalid');
  git('add', '.');
  git('commit', '-qm', 'Initial', '--no-gpg-sign');
  const target = path.join(file.cwd, file.path);
  fs.writeFileSync(target, source.replace('80', '90'));
  git('add', '.');
  fs.writeFileSync(target, source.replace('80', '100'));
  const status = git('status', '--porcelain');
  const scan = await trial({ ...file, source });
  assert.deepEqual(scan.functions[0].params, [{ name: 'amount', kind: 'number', initial: 0 }]);
  const request = { ...file, source, name: 'approve', args: [80] };
  const result = await trial(request);
  assert.equal(result.baseLabel, 'Git HEAD');
  assert.equal(result.current.value, '0');
  assert.equal(result.current.thrown, false);
  assert.equal(result.base.thrown, true);
  assert.match(result.base.value, /超出余额/);
  assert.deepEqual(result.current.steps.map(s => s.line), [2, 3, 4, 5]);
  assert.equal(result.current.steps[2].locals.available, '80');
  assert.equal(result.current.steps[2].value, 'false');
  assert.equal(result.base.steps[2].value, 'true');

  const pinned = await trial({ ...request, baseline: source.replace('80', '85') });
  assert.equal(pinned.baseLabel, '固定版本');
  assert.equal(pinned.base.value, '5');
  assert.equal(pinned.current.value, '0');
  assert.equal(fs.readFileSync(target, 'utf8'), source.replace('80', '100'));
  assert.equal(git('status', '--porcelain'), status);
  assert.equal(git('show', ':' + file.path), source.replace('80', '90'));
});

test('无 Git 项目对照 JS 磁盘版本，内容一致时可单独试算', async t => {
  const file = fixture(t, 'calc.js', 'const cost = qty => qty * 2');
  const request = { ...file, name: 'cost', args: [7] };
  const saved = await trial(request);
  assert.equal(saved.current.value, '14');
  assert.equal(saved.base, undefined);
  assert.match(saved.note, /基线/);
  const draft = await trial({ ...request, source: 'const cost = qty => qty * 3' });
  assert.equal(draft.baseLabel, '磁盘版本');
  assert.equal(draft.base.value, '14');
  assert.equal(draft.current.value, '21');
  const same = await trial({ ...request, baseline: file.source });
  assert.deepEqual(same.base, same.current);
});

test('基线缺少同名函数仍返回当前结果，当前版本的解析或调用错误不会伪造执行轨迹', async t => {
  const file = fixture(t, 'calc.mjs', 'export function f(x) { return x + 1 }');
  const request = { ...file, name: 'f', args: [3] };
  const mismatch = await trial({ ...request, baseline: 'export function g() {}' });
  assert.equal(mismatch.current.value, '4');
  assert.equal(mismatch.base, undefined);
  assert.match(mismatch.note, /固定版本.*无法对照/);
  for (const source of ['export function f(', 'function f() { return fetch("unused") }']) {
    const result = await trial({ ...request, source });
    assert.ok(result.error);
    assert.equal(result.current, undefined);
  }
});

test('试算限制项目边界、文件类型、源码大小及参数形状', async t => {
  const request = { ...fixture(t, 'calc.js', 'function f(x) { return x }'), name: 'f', args: [1] };
  const invalid = [
    ...['../calc.js', '/calc.js', '.git/a.js', 'src\\calc.js', 'missing.js', 'file.txt'].map(file => ({ path: file })),
    { name: '' }, { source: 'x\0' }, { source: '中'.repeat(90000) }, { baseline: 'x'.repeat(262145) },
    { args: null }, { args: [{}].concat(Array(32).fill(0)) }, { args: [NaN] }, { args: [new Date()] },
    { args: [JSON.parse('{"__proto__":1}')] }, { args: [{ nested: { constructor: 1 } }] },
    { args: [Array(2050).fill(true)] }, { args: ['中'.repeat(12000)] },
  ];
  if (process.platform !== 'win32') {
    const external = fixture(t, 'outside.js', request.source);
    fs.symlinkSync(path.join(external.cwd, external.path), path.join(request.cwd, 'outside.js'));
    invalid.push({ path: 'outside.js' });
  }
  for (const [i, input] of invalid.entries()) {
    const result = await trial({ ...request, ...input });
    assert.ok(result.error, '未拒绝非法请求 ' + i);
    assert.equal(result.current, undefined);
  }
});

const python = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = spawnSync(python, ['-I', '-S', '-B', '-c', 'import sys; assert sys.version_info >= (3, 8)']).status === 0;

test('Python 入口以隔离解释器扫描和对照，项目同名模块不会运行', { skip: !hasPython }, async t => {
  const file = fixture(t, 'cost.py', [
    'import does_not_exist',
    'def cost(qty: int):',
    '    if qty <= 0:',
    '        raise ValueError("数量不合法")',
    '    return qty * 2',
  ].join('\n'));
  fs.writeFileSync(path.join(file.cwd, 'ast.py'), 'raise RuntimeError("shadowed")');
  const scan = await trial(file);
  assert.equal(scan.functions[0].name, 'cost');
  assert.equal(scan.functions[0].params[0].kind, 'number');
  const result = await trial({ ...file, source: file.source.replace('<=', '<'), name: 'cost', args: [0] });
  assert.equal(result.current.value, '0');
  assert.equal(result.baseLabel, '磁盘版本');
  assert.equal(result.base.thrown, true);
  assert.match(result.base.value, /数量不合法/);
  assert.equal(result.current.steps[1].line, 3);
  assert.equal(result.current.steps[1].value, 'False');
});
