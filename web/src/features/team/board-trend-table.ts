import { widthEm } from 'weave-cast';
import { magnitude } from './board-sentence.ts';

const axes = {
  year: /^(?:年|年份|年度|year)$/iu,
  quarter: /^(?:季度|季|quarter)$/iu,
  month: /^(?:月|月份|年月|month)$/iu,
  week: /^(?:周|周次|week)$/iu,
  weekday: /^(?:星期|周几|星期几|日期|weekday|day)$/iu,
  date: /^(?:日期|年月日|date|day)$/iu,
  day: /^(?:天数|天|日|日期|day)$/iu,
  clock: /^(?:时刻|时间点|采样时间|时分|clock)$/iu,
};

export function isTimeAxis(label: string) {
  return /^(?:时间|time)$/iu.test(label) || Object.values(axes).some(pattern => pattern.test(label));
}

type Tick = { grain: keyof typeof axes; at: number };

function tick(label: string): Tick | undefined {
  let m = label.match(/^([01]?\d|2[0-3]):([0-5]\d)$/u);
  if (m) return { grain: 'clock', at: Number(m[1]) * 60 + Number(m[2]) };
  m = label.match(/^(?:周|星期)([一二三四五六日天])$/u);
  if (m) return { grain: 'weekday', at: '一二三四五六日'.indexOf(m[1].replace('天', '日')) };
  m = label.match(/^第([1-9]\d{0,3})(天|日|周)$/u);
  if (m) return { grain: m[2] === '周' ? 'week' : 'day', at: Number(m[1]) };
  m = label.match(/^([1-9]\d{3})年?$/u);
  if (m) return { grain: 'year', at: Number(m[1]) };
  m = label.match(/^(?:([1-9]\d{3})年?\s*)?Q([1-4])$/iu)
    || label.match(/^(?:([1-9]\d{3})年)?第?([1-4一二三四])季度$/u);
  if (m) return { grain: 'quarter', at: Number(m[1] || 0) * 4 + (Number(m[2]) || '一二三四'.indexOf(m[2]) + 1) };
  m = label.match(/^(?:([1-9]\d{3})年)?(0?[1-9]|1[0-2])月$/u)
    || label.match(/^([1-9]\d{3})[-/](0?[1-9]|1[0-2])$/u);
  if (m) return { grain: 'month', at: Number(m[1] || 0) * 12 + Number(m[2]) };

  // Use UTC to avoid local daylight-saving gaps. Date.UTC rolls invalid days
  // into the next month, so verify all fields before using the ordinal.
  m = label.match(/^([1-9]\d{3})年(\d{1,2})月(\d{1,2})日$/u)
    || label.match(/^([1-9]\d{3})-(\d{1,2})-(\d{1,2})$/u)
    || label.match(/^([1-9]\d{3})\/(\d{1,2})\/(\d{1,2})$/u);
  if (!m) return;
  const [year, month, day] = m.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return;
  return { grain: 'date', at: date.getTime() / 86400000 };
}

const unsuitable = /预测|预估|预计|预期|预算|估算|估计|推算|示例|假设|计划|目标|待定|待确认|模拟|编号|序号|版本|标识|代码|日期|年份|状态|\b(?:forecast\w*|predict\w*|estimat\w*|projected|expected|planned|target|id|version|date|status)\b/iu;

// The renderer spaces the samples evenly. Keep the source order and refuse
// gaps rather than drawing a continuous line across a missing period.
export function trendTable(columns: string[], rows: string[][]) {
  if (columns.length !== 2 || rows.length < 3 || rows.length > 12) return;
  const [axis, title] = columns.map(s => s.trim());
  const metric = title.match(/^([\p{L}][\p{L}\d ._-]*)(?:\(([^()]+)\)|（([^（）]+)）)?$/u);
  if (!metric || widthEm(title) > 16 || unsuitable.test(title)) return;
  const unit = (metric[2] || metric[3])?.trim();
  if (unit !== undefined && ('1' + unit).match(magnitude)?.[2] !== unit) return;

  const samples: { label: string; value: string; amount: number }[] = [];
  let previous: Tick | undefined;
  let interval = 1;
  let cellUnit: string | undefined;
  for (const row of rows) {
    if (row.length !== 2) return;
    const [label, value] = row.map(s => s.trim());
    const current = tick(label);
    if (!current || (!/^(?:时间|time)$/iu.test(axis) && !axes[current.grain].test(axis))) return;
    if (previous) {
      if (previous.grain !== current.grain) return;
      const step = current.at - previous.at;
      if (current.grain === 'clock' && samples.length === 1) interval = step;
      if (step <= 0 || step !== interval) return;
    }
    const match = value.match(magnitude);
    if (!match || widthEm(value) > 16 || /[\r\n]/u.test(value)) return;
    if (previous && match[2] !== cellUnit) return;
    cellUnit = match[2];
    if (unit && cellUnit && cellUnit !== unit) return;
    const amount = Number(match[1]);
    if (!Number.isFinite(amount) || amount > Number.MAX_SAFE_INTEGER) return;
    samples.push({ label, value, amount });
    previous = current;
  }

  const max = Math.max(...samples.map(s => s.amount));
  return { title, axis, readings: samples.map(({ label, value, amount }) =>
    ({ label, value, ratio: max ? amount / max : 0 })) };
}
