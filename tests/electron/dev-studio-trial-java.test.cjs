require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { trialJava } = require('../../electron/main/domains/dev-studio/trial-java.cjs');

const jdk = spawnSync(process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'javac') : 'javac', ['-version'], { encoding: 'utf8' });
const hasJdk = jdk.status === 0 && Number((jdk.stdout + jdk.stderr).match(/javac (\d+)/)?.[1]) >= 11;
const source = `package demo;
import unknown.notInstalled;
class Refund {
  static { System.exit(1); }
  @CustomAnnotation
  static int refund(int paid, int refunded, int amount) {
    int available = paid - refunded;
    if (amount > available) throw new RefundError("超过可退余额");
    return available - amount;
  }
}`;

test('Java 试算使用同一组参数对照两版执行，不加载类、依赖或注解', { skip: !hasJdk }, async () => {
  const row = { source, name: 'refund', args: [120, 40, 80] };
  const [current, old] = await trialJava([row, { ...row, source: source.replace(' > ', ' >= ') }]);
  assert.equal(current.value, '0', current.error);
  assert.deepEqual(current.steps.map(s => [s.kind, s.line]), [['call', 5], ['assign', 7], ['branch', 8], ['return', 9]]);
  assert.deepEqual(current.steps[2].locals, { paid: '120', refunded: '40', amount: '80', available: '80' });
  assert.equal(current.steps[2].value, 'false');
  assert.equal(old.steps[2].value, 'true');
  assert.equal(old.steps.at(-1).kind, 'throw');
  assert.equal(old.thrown, true);
  assert.equal(old.value, 'RefundError: 超过可退余额');
});

test('Java 重载可区分，推断三种参数并保留字符串换行与引号', { skip: !hasJdk }, async () => {
  const source = `class Pricing {
    String quote(String label, double cost, boolean sale) {
      double total = sale && !label.isBlank() ? cost * 0.5 : cost;
      return label + total;
    }
    long quote(long cost) { return cost / 2; }
  }`;
  const name = 'Pricing.quote(String,double,boolean)';
  const [discovery, result] = await trialJava([{ source }, { source, name, args: ['"单价"\n', 7, true] }]);
  assert.deepEqual(discovery.functions.map(f => f.name), [name, 'Pricing.quote(long)']);
  assert.deepEqual(discovery.functions[0], { name, line: 2, endLine: 5, params: [
    { name: 'label', kind: 'string', initial: '' },
    { name: 'cost', kind: 'number', initial: 0 },
    { name: 'sale', kind: 'boolean', initial: false },
  ] });
  assert.equal(result.value, '"单价"\n3.5', result.error);
  assert.equal(result.steps[1].kind, 'branch');
});

test('Java 试算拒绝任意调用，语法错误只影响对应版本', { skip: !hasJdk }, async () => {
  const name = 'read';
  const [blocked, invalid] = await trialJava([
    { name, source: 'class A { String read() { return System.getenv("PATH"); } }' },
    { name, source: 'class A { int read() { return 2 + ; } }' },
  ]);
  assert.match(blocked.error, /外部变量|不支持/);
  assert.match(invalid.error, /第 1 行语法错误/);
});

test('Java 试算校验输入，限制执行步数', { skip: !hasJdk }, async () => {
  const [bad, capped] = await trialJava([
    { source, name: 'refund', args: [0.5, 0, 1] },
    { source: 'class A { int test() { ' + 'if (false) return 2; '.repeat(64) + 'return 0; } }', name: 'test' },
  ]);
  assert.match(bad.error, /int/);
  assert.match(capped.error, /64 步/);
});

test('Java 局部赋值保持变量类型，短路求值不触发未执行的分支', { skip: !hasJdk }, async () => {
  const source = `class Rules {
    double apply(int count) {
      double total = 0;
      if (count > 0 && 10 / count > 0) {
        int unit = 5;
        total = count * unit;
      }
      return total / 2;
    }
  }`;
  const [sale, empty] = await trialJava([1, 0].map(n => ({ source, name: 'apply', args: [n] })));
  assert.equal(sale.value, '2.5', sale.error);
  assert.equal(sale.steps.at(-2).locals.unit, '5');
  assert.equal(sale.steps.at(-1).locals.unit, undefined);
  assert.equal(empty.value, '0.0', empty.error);
});

test('Java 试算仅收有限数值、布尔和文本参数', async () => {
  await assert.rejects(trialJava([{ source, name: 'refund', args: [{}] }]), /试算参数/);
  await assert.rejects(trialJava([{ source, name: 'refund', args: [Infinity] }]), /试算参数/);
});
