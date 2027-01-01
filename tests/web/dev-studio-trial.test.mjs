import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findFunction, initialFields, readFields, traceOf, traceInputs, numericCondition, hintsFor,
} from '../../web/src/features/dev-studio/trial-model.ts';

const step = (kind, line, label, value) => ({ kind, line, label, value, locals: { amount: '80', available: '80' } });
const before = [step('call', 2, 'approve', ''), step('branch', 4, 'amount >= available', 'true'),
  step('throw', 5, '抛出异常', 'Error')];
const after = [step('call', 6, 'approve', ''), step('branch', 8, 'amount > available', 'false'),
  step('assign', 9, 'remaining', '0'), step('return', 10, '返回', '0')];

test('断点改参优先定位首个路径变化，缺失 B 时不画虚假分歧', () => {
  const base = { steps: [step('assign', 8, 'subtotal', '8'), ...before] };
  const current = { steps: [step('assign', 8, 'subtotal', '9'), before[0],
    { ...before[1], value: 'false' }, step('stop', 10, 'pay()', '未执行')] };
  const trace = traceInputs({ base, current });
  assert.equal(trace.fork, 2);
  assert.equal(trace.start, 2);
  assert.equal(trace.pairs[3].current.kind, 'stop');
  assert.equal(traceInputs({ base, error: 'B · 缺少新余额' }).pairs.length, 0);
  assert.equal(traceInputs({ base, current: base }).fork, -1);
  const moved = { steps: base.steps.map((v, i) => i === 2 ? { ...v, line: 14 } : v) };
  assert.equal(traceInputs({ base, current: moved }).fork, 2);
});

test('选择光标所在的函数，区分数值零、布尔、文本和复合参数', () => {
  const list = [{ name: 'first', line: 1, endLine: 2 }, { name: 'second', line: 4, endLine: 9 }];
  assert.equal(findFunction(list, 9).name, 'second');
  assert.equal(findFunction(list, 3).name, 'first');
  const params = [
    { name: 'n', kind: 'number', initial: 0 }, { name: 'flag', kind: 'boolean', initial: false },
    { name: 'label', kind: 'string', initial: '0' }, { name: 'order', kind: 'json', initial: { paid: 120 } },
  ];
  const fields = initialFields(params);
  assert.deepEqual(readFields(params, fields), [0, false, '0', { paid: 120 }]);
  assert.throws(() => readFields(params, ['', ...fields.slice(1)]), /数字/);
  assert.throws(() => readFields(params, [...fields.slice(0, 3), '{']), /order/);
});

test('两版行号错开也按步骤找到首次分歧，旧版单独结束的步骤不标到当前源码', () => {
  const { fork, pairs, start } = traceOf({ base: { steps: before }, current: { steps: after } });
  assert.equal(fork, 1);
  assert.equal(start, fork);
  assert.equal(pairs.length, 4);
  assert.equal(pairs[3].base, undefined);
  assert.deepEqual(hintsFor(pairs, fork, true).find(h => h.active), { line: 8, text: 'true → false', active: true });
  assert.equal(hintsFor(pairs, fork, false).find(h => h.active).text, '80 > 80 → false');
  const reversed = traceOf({ base: { steps: after }, current: { steps: before } });
  assert.equal(hintsFor(reversed.pairs, 3, true).some(h => h.active), false);
});

test('相同结果不虚构分歧，不对复杂表达式做二次求值', () => {
  const other = after.map(s => ({ ...s, line: s.line + 1 }));
  other[1].label = 'order.amount >= available';
  assert.equal(traceOf({ base: { steps: other }, current: { steps: after } }).fork, -1);
  assert.equal(traceOf({ current: { steps: after } }).fork, -1);
  assert.equal(numericCondition(other[1]), undefined);
  assert.equal(numericCondition({ ...after[1], label: 'getAmount() > available' }), undefined);
  const sameLine = traceOf({ current: { steps: after.map(s => ({ ...s, line: 1 })) } });
  assert.equal(hintsFor(sameLine.pairs, 1, false).length, 1);
});
