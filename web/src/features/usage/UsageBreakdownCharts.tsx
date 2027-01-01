import { useState } from 'react';
import type { UsageCounters, UsageCurrency, UsageDimension, UsageGroup } from '../../types/usage-types';
import { formatCacheHitRate, formatCompactTokens, formatCurrencyAmount, formatExactTokens, usageAmount } from './request-events-presentation';
import { modelSeries, reportedAverage, shareLabel, shareOf, usageComposition } from './usage-presentation';
import type { UsageMetric } from './UsageTrend';

export type Pricing = { currency: UsageCurrency; fxRate: number };
const metricNames = { tokens: 'Token', cache: '命中率', requests: '调用', cost: '费用' };
const trendTitle = (metric: UsageMetric) => metric === 'tokens' ? 'Token 趋势' : metricNames[metric] + '趋势';

export function modelTrend(intervals: Parameters<typeof modelSeries>[0], row: UsageGroup, metric: UsageMetric, pricing: Pricing) {
  const points = modelSeries(intervals, row.daily ?? []).map(bin => {
    const date = bin.start === bin.end ? bin.start : bin.start + ' – ' + bin.end;
    const value = !bin.requests ? null
      : metric === 'cache' ? (bin.eligibleInput ? bin.eligibleRead / bin.eligibleInput : null)
      : metric === 'requests' ? bin.requests
      : metric === 'cost' ? (bin.pricedRequests || bin.cost ? usageAmount(bin, pricing.currency, pricing.fxRate) : null)
      : bin.requests === bin.missingTokens ? null : bin.totalTokens;
    const label = value == null ? (bin.requests ? '未提供' : '无调用')
      : metric === 'cache' ? formatCacheHitRate(value).label
      : metric === 'requests' ? formatExactTokens(value) + ' 次'
      : metric === 'cost' ? formatCurrencyAmount(value, pricing.currency) + (bin.pricedRequests < bin.requests ? '（部分）' : '')
      : formatExactTokens(value) + ' Token' + (bin.missingTokens ? '（部分）' : '');
    return { date, value, label, unknown: !!bin.requests && value == null };
  });
  const max = metric === 'cache' ? 1 : Math.max(0, ...points.map(p => p.value ?? 0));
  return points.map(p => ({ ...p, height: shareOf(p.value ?? 0, max) * 100 + '%' }));
}
type Points = ReturnType<typeof modelTrend>;

function latestReading(points: Points) {
  for (let i = points.length - 1; i >= 0; --i) {
    if (points[i].value != null) return i;
  }
  return -1;
}

export function chartLabel(dimension: UsageDimension, metric: UsageMetric, hasTrend: boolean) {
  return {
    model: hasTrend ? trendTitle(metric) : 'Token 占比',
    provider: '调用占比', project: 'Token 占比', engine: 'Token 构成', agent: '次均 Token',
  }[dimension];
}

function columns(points: Points, active?: number) {
  return points.map((point, i) => <span key={point.date} data-current={i === active || undefined}>
    <i style={{ height: point.height }} data-state={point.unknown ? 'unknown' : point.value == null ? 'empty' : point.value ? 'value' : 'zero'} />
  </span>);
}

export function UsageChart({ dimension, row, range, points, metric, maxAverage }: {
  dimension: UsageDimension; row: UsageGroup; range: UsageCounters;
  points: Points; metric: UsageMetric; maxAverage: number;
}) {
  let chart;
  let kind;
  let label = chartLabel(dimension, metric, !!points.length);
  if (dimension === 'model' && points.length) {
    kind = 'trend';
    const last = points[latestReading(points)];
    label += ' · ' + (last ? last.date + ' · ' + last.label : '未提供');
    chart = last ? <span className="usage-columns">{columns(points)}</span> : '—';
  } else if (dimension === 'provider') {
    kind = 'ring';
    const fraction = shareOf(row.requests, range.requests);
    label += ' ' + shareLabel(fraction);
    chart = <><svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="9" pathLength="100" strokeDasharray={fraction * 100 + ' 100'} transform="rotate(-90 12 12)" />
    </svg>{shareLabel(fraction)}</>;
  } else if (dimension === 'engine') {
    kind = 'stack';
    const { comparable, parts } = usageComposition(row);
    label += ' · ' + (comparable ? parts.map(p => p.label + ' ' + shareLabel(shareOf(p.value, row.totalTokens))).join(' · ') : '缺少可比较的总量');
    chart = comparable ? <span className="usage-stack">
      {parts.map(p => <i key={p.key} data-part={p.key} style={{ width: shareOf(p.value, row.totalTokens) * 100 + '%' }} />)}
    </span> : '—';
  } else {
    const average = dimension === 'agent';
    kind = average ? 'dot' : 'bar';
    const value = average ? reportedAverage(row) : row.missingTokens === row.requests || !range.totalTokens ? null : row.totalTokens;
    const fraction = shareOf(value ?? 0, average ? maxAverage : range.totalTokens);
    const text = value == null ? '—' : average ? formatCompactTokens(value) : shareLabel(fraction);
    if (range.missingTokens) label += '（仅统计已上报 Token 的调用）';
    label += ' ' + text;
    chart = value == null ? text : <><span className="usage-track"><i style={{ width: fraction * 100 + '%' }} /></span>{text}</>;
  }
  return <span className="usage-chart" data-chart={kind} role="img" aria-label={label} title={label}>{chart}</span>;
}

export function ModelTrendDetail({ points, metric }: { points: Points; metric: UsageMetric }) {
  const [selected, select] = useState<number>();
  const [hover, preview] = useState<number>();
  const latest = latestReading(points);
  const index = Math.min(points.length - 1, hover ?? selected ?? (latest < 0 ? points.length - 1 : latest));
  const point = points[index];
  return <div className="usage-detail-trend" data-metric={metric}>
    <div><span>{trendTitle(metric)}</span><strong>{point.label}</strong></div>
    <div className="usage-columns" role="slider" tabIndex={0}
      aria-label={trendTitle(metric) + '，左右键查看区间'} aria-valuemin={1} aria-valuemax={points.length}
      aria-valuenow={index + 1} aria-valuetext={point.date + ' ' + point.label}
      onPointerMove={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        preview(Math.max(0, Math.min(points.length - 1, Math.floor((event.clientX - rect.left) / rect.width * points.length))));
      }}
      onPointerLeave={() => preview(undefined)}
      onClick={() => select(index)}
      onKeyDown={event => {
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? points.length - 1
          : ['ArrowLeft', 'ArrowDown'].includes(event.key) ? index - 1
          : ['ArrowRight', 'ArrowUp'].includes(event.key) ? index + 1 : null;
        if (next == null) return;
        event.preventDefault();
        preview(undefined);
        select(Math.max(0, Math.min(next, points.length - 1)));
      }}>{columns(points, index)}</div>
    <span>{point.date}</span>
  </div>;
}
