import { forwardRef } from 'react';
import { AppWindow, Monitor } from 'lucide-react';
import { ReplyCard, ReplyCardToggle } from '../../../shared/ui/ReplyCard';
import type { interactionHistory } from './interaction-history.ts';
import '../styles/interaction-receipt.css';

type ReceiptProps = {
  history: NonNullable<ReturnType<typeof interactionHistory>>;
  failed: number;
  duration?: string;
  expanded: boolean;
  controls: string;
  onToggle: () => void;
};

/** The receipt replaces the journal's summary and opens that same journal. */
export const InteractionReceipt = forwardRef<HTMLButtonElement, ReceiptProps>(function InteractionReceipt(
  { history, failed, duration, expanded, controls, onToggle }, ref,
) {
  const { calls, title, source, thumbnail } = history;
  const Icon = calls.at(-1)?.kind === 'desktop' ? Monitor : AppWindow;
  const summary = [source, calls.length + ' 次操作', duration].filter(Boolean).join(' · ');
  return <ReplyCard className="interaction-receipt">
    <ReplyCardToggle ref={ref} controls={controls} expanded={expanded} onClick={onToggle}
      icon={thumbnail && <img src={thumbnail} alt="" loading="lazy" />}
      aria-label={`执行过程，${title}，${summary}${failed ? '，' + failed + ' 次失败' : ''}`}
      title={<>
        <span className="interaction-receipt-title">{title}</span>
        <span className="interaction-receipt-source"><Icon aria-hidden="true" />{summary}</span>
      </>}
      meta={failed > 0 ? <span className="narrative-failure">{failed} 次失败</span> : undefined}
    />
  </ReplyCard>;
});
