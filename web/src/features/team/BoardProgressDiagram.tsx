import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Circle,
  CircleAlert,
  FileCode2,
  History,
  Pause,
  Search,
  Terminal,
} from 'lucide-react';
import { progressStart, progressSteps, summarizeBoardTools, type ProgressTodo } from './board-progress';
import type { ReadingToolActivity } from './board-reading';
import './styles/board-progress.css';

const statusIcons = { done: Check, running: LoadingIndicator, idle: Circle, failed: CircleAlert, stopped: Pause };
const statusLabels = { done: '已完成', running: '进行中', idle: '待处理', failed: '失败', stopped: '已停止' };

export function BoardProgressDiagram({ todos, tools, live, activity, activityFile, showTrail, docked }: {
  docked?: boolean;
  showTrail?: boolean;
  todos?: ProgressTodo[];
  tools: ReadingToolActivity[];
  live: boolean;
  activity?: string;
  activityFile?: string;
}) {
  const { taskSteps, callSteps } = progressSteps(todos, tools, live);
  const summary = summarizeBoardTools(tools);
  const [expanded, setExpanded] = useState(false);
  const drawerId = useId();

  const hasTasks = taskSteps.length > 0;
  const hasTools = summary.totalCalls > 0;
  const done = taskSteps.filter(s => s.state === 'done').length;
  const currentTask = taskSteps.find(s => s.state === 'running');
  const taskList = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    const list = taskList.current;
    const current = list?.querySelector<HTMLElement>('[data-state=running]');
    if (!list || !current) return;
    // Scroll only the checklist, never the surrounding card or canvas.
    const bottom = current.offsetTop + current.offsetHeight;
    if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    else if (current.offsetTop < list.scrollTop) list.scrollTop = current.offsetTop;
  }, [expanded, currentTask?.key, docked]);

  if (!hasTasks && !hasTools && !activity) return null;
  const failedTask = taskSteps.some(s => s.state === 'failed');
  const stopped = !live && (activity === '执行中断' || activity === '已停止' || activity === '已取消');
  const isError = !stopped && (failedTask || activity === '执行失败');
  const allTasksDone = hasTasks && done === taskSteps.length;
  const tone = stopped
    ? 'stopped'
    : isError
      ? 'issue'
      : live
        ? 'running'
        : allTasksDone || (!hasTasks && summary.failedCount === 0)
          ? 'complete'
          : 'neutral';

  const activeForm = live ? currentTask?.activeForm : undefined;
  const primaryTitle = (docked && activity) || activeForm
    || (live && currentTask ? currentTask.label : undefined)
    || (stopped ? (activity || '已停止') : undefined)
    || (isError ? (activity || '执行失败') : undefined)
    || (allTasksDone ? `已完成全部 ${taskSteps.length} 项任务` : undefined)
    || (hasTasks ? `任务进度 ${done}/${taskSteps.length}` : undefined)
    || (live && activity ? activity : undefined)
    || (expanded && hasTools ? '执行记录' : summary.summaryLine || activity || '执行记录');

  const subtitle = docked ? activityFile || activeForm || currentTask?.label || (!expanded && summary.summaryLine)
    : live && !activeForm && activityFile
    ? activityFile
    : expanded && hasTools ? `共 ${summary.totalCalls} 次调用`
      : primaryTitle !== summary.summaryLine ? summary.summaryLine : undefined;

  const canExpand = hasTasks || hasTools;
  const HeaderIcon = live
    ? LoadingIndicator
    : tone === 'stopped'
      ? Pause
      : tone === 'issue'
        ? CircleAlert
        : tone === 'complete' ? Check : History;

  // The drawer already includes the full task list. Keep the last calls
  // alongside it, even if the turn also has a plan.
  const showTasks = hasTasks && !docked;
  const steps = showTasks ? taskSteps : docked ? callSteps.filter(step => step.state !== 'failed') : callSteps;
  const start = showTasks ? progressStart(steps) : Math.max(0, steps.length - 3);
  const trail = steps.length > 0 && (
    <ol className="ink-progress" data-calls={!showTasks || undefined} aria-label={showTasks ? '当前任务' : '最近操作'}>
      {steps.slice(start, start + 5).map(step => {
        const file = step.callIndex != null ? tools[step.callIndex].file : undefined;
        return <li key={step.key} data-state={step.state}>
          <span>{step.label}{file && <small title={file}>{file}</small>}</span>
          <em>{statusLabels[step.state]}</em>
        </li>;
      })}
    </ol>
  );
  return (
    <section
      className="progress-diagram"
      data-tone={tone}
      data-live={live || undefined}
      data-expanded={expanded || undefined}
      aria-label="执行进度"
      onKeyDown={e => {
        if (!docked || !expanded || e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        setExpanded(false);
        e.currentTarget.querySelector('button')?.focus({ preventScroll: true });
      }}
    >
      <button type="button" className={canExpand ? 'progress-root progress-toggle' : 'progress-root'}
        disabled={!canExpand} aria-expanded={canExpand ? expanded : undefined}
        aria-controls={expanded && canExpand ? drawerId : undefined}
        onClick={() => setExpanded(v => !v)}>
        <span className="progress-symbol" aria-hidden="true">
          <HeaderIcon size={14} />
        </span>
        <span className="progress-heading" title={[primaryTitle, subtitle].filter(Boolean).join(' · ')}>
          <span className="progress-title" aria-live={docked ? 'polite' : undefined}>{primaryTitle}</span>
          {subtitle && <span className="progress-subtitle">{subtitle}</span>}
        </span>
        <span className="progress-badges">
          {hasTasks && live && (
            <span className="progress-chip">
              <span className="progress-meter" aria-hidden="true"><span style={{ width: (100 * done / taskSteps.length) + '%' }} /></span>
              任务 {done}/{taskSteps.length}
            </span>
          )}
          {summary.failedCount > 0 && (
            <span className="progress-chip is-danger" title={`执行过程中有 ${summary.failedCount} 次调用失败`}>
              <CircleAlert size={11} aria-hidden="true" />
              {summary.failedCount} 次失败
            </span>
          )}
          {canExpand && <ChevronDown className="progress-disclosure" size={14} aria-hidden="true" />}
        </span>
      </button>

      {!docked && showTrail && !expanded && trail}
      {expanded && canExpand && (
        <div className="progress-drawer" id={drawerId} data-scroll={docked ? '' : undefined} tabIndex={docked ? 0 : undefined}>
          {hasTasks && (
            <div className="progress-tasks">
              <strong className="progress-section-title">任务清单</strong>
              <ol ref={taskList} className="progress-task-list" aria-label="任务清单" data-scroll={docked ? '' : undefined}>
                {taskSteps.map(step => {
                  const StatusIcon = statusIcons[step.state];
                  return (
                    <li key={step.key} data-state={step.state} aria-label={step.label + '，' + statusLabels[step.state]}>
                      <StatusIcon size={13} aria-hidden="true" />
                      <span className="progress-task-label">{step.label}</span>
                      {step.state !== 'done' && <span className="progress-task-state">{statusLabels[step.state]}</span>}
                    </li>
                  );
                })}
              </ol>
            </div>
          )}

          {hasTools && <div className="progress-operations">
            {(hasTasks || docked) && <strong className="progress-section-title">执行记录</strong>}
            {summary.failedItems.length > 0 && (
              <div className="progress-failures">
                <ul aria-label="失败记录">
                  {summary.failedItems.map(item => (
                    <li key={item.key}>
                      <CircleAlert size={12} aria-hidden="true" />
                      <span>{item.label}失败</span>
                      {item.target && <code>{item.target}</code>}
                    </li>
                  ))}
                </ul>
                {summary.failedCount > summary.failedItems.length &&
                  <small>另有 {summary.failedCount - summary.failedItems.length} 次失败</small>}
              </div>
            )}
            <div className="progress-buckets">
              {summary.editCount > 0 && (
                <div className="progress-bucket">
                  <FileCode2 size={13} aria-hidden="true" />
                  <strong title={docked && summary.editedFiles.length ? summary.editedFiles.join('、') : undefined}>{summary.editedFiles.length ? `改动 ${summary.editedFiles.length} 个文件` : `编辑 ${summary.editCount} 次`}</strong>
                  {!docked && summary.editedFiles.length > 0 && (
                    <span className="progress-bucket-files" title={summary.editedFiles.join(', ')}>
                      {summary.editedFiles.slice(0, 5).join('、')}
                      {summary.editedFiles.length > 5 ? ` 等 ${summary.editedFiles.length} 个文件` : ''}
                    </span>
                  )}
                </div>
              )}
              {summary.checkCount > 0 && (
                <div className="progress-bucket">
                  <Terminal size={13} aria-hidden="true" />
                  <strong title={summary.checkFailedCount ? `命令中有 ${summary.checkFailedCount} 次失败` : undefined}>
                    命令 {summary.checkCount} 次
                  </strong>
                </div>
              )}
              {summary.readCount > 0 && (
                <div className="progress-bucket">
                  <Search size={13} aria-hidden="true" />
                  <strong>查阅与检索 {summary.readCount} 次</strong>
                </div>
              )}
            </div>
            {docked && trail}
          </div>}
        </div>
      )}
    </section>
  );
}
