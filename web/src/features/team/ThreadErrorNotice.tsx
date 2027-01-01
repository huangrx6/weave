import type { ComponentProps } from 'react';
import { ReplyNotice } from '../conversation/transcript/ConversationError';
import { summarizeThreadError } from './thread-error';

/** Translate known engine errors without losing the original diagnostic. */
export function ThreadErrorNotice({ message, substate, className = '', ...notice }: {
  message?: string;
  substate?: string;
} & Pick<ComponentProps<typeof ReplyNotice>, 'id' | 'className' | 'role' | 'actions'>) {
  const interruption = substate === 'stopped' ? '执行已手动停止。' : substate === 'interrupted' ? '上次运行已中断。' : '';
  const reason = message?.trim() || '';
  const summary = summarizeThreadError(reason) || interruption || '执行失败。';
  return <ReplyNotice {...notice} className={`t2-msg-error-card ${className}`.trim()} tone={interruption ? 'warning' : 'error'}
    details={reason && reason !== summary ? message : undefined} detailsClassName="t2-msg-error-details" detailsLabel="查看错误详情">
    <span className="t2-msg-error-summary">{summary}</span>
  </ReplyNotice>;
}
