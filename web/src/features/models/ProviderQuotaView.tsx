import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, Gauge, RefreshCw } from 'lucide-react';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import type { ProviderQuotaSnapshot, QuotaMetric } from '../../types/provider-quota';
import { useProviderQuota } from './use-provider-quota';
import { displayMetric, noMappedFields, quotaNotice } from './quota-readings';
import './styles/provider-quota.css';

export type QuotaProviderItem = { id: string; name: string };

function percentTone(percent: number): 'normal' | 'warning' | 'critical' {
  if (percent >= 95) return 'critical';
  if (percent >= 80) return 'warning';
  return 'normal';
}

function isTimeLike(metric: QuotaMetric): boolean {
  if (/(?:重置|reset|到期|过期|刷新|时间)/i.test(metric.label)) return true;
  return Boolean(metric.value && /\d{2}\/\d{2}\s+\d{2}:\d{2}|\d{4}[/-]\d{2}[/-]\d{2}/.test(metric.value));
}

function hasSingleValue(metrics: QuotaMetric[]): boolean {
  return metrics.length === 1 && metrics[0].value !== null && metrics[0].percent === undefined && !isTimeLike(metrics[0]);
}

export function quotaSummary(metrics: QuotaMetric[]) {
  if (!metrics.some(metric => metric.value !== null)) return noMappedFields;
  return metrics.filter(metric => metric.summary && metric.value !== null).map(displayMetric).map(metric => `${metric.label} ${metric.value}`).join(' · ') || `查看全部 ${metrics.length} 项额度`;
}

export function QuotaMetricList({ metrics, emphasize = false }: { metrics: QuotaMetric[]; emphasize?: boolean }) {
  if (!emphasize) {
    return <dl className="quota-detail-metrics">
      {metrics.map((metric, index) => {
        const { label, value } = displayMetric(metric);
        const pct = metric.percent !== undefined ? Math.max(0, Math.min(100, metric.percent)) : undefined;
        return <div key={index}>
          <dt title={metric.label}>{label}</dt>
          <dd>{value ?? <small>{metric.issue || '暂无数据'}</small>}</dd>
          {pct !== undefined && (
            <div className="quota-progress-track" role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <span className={`quota-progress-fill is-${percentTone(pct)}`} style={{ transform: `scaleX(${pct / 100})` }} />
            </div>
          )}
        </div>;
      })}
    </dl>;
  }

  // Keep every configured label next to its value, including reset times for different windows.
  const barMetrics = metrics.filter(metric => metric.percent !== undefined);
  const otherMetrics = metrics.filter(metric => metric.percent === undefined);
  const isSingleHero = hasSingleValue(metrics);
  return <div className="quota-readings-stack">
    {barMetrics.length > 0 && (
      <div className="quota-limit-grid">
        {barMetrics.map((metric, index) => {
          const { label, value } = displayMetric(metric);
          const pct = Math.max(0, Math.min(100, metric.percent ?? 0));
          const tone = percentTone(pct);
          return (
            <div className="quota-limit-item" key={`${metric.label}-${index}`}>
              <span className="quota-limit-label" title={metric.label}>{label}</span>
              <div
                className="quota-progress-track"
                role="progressbar"
                aria-label={label}
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span className={`quota-progress-fill is-${tone}`} style={{ transform: `scaleX(${pct / 100})` }} />
              </div>
              <strong className={`quota-limit-value is-${tone}`}>
                {value ?? <small>{metric.issue || '—'}</small>}
              </strong>
            </div>
          );
        })}
      </div>
    )}

    {otherMetrics.length > 0 && (
      <dl className={`quota-stat-grid${barMetrics.length > 0 ? ' has-divider' : ''}`}>
        {otherMetrics.map((metric, index) => {
          const { label, value } = displayMetric(metric);
          return (
            <div className={`quota-stat-item${isSingleHero ? ' is-hero' : ''}`} key={`${metric.label}-${index}`}>
              <dt title={metric.label}>{label}</dt>
              <dd>{value ?? <small>{metric.issue || '暂无数据'}</small>}</dd>
            </div>
          );
        })}
      </dl>
    )}
  </div>;
}

function QuotaMetrics({ snapshot }: { snapshot: ProviderQuotaSnapshot | null }) {
  if (!snapshot) return <LoadingState variant="row" className="quota-detail-loading">正在查询额度</LoadingState>;
  const notice = quotaNotice(snapshot);
  return <>
    {notice && <p className="quota-detail-notice" data-status={snapshot.status} role="status">
      <CircleAlert aria-hidden="true" /><span>{notice}</span>
    </p>}
    {snapshot.metrics.length > 0 && <QuotaMetricList metrics={snapshot.metrics} emphasize />}
  </>;
}

function QuotaFooter({ snapshot, busy, refresh }: {
  snapshot: ProviderQuotaSnapshot | null; busy: boolean; refresh: () => void;
}) {
  const updated = snapshot?.updatedAt ? new Date(snapshot.updatedAt) : null;
  return <footer className="quota-detail-footer">
    {updated && <span title={updated.toLocaleString()}>
      {snapshot?.status === 'stale' ? '上次成功' : '更新于'} <time dateTime={updated.toISOString()}>{updated.toLocaleTimeString()}</time>
    </span>}
    <button type="button" className="settings-outline" disabled={busy || snapshot?.status === 'disabled'} onClick={refresh}>
      {busy ? <LoadingIndicator /> : <RefreshCw aria-hidden="true" />}刷新额度
    </button>
  </footer>;
}

