import { useId, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Bot, Box, ChevronDown, ChevronRight, Cpu, FolderClosed, Server } from 'lucide-react';
import { Disclosure } from '../../shared/ui/useDisclosure';
import type { UsageCounters, UsageDashboard, UsageDimension, UsageGroup } from '../../types/usage-types';
import { formatCacheHitRate, formatCompactTokens, formatCurrencyAmount, formatExactTokens, unbilledUsageLabel, usageAmount } from './request-events-presentation';
import { modelIntervals, reportedAverage, shareOf, usageComposition } from './usage-presentation';
import type { UsageMetric } from './UsageTrend';
import { chartLabel, modelTrend, ModelTrendDetail, UsageChart, type Pricing } from './UsageBreakdownCharts';
import './styles/usage-breakdown.css';

const dimensions: { value: UsageDimension; label: string; icon: typeof Box }[] = [
  { value: 'model', label: '模型', icon: Box },
  { value: 'project', label: '项目', icon: FolderClosed },
  { value: 'agent', label: '智能体', icon: Bot },
  { value: 'provider', label: '服务商', icon: Server },
  { value: 'engine', label: '引擎', icon: Cpu },
];
const columns = [
  { value: 'totalTokens', label: 'Token' }, { value: 'requests', label: '调用' },
  { value: 'cacheHitRatio', label: '缓存命中率' }, { value: 'cost', label: '费用' },
] as const;
type Sort = typeof columns[number]['value'];
const limit = 5;

export function hitLabel(row: UsageCounters) {
  return row.cacheHitRatio == null ? '未提供' : formatCacheHitRate(row.cacheHitRatio).label;
}

export function costLabel(row: UsageCounters, { currency, fxRate }: Pricing, exact = false) {
  if (!row.pricedRequests && !row.cost) {
    return unbilledUsageLabel(row) ?? '未提供';
  }
  return formatCurrencyAmount(usageAmount(row, currency, fxRate), currency, exact);
}

export function billingNote(row: UsageCounters) {
  const missing = row.requests - row.historicalRequests - row.pricedRequests - row.plans - row.free;
  return [missing && missing + ' 次未计价', row.plans && row.plans + ' 次套餐内', row.free && row.free + ' 次免费', row.historicalRequests && row.historicalRequests + ' 次仅有历史汇总']
    .filter(Boolean).join(' · ');
}

function sortValue(row: UsageGroup, by: Sort, pricing: Pricing) {
  if (by === 'cost') return row.pricedRequests || row.cost ? usageAmount(row, pricing.currency, pricing.fxRate) : null;
  if (by === 'totalTokens' && row.missingTokens === row.requests) return null;
  return row[by];
}

function RowDetail({ row, pricing, metric, showCost, points, compact }: {
  row: UsageGroup; pricing: Pricing; metric: UsageMetric; showCost: boolean; points: ReturnType<typeof modelTrend>; compact: boolean;
}) {
  const { parts, comparable } = usageComposition(row);
  const note = [showCost && billingNote(row), row.requests > row.internalRequests && '外部执行仅提供汇总',
    !!row.missingTokens && row.missingTokens + ' 次缺少 Token'].filter(Boolean).join(' · ');
  return <div className="usage-row-detail">
    {points.length > 0 && <ModelTrendDetail points={points} metric={metric} />}
    <dl>
      {compact && <>
        <div><dt>Token 总量</dt><dd>{row.missingTokens === row.requests ? '未提供' : formatExactTokens(row.totalTokens)}</dd></div>
        <div><dt>调用次数</dt><dd>{formatExactTokens(row.requests)}</dd></div>
        <div><dt>缓存命中率</dt><dd>{hitLabel(row)}</dd></div>
      </>}
      {parts.map(({ key, label, value }) => <div key={key}>
        <dt><i data-part={key} />{label}</dt>
        {comparable && !points.length && <dd aria-hidden="true" className="usage-track">
          <i data-part={key} style={{ width: shareOf(value, row.totalTokens) * 100 + '%' }} />
        </dd>}
        <dd>{formatExactTokens(value)}</dd>
      </div>)}
      {!compact && <div className="usage-compact-only"><dt>调用次数</dt><dd>{formatExactTokens(row.requests)}</dd></div>}
      {showCost && (row.pricedRequests > 0 || row.cost > 0) && <div><dt>估算费用</dt><dd>{costLabel(row, pricing, true)}</dd></div>}
    </dl>
    {note && <div className="usage-detail-note">{note}</div>}
  </div>;
}

type BreakdownProps = { snapshot: UsageDashboard; pricing: Pricing; metric: UsageMetric };

