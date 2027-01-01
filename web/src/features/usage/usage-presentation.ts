import type { UsageAnalyticsSnapshot, UsageCounters, UsageDashboard, UsageTotals } from '../../types/usage-types';

export const ALL_MODELS = '__all__';
export type ModelRange = 'all' | 'today' | '7' | '30' | '90' | '365' | 'custom';
export type ModelWindow = { all: true } | { days: number } | { sinceDay: string; untilDay: string };

export const modelKey = (providerId: string, modelId: string) => `${providerId}\0${modelId}`;
export function dayKey(date: Date): string {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
export function parseDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return Number.isFinite(date.getTime()) && dayKey(date) === value ? date : null;
}
export function dayFromToday(offset: number, now = Date.now()): string {
  const date = new Date(now);
  date.setDate(date.getDate() + offset);
  return dayKey(date);
}
export function usageModelWindow(range: ModelRange, from: string, to: string, now = Date.now()): ModelWindow | null {
  if (range === 'all') return { all: true };
  if (range === 'custom') return parseDay(from) && parseDay(to) && from <= to ? { sinceDay: from, untilDay: to } : null;
  if (range === 'today') {
    const today = dayFromToday(0, now);
    return { sinceDay: today, untilDay: today };
  }
  return { days: Number(range) };
}
export function heatmapDates(snapshot: Pick<UsageAnalyticsSnapshot, 'sinceDay' | 'generatedAt'>): string[] {
  const start = parseDay(snapshot.sinceDay);
  const end = parseDay(dayKey(new Date(snapshot.generatedAt)));
  if (!start || !end || start > end) return [];
  start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  const dates: string[] = [];
  for (const cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)) dates.push(dayKey(cursor));
  return dates;
}
/** Use the same Monday-based columns as the cells, including the partial first week. */
export function heatmapMonths(dates: string[], sinceDay: string) {
  const months: { month: string; column: number }[] = [];
  dates.forEach((day, index) => {
    if (day === sinceDay || (day > sinceDay && day.endsWith('-01'))) {
      months.push({ month: day.slice(0, 7), column: Math.floor(index / 7) + 1 });
    }
  });
  // A month may start halfway through the first week. Give that column to the new month.
  return months.filter((item, index) => item.column !== months[index + 1]?.column);
}
export function heatLevel(value: number, maximum: number): number {
  if (value <= 0) return 0;
  const ratio = maximum > 0 ? value / maximum : 0;
  return ratio <= .18 ? 1 : ratio <= .42 ? 2 : ratio <= .72 ? 3 : 4;
}
export function shareOf(value: number, total: number): number {
  return Number.isFinite(value) && Number.isFinite(total) && total > 0 ? Math.max(0, Math.min(1, value / total)) : 0;
}
export function tokenParts(totals: Pick<UsageTotals, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'totalTokens'>) {
  return [
    { label: '输入', value: totals.input, className: 'is-input' },
    { label: '输出', value: totals.output, className: 'is-output' },
    { label: '缓存', value: totals.cacheRead + totals.cacheWrite, className: 'is-cache' },
  ].map(part => ({ ...part, share: shareOf(part.value, totals.totalTokens) }));
}
/** Null means the engine did not report this field. A reported zero is meaningful. */
export function usageComposition(row: UsageCounters) {
  const fields = [
    ['cacheRead', '缓存读取'], ['input', '未命中输入'], ['output', '输出'], ['cacheWrite', '缓存写入'],
  ] as const;
  const parts: { key: string; label: string; value: number }[] = [];
  for (const [key, label] of fields) {
    const value = row[key];
    if (value != null) parts.push({ key, label, value });
  }
  // Partial external entries can contribute counts without contributing a total.
  // In that case we can't infer a remainder or meaningful shares across requests.
  const remainder = row.totalTokens - parts.reduce((sum, part) => sum + part.value, 0);
  const comparable = row.totalTokens > 0 && remainder >= 0 && (!row.missingTokens || row.internalRequests === row.requests);
  if (comparable && remainder > 0) parts.push({ key: 'other', label: '未分类', value: remainder });
  return { parts, comparable };
}

export function shareLabel(share: number): string {
  return share > 0 && share < .001 ? '<0.1%' : `${Math.round(share * 1000) / 10}%`;
}

export function reportedAverage(row: UsageCounters) {
  const reported = row.requests - row.missingTokens;
  return reported > 0 ? row.totalTokens / reported : null;
}

/** Use identical intervals across models. Trim empty calendar margins, keeping
 * inactive days inside the interval. Treat ISO day keys as dates, not instants. */
export function modelIntervals({ sinceDay, untilDay, daily }: UsageDashboard) {
  const ms = 86_400_000;
  const from = Date.parse(daily.length > 1 ? daily[0].day : sinceDay);
  const to = Date.parse(daily.length > 1 ? daily[daily.length - 1].day : untilDay);
  const days = (to - from) / ms + 1;
  if (!Number.isFinite(days) || days < 2) return [];
  const step = Math.ceil(days / 31);
  const date = (offset: number) => new Date(from + offset * ms).toISOString().slice(0, 10);
  return Array.from({ length: Math.ceil(days / step) }, (_, i) => ({
    start: date(i * step), end: date(Math.min(days, (i + 1) * step) - 1),
  }));
}

/** Model days can arrive out of order. Sum the reported counters first so
 * cache hit rates stay weighted by eligible input, even across long ranges. */
export function modelSeries(intervals: ReturnType<typeof modelIntervals>, daily: UsageDashboard['daily']) {
  if (!intervals.length) return [];
  const bins = intervals.map(({ start, end }) => ({
    start, end, requests: 0, missingTokens: 0, totalTokens: 0, eligibleRead: 0, eligibleInput: 0,
    pricedRequests: 0, cost: 0, nativeUsd: 0, nativeCny: 0,
  }));
  const first = Date.parse(intervals[0].start);
  const step = Date.parse(intervals[0].end) - first + 86_400_000;
  for (const day of daily) {
    const bin = bins[Math.floor((Date.parse(day.day) - first) / step)];
    if (!bin || day.day > bin.end) continue;
    bin.requests += day.requests;
    bin.missingTokens += day.missingTokens;
    bin.totalTokens += day.totalTokens;
    bin.eligibleRead += day.eligibleRead;
    bin.eligibleInput += day.eligibleInput;
    bin.pricedRequests += day.pricedRequests;
    bin.cost += day.cost;
    bin.nativeUsd += day.nativeUsd;
    bin.nativeCny += day.nativeCny;
  }
  return bins;
}
/** Column-major calendar: vertical keys move a day, horizontal keys move a week. */
export function heatmapNavigation(dates: string[], current: string, key: string): string | null {
  const index = dates.indexOf(current);
  if (index < 0 || !dates.length) return null;
  const offsets: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };
  if (key === 'Home') return dates[0];
  if (key === 'End') return dates[dates.length - 1];
  if (!(key in offsets)) return null;
  return dates[Math.max(0, Math.min(dates.length - 1, index + offsets[key]))];
}