function ProviderQuotaCard({
  provider,
  isCurrent,
  embedded = false,
  refreshToken,
  onReportMeta,
}: {
  provider: QuotaProviderItem;
  isCurrent: boolean;
  embedded?: boolean;
  refreshToken: number;
  onReportMeta?: (id: string, meta: { updatedAt?: number; busy: boolean; status?: ProviderQuotaSnapshot['status'] }) => void;
}) {
  const { snapshot, busy, read } = useProviderQuota(provider.id);
  const lastToken = useRef(0);

  useEffect(() => {
    if (refreshToken > 0 && refreshToken !== lastToken.current) {
      lastToken.current = refreshToken;
      void read(true);
    }
  }, [refreshToken, read]);

  useEffect(() => {
    onReportMeta?.(provider.id, {
      updatedAt: snapshot?.updatedAt,
      busy,
      status: snapshot?.status,
    });
  }, [provider.id, snapshot?.updatedAt, snapshot?.status, busy, onReportMeta]);

  return (
    <section className={`panel-block quota-provider-card${isCurrent ? ' is-current' : ''}`} aria-label={provider.name}>
      {!embedded && (
        <header className="quota-provider-card-head">
          <h3>{provider.name}</h3>
          {isCurrent && <span className="quota-provider-badge">当前来源</span>}
        </header>
      )}
      <QuotaMetrics snapshot={snapshot} />
    </section>
  );
}

export function ProviderQuotaPanel({
  id,
  name,
  providers,
  embedded = false,
}: {
  id: string;
  name?: string;
  providers?: QuotaProviderItem[];
  embedded?: boolean;
}) {
  const orderedProviders = useMemo<QuotaProviderItem[]>(() => {
    const list = Array.isArray(providers) && providers.length > 0
      ? providers
      : [{ id, name: name || id }];
    const current = list.find((item) => item.id === id) || { id, name: name || id };
    const others = list.filter((item) => item.id !== id);
    return [current, ...others];
  }, [id, name, providers]);

  const [refreshToken, setRefreshToken] = useState(0);
  const [metaMap, setMetaMap] = useState<Record<string, { updatedAt?: number; busy: boolean; status?: ProviderQuotaSnapshot['status'] }>>({});

  const reportMeta = useCallback(
    (providerId: string, meta: { updatedAt?: number; busy: boolean; status?: ProviderQuotaSnapshot['status'] }) => {
      setMetaMap((prev) => {
        const existing = prev[providerId];
        if (existing && existing.updatedAt === meta.updatedAt && existing.busy === meta.busy && existing.status === meta.status) {
          return prev;
        }
        return { ...prev, [providerId]: meta };
      });
    },
    [],
  );

  const anyBusy = orderedProviders.some((item) => metaMap[item.id]?.busy);
  const latestUpdatedAt = orderedProviders.reduce<number | undefined>((max, item) => {
    const ts = metaMap[item.id]?.updatedAt;
    if (!ts) return max;
    return max === undefined || ts > max ? ts : max;
  }, undefined);
  const anyStale = orderedProviders.some((item) => metaMap[item.id]?.status === 'stale');
  const allDisabled = orderedProviders.every((item) => metaMap[item.id]?.status === 'disabled');

  const aggregateSnapshot: ProviderQuotaSnapshot | null = latestUpdatedAt || allDisabled
    ? { status: allDisabled ? 'disabled' : anyStale ? 'stale' : 'ready', metrics: [], updatedAt: latestUpdatedAt }
    : null;

  return <div className={`provider-quota-panel${embedded ? ' is-embedded' : ''}`}>
    <div className="quota-detail-body">
      {orderedProviders.map((provider) => (
        <ProviderQuotaCard
          key={provider.id}
          provider={provider}
          isCurrent={provider.id === id && orderedProviders.length > 1}
          embedded={embedded && orderedProviders.length === 1}
          refreshToken={refreshToken}
          onReportMeta={reportMeta}
        />
      ))}
    </div>
    <QuotaFooter
      snapshot={aggregateSnapshot}
      busy={anyBusy}
      refresh={() => setRefreshToken((value) => value + 1)}
    />
  </div>;
}

export function ProviderQuotaDialog({
  id,
  name,
  providers,
  onClose,
}: {
  id: string;
  name: string;
  providers?: QuotaProviderItem[];
  onClose: () => void;
}) {
  return <DetailDialog side icon={Gauge} layout="list" closeLabel="关闭额度详情" label="来源额度" className="provider-quota-dialog" onClose={onClose}>
      <div className="panel-meta">{providers && providers.length > 1 ? `已启用 ${providers.length} 个来源` : name}</div>
    <ProviderQuotaPanel id={id} name={name} providers={providers} />
  </DetailDialog>;
}