function DimensionRows({ snapshot, pricing, metric, group, showCost, compact }: BreakdownProps & {
  group: typeof dimensions[number]; showCost: boolean; compact: boolean;
}) {
  const { value: dimension, label, icon: Icon } = group;
  const [sort, setBy] = useState<Sort>('totalTokens');
  const by = !showCost && sort === 'cost' ? 'totalTokens' : sort;
  const provider = dimension === 'model' && snapshot.groups.provider.length === 1 ? snapshot.groups.provider[0].label : '';
  const [descending, setDescending] = useState(true);
  const [all, setAll] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const id = useId();
  const rows = useMemo(() => [...snapshot.groups[dimension]].sort((a, b) => {
    const left = sortValue(a, by, pricing), right = sortValue(b, by, pricing);
    if (left === right) return b.totalTokens - a.totalTokens || a.label.localeCompare(b.label);
    if (left == null || right == null) return left == null ? 1 : -1;
    return descending ? right - left : left - right;
  }), [snapshot, dimension, by, descending, pricing]);
  const intervals = dimension === 'model' ? modelIntervals(snapshot) : [];
  const maxAverage = dimension === 'agent' ? rows.reduce((max, r) => Math.max(max, reportedAverage(r) ?? 0), 0) : 0;
  const caption = chartLabel(dimension, metric, !!intervals.length);

  return <section className="settings-preference-card usage-dimension" data-dimension={dimension} aria-label={label} data-compact={compact}>
    <div className="usage-dimension-heading">
      <h2 className="usage-dimension-label">
        <Icon aria-hidden="true" />{label}
        {!compact && <span className="usage-count">{rows.length}</span>}
        {provider && <small title={provider}>{provider}</small>}
      </h2>
      {compact && <span>{caption}</span>}
    </div>
    {!compact && <div className="usage-row-grid usage-column-labels">
      <span>名称</span>
      <span className="usage-chart-label">{caption}</span>
      {columns.filter(col => showCost || col.value !== 'cost').map(({ value, label }) =>
        rows.length <= 1 ? <span key={value} className={'usage-col-' + value}>{label}</span> :
        <button type="button" key={value} className={'usage-col-' + value} aria-pressed={by === value}
          aria-label={label + (by === value ? (descending ? '，降序' : '，升序') : '，点击排序')}
          onClick={() => { setDescending(value !== by || !descending); setBy(value); }}>
          {value === by && (descending ? <ArrowDown aria-hidden="true" /> : <ArrowUp aria-hidden="true" />)}{label}
        </button>)}
    </div>}
    {(all ? rows : rows.slice(0, limit)).map((row, index) => {
      const open = expanded === row.key;
      const detailId = id + '-' + index;
      const points = intervals.length ? modelTrend(intervals, row, metric, pricing) : [];
      return <div key={row.key} className="usage-row">
        <button type="button" className={compact ? 'usage-model-row usage-source-row' : 'usage-model-row usage-row-grid'} aria-expanded={open} aria-controls={detailId}
          onClick={() => setExpanded(open ? null : row.key)}>
          <span className="usage-name" title={row.workspace || row.modelId || row.label}>{row.label}{row.subtitle && !provider && <small>{row.subtitle}</small>}</span>
          <UsageChart dimension={dimension} row={row} range={snapshot.range} points={points} metric={metric} maxAverage={maxAverage} />
          {!compact && <>
            <span className="usage-col-totalTokens" title={row.missingTokens < row.requests ? formatExactTokens(row.totalTokens) : undefined}>
              {row.missingTokens === row.requests ? '未提供' : formatCompactTokens(row.totalTokens)}
            </span>
            <span className="usage-col-requests">{formatExactTokens(row.requests)}</span>
            <span className="usage-col-cacheHitRatio">{hitLabel(row)}</span>
            {showCost && <span className="usage-col-cost" title={[costLabel(row, pricing, true), billingNote(row)].filter(Boolean).join(' · ')}>{costLabel(row, pricing)}</span>}
          </>}
          <ChevronRight aria-hidden="true" />
        </button>
        <Disclosure open={open} id={detailId}>{() => <RowDetail row={row} pricing={pricing} metric={metric} showCost={showCost} points={points} compact={compact} />}</Disclosure>
      </div>;
    })}
    {rows.length > limit && <button type="button" className="settings-text-button usage-show-all"
      onClick={() => setAll(!all)} aria-expanded={all}>{all ? '收起' : '查看全部 ' + rows.length + ' 项'}<ChevronDown aria-hidden="true" /></button>}
  </section>;
}

export function UsageBreakdown(props: BreakdownProps) {
  const { range, groups } = props.snapshot;
  const showCost = range.plans !== range.requests && range.free !== range.requests;
  const singleSource = groups.provider.length === 1 && groups.engine.length === 1;
  return <section className="usage-models-card" aria-label="用量明细" data-cost={showCost}>
    {dimensions.map(group => <DimensionRows key={group.value} group={group} showCost={showCost}
      compact={singleSource && (group.value === 'provider' || group.value === 'engine')} {...props} />)}
  </section>;
}
