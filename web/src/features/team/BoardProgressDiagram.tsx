import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { BlockLayout } from './WhiteboardBlock';
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  Circle,
  CircleAlert,
  CircleDot,
  FileText,
  FileCode2,
  History,
  Pause,
  Search,
  Terminal,
} from 'lucide-react';
import { progressStart, progressSteps, summarizeBoardTools, type ProgressStep, type ProgressTodo } from './board-progress';
import type { ReadingToolActivity } from './board-reading';
import './styles/board-progress.css';

const statusIcons = { done: Check, running: CircleDot, idle: Circle, failed: CircleAlert, stopped: Pause };
const statusLabels = { done: '已完成', running: '进行中', idle: '待处理', failed: '失败', stopped: '已停止' };

function OperationLog({ calls, tools, failures, onFilter }: {
  calls: ProgressStep[];
  tools: ReadingToolActivity[];
  failures: number;
  onFilter: () => void;
}) {
  const [failedOnly, setFailedOnly] = useState(false);
  const filtered = failures > 0 && failedOnly;
  // The newest live operation owns the footer. Keep other concurrent calls visible.
  const active = tools.map(tool => tool.status).lastIndexOf('running');
  const rows = calls.filter(step => step.callIndex !== active && (!filtered || step.state === 'failed')).reverse();
  return <>
    <div className="progress-section-title">
      <strong>操作记录</strong>
      {failures > 0 && (
        <button type="button" className="progress-filter" aria-pressed={filtered}
          title={filtered ? '显示全部操作' : '只看失败的操作'} onClick={() => { onFilter(); setFailedOnly(!filtered); }}>
          <CircleAlert size={12} aria-hidden="true" />
          {filtered ? '显示全部' : `${failures} 次失败`}
        </button>
      )}
    </div>
    {rows.length > 0 && <ol className="progress-log" data-scroll="" aria-label="最近操作" key={String(filtered)}>
      {rows.map(step => {
        const tool = tools[step.callIndex!];
        const Icon = tool.name === 'read' ? FileText
          : ['edit', 'patch', 'write'].includes(tool.name) ? FileCode2
          : ['command', 'bash'].includes(tool.name) ? Terminal
          : ['ls', 'find', 'grep'].includes(tool.name) ? Search : History;
        const file = step.count === 1 ? tool.file : undefined;
        return <li key={step.key} data-state={step.state} title={[step.label, file, statusLabels[step.state]].filter(Boolean).join(' · ')}>
          <Icon size={14} aria-hidden="true" />
          <span>{step.label}{step.count > 1 && ` × ${step.count}`}</span>
          {file && <code>{file}</code>}
          {step.state !== 'done' && <em>{statusLabels[step.state]}</em>}
        </li>;
      })}
    </ol>}
  </>;
}

function TaskMeter({ done, total }: { done: number; total: number }) {
  return <span className="progress-chip">
    <span className="progress-meter" aria-hidden="true"><span style={{ width: (100 * done / total) + '%' }} /></span>
    {done}/{total}
  </span>;
}

