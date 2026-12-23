import test from 'node:test';
import assert from 'node:assert/strict';
import { trendTable } from '../../web/src/features/team/board-trend-table.ts';

const months = ['1月', '2月', '3月'];
const series = labels => labels.map((label, i) => [label, String(i + 1)]);

test('readings retain the supplied values and labels on a zero-based scale', () => {
  const rows = [['2024-12', '12.60 万元'], ['2025-01', '8.40 万元'], ['2025-02', '16.8 万元']];
  assert.deepEqual(trendTable(['月份', '营收'], rows), {
    axis: '月份', title: '营收',
    readings: [
      { label: '2024-12', value: '12.60 万元', ratio: 0.75 },
      { label: '2025-01', value: '8.40 万元', ratio: 0.5 },
      { label: '2025-02', value: '16.8 万元', ratio: 1 },
    ],
  });
  const clock = [['9:15', '0.00%'], ['09:30', '25%'], ['09:45', '50.0%']];
  assert.deepEqual(trendTable(['时间', '成功率'], clock).readings.map(r => r.ratio), [0, 0.5, 1]);
  const zeros = months.map(label => [label, '0']);
  assert.deepEqual(trendTable(['月份', '退货量（件）'], zeros).readings.map(r => r.ratio), [0, 0, 0]);
});

test('calendar periods can cross year boundaries and real leap days', () => {
  for (const [axis, labels] of [
    ['日期', ['2024-02-28', '2024-02-29', '2024-03-01']],
    ['日期', ['2023年2月28日', '2023年3月1日', '2023年3月2日']],
    ['Date', ['2024/12/31', '2025/01/01', '2025/01/02']],
    ['年份', ['2023年', '2024年', '2025年']],
    ['季度', ['2024Q4', '2025Q1', '2025Q2']],
    ['季度', ['第一季度', '第二季度', '第三季度']],
    ['星期', ['周五', '周六', '周日']],
    ['周次', ['第1周', '第2周', '第3周']],
    ['天数', ['第1天', '第2天', '第3天']],
    ['月份', Array.from({ length: 12 }, (_, i) => i + 1 + '月')],
  ]) {
    const result = trendTable([axis, '订单量'], series(labels));
    assert.deepEqual(result?.readings.map(r => r.label), labels, axis);
  }
});

test('no sorting, rollover, mixed time bases or interpolation of missing samples', () => {
  for (const [axis, labels] of [
    ['型号', months],
    ['日期', months],
    ['时间', ['甲', '乙', '丙']],
    ['月份', ['1月', '01月', '2月']],
    ['月份', ['3月', '2月', '1月']],
    ['月份', ['1月', '3月', '4月']],
    ['月份', ['11月', '12月', '13月']],
    ['时间', ['1月', '第2天', '3月']],
    ['时间', ['2024-01', '2月', '2024-03']],
    ['时间', ['2024', '2025-01', '2026']],
    ['季度', ['Q3', 'Q4', 'Q5']],
    ['日期', ['2023-02-28', '2023-02-29', '2023-03-02']],
    ['日期', ['2023-04-30', '2023-04-31', '2023-05-02']],
    ['日期', ['2024-12-31', '2024-13-01', '2025-01-02']],
    ['时间', ['09:00', '09:10', '09:30']],
    ['时间', ['09:00', '09:00', '09:00']],
    ['时间', ['00:30', '00:60', '01:30']],
    ['时间', ['23:00', '23:30', '24:00']],
    ['时间', ['23:00', '23:30', '00:00']],
  ]) {
    assert.equal(trendTable([axis, '访问量'], series(labels)), undefined, labels.join(', '));
  }
});

test('predictions, identifiers, unsupported readings and incomplete tables stay in the text', () => {
  const rows = series(months);
  for (const title of ['', '编号', '订单版本', '预测收入', '收入（预计）', 'Estimated revenue', '目标数量', '耗时(2ms)']) {
    assert.equal(trendTable(['月份', title], rows), undefined, title);
  }
  const cells = values => months.map((label, i) => [label, values[i]]);
  for (const invalid of [
    rows.slice(1), series(Array.from({ length: 13 }, (_, i) => '第' + (i + 1) + '天')),
    [rows[0], ['2月'], rows[2]], [rows[0], ['2月', '1', '2'], rows[2]],
    cells(['1 ms', '0.02 s', '21 ms']), cells(['1', '2 ms', '3 ms']),
    cells(['0', '-1', '2']), cells(['1', '约 2', '3']), cells(['1', '', '3']),
    cells(['1', '2–4', '3']), cells(['1', '2 (估计)', '3']), cells(['1', '4'.repeat(400), '3']),
  ]) {
    assert.equal(trendTable(['时间', '耗时'], invalid), undefined, JSON.stringify(invalid));
  }
  assert.equal(trendTable(['月份', '总计', '备注'], rows), undefined);
  assert.equal(trendTable(['月份', '时长(ms)'], cells(['1 秒', '2 秒', '3 秒'])), undefined);
});
