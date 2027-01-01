import type { MouseEventHandler, ReactNode } from 'react';
import { ReplyCardHeader } from '../../shared/ui/ReplyCard';

export function TaskRecordHeader({ subject, status, batch, label, id, icon, onClick, disclosure = true }: {
  subject: string;
  status: ReactNode;
  batch?: number;
  label?: string;
  id?: string;
  icon: ReactNode;
  onClick?: MouseEventHandler<HTMLElement>;
  disclosure?: boolean;
}) {
  return <ReplyCardHeader as={disclosure ? 'summary' : 'div'} icon={icon} onClick={onClick}
    data-overflow-hint="fields" id={id} className="thread-task-heading">
    {label && <span className="sr-only">{label}</span>}
    <span className="thread-task-name" data-hint-text="">{subject}</span>
    {(status || batch) && <span className="thread-task-state">
      {batch && <span className="thread-record-batch">第 {batch} 批</span>}
      <span data-hint-text="">{status}</span>
    </span>}
  </ReplyCardHeader>;
}
