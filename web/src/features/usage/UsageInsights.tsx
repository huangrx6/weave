import type { UsageDashboard } from '../../types/usage-types';
import { formatCacheHitRate, formatCompactTokens, formatExactTokens } from './request-events-presentation';
import { shareLabel, shareOf, usageComposition } from './usage-presentation';
import './styles/usage-insights.css';

export function UsageInsights({ snapshot }: { snapshot: UsageDashboard }) {
  const { range, daily } = snapshot;
  const { parts, comparable } = usageComposition(range);
  const days = daily.length > 1 ? daily.slice(-7).reverse() : [];
  const maxTokens = Math.max(0, ...days.map(day => day.missingTokens < day.requests ? day.totalTokens : 0));
  const showParts = parts.some(part => part.value > 0);
  if (!showParts && !days.length) return null;

  return <div className="usage-insights">
    {showParts && <section className="settings-preference-card usage-composition" aria-label="Token 构成">
      <div className="usage-composition-heading">
        <h2>Token 构成</h2>
        <span>{comparable ? (range.missingTokens ? '占已上报总量' : '占总量') : '部分上报'}</span>
      </div>
      {comparable && <div className="usage-composition-bar" aria-hidden="true">
        {parts.map(({ key, value }) => <i key={key} data-part={key} style={{ width: shareOf(value, range.totalTokens) * 100 + '%' }} />)}
      </div>}
      <dl>
        {parts.map(({ key, label, value }) => <div key={key}>
          <dt><i aria-hidden="true" data-part={key} />{label}</dt>
          <dd>{formatExactTokens(value)}</dd>
          {comparable && <dd>{shareLabel(shareOf(value, range.totalTokens))}</dd>}
        </div>)}
      </dl>
    </section>}
    {!!days.length && <section className="settings-preference-card usage-active-days" aria-label="最近活跃日">
      <div className="usage-days-heading">
        <h2>最近 {days.length} 个活跃日</h2>
        <span>Token</span><span>缓存命中率</span>
      </div>
      {days.map(day => {
        const reported = day.missingTokens < day.requests;
        const tokens = reported ? formatExactTokens(day.totalTokens) : '未提供';
        const rate = formatCacheHitRate(day.cacheHitRatio).label;
        const partial = reported && day.missingTokens > 0;
        const date = day.day.slice(0, 4) === snapshot.untilDay.slice(0, 4) ? day.day.slice(5) : day.day;
        const summary = [day.day, tokens + ' Token' + (partial ? '（部分）' : ''), '缓存命中率 ' + rate, day.requests + ' 次调用'].join(' · ');
        return <div key={day.day} className="usage-day-row" data-date={day.day} title={summary}>
          <time dateTime={day.day}>{date.replaceAll('-', '/')}</time>
          <span className="usage-day-bar" aria-hidden="true">
            {reported && <i style={{ width: shareOf(day.totalTokens, maxTokens) * 100 + '%' }} />}
          </span>
          <span>{reported ? (partial ? '≥' : '') + formatCompactTokens(day.totalTokens) : '—'}</span>
          <span>{rate}</span>
        </div>;
      })}
    </section>}
  </div>;
}
