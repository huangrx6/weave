import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, History } from 'lucide-react';
import type { TodoDetails } from '../../../types/chat-types';
import { TaskStatusIcon } from './TaskStatusIcon';
import { summarizeTurnTodo, turnTaskStatus, turnTodoHeadline } from './turn-todo';
import { taskStatusNames } from './todo-status';
import '../styles/turn-task-checklist.css';

type TurnTaskChecklistProps = {
  details: TodoDetails;
  live: boolean;
  placement?: 'inline' | 'dock';
  onOpenHistory?: () => void;
};

function TurnTaskChecklistComponent({ details, live, placement = 'inline', onOpenHistory }: TurnTaskChecklistProps) {
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // A user-expanded live checklist must not keep a completed answer open.
  const phase = live ? 'live' : 'settled';
  const [expandedPhase, setExpandedPhase] = useState<typeof phase | null>(null);
  const expanded = expandedPhase === phase;
  const summary = useMemo(() => summarizeTurnTodo(details), [details]);
  const headline = turnTodoHeadline(summary, live);
  const countLabel = summary.total ? `已完成 ${summary.done} 项，共 ${summary.total} 项` : '';

  useLayoutEffect(() => {
    // Reveal the current task on opening a long list without scrolling the conversation.
    const list = listRef.current;
    const active = list?.querySelector<HTMLElement>('[aria-current="step"]');
    if (list && active) list.scrollTop = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
  }, [expanded]);

  if (!summary.tasks.length) return null;

  return (
    <section
      className={`turn-todo-card${live ? ' is-live' : ''}${summary.allDone ? ' is-all-done' : ''}${expanded ? ' is-open' : ''}`}
      data-placement={placement}
      aria-label={placement === 'dock' ? '当前任务' : '本轮任务'}
      onKeyDown={event => {
        if (!expanded || event.key !== 'Escape') return;
        event.stopPropagation();
        setExpandedPhase(null);
        toggleRef.current?.focus({ preventScroll: true });
      }}
    >
      <div className="turn-todo-bar">
        <button
          ref={toggleRef}
          type="button"
          className="turn-todo-toggle"
          aria-label={['任务清单', headline, countLabel].filter(Boolean).join('，')}
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          onClick={() => setExpandedPhase(expanded ? null : phase)}
        >
          {summary.allDone || !live || !summary.total ? (
            <TaskStatusIcon status={summary.allDone ? 'completed' : 'unfinished'} />
          ) : (
            <svg className="turn-todo-ring" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="6" />
              <circle className="turn-todo-ring-progress" cx="8" cy="8" r="6" pathLength="100"
                strokeDasharray={`${summary.percent} 100`} />
            </svg>
          )}
          <span className="turn-todo-toggle-title" title={headline}>
            {expanded && live && !summary.allDone ? '任务清单' : headline}
          </span>
          {summary.total > 0 && <span className="turn-todo-count">{summary.done}/{summary.total}</span>}
          <ChevronDown className="turn-todo-chevron" aria-hidden="true" />
        </button>
        {onOpenHistory && (placement === 'dock' || expanded) && (
          <button
            type="button"
            className="turn-todo-history"
            onClick={onOpenHistory}
            aria-label="查看历史任务"
            title="查看历史任务"
          >
            <History size={14} aria-hidden="true" />
            <span>历史任务</span>
          </button>
        )}
      </div>

      {expanded && (
        <ul id={listId} className="turn-todo-list" ref={listRef} aria-label="任务清单" tabIndex={0}>
          {summary.tasks.map((task) => {
            const status = turnTaskStatus(task, summary, live);
            const text = status === 'active' ? (task.activeForm?.trim() || task.subject) : task.subject;
            return (
              <li
                key={task.id}
                className={`turn-todo-item is-${status}`}
                aria-current={live && task === summary.activeTask ? 'step' : undefined}
                title={task.closedReason || task.description || task.subject}
              >
                <TaskStatusIcon status={status} label={taskStatusNames[status]} />
                <span className="turn-todo-text">{text}</span>
                {status === 'blocked' && <span className="turn-todo-badge">阻塞</span>}
                {status === 'unfinished' && (
                  <span className="turn-todo-badge">{task.closedAt ? '已结束' : '未完成'}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function sameTodoDetails(a: TodoDetails, b: TodoDetails): boolean {
  if (a === b) return true;
  if (a.planId !== b.planId || a.tasks.length !== b.tasks.length) return false;
  for (let i = 0; i < a.tasks.length; i += 1) {
    const x = a.tasks[i];
    const y = b.tasks[i];
    if (
      x.id !== y.id
      || x.status !== y.status
      || x.subject !== y.subject
      || x.activeForm !== y.activeForm
      || x.description !== y.description
      || x.closedAt !== y.closedAt
      || x.closedReason !== y.closedReason
      || x.archivedAt !== y.archivedAt
      || (x.blockedBy?.length || 0) !== (y.blockedBy?.length || 0)
    ) return false;
    if (x.blockedBy && y.blockedBy) {
      for (let j = 0; j < x.blockedBy.length; j += 1) {
        if (x.blockedBy[j] !== y.blockedBy[j]) return false;
      }
    }
  }
  return true;
}

export const TurnTaskChecklist = memo(
  TurnTaskChecklistComponent,
  (prev, next) => prev.live === next.live
    && prev.placement === next.placement
    && prev.onOpenHistory === next.onOpenHistory
    && sameTodoDetails(prev.details, next.details),
);
