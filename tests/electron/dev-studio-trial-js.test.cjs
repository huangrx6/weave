require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { trialJS } = require('../../electron/main/domains/dev-studio/trial-js.cjs');

const path = 'src/services/refund.ts';
const source = `import type { Order, Refund } from '../types/order'
import { RefundError } from '../errors'
throw new Error('must not execute')
export function approveRefund(order: Order, amount: number): Refund {
  const { paid, refunded } = order
  const available = paid - refunded
  if (amount > available) {
    throw new RefundError('退款金额超过可退余额')
  }
  const remaining = available - amount
  return { orderId: order.id, amount, remaining, status: 'approved' }
}`;
const order = { id: 'ORD-1024', paid: 120, refunded: 40 };

test('JS trial discovers imported object fields from destructuring and property access', () => {
  assert.deepEqual(trialJS({ path, source }), {
    functions: [{
      name: 'approveRefund', line: 4, endLine: 12,
      params: [
        { name: 'order', kind: 'json', initial: { paid: 0, refunded: 0, id: '' } },
        { name: 'amount', kind: 'number', initial: 0 },
      ],
    }],
  });
});

test('JS trial traces actual control flow, including the exact-boundary refund change', () => {
  const run = (amount, version) => trialJS({ path, source: version, name: 'approveRefund', args: [order, amount] });
  const original = source.replace('amount > available', 'amount >= available');
  const before = run(80, original);
  const after = run(80, source);
  assert.equal(before.thrown, true);
  assert.equal(before.steps.at(-1).line, 8);
  assert.equal(before.steps.at(-1).kind, 'throw');
  assert.match(before.value, /RefundError.*退款金额超过可退余额/);
  assert.equal(before.steps[3].value, 'true');
  assert.deepEqual(after.steps.map(s => [s.line, s.kind]), [
    [4, 'call'], [5, 'assign'], [6, 'assign'], [7, 'branch'], [10, 'assign'], [11, 'return'],
  ]);
  assert.equal(after.steps[3].label, 'amount > available');
  assert.equal(after.steps[3].value, 'false');
  assert.equal(after.steps[3].locals.available, '80');
  assert.equal(after.steps[3].locals.remaining, undefined);
  assert.equal(after.steps.at(-1).locals.remaining, '0');
  assert.deepEqual(JSON.parse(after.value), { orderId: order.id, amount: 80, remaining: 0, status: 'approved' });
  for (const amount of [79, 81]) assert.equal(run(amount, original).value, run(amount, source).value);
});

test('JS trial supports typed, named, default and CommonJS exports next to JSX', () => {
  const tsx = {
    path: 'view.tsx',
    source: `interface Config { title: string; active: boolean }
      export const format = ({ title, active }: Config, max = 3) =>
        active ? title.trim().slice(0, max).toUpperCase() : ''
      export default function () { return <main /> }
      async function network() {}
      class Pricing { static total(x: number) { return Math.round(x * 100) / 100 } }`,
  };
  const { functions } = trialJS(tsx);
  assert.deepEqual(functions.map(f => f.name), ['format', 'default', 'Pricing.total']);
  assert.deepEqual(functions[0].params.map(p => p.initial), [{ title: '', active: false }, 3]);
  assert.equal(trialJS({ ...tsx, name: 'format', args: [{ title: ' weave ', active: true }] }).value, '"WEA"');
  assert.equal(trialJS({ ...tsx, name: 'Pricing.total', args: [1.234] }).value, '1.23');
  assert.match(trialJS({ ...tsx, name: 'default' }).error, /不支持/);
  const js = { path: 'api.cjs', source: 'module.exports = { double(x) { return x * 2 } }' };
  assert.equal(trialJS({ ...js, name: 'module.exports.double', args: [6] }).value, '12');
});

const run = (source, args = []) => trialJS({ path: 'calc.js', name: 'f', source, args });

test('JS trial rejects external calls, prototype access, invalid syntax and side effects', () => {
  for (const source of [
    'const f = () => require("fs")',
    'function f() { while (true) {} }',
    'function f() { process.exit(1) }',
    'const f = () => globalThis',
    'const f = () => ({}).constructor',
    'const f = () => ("abc")["__proto__"]',
    'const Math = { abs: x => x }; const f = () => Math.abs(-2)',
    'function f( {',
  ]) assert.ok(run(source).error, source);
  assert.equal(run('const f = () => true || process.exit(1)').value, 'true');
  assert.equal(run('throw Error("top level"); const f = () => 7').value, '7');
});

test('JS trial limits expanded data and trace length, and masks sensitive fields', () => {
  const statements = Array.from({ length: 65 }, (_, i) => 'const a' + i + ' = 1;');
  assert.match(run('function f() {' + statements.join('') + '}').error, /64/);
  const growth = Array.from({ length: 30 }, (_, i) => 'const a' + (i + 1) + ' = [a' + i + ',a' + i + '];');
  assert.match(run('function f(a0) {' + growth.join('') + '}', ['12345678']).error, /过大/);
  const credentials = 'function f(token = "private") { const secret = token; return { token } }';
  assert.doesNotMatch(JSON.stringify(trialJS({ path, source: credentials })), /private/);
  assert.match(run(credentials, ['confidential']).error, /敏感/);
  const visible = run('function f(user) { return user }', [{ name: 'Alice', apiKey: 'confidential' }]);
  assert.match(visible.value, /Alice/);
  assert.doesNotMatch(JSON.stringify(visible), /confidential/);
});

test('JS trial infers untyped parameters and preserves block scopes and local changes', () => {
  const code = `function f(input, offset = -1, config = { enabled: true, scale: 2 }) {
    let value = offset
    if (config.enabled) {
      const n = Number(input.trim())
      value = n * config.scale
    }
    return value
  }`;
  const result = trialJS({ path: 'calc.js', source: code });
  assert.deepEqual(result.functions[0].params.map(p => p.initial), ['', -1, { enabled: true, scale: 2 }]);
  const trial = run(code, [' 8 ']);
  assert.equal(trial.value, '16');
  assert.equal(trial.steps.at(-2).locals.n, '8');
  assert.equal(trial.steps.at(-1).locals.n, undefined);
  assert.match(run('function f() { const x = 1; x = 2; return x }').error, /可变变量/);
  let accessed = false;
  const arg = { get value() { accessed = true; return 9; } };
  assert.match(run('const f = obj => obj.value', [arg]).error, /存取器/);
  assert.equal(accessed, false);
});
