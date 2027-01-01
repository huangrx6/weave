import assert from 'node:assert/strict';
import test from 'node:test';
import { previewQuota } from '../../electron/main/domains/models/provider-quota-config.cjs';
import { quotaReadings, quotaNotice, quotaLabel, shortPercent } from '../../web/src/features/models/quota-readings.ts';

const value = (label, value, summary = false) => ({ label, value, summary });
const percent = (label, n, summary) => ({ ...value(label, `${n}%`, summary), percent: n });

test('the picker consumes the same projected amounts, subscriptions, counts and fractions as settings', () => {
  const fields = [
    { label: '套餐', path: 'plan', format: 'enum', translations: 'pro=专业版', summary: true },
    { label: '余额', path: 'credit', format: 'number', unit: '元', summary: false },
    { label: '本周剩余', path: 'ratio', format: 'fraction', summary: false },
    { label: '剩余请求', path: 'count', format: 'number', unit: '次', summary: true },
    { label: '名义费率', path: 'rate', format: 'number', unit: '%', summary: false },
  ];
  const metrics = previewQuota({ fields, sample: JSON.stringify({ plan: 'pro', credit: 9.8, ratio: .75, count: 42, rate: 3 }) });
  const { details, summary } = quotaReadings(metrics);
  assert.deepEqual(details.map(item => item.value), ['专业版', '9.8 元', '75%', '42 次', '3 %']);
  assert.deepEqual(details.map(item => item.kind), ['status', 'balance', 'percent', 'count', 'count']);
  assert.deepEqual(details.map(item => item.percent), [undefined, undefined, 75, undefined, undefined]);
  assert.equal(details[2].direction, '剩余');
  assert.deepEqual(summary.map(item => item.index), [0, 2, 3]);
});

test('currency symbols, native units, missing values and zero are distinct', () => {
  const { details, summary } = quotaReadings([
    value('¥', '0'), value('总额', '120 $'), { ...value('周限额', null), issue: '未返回此字段' }, percent('今日已用', 0),
  ]);
  assert.deepEqual(summary.map(row => row.value), ['¥0', '$120', '0%']);
  assert.equal(details[0].label, '余额');
  assert.equal(details[0].percent, undefined);
  assert.equal(details[2].issue, '未返回此字段');
  assert.equal(details[2].percent, undefined);
  assert.equal(details[3].percent, 0);
  assert.equal(details[3].direction, '已用');
  assert.deepEqual(quotaReadings([]), { details: [], summary: [] });
});

test('a balance card preserves the configured currency, sign and decimals, without treating counts or plans as money', () => {
  const { details } = quotaReadings([
    value('余额', '13.32 元'), value('账户', '-1,024.50 $'), value('账户', '0 CAD'), value('Balance', '0'),
    value('余额', '12 次'), value('套餐', '2026 Pro'), value('余额', '100 tokens'), value('余额', null),
    value('余额', '2026/12/24 08:00'), percent('剩余金额', 50), value('总数', '201'), value('费率', '3 %'),
  ]);
  assert.deepEqual(details.filter(row => row.kind === 'balance').map(row => row.index), [0, 1, 2, 3]);
  assert.deepEqual(details[0].numeric, { prefix: undefined, digits: '13.32', suffix: ' 元' });
  assert.deepEqual(details[1].numeric, { prefix: '$', digits: '-1,024.50', suffix: '' });
  const timestamp = value('到期时间', '2026/12/24 08:00');
  const mixed = quotaReadings([timestamp, value('余额', '24 EUR', true)]);
  assert.equal(mixed.details.length, 2);
  assert.deepEqual(mixed.summary.map(row => row.index), [1]);
  assert.equal(quotaReadings([timestamp]).summary[0].value, timestamp.value);
});