// Measure this attempt, including tool and permission waits. A running
// clock says nothing about how much work is left or token generation.
function AttemptTime({ start }: { start: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = Math.floor((now - start) / 1000);
  if (elapsed < 3) return null;
  return <span className="progress-chip" role="timer" aria-live="off" title="本次执行用时，含工具和确认等待">
    已用 {elapsed < 60 ? elapsed + ' 秒' : Math.floor(elapsed / 60) + ' 分 ' + elapsed % 60 + ' 秒'}
  </span>;
}

export function BoardProgressDiagram({
  todos,
  tools,
  live,
  activity,
  activityFile,
  showTrail,
  docked,
  historyCount = 0,
  historyContent,
  expandSignal,
  startedAt,
}: {
  startedAt?: number;
  docked?: boolean;
  showTrail?: boolean;
  todos?: ProgressTodo[];
  tools: ReadingToolActivity[];
  live: boolean;
  activity?: string;
  activityFile?: string;
  historyCount?: number;
  historyContent?: ReactNode;
  expandSignal?: number;
}) {
  const { taskSteps, callSteps } = progressSteps(todos, tools, live);
  const summary = summarizeBoardTools(tools);
  const [expanded, setExpanded] = useState(false);
  const [section, setSection] = useState<'tasks' | 'log'>('tasks');
  const drawerId = useId();
  const whiteboard = useContext(BlockLayout);
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!expandSignal) return;
    setExpanded(true);
    if (docked) return;
    const frame = requestAnimationFrame(() => {
      const el = root.current;
      if (!el) return;
      if (whiteboard) whiteboard.reveal(el);
      else el.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [expandSignal]);

  const hasTasks = taskSteps.length > 0;
  const hasTools = summary.totalCalls > 0;
  const hasHistory = historyCount > 0 && Boolean(historyContent);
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
  }, [expanded, currentTask?.key, docked, section]);

  if (!hasTasks && !hasTools && !hasHistory && !activity) return null;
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

  const secondary = docked ? activityFile || (!expanded && (activeForm || currentTask?.label || summary.summaryLine))
    : live && !activeForm && activityFile
    ? activityFile
    : expanded && hasTools ? `共 ${summary.totalCalls} 次调用`
      : primaryTitle !== summary.summaryLine ? summary.summaryLine : undefined;

  const subtitle = secondary === primaryTitle ? undefined : secondary;
  const canExpand = hasTasks || hasTools || hasHistory;
  const HeaderIcon = live
    ? LoadingIndicator
    : tone === 'stopped'
      ? Pause
      : tone === 'issue'
        ? CircleAlert
        : tone === 'complete' ? Check : History;

  const showTasks = hasTasks && !docked;
  const steps = showTasks ? taskSteps : callSteps;
  const start = showTasks ? progressStart(steps) : Math.max(0, steps.length - 3);
  const trail = !docked && showTrail && !expanded && steps.length > 0 && (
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
      ref={root}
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
          {live && !!startedAt && <AttemptTime start={startedAt} />}
          {hasTasks && live && !expanded && <TaskMeter done={done} total={taskSteps.length} />}
          {summary.failedCount > 0 && !(expanded && docked) && (
            <span className="progress-chip is-danger" title={`执行过程中有 ${summary.failedCount} 次调用失败`}>
              <CircleAlert size={11} aria-hidden="true" />
              {summary.failedCount} 次失败
            </span>
          )}
          {canExpand && <ChevronDown className="progress-disclosure" size={14} aria-hidden="true" />}
        </span>
      </button>

      {trail}
      {expanded && canExpand && (
        <div className="progress-drawer" id={drawerId} data-scroll={docked ? '' : undefined} tabIndex={docked ? 0 : undefined}
          data-section={docked && hasTasks && hasTools ? section : undefined}>
          {docked && hasTasks && hasTools && (
            <div className="progress-sections" role="group" aria-label="查看进度">
              <button type="button" aria-pressed={section === 'tasks'} onClick={() => setSection('tasks')}>
                任务进度 {done}/{taskSteps.length}
              </button>
              <button type="button" aria-pressed={section === 'log'} onClick={() => setSection('log')}>操作记录</button>
            </div>
          )}
          {hasTasks && (
            <div className="progress-tasks">
              <div className="progress-section-title">
                <strong>任务进度</strong>
                <TaskMeter done={done} total={taskSteps.length} />
              </div>
              <ol ref={taskList} className="progress-task-list" aria-label="任务清单" data-scroll={docked ? '' : undefined}>
                {taskSteps.map(step => {
                  const StatusIcon = statusIcons[step.state];
                  return (
                    <li key={step.key} data-state={step.state} aria-label={step.label + '，' + statusLabels[step.state]}>
                      <StatusIcon size={14} aria-hidden="true" />
                      <span className="progress-task-label" title={step.label}>{step.label}</span>
                      {(step.state === 'failed' || step.state === 'stopped') && <span className="progress-task-state">{statusLabels[step.state]}</span>}
                    </li>
                  );
                })}
              </ol>
            </div>
          )}

          {hasTools && <div className="progress-operations">
            {docked ? <OperationLog calls={callSteps} tools={tools} failures={summary.failedCount} onFilter={() => setSection('log')} />
              : hasTasks && <strong className="progress-section-title">执行记录</strong>}
            {!docked && summary.failedItems.length > 0 && (
              <div className="progress-failures">
                <ul aria-label="失败记录">
                  {summary.failedItems.map(item => (
                    <li key={item.key}>
                      <CircleAlert size={12} aria-hidden="true" />
                      <span>{item.label}失败</span>
                      {item.target && <code title={item.target}>{item.target}</code>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="progress-buckets">
              {summary.editCount > 0 && (
                <div className="progress-bucket">
                  <FileCode2 size={13} aria-hidden="true" />
                  <strong title={docked && summary.editedFiles.length ? summary.editedFiles.join('、') : undefined}>{summary.editedFiles.length ? `改动 ${summary.editedFiles.length} 个文件` : `编辑 ${summary.editCount} 次`}</strong>
                  {!docked && summary.editedFiles.length > 0 && (
                    <span className="progress-bucket-files" title={summary.editedFiles.join(', ')}>
                      {summary.editedFiles.join('、')}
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
          </div>}

          {hasHistory && (
            <div className="progress-history">
              <strong className="progress-section-title">此前执行记录（{historyCount}）</strong>
              {historyContent}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
