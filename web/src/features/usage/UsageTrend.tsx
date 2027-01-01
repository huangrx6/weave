import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { UsageCurrency } from '../../types/usage-types';
import { formatCacheHitRate, formatCompactTokens, formatCurrencyAmount, formatExactTokens, unbilledUsageLabel, usageAmount } from './request-events-presentation';
import { dayFromToday, heatLevel, heatmapDates, heatmapMonths, heatmapNavigation, parseDay } from './usage-presentation';
import './styles/usage-trend.css';

export type UsageTrendDay = {
  day: string;
  totalTokens: number;
  requests: number;
  nativeCny?: number;
  nativeUsd?: number;
  missingTokens?: number;
  plans?: number;
  free?: number;
  cost: number;
  pricedRequests: number;
  cacheHitRatio: number | null;
};

const labels = { tokens: 'Token', cache: '缓存命中率', requests: '调用次数', cost: '估算费用' };
export type UsageMetric = keyof typeof labels;
const maxDays = 3_660;
const weekdayLabels = ['一', '', '三', '', '五', '', '日'];
const dayLabel = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;

function dayStats(row: UsageTrendDay, currency: UsageCurrency, fxRate: number) {
  const tokens = row.missingTokens === row.requests ? null : row.totalTokens;
  const cost = row.pricedRequests || row.cost ? usageAmount(row, currency, fxRate) : null;
  const values = { tokens, cache: row.cacheHitRatio, requests: row.requests, cost };
  const text = {
    tokens: tokens == null ? 'Token 未提供' : formatExactTokens(tokens) + ' Token' + (row.missingTokens ? '（部分）' : ''),
    cache: '命中率 ' + (row.cacheHitRatio == null ? '未提供' : formatCacheHitRate(row.cacheHitRatio).label),
    requests: formatExactTokens(row.requests) + ' 次调用',
    cost: cost == null ? unbilledUsageLabel(row) ?? '费用未提供' : formatCurrencyAmount(cost, currency) + (row.pricedRequests < row.requests ? '（部分）' : ''),
  };
  return { values, text };
}

