import { ReplyMetricsPopover } from './ReplyMetricsPopover';
import { createContext, useCallback, useId, useState } from 'react';
import type { StatusPanel } from '../../shared/lib/extension-appearance';
import { ExtensionStatusIcon } from '../extensions/ExtensionStatusIcon';
import type { describeReplyMetrics } from './reply-metrics';

export const ReplyMetricsContext = createContext<StatusPanel | undefined>(undefined);

export function ReplyMetrics({ item, summary, onRequests, threadId, chat, running }: {
  item: StatusPanel;
  summary: NonNullable<ReturnType<typeof describeReplyMetrics>>;
  chat?: boolean;
  threadId?: string;
  running?: boolean;
  onRequests?: () => void;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement>();
  const close = useCallback(() => setAnchor(undefined), []);
  const id = useId();
  const content = <>
    <ExtensionStatusIcon item={item} />
    {summary.values.map(value => <span key={value}>{value}</span>)}
  </>;
  if (!chat && !threadId && !onRequests) return <span className="reply-metrics" title={summary.detail}>{content}</span>;
  return <>
    <button type="button" className="reply-metrics" aria-label="查看本轮用量详情"
      aria-haspopup="dialog" aria-expanded={!!anchor} aria-controls={anchor ? id : undefined}
      aria-description={summary.detail} title={summary.detail + '\n查看完整指标'}
      onClick={event => setAnchor(anchor ? undefined : event.currentTarget)}>{content}</button>
    {anchor && <ReplyMetricsPopover anchor={anchor} id={id} threadId={threadId} running={running}
      detail={summary.detail} onRequests={onRequests} onClose={close} />}
  </>;
}
