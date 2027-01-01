import { memo, useId } from 'react';
import { ArrowLeft, CalendarDays, ChevronRight, Clock3 } from 'lucide-react';
import { ProviderIcon } from './ProviderIcon';
import type { QuotaProviderItem } from './ProviderQuotaView';
import { quotaLabel, shortPercent, type QuotaReading } from './quota-readings';
import './styles/quota-card.css';

const QuotaArt = memo(function QuotaArt({ percent }: { percent?: number }) {
  const id = useId();
  if (percent !== undefined) return <span className="quota-matrix" aria-hidden="true">
    {Array.from({ length: 100 }, (_, i) => <span key={i}>
      <span style={{ width: Math.min(1, Math.max(0, percent - i)) * 100 + '%' }} />
    </span>)}
  </span>;

  // Use the same dot motif without suggesting a proportion for non-percentage readings.
  return <svg className="quota-art" viewBox="0 0 100 100" aria-hidden="true">
    <defs>
      <linearGradient id={id} x1="0" y1="1" x2=".7" y2="0">
        <stop stopColor="var(--quota-art-1)" />
        <stop offset=".52" stopColor="var(--quota-art-2)" />
        <stop offset="1" stopColor="var(--quota-art-3)" />
      </linearGradient>
    </defs>
    <g fill={'url(#' + id + ')'}>
      {Array.from({ length: 225 }, (_, i) => {
        const x = i % 15 - 7, y = Math.floor(i / 15) - 7;
        const distance = Math.hypot(x, y);
        const angle = Math.atan2(y, x);
        const radius = Math.max(0, 1 - Math.abs(distance - 4.6 - Math.cos(5 * angle - .45 * distance)) / 2.6);
        return radius > 0 && <circle key={i} cx={50 + x * 6.5} cy={50 + y * 6.5} r={.48 + radius * 2.6} />;
      })}
    </g>
  </svg>;
});

function CardValue({ row }: { row: QuotaReading }) {
  const { numeric, percent, value } = row;
  if (percent !== undefined) return <>{shortPercent(percent)}<small>%</small></>;
  if (!numeric) return value;
  return <>{numeric.prefix && <small>{numeric.prefix}</small>}{numeric.digits}{numeric.suffix && <small>{numeric.suffix}</small>}</>;
}

type Props = {
  provider: QuotaProviderItem;
  row: QuotaReading;
  parent?: QuotaReading;
  updated?: Date;
  stale: boolean;
  onSelect: (index: number) => void;
};

export function QuotaCard({ provider, row, parent, updated, stale, onSelect }: Props) {
  const { percent, direction, reset } = row;
  return <section className="quota-card" aria-label={quotaLabel(row)}>
    <div className="quota-card-main" key={row.index}>
      <div className="quota-readout">
        <div className="quota-caption">
          <ProviderIcon provider={provider.id} name={provider.name} size={17} />
          <span>{provider.name}</span><span aria-hidden>·</span><span>{quotaLabel(row)}</span>
        </div>
        <strong title={row.value ?? undefined} data-long={(row.value?.length ?? 0) > 12 || undefined}>
          <CardValue row={row} />
        </strong>
        {percent !== undefined && direction && <span className="quota-complement">
          {direction === '剩余' ? '已用' : '剩余'} {shortPercent(100 - percent)}%
        </span>}
      </div>
      <QuotaArt percent={percent} />
    </div>
    {reset && <button type="button" className="quota-reset" title={reset.label}
      aria-label={reset.label + ' ' + reset.value} onClick={() => onSelect(reset.index)}>
      <CalendarDays aria-hidden />重置时间<time>{reset.value}</time><ChevronRight aria-hidden />
    </button>}
    {parent && <button type="button" className="quota-reset" onClick={() => onSelect(parent.index)}>
      <ArrowLeft aria-hidden />{quotaLabel(parent)} · {parent.value}
    </button>}
    {updated && <time className="quota-updated" dateTime={updated.toISOString()}>
      <Clock3 aria-hidden />{stale ? '上次成功' : '更新于'} {updated.toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}
    </time>}
  </section>;
}