test('display format drives the visual even when a status looks like a currency, date or number', () => {
  const stamp = '2026/12/28 08:00';
  const { details } = quotaReadings([
    { ...value('余额', '5 元'), format: 'enum' },
    { ...value('状态', stamp), format: 'enum' },
    { ...value('套餐', '365'), format: 'enum' },
    { ...value('生效时间', stamp), format: 'time' },
    { ...value('Tokens', '0 tokens'), format: 'number' },
    { ...percent('周限额', 100), format: 'percent' },
    { ...percent('使用率', 0), format: 'fraction' },
    { ...value('到期时间', null), format: 'time' },
  ]);
  assert.deepEqual(details.map(row => row.kind), ['status', 'status', 'status', 'time', 'count', 'percent', 'percent', 'missing']);
  assert.deepEqual(details[3].calendar, { year: '2026', month: '12', day: '28', time: '08:00' });
  assert.equal(details[4].numeric.digits, '0');
});

test('only matching windows have reset times, regardless of field order or absent periods', () => {
  const month = '2027/01/10 10:57';
  const window = '2026/12/24 19:11';
  const { details, summary } = quotaReadings([
    value('本月重置时间', month), percent('5h', 0, true), percent('本月', 33, true),
    value('5 小时重置时间', window), value('到期日', month),
  ]);
  assert.deepEqual(details.map(row => row.period), ['5 小时', '本月', undefined]);
  assert.deepEqual(details.map(row => row.reset?.value), [window, month, undefined]);
  assert.equal(details[0].reset.index, 3);
  assert.equal(details[0].reset.kind, 'time');
  assert.equal(details[0].direction, undefined);
  assert.equal(details[2].value, month);
  assert.equal(summary.filter(row => row.percent !== undefined).length, 2);
  const weekly = quotaReadings([percent('weekly', 24), value('本周重置时间', window)]);
  assert.equal(weekly.details.length, 1);
  assert.equal(weekly.details[0].period, '本周');
  assert.equal(weekly.details[0].reset.value, window);
});

test('no guessing by position for duplicates, missing values or arbitrary periods', () => {
  const metrics = [
    percent('weekly', 15), percent('本周', 56), value('本周重置时间', '2026/12/14 08:00'),
    percent('24 hours', 100), value('24h reset', '2026/12/14 11:30'), value('24 小时重置时间', '2026/12/14 21:30'),
    percent('任意套餐 A', 35), value('任意套餐 B 重置时间', null),
    percent('每日', 60), value('今日重置时间', '35 秒'),
  ];
  const { summary, details } = quotaReadings(metrics);
  assert.equal(details.length, metrics.length);
  assert.equal(details.some(row => row.reset), false);
  assert.equal(summary.length, 3);
  assert.ok(details.every(row => row.index < metrics.length && metrics[row.index].value === row.value));
  assert.ok(details.every(row => row.direction === undefined));
});

test('an unknown reading has no percentage, and a stale result stays identifiable', () => {
  const { summary, details } = quotaReadings([{ ...value('本月已用', null), percent: 0, issue: '未返回此字段' }]);
  assert.equal(summary.length, 0);
  assert.equal(details[0].percent, undefined);
  assert.match(quotaNotice({ status: 'stale', metrics: [] }), /上次/);
  assert.match(quotaNotice({ status: 'unmapped', metrics: [] }), /映射/);
  assert.equal(quotaNotice({ status: 'error', metrics: [], message: '查询失败' }), '查询失败');
});

test('percentage cards normalize fractions once and distinguish very small values from zero', () => {
  assert.deepEqual([0, .001, 3, 33, 99.999, 100].map(value => shortPercent(value)), ['0', '<0.01', '3', '33', '>99.99', '100']);
  assert.deepEqual([.01, 19.39, 99.99].map(value => shortPercent(value, true)), ['0.01', '19.4', '>99.9']);
  const rows = quotaReadings([percent('5h', 0), percent('本周剩余', 3), percent('自定义', 33)]);
  assert.deepEqual(rows.details.map(quotaLabel), ['5 小时', '本周剩余', '自定义']);
  const metrics = previewQuota({
    sample: '{"pct":33,"ratio":0.33}',
    fields: [
      { label: '周', path: 'pct', format: 'percent' },
      { label: '月', path: 'ratio', format: 'fraction' },
    ],
  });
  assert.deepEqual(quotaReadings(metrics).details.map(row => row.percent), [33, 33]);
});
