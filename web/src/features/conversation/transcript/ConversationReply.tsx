import type { ReactNode } from 'react';
import type { TodoDetails } from '../../../types/chat-types';
import { TurnTaskChecklist } from '../tasks/TurnTaskChecklist';
import '../styles/conversation-reply.css';

type ConversationReplyProps = {
  id?: string;
  className?: string;
  bodyClassName?: string;
  author: ReactNode;
  live: boolean;
  process?: ReactNode;
  children: ReactNode;
  todo?: TodoDetails | null;
  onOpenHistory?: () => void;
  changes?: ReactNode;
  footer?: ReactNode;
};

/** The source owns its stream and commands. This is the shared reading order for one response. */
export function ConversationReply({
  id, className = '', bodyClassName = '', author, live, process, children, todo, onOpenHistory, changes, footer,
}: ConversationReplyProps) {
  return <article id={id} className={`conversation-reply ${className}`.trim()} data-live={live || undefined}>
    {author}
    <div className={`conversation-reply-body ${bodyClassName}`.trim()}>
      {process}
      {children}
      {todo && <TurnTaskChecklist details={todo} live={live} onOpenHistory={onOpenHistory} />}
      {changes}
      {footer}
    </div>
  </article>;
}
