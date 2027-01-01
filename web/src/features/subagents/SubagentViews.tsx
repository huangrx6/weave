import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { ArrowLeft, ArrowDownToLine, ChevronDown, ChevronRight, CircleX, Layers3, ShieldCheck } from 'lucide-react';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useTranscriptReading } from './useTranscriptReading';
import type { StepCollapse, StepDisplay } from '../../shared/lib/preferences';
import type { SubagentChild, SubagentTranscript } from '../../types/subagent-types';
import { ChatMessageView } from '../conversation/transcript/ChatMessage';
import { AssistantTurnView } from '../conversation/transcript/AssistantTurn';
import { groupTranscript } from '../conversation/transcript/turn-content';
import { duration, STATUS_LABEL, statusIcon } from './subagent-display';
import { SubagentAvatar } from './SubagentAvatar';
import { InfoHint } from '../../shared/ui/InfoHint';

const THINKING_LABEL: Record<string, string> = {
  off: '关闭',
  minimal: '极少',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
};

function thinkingLabel(value?: string): string {
  return value ? THINKING_LABEL[value] || value : '使用发起对话的强度';
}

function contextLabel(context?: SubagentChild['context']): string {
  if (context === 'fork') return '分叉上下文';
  if (context === 'fresh') return '独立上下文';
  return '上下文未标记';
}