export function UsageTrend({ daily, sinceDay, untilDay, currency, fxRate, metric = 'tokens' }: {
  daily: UsageTrendDay[]; sinceDay: string; untilDay: string;
  currency: UsageCurrency; fxRate: number; metric?: UsageMetric;
}) {
  const [focused, setFocused] = useState('');
  const [hovered, setHovered] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const { cells, dates, months, weeks, firstRow, ceiling, initial, hasValues, limited } = useMemo(() => {
    const end = parseDay(untilDay);
    // Bound all-time calendars before expanding the dates into individual cells.
    const earliest = end ? dayFromToday(1 - maxDays, end.getTime()) : sinceDay;
    const start = sinceDay < earliest ? earliest : sinceDay;
    const calendar = end && parseDay(sinceDay) ? heatmapDates({ sinceDay: start, generatedAt: end.getTime() }) : [];
    const dates = calendar.filter(date => date >= start);
    const weeks = dates.length >= 60 ? Math.ceil(calendar.length / 7) : 0;
    const months = weeks ? heatmapMonths(calendar, start) : [];
    const byDay = new Map(daily.map(row => [row.day, row]));
    let ceiling = metric === 'cache' ? 1 : 0;
    let latest = '', reported = '';
    const cells = dates.map(date => {
      const row = byDay.get(date);
      const stats = row?.requests ? dayStats(row, currency, fxRate) : null;
      if (stats) latest = date;
      const value = stats?.values[metric] ?? null;
      if (value != null) {
        reported = date;
        ceiling = Math.max(ceiling, value);
      }
      const description = [date, ...(stats ? Object.values(stats.text) : ['无调用'])].join('，');
      return { date, text: stats?.text, value, description };
    });
    const firstRow = calendar.length - dates.length + 1;
    return { cells, dates, months, weeks, firstRow, ceiling, initial: reported || latest, hasValues: !!reported, limited: start !== sinceDay };
  }, [daily, sinceDay, untilDay, metric, currency, fxRate]);
  const active = dates.includes(focused) ? focused : initial;
  const current = cells.find(cell => cell.date === (hovered || active)) ?? cells.at(-1);
  // Keep the calendar stable when only the readout changes.
  const buttons = useMemo(() => cells.map(({ date, text, value, description }, index) => {
    const level = value == null ? undefined : heatLevel(value, ceiling);
    return <button type="button" key={date} data-date={date} aria-label={description}
      aria-pressed={date === active} tabIndex={date === active ? 0 : -1}
      className={'usage-heat-cell' + (level != null ? ' level-' + level : '')}
      data-level={level} data-unknown={text && level == null ? true : undefined}
      style={weeks && !index ? { gridRowStart: firstRow } : undefined}
      onFocus={() => { setFocused(date); setHovered(''); }}
      onMouseEnter={() => setHovered(date)}
      onClick={() => setFocused(date)} />;
  }), [active, cells, weeks, firstRow, ceiling]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const reveal = () => {
      const day = element.querySelector<HTMLButtonElement>('[tabindex="0"]');
      if (!day) return;
      const bounds = element.getBoundingClientRect(), pos = day.getBoundingClientRect();
      if (pos.right > bounds.right) element.scrollLeft += pos.right - bounds.right;
      if (pos.left < bounds.left) element.scrollLeft += pos.left - bounds.left;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(element);
    reveal();
    return () => observer.disconnect();
  }, [sinceDay, untilDay, initial]);

  if (!current || !initial || dates.length === 1) return null;

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLButtonElement) || !event.target.dataset.date) return;
    const key = !weeks && event.key === 'ArrowLeft' ? 'ArrowUp'
      : !weeks && event.key === 'ArrowRight' ? 'ArrowDown' : event.key;
    const next = heatmapNavigation(dates, event.target.dataset.date, key);
    if (!next) return;
    event.preventDefault();
    scroller.current?.querySelector<HTMLButtonElement>(`[data-date="${next}"]`)?.focus();
  }

  const maxLabel = metric === 'cache' ? '100%' : metric === 'cost' ? formatCurrencyAmount(ceiling, currency) : formatCompactTokens(ceiling);
  const compact = weeks ? weeks <= 24 : dates.length <= 7;
  return <section className="usage-trend usage-heatmap-layout" data-metric={metric}
    data-layout={weeks ? 'weeks' : 'strip'} data-compact={compact || undefined} aria-label={'每日' + labels[metric] + '热力图'}>
    {limited && <div>趋势仅显示最后 {maxDays} 天</div>}
    <div className="usage-trend-frame">
      <div className="usage-trend-plot">
        {weeks > 0 && <div className="usage-trend-weekdays" aria-hidden="true">
          {weekdayLabels.map((label, index) => <span key={index}>{label}</span>)}
        </div>}
        <div className="usage-trend-scroll usage-heatmap-scroll" ref={scroller}>
          <div className="usage-trend-calendar" style={{ '--trend-count': weeks || dates.length } as CSSProperties}>
            {weeks > 0 ? <div className="usage-trend-months" aria-hidden="true">
              {months.map(({ month, column }, i) => (
                <div key={month} style={{ gridColumn: `${column} / ${months[i + 1]?.column ?? -1}` }}>
                  <span>{Number(month.slice(5))}月</span>
                </div>
              ))}
            </div> : <div className="usage-trend-labels" aria-hidden="true">
              {dates.map((date, i) => <span key={date}>
                {dates.length <= 7 || !i || i === dates.length - 1 || i === Math.floor(dates.length / 2) ? dayLabel(date) : ''}
              </span>)}
            </div>}
            <div className="usage-trend-dates" role="group" aria-label={weeks ? '上下键切换日期，左右键切换周' : '左右键切换日期'}
              onKeyDown={navigate} onMouseLeave={() => setHovered('')}>
              {buttons}
            </div>
          </div>
        </div>
      </div>
      <div className="usage-trend-footer">
        <div className="usage-trend-readout" title={current.description}>
          <time dateTime={current.date}>{current.date}</time>
          <span data-field="tokens">{current.text?.tokens ?? '无调用'}</span>
          <span data-field="cache">{current.text?.cache}</span>
          <span data-field="requests">{current.text?.requests}</span>
          {metric === 'cost' && <span data-field="cost">{current.text?.cost}</span>}
        </div>
        <div className="usage-trend-legend">
          {!hasValues ? (metric === 'tokens' ? '未提供 Token 用量' : '未提供' + labels[metric]) : <>
            <span>{labels[metric]}</span>
            <span className="usage-legend-scale">
              {metric === 'cache' ? '0%' : ceiling > 0 ? '0' : '少'}
              {[0, 1, 2, 3, 4].map(level => <i key={level} data-level={level} />)}
              {ceiling > 0 ? maxLabel : '多'}
            </span>
          </>}
        </div>
      </div>
    </div>
  </section>;
}
