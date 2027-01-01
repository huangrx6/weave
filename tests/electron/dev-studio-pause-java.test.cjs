require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { trialJava } = require('../../electron/main/domains/dev-studio/trial-java.cjs');

const jdk = spawnSync(process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'javac') : 'javac', ['-version'], { encoding: 'utf8' });
const java = { skip: !(jdk.status === 0 && Number((jdk.stdout + jdk.stderr).match(/javac (\d+)/)?.[1]) >= 11) };
const slot = (name, type, value) => ({ name, type, value });
const source = [
  'package store;',
  '@Service class Checkout {',
  '  String deduct(String account, int units) {',
  '    int left = inventory.available(account);',
  '    if (units > left) return "LIMIT";',
  '    return gateway.send(account, units);',
  '  }',
  '  String deduct(String account, long units) { return "OTHER"; }',
  '}',
].join('\n');
const pause = {
  method: 'deduct', owner: 'store.Checkout', descriptor: '(Ljava/lang/String;I)Ljava/lang/String;', line: 5,
  params: [slot('account', 'java.lang.String', 'acct'), slot('units', 'int', 10)], locals: [slot('left', 'int', 10)],
};
function row(args, override = {}, text = source) {
  return { source: text, name: override.method || pause.method, args, pause: { ...pause, ...override } };
}

test('Java 断点对照只从当前语句继续，同一方法的两组实参走不同分支，外部调用前停止', java, async () => {
  const [a,b] = await trialJava([row(['acct', 10]), row(['acct', 11])]);
  assert.deepEqual(a.steps?.map(s => [s.kind, s.line]), [['call',3],['branch',5],['stop',6]], a.error);
  assert.equal(a.steps[1].value, 'false');
  assert.equal(a.steps.at(-1).label, 'gateway.send(account, units)');
  assert.equal(a.stopped, true);
  assert.equal(b.value, 'LIMIT', b.error);
  assert.equal(b.steps[1].value, 'true');
  assert.deepEqual(b.steps[1].locals, { account: 'acct', units: '11', left: '10' });
});

test('Java 断点对照不复用旧依赖，缺失的变量也不能按零处理', java, async () => {
  const [changed, missing] = await trialJava([row(['new', 10]), row(['acct', 10], { locals: [] })]);
  assert.match(changed.error, /account.*缺少.*left/);
  assert.match(missing.error, /left/);
});

test('Java 断点试算核对包名、声明类、重载描述符和实际行号', java, async () => {
  const [owner, overload] = await trialJava([row(['acct', 10], { owner:'other.Checkout' }),
    row(['acct', 10], { descriptor: '(Ljava/lang/String;J)Ljava/lang/String;' })]);
  assert.match(owner.error, /包名|类名/);
  assert.match(overload.error, /签名/);
});

test('Java 无局部变量表时按位置归入源码形参，入口回放不套用后续暂停值', java, async () => {
  const bySlot = { params: pause.params.map((p,i) => ({ ...p, name:'arg' + i })) };
  const text = source.replace('int left = inventory.available(account);','units = units + 1;').replace('units > left','units > 10');
  const [atBreak, entry] = await trialJava([row(['acct',10], { ...bySlot, locals:[] }, text),
    row(['acct',10], { ...bySlot, fromEntry:true, locals:[] }, text)]);
  assert.equal(atBreak.steps?.[1].locals.units, '10', atBreak.error);
  assert.equal(atBreak.stopped, true);
  assert.equal(entry.steps?.[1].locals.units, '11', entry.error);
  assert.equal(entry.value, 'LIMIT');
});

test('Java BigDecimal 精确对照，无 double 舍入，long 参数保持十进制文本', java, async () => {
  const large = '9007199254740993.30';
  const data = {
    descriptor: '(JLjava/math/BigDecimal;)Ljava/lang/String;',
    params: [slot('account','long','9223372036854775807'), slot('units','java.math.BigDecimal',large)],
    locals: [slot('left','java.math.BigDecimal',large)],
  };
  const text = source.replace('@Service', 'import java.math.BigDecimal; @Service')
    .replace('String account, int units', 'long account, BigDecimal units')
    .replace('int left', 'BigDecimal left').replace('units > left','units.compareTo(left) > 0');
  const [a,b] = await trialJava([large, '9007199254740993.31'].map(x => row(['9223372036854775807',x],data,text)));
  assert.equal(a.steps?.[1].value, 'false', a.error);
  assert.equal(a.steps[1].locals.account, '9223372036854775807');
  assert.equal(a.steps[1].locals.units, large);
  assert.equal(b.value, 'LIMIT', b.error);
});

test('Java 普通 DTO 只读复制字段，遇到 getter 则停止，不构造对象', java, async () => {
  const dto = { quantity: 15 };
  const data = {
    descriptor: '(Ljava/lang/String;Lstore/Request;)Ljava/lang/String;',
    params: [pause.params[0],slot('units','store.Request',dto)],
  };
  const text = source.replace('int units','Request units').replace('units > left','units.quantity > left');
  const [plain, getter] = await trialJava([row(['acct',dto],data,text),row(['acct',dto],data,text.replace('.quantity','.getQuantity()'))]);
  assert.equal(plain.value, 'LIMIT', plain.error);
  assert.equal(getter.stopped, true, getter.error);
  assert.match(getter.value, /getQuantity/);
});

test('Java 断点前的纯局部计算可以重算，依赖调用不按纯表达式处理', java, async () => {
  const text = source.replace('inventory.available(account)', '20 - units').replace('return gateway.', 'return this.gateway.');
  const [a,b] = await trialJava([10,11].map(n => row(['acct', n], {}, text)));
  assert.equal(a.stopped, true, a.error);
  assert.equal(a.steps.at(-1).label, 'this.gateway.send(account, units)');
  assert.equal(b.steps?.[1].locals.left, '9', b.error);
  assert.equal(b.value, 'LIMIT');
});

test('Java 参数类型与调试签名不符时拒绝试算，不能将基本类型错误补成 null', java, async () => {
  const [mismatch, invalid] = await trialJava([row(['acct','10'], {
    params: [pause.params[0],slot('units','long','10')],
  }),row(['acct', null])]);
  assert.match(mismatch.error, /类型.*签名/);
  assert.match(invalid.error, /null/);
});