export function SubagentTranscriptView({
  child,
  name = child.name || child.agent,
  history,
  transcript,
  loading,
  error,
  stepDisplay,
  stepCollapse,
  showCodeView,
  onRetry,
  onBackMain,
  onOpenFile,
}: {
  child: SubagentChild;
  name?: string;
  history: { reading: boolean; error: string; load: () => void; following: MutableRefObject<boolean> };
  transcript: SubagentTranscript | null;
  loading: boolean;
  error: string | null;
  stepDisplay: StepDisplay;
  stepCollapse: StepCollapse;
  showCodeView: boolean;
  onRetry: () => void;
  onBackMain: () => void;
  onOpenFile?: (path: string) => void;
}) {
  const [taskOpen, setTaskOpen] = useState(false);
  const reading = useTranscriptReading(history.reading, history.following);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => { back.current?.focus({ preventScroll: true }); }, []);
  const { turns, results } = useMemo(() => groupTranscript(transcript?.messages || []), [transcript?.messages]);
  const first = turns[0];
  const taskInHistory = first?.kind === 'user' &&
    first.message.content.some(block => block.type === 'text' && block.text.trim() === child.task?.trim());
  const busy = child.status === 'running' || child.status === 'pending';
  const author = useMemo(() => <>
    <SubagentAvatar id={child.avatarId} name={name} />
    <span className="assistant-turn-name" title={name}>{name}</span>
  </>, [child.avatarId, name]);
  const taskText = useRef<HTMLParagraphElement>(null);
  const [longTask, setLongTask] = useState(false);
  useEffect(() => {
    const el = taskText.current;
    if (!el || taskOpen) return;
    const measure = () => setLongTask(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [child.task, taskOpen, taskInHistory]);

  return <div className="agent-context-view">
    <div className="agent-context-toolbar">
      <div className="agent-context-toolbar-inner">
        <button ref={back} type="button" className="icon-button"
          aria-label="返回子智能体列表" title="返回子智能体列表"
          onClick={onBackMain}>
          <ArrowLeft aria-hidden="true" />
        </button>
        <SubagentAvatar id={child.avatarId} name={name} />
        <h2 title={name}>{name}</h2>
        {reading.showJump && <button type="button" className="icon-button" onClick={reading.latest}
          title="回到最新消息" aria-label="回到最新消息"><ArrowDownToLine aria-hidden /></button>}
        <span className={`agent-status is-${child.status}`} role="status">{statusIcon(child.status)}{STATUS_LABEL[child.status]}</span>
        <span className="agent-readonly-status"><ShieldCheck aria-hidden />只读</span>
        <InfoHint align="end" label="这里只能查看子智能体的对话记录，无法发送消息。" />
      </div>
    </div>

    <div className="agent-context-scroll" ref={reading.viewport} tabIndex={0}
      role="region" aria-label={name + '的对话记录'} onClickCapture={event => reading.disclose(event.target)}>
      <div className="agent-context-column">
        {child.task && !taskInHistory && <div className="agent-context-brief">
          <p ref={taskText} className={`agent-context-task${taskOpen ? ' is-open' : ''}`} title={longTask && !taskOpen ? child.task : undefined}>
            {child.task}
          </p>
          {longTask && <button
            type="button"
            className="agent-context-task-toggle"
            aria-expanded={taskOpen}
            onClick={() => setTaskOpen((value) => !value)}
          >
            {taskOpen ? '收起指令' : '展开完整指令'}
            <ChevronDown className={taskOpen ? 'is-open' : undefined} />
          </button>}
        </div>}
        <details className="agent-context-meta">
          <summary>
            运行详情
            {child.durationMs != null && <span>用时 {duration(child.durationMs)}</span>}
            {child.toolCount != null && <span>{child.toolCount} 次工具调用</span>}
            <ChevronRight aria-hidden />
          </summary>
          <dl>
            <div><dt>模型</dt><dd>{child.model || '使用发起对话的模型'}</dd></div>
            <div><dt>思考强度</dt><dd>{thinkingLabel(child.thinking)}</dd></div>
            <div><dt>上下文</dt><dd>{contextLabel(child.context)}</dd></div>
            <div><dt>Token 数</dt><dd>{child.tokens?.toLocaleString() ?? '—'}</dd></div>
          </dl>
        </details>
        {child.status === 'failed' && child.error && <div className="agent-context-alert" role="status">
          <CircleX />
          <div>
            <strong>这次运行没有完成</strong>
            <p>{child.error}</p>
          </div>
        </div>}
        {loading && !transcript && <LoadingState variant="section">正在读取子智能体会话…</LoadingState>}
        {!child.hasTranscript && <p className="agent-record-unavailable">暂无会话记录</p>}
        {error && <div className="agent-transcript-error" role="alert"><CircleX /><strong>{transcript ? '更新记录失败' : '无法打开这个上下文'}</strong><p>{error}</p>
          <button type="button" className="text-button" disabled={loading} onClick={onRetry}>重新读取</button></div>}
        {transcript?.hasMore && <div className="agent-transcript-window">
          {transcript.nextCursor
            ? <button type="button" onClick={event => {
              if (!event.detail) reading.viewport.current?.focus({ preventScroll: true });
              reading.rememberPage();
              history.load();
            }} disabled={history.reading || loading}>
              <Layers3 aria-hidden />{history.reading ? '正在读取…' : '加载更早的消息'}
            </button>
            : <span>仅显示最近的消息</span>}
          <span role="status">已显示 {transcript.messages.length} / {transcript.totalMessages} 条</span>
          {history.error && <span role="alert">{history.error}</span>}
        </div>}
        {transcript && turns.length > 0 && <div className="agent-transcript messages">
          {turns.map((turn, index) => turn.kind === 'user'
            ? <ChatMessageView
              key={`user-${turn.message.sourceIndex ?? index}:${turn.message.sourceOffset ?? 0}`}
              message={turn.message}
              cwd={child.cwd}
              onOpenFile={onOpenFile}
            />
            : <AssistantTurnView
              key={`assistant-${turn.messages[0]?.sourceIndex ?? index}:${turn.messages[0]?.sourceOffset ?? 0}`}
              author={author}
              messages={turn.messages}
              toolResults={results}
              cwd={child.cwd}
              busy={busy && index === turns.length - 1}
              stepDisplay={stepDisplay}
              stepCollapse={stepCollapse}
              showCodeView={showCodeView}
              onOpenFile={onOpenFile}
            />)}
        </div>}
        {!loading && !error && transcript && turns.length === 0 && <p className="inspector-empty-note" role="status">
          暂无会话消息
        </p>}
      </div>
    </div>
  </div>;
}
