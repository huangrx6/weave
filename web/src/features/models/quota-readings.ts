import type { ProviderQuotaSnapshot, QuotaMetric } from '../../types/provider-quota';

export const noMappedFields = '返回值与映射不匹配，请检查字段路径和显示格式。';
export function quotaNotice(snapshot: ProviderQuotaSnapshot) {
  if (snapshot.status === 'disabled') return '此来源的额度监控已关闭。';
  if (snapshot.status === 'unmapped') return noMappedFields;
  if (snapshot.status === 'error') return snapshot.message || '额度查询失败，请重试。';
  if (snapshot.status === 'stale') return snapshot.message || '暂时无法更新，显示上次成功的读数。';
  return snapshot.message;
}

// A configured field may use a currency symbol as its entire label. Keep that
// currency when the API value is unitless, or use the unit already mapped.
export function displayMetric({ label, value, format }: QuotaMetric) {
  if (format && format !== 'number') return { label, value };
  const currencyLabel = /^\p{Sc}$/u.test(label.trim());
  const reading = value?.match(/^([+-]?[\d,]+(?:\.\d+)?)\s*(\p{Sc})$/u);
  if (reading) value = reading[2] + reading[1];
  else if (currencyLabel && value && /^[+-]?[\d,]+(?:\.\d+)?$/.test(value)) value = label.trim() + value;
  return { label: currencyLabel ? '余额' : label, value };
}

const currencies = new Set([...Intl.supportedValuesOf('currency'), 'RMB', 'USDT']);

function numericParts(value: string) {
  const match = value.match(/^(\p{Sc})?([+-]?\d[\d,]*(?:\.\d+)?)(.*)$/u);
  if (match) return { prefix: match[1], digits: match[2], suffix: match[3] };
}

type NumericParts = NonNullable<ReturnType<typeof numericParts>>;

function isCurrency(label: string, { prefix, suffix }: NumericParts) {
  const unit = suffix.trim();
  if (unit) return currencies.has(unit.toUpperCase()) || /^(?:\p{Sc}|元|美元|人民币|美金|港元|日元|欧元|英镑)$/u.test(unit);
  return !!prefix || /余额|金额|费用|消费|\b(?:balance|cost|amount)\b|\p{Sc}/iu.test(label);
}

// Split the already-localized value for layout. Never parse it into another timezone.
function calendarParts(value: string) {
  const match = value.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s+(\d{1,2}:\d{2})$/);
  if (match) return { year: match[1], month: match[2], day: match[3], time: match[4] };
}

export type QuotaReading = QuotaMetric & {
  index: number;
  kind: 'balance' | 'count' | 'status' | 'time' | 'percent' | 'missing';
  numeric?: NumericParts;
  calendar?: ReturnType<typeof calendarParts>;
  period?: string;
  direction?: '已用' | '剩余';
  reset?: QuotaReading;
};

// The snapshot contains formatted fields, not the provider's payload. Only
// recognise a whole period label. A service name or a unit must never disappear.
function periodName(text: string) {
  const key = text.trim().toLowerCase().replace(/[\s_-]+/g, '');
  const hours = key.match(/^(\d+)(?:h|hrs?|hours?|小时)$/);
  if (hours) return `${hours[1]} 小时`;
  if (/^(?:daily|day|今日|当天|每天|每日)$/.test(key)) return '今日';
  if (/^(?:weekly|week|本周|每周|周)$/.test(key)) return '本周';
  if (/^(?:monthly|month|本月|每月|月)$/.test(key)) return '本月';
  return undefined;
}

const resetTime = /(?:重置(?:时间|日期)?|\breset(?:s)?(?:[\s_-]+(?:at|time|date))?)$/i;
const left = /(?:剩余|可用|\bremaining\b|\bleft\b|\bavailable\b)/i;
const spent = /(?:已用|已使用|已消耗|\bused\b|\busage\b|\bconsumed\b)/i;

function reading(metric: QuotaMetric, index: number): QuotaReading {
  const { label, value } = displayMetric(metric);
  const percent = value !== null && metric.percent !== undefined && metric.percent >= 0 && metric.percent <= 100
    ? metric.percent : undefined;
  const result: QuotaReading = { ...metric, index, label, value, percent, kind: 'missing' };
  if (value === null) return result;
  if (percent === undefined) {
    if (metric.format === 'enum') return { ...result, kind: 'status' };
    const calendar = calendarParts(value);
    if (metric.format === 'time' || (!metric.format && calendar)) return { ...result, kind: 'time', calendar };
    const numeric = numericParts(value);
    if (!numeric) return { ...result, kind: 'status' };
    return { ...result, kind: isCurrency(label, numeric) ? 'balance' : 'count', numeric };
  }
  result.kind = 'percent';
  if (left.test(label) !== spent.test(label)) result.direction = left.test(label) ? '剩余' : '已用';
  result.period = periodName(label.replace(left, '').replace(spent, '').replace(/(?:额度|比例|占比|用量)$/, ''));
  return result;
}

export function shortPercent(percent: number, compact = false) {
  const scale = compact && percent >= 1 ? 10 : 100;
  if (percent > 0 && percent < 1 / scale) return `<${1 / scale}`;
  if (percent < 100 && percent > 100 - 1 / scale) return `>${100 - 1 / scale}`;
  return String(Math.round(percent * scale) / scale);
}

export function quotaLabel(row: QuotaReading) {
  return row.period ? row.period + (row.direction ?? '') : row.label;
}

export function quotaReadings(metrics: QuotaMetric[]) {
  const rows = metrics.map(reading);
  // A reset is inline only for a unique, unambiguous match. Missing fields,
  // duplicates and arbitrary timestamps remain inspectable in the full list.
  const paired = new Set<number>();
  for (const row of rows) {
    if (!row.period || rows.some(other => other !== row && other.period === row.period)) continue;
    const resets = rows.filter(other => other.kind === 'time' && resetTime.test(other.label)
      && periodName(other.label.replace(resetTime, '')) === row.period);
    if (resets.length !== 1 || !resets[0].calendar) continue;
    row.reset = resets[0];
    paired.add(resets[0].index);
  }
  const details = rows.filter(row => !paired.has(row.index));
  const valid = details.filter(row => row.value !== null);
  const chosen = rows.filter(row => row.summary && row.value !== null);
  // Pin configured summaries first. Other readings stay accessible below these shortcuts.
  const additional = valid.filter(row => !row.summary && row.percent !== undefined);
  const others = valid.filter(row => !row.summary && row.percent === undefined);
  const compact = [...chosen, ...additional, ...others.filter(row => row.kind !== 'time')];
  const summary = (compact.length ? compact : others).slice(0, 3).sort((a, b) => a.index - b.index);
  return { details, summary };
}
