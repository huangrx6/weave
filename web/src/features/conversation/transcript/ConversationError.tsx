import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { Accordion } from '../../../shared/ui/Accordion';
import { ReplyCard, ReplyCardHeader, ReplyCardMark } from '../../../shared/ui/ReplyCard';
import { errorText } from '../../../shared/lib/error-text';
import { conversationErrorPresentation } from './error-presentation';
import '../styles/conversation-error.css';

/** Keep the failure reason selectable and the recovery action outside the disclosure. */
export function ReplyNotice({
  id, className, role, tone = 'error', children, actions, details, detailsClassName = '', detailsLabel = '查看详情',
}: {
  id?: string;
  className?: string;
  role?: 'alert' | 'status';
  tone?: 'error' | 'warning';
  children: ReactNode;
  actions?: ReactNode;
  details?: string | null;
  detailsClassName?: string;
  detailsLabel?: string;
}) {
  const icon = <ReplyCardMark name={tone === 'warning' ? 'pause' : 'error'} />;
  return <ReplyCard id={id} className={className} role={role} tone={tone} data-notice="">
    <ReplyCardHeader icon={icon} actions={actions}>{children}</ReplyCardHeader>
    {details && <Accordion key={details} className={`reply-card-body conversation-error-details ${detailsClassName}`.trim()}
      summary={detailsLabel} compact>
      <pre>{details}</pre>
    </Accordion>}
  </ReplyCard>;
}

/** Show the actual reason once; expansion never resubmits a task. */
export function ConversationError({
  message,
  onDismiss,
  onAction,
  actionLabel,
  actionBusy = false,
  actionBusyLabel = '正在连接…',
  className = '',
  announce = true,
}: {
  message: string;
  onDismiss?: () => void;
  onAction?: () => void;
  actionLabel?: string;
  actionBusy?: boolean;
  actionBusyLabel?: string;
  announce?: boolean;
  className?: string;
}) {
  const { summary, details } = conversationErrorPresentation(errorText(message));
  const retry = onAction && actionLabel && (
    <button
      type="button"
      className="conversation-error-action reply-card-action is-primary"
      disabled={actionBusy}
      aria-busy={actionBusy || undefined}
      onClick={onAction}
    >{actionBusy ? actionBusyLabel : actionLabel}</button>
  );
  const dismiss = onDismiss && <button type="button" className="error-card-close reply-card-icon-action"
    aria-label="关闭错误提示" title="关闭" onClick={onDismiss}><X aria-hidden /></button>;
  return <ReplyNotice className={`error-card conversation-error ${className}`.trim()}
    role={announce ? 'alert' : undefined} actions={dismiss ? <>{retry}{dismiss}</> : retry} details={details}>
    {summary}
  </ReplyNotice>;
}
