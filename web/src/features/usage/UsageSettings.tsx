import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { LoadingState } from '../../shared/ui/LoadingState';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import type { UsageCurrency, UsageProject } from '../../types/usage-types';
import { DatePicker } from '../../shared/ui/DatePicker';
import { HintButton } from '../../shared/ui/HintButton';
import { Select } from '../../shared/ui/Select';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { dayFromToday, usageModelWindow, type ModelRange } from './usage-presentation';
import { formatCompactTokens, formatExactTokens } from './request-events-presentation';
import { useUsageResource } from './use-usage-resource';
import { UsageTrend, type UsageMetric } from './UsageTrend';
import { UsageInsights } from './UsageInsights';
import { UsageBreakdown, costLabel, billingNote, hitLabel } from './UsageBreakdown';
import './styles/usage-settings.css';

const RANGES: { value: ModelRange; label: string }[] = [
  { value: 'today', label: '今天' }, { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' }, { value: '90', label: '近 90 天' },
  { value: '365', label: '近 1 年' }, { value: 'all', label: '全部时间' }, { value: 'custom', label: '自定义' },
];

function ResourceStatus({ pending, error, hasData, onRetry, label }: {
  pending: boolean; error: string | null; hasData: boolean; onRetry: () => void; label: string;
}) {
  if (error) return <div className="usage-read-error" role="alert"><span>{label}读取失败：{error}{hasData ? '（以下显示上次读取结果）' : ''}</span><button type="button" className="settings-text-button" onClick={onRetry}>重试{label}</button></div>;
  if (pending) return <LoadingState variant={hasData ? 'row' : 'section'} className="usage-loading">{hasData ? `正在更新${label}，以下显示上次读取结果…` : `正在读取${label}…`}</LoadingState>;
  return null;
}

export function UsageSettings({ active, includeRemoved, onIncludeRemovedChange, onOpenExtensions, onOpenModelPricing }: {
  active: boolean;
  includeRemoved: boolean;
  onIncludeRemovedChange: (value: boolean) => void;
  onOpenExtensions?: () => void;
  onOpenModelPricing?: (modelRef?: string) => void;
}) {
  const [metric, setMetric] = useState<UsageMetric>('tokens');
  const [project, setProject] = useState('all');
  const [projects, setProjects] = useState<UsageProject[]>([]);
  const [displayCurrency, setDisplayCurrency] = useState<UsageCurrency>('USD');
  const [usdToCnyRate, setUsdToCnyRate] = useState<number>(7.2);
  const hasRemoved = projects.some(p => p.removed);
  const projectSelection = project === 'all' && hasRemoved && !includeRemoved ? 'active' : project;
  function changeProject(value: string) {
    if (value === 'all' || value === 'active') {
      setProject('all');
      if (hasRemoved && includeRemoved !== (value === 'all')) onIncludeRemovedChange(value === 'all');
    } else {
      setProject(value);
    }
  }
  const projectOptions = useMemo(() => {
    const visible = projects.filter(p => includeRemoved || !p.removed);
    const names = new Set<string>(), duplicates = new Set<string>();
    for (const p of visible) {
      if (names.has(p.name)) duplicates.add(p.name);
      names.add(p.name);
    }
    const scopes = hasRemoved
      ? [{ value: 'all', label: '全部项目', title: '包括已移除项目' }, { value: 'active', label: '未移除项目' }]
      : [{ value: 'all', label: '全部项目' }];
    return [...scopes, ...visible.map(p => ({
      value: p.workspace, label: p.removed ? `${p.name}（已移除）` : p.name,
      description: !p.workspace ? '缺少可核实项目的使用记录' : duplicates.has(p.name) ? p.workspace : undefined,
    }))];
  }, [projects, includeRemoved, hasRemoved]);
  const scope = useMemo(() => ({ workspace: project === 'all' ? undefined : project, includeRemoved }), [project, includeRemoved]);
  const [modelRange, setModelRange] = useState<ModelRange>('365');
  const [customFrom, setCustomFrom] = useState(() => dayFromToday(-29));
  const [customTo, setCustomTo] = useState(() => dayFromToday(0));
  const [summaryRequest, setSummaryRequest] = useState(0);
  const period = useMemo(() => usageModelWindow(modelRange, customFrom, customTo),
    [modelRange, customFrom, customTo, summaryRequest, active]);
  const loadSummary = useCallback(() => window.piApi.usageSummary({ view: 'dashboard', ...period, ...scope }), [period, scope]);
  const summary = useUsageResource(active && !!period, JSON.stringify([period, scope]), summaryRequest, loadSummary);
  const snapshot = period ? summary.value : null;
  useEffect(() => {
    if (!snapshot) return;
    setProjects(snapshot.projects);
    if (snapshot.currency) {
      setDisplayCurrency(snapshot.currency.displayCurrency);
      setUsdToCnyRate(snapshot.currency.usdToCnyRate);
    }
    if (project !== 'all' && !snapshot.projects.some(p => p.workspace === project && (includeRemoved || !p.removed))) setProject('all');
  }, [snapshot, project, includeRemoved]);
  const [savingCurrency, setSavingCurrency] = useState(false);
  const [currencyError, setCurrencyError] = useState(false);
  async function changeCurrency(next: string) {
    if ((next !== 'USD' && next !== 'CNY') || displayCurrency === next || savingCurrency) return;
    setSavingCurrency(true);
    setCurrencyError(false);
    try {
      const saved = await window.piApi.saveUsageCurrencySettings({ displayCurrency: next });
      setDisplayCurrency(saved.displayCurrency);
      setUsdToCnyRate(saved.usdToCnyRate);
    } catch {
      setCurrencyError(true);
    } finally {
      setSavingCurrency(false);
    }
  }
  const refresh = () => setSummaryRequest(value => value + 1);
  const range = snapshot?.range;
  const pricing = useMemo(() => ({ currency: displayCurrency, fxRate: usdToCnyRate }), [displayCurrency, usdToCnyRate]);
  const canShowCost = !!range && (range.pricedRequests > 0 || range.cost > 0);
  const canShowTokens = !!range && range.requests > range.missingTokens;
  const canShowCache = range?.cacheHitRatio != null;
  const hasCalendar = snapshot?.sinceDay !== snapshot?.untilDay;
  const selected = (metric === 'cost' && !canShowCost) || (metric === 'cache' && !canShowCache)
    || (metric === 'tokens' && !canShowTokens) ? (canShowTokens ? 'tokens' : 'requests') : metric;

  return <div className="settings-preference-page usage-settings">
    <SettingsPageHeader title="使用量"
      actions={(
        <div className="usage-project-filter" role="group" aria-label="用量统计范围">
          <Select label="用量时间范围" value={modelRange} options={RANGES} onChange={value => setModelRange(value as ModelRange)} />
          <Select label="按项目筛选使用量" value={projectSelection} onChange={changeProject} options={projectOptions} />
        </div>
      )}
    />
    <div className="settings-preference-groups">
      <section className="settings-preference-card usage-summary-section" aria-label="Token 使用概览" aria-busy={summary.pending}>
        {modelRange === 'custom' && <div className="usage-range-custom">
          <DatePicker label="用量起始日期" value={customFrom} max={customTo} onChange={setCustomFrom} />
          <span>至</span>
          <DatePicker label="用量结束日期" value={customTo} min={customFrom} onChange={setCustomTo} />
        </div>}
        {!period ? <p className="usage-read-error" role="alert">请选择有效的起止日期。</p> :
          <ResourceStatus label="用量" pending={summary.pending} error={summary.error} hasData={!!snapshot} onRetry={refresh} />}
        {currencyError && canShowCost && <p className="usage-read-error" role="alert">币种保存失败，请重新选择。</p>}
        {snapshot && range && (!range.requests
          ? <SettingsEmptyState role="status" variant="panel"
                title={snapshot.collection.enabled ? '尚无用量记录' : '用量采集已关闭'}
                description={snapshot.collection.enabled
                  ? '开始对话后，这里会显示按本地日期汇总的 Token 和请求。'
                  : '历史数据会保留，可在扩展中重新开启 Studio Metrics。'}
                actions={!snapshot.collection.enabled && onOpenExtensions && (
                  <button type="button" className="settings-outline" onClick={onOpenExtensions}>前往扩展</button>
                )}
              />
          : <>
              {!snapshot.collection.enabled && (
                <div className="usage-collection-note" role="status">
                  <span>用量采集已关闭。重新开启 Studio Metrics 后继续记录。</span>
                  {onOpenExtensions && <button type="button" className="settings-text-button" onClick={onOpenExtensions}>前往扩展</button>}
                </div>
              )}
              <div className="usage-stat-grid" role="group" aria-label={hasCalendar ? '选择热力图指标' : '当日用量'}>
                <UsageStat kind="tokens" label="Token 总量" selected={selected} onSelect={setMetric}
                  enabled={hasCalendar && canShowTokens} value={canShowTokens ? formatCompactTokens(range.totalTokens) : '未提供'}
                  detail={range.missingTokens ? range.missingTokens + ' 次未上报 Token' : '平均每次 ' + formatCompactTokens(range.totalTokens / range.requests)}
                  hint={canShowTokens ? formatExactTokens(range.totalTokens) + ' Token，含输入、输出与缓存读写' : '所选范围内没有上报 Token'} />
                <UsageStat kind="cache" label="缓存命中率" selected={selected} onSelect={setMetric}
                  enabled={hasCalendar && canShowCache} value={hitLabel(range)}
                  detail={canShowCache ? '命中 ' + formatCompactTokens(range.eligibleRead) + ' / ' + formatCompactTokens(range.eligibleInput) : '缺少可统计的输入'}
                  hint={canShowCache ? '命中 ' + formatExactTokens(range.eligibleRead) + ' / ' + formatExactTokens(range.eligibleInput)
                    + ' 输入 Token，按可统计的输入量加权' : '没有可用于计算命中率的输入和缓存数据'} />
                <UsageStat kind="requests" label="调用次数" selected={selected} onSelect={setMetric}
                  enabled={hasCalendar} value={formatExactTokens(range.requests)}
                  detail={'活跃 ' + snapshot.daily.length + ' 天'}
                  hint={'活跃 ' + snapshot.daily.length + ' 天。Weave 按模型请求计数，外部引擎按上报用量的执行次数计数。'} />
                <UsageStat kind="cost" label="估算费用" selected={selected} onSelect={setMetric}
                  enabled={hasCalendar && canShowCost} value={costLabel(range, pricing)}
                  detail={range.pricedRequests ? formatExactTokens(range.pricedRequests) + ' 次已计价'
                    : range.historicalRequests === range.requests ? '仅有历史汇总' : '涉及 ' + snapshot.groups.model.length + ' 个模型'}
                  hint={[canShowCost && costLabel(range, pricing, true), billingNote(range),
                    canShowCost && displayCurrency === 'CNY' && '1 美元约合 ' + usdToCnyRate + ' 元，人民币原价不换算'].filter(Boolean).join(' · ')} />
              </div>
              <UsageTrend metric={selected} daily={snapshot.daily} sinceDay={snapshot.sinceDay} untilDay={snapshot.untilDay} {...pricing} />
              {(range.internalRequests < range.requests || (canShowCost && billingNote(range))) &&
                <div className="usage-coverage">
                  {[range.requests > range.internalRequests && '含外部执行 ' + (range.requests - range.internalRequests) + ' 次',
                    canShowCost && billingNote(range)].filter(Boolean).join(' · ')}
                </div>}
            </>)}
      </section>
      {snapshot && !!range?.requests && <>
        <UsageInsights snapshot={snapshot} />
        <UsageBreakdown metric={selected} snapshot={snapshot} pricing={pricing} />
      </>}
    </div>
    <footer className="usage-footer">
      <div>
        {onOpenModelPricing && <button type="button" className="settings-text-button" onClick={() => onOpenModelPricing()}>
          模型价格<ArrowUpRight aria-hidden="true" />
        </button>}
        {canShowCost && <Select className="usage-currency" label="显示币种" value={displayCurrency}
          disabled={savingCurrency} onChange={changeCurrency}
          options={[{ value: 'USD', label: 'USD' }, { value: 'CNY', label: 'CNY' }]} />}
      </div>
      <div>
        {snapshot && <span>更新于 {new Date(snapshot.generatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}</span>}
        {!summary.error && <button type="button" className="settings-text-button" aria-label="刷新用量" disabled={summary.pending || !period} onClick={refresh}>
          <RefreshCw aria-hidden="true" className={summary.pending ? 'spin' : undefined} />刷新
        </button>}
      </div>
    </footer>
  </div>;
}

function UsageStat({ kind, label, value, detail, hint, selected, enabled, onSelect }: {
  kind: UsageMetric; label: string; value: string; detail: string; hint: string;
  selected: UsageMetric; enabled: boolean; onSelect: (kind: UsageMetric) => void;
}) {
  const content = <>
    <span className="usage-stat-label">{label}</span>
    <span className="usage-stat-value">{value}</span>
    <span className="usage-stat-detail">{detail}</span>
  </>;
  return <div className="usage-stat">
    {enabled
      ? <HintButton className="usage-metric" data-metric={kind} aria-pressed={selected === kind}
          onClick={() => onSelect(kind)} hint={hint + (selected === kind ? '' : '。点击查看每日热力图')} placement="above">{content}</HintButton>
      : <div className="usage-metric" title={hint}>{content}</div>}
  </div>;
}
