import { ArrowLeft, ChevronRight, CircleAlert, RefreshCw, X } from 'lucide-react';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import { QuotaCard } from './QuotaCard';
import { quotaLabel, quotaNotice, quotaReadings, shortPercent, type QuotaReading } from './quota-readings';
import { useProviderQuota } from './use-provider-quota';
import type { QuotaProviderItem } from './ProviderQuotaView';
import './styles/catalog-quota.css';

type UsageProps = {
  provider: QuotaProviderItem;
  active?: number;
  onSelect: (index: number) => void;
};

function useReadings(provider: QuotaProviderItem, active?: number, modelId?: string) {
  const { snapshot, read, busy } = useProviderQuota(provider.id, { revalidateKey: modelId });
  const { summary, details } = quotaReadings(snapshot?.metrics ?? []);
  const current = details.flatMap(row => row.reset ? [row, row.reset] : [row])
    .find(row => row.index === active && row.value !== null)
    ?? summary.find(row => row.summary) ?? summary[0];
  const notice = snapshot ? quotaNotice(snapshot) || (current ? undefined : '暂无用量数据') : undefined;
  return { summary, details, current, notice, snapshot, busy, read };
}

function GlanceValue({ row }: { row: QuotaReading }) {
  if (row.percent !== undefined) {
    const value = shortPercent(row.percent, true);
    return <span className="quota-figure" data-long={value.length > 3 || undefined}>{value}<small>%</small></span>;
  }
  return <span className="quota-figure">{row.value}</span>;
}

export function CatalogQuotaSummary({ provider, modelId, onSelect }: Pick<UsageProps, 'provider' | 'onSelect'> & { modelId: string }) {
  const readings = useReadings(provider, undefined, modelId);
  return <QuotaChoices provider={provider} onSelect={onSelect} readings={readings} />;
}

function QuotaChoices({ provider, active, onSelect, onBack, readings }: UsageProps & {
  onBack?: () => void; readings: ReturnType<typeof useReadings>;
}) {
  const { summary, details, current, notice, snapshot, busy } = readings;
  const others = details.filter(row => !summary.includes(row));
  const more = others.find(row => row.value !== null) ?? others[0];
  function itemProps(row: QuotaReading) {
    const pressed = active !== undefined && current?.index === row.index;
    const name = `${provider.name} · ${row.label} · ${row.value ?? row.issue ?? '暂无数据'}`;
    return {
      'aria-label': name, 'aria-pressed': pressed, 'data-quota-index': row.index,
      title: row.reset ? `${name} · ${row.reset.value} 重置` : name,
      onClick: () => pressed && onBack ? onBack() : onSelect(row.index),
    };
  }
  const warning = notice && !onBack && <button className="quota-warning" type="button"
    data-quota-index={-1} title={notice} aria-label={notice} onClick={() => onSelect(-1)}>
    <CircleAlert size={15} aria-hidden /><span role="status">{notice}</span>
  </button>;
  return <section className="thread-picker-quotas catalog-quota" aria-label={`${provider.name} 来源额度`}
    aria-busy={!snapshot || busy}>
    {active === undefined && <div className="quota-source">
      <span title={provider.name}>{provider.name}</span>额度
      {snapshot && busy && <LoadingIndicator />}
      {summary.length > 0 && warning}
      {more && <button type="button" className="quota-all" data-quota-index={more.index}
        onClick={() => onSelect(more.index)}>查看全部<ChevronRight size={14} aria-hidden /></button>}
    </div>}
    {!snapshot && <LoadingState variant="row" className="quota-loading">正在查询额度</LoadingState>}
    {!summary.length && warning}
    {summary.length > 0 && <div className="quota-glance">
      {summary.map(row => <button type="button" key={row.index} className="quota-glance-item" {...itemProps(row)}>
        <span>{quotaLabel(row)}</span>
        <GlanceValue row={row} />
        <ChevronRight aria-hidden="true" />
        {row.percent !== undefined && <span className="quota-glance-track" aria-hidden="true">
          <span style={{ width: row.percent + '%' }} />
        </span>}
      </button>)}
    </div>}
    {active !== undefined && others.length > 0 && <div className="quota-other">
      {others.map(row => <button type="button" key={row.index} disabled={row.value === null} {...itemProps(row)}>
        <span>{row.label}</span><span>{row.value ?? row.issue ?? '暂无数据'}</span>
      </button>)}
    </div>}
    {notice && onBack && <div className="quota-warning" role="status">{notice}</div>}
  </section>;
}

export function CatalogQuotaDetail({ provider, active, onSelect, onBack, onClose }: UsageProps & {
  onBack: () => void; onClose?: () => void;
}) {
  const readings = useReadings(provider, active);
  const { details, current, busy, read, snapshot } = readings;
  const parent = current && details.find(row => row.reset === current);
  const updated = snapshot?.updatedAt ? new Date(snapshot.updatedAt) : undefined;
  return <section className="catalog-usage" aria-label={`${provider.name} 用量详情`}>
    <div className="catalog-usage-tools">
      <button type="button" className="icon-button" aria-label="返回模型" onClick={onBack}><ArrowLeft size={17} /></button>
      <strong>额度详情</strong>
      <button type="button" className="icon-button" disabled={busy || snapshot?.status === 'disabled'} aria-busy={busy}
        aria-label={`刷新 ${provider.name} 额度`} title={updated ? `上次更新 ${updated.toLocaleString()}` : '刷新额度'}
        onClick={() => void read(true)}>{busy ? <LoadingIndicator size={16} /> : <RefreshCw size={16} />}</button>
      {onClose && <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={17} /></button>}
    </div>
    <QuotaChoices provider={provider} active={active} onSelect={onSelect} onBack={onBack} readings={readings} />
    {current && <QuotaCard row={current} provider={provider} onSelect={onSelect} parent={parent}
      updated={updated} stale={snapshot?.status === 'stale'} />}
  </section>;
}
