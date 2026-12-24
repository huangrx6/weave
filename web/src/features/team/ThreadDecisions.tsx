import { useId, useRef, type ReactNode } from 'react';
import {
  Check, CheckCircle2, ChevronRight, MessageCircleQuestion, Play, Send, ShieldAlert, Workflow,
} from 'lucide-react';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { Markdown } from '../../shared/markdown/Markdown';
import { ChoiceGroup } from '../../shared/ui/ChoiceGroup';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import type { TeamPermissionDecision, TeamPlanNode, TeamThreadEvent } from '../../types/team';
import { ENGINE_META } from './TeamEngineBadge';
import './styles/thread-decisions.css';

type DecisionProps = {
  event: TeamThreadEvent;
  otherBranch?: ReactNode;
  busyAction: string;
};

function DecisionCard({
  event, otherBranch, busyAction, icon, title, caption, status, preview, action, children,
}: DecisionProps & {
  icon: ReactNode;
  title: string;
  caption?: string;
  status: string;
  preview?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  const busy = busyAction === event.id;
  const tone = event.kind === 'plan_proposal' ? 'is-accent' : 'is-warning';
  return (
    <section id={'turn-' + event.id} data-decision={event.kind} aria-labelledby={titleId} aria-busy={busy}
      className={`t2-event-card thread-decision ${tone}${event.resolved ? ' is-resolved' : ''}`}>
      {event.resolved ? (
        <details>
          <summary className="thread-decision-summary">
            {event.kind === 'permission_request' ? icon : <CheckCircle2 size={15} aria-hidden="true" />}
            <strong id={titleId}>{status}</strong>
            <span>{caption && `${caption} · `}{preview || event.content || title}</span>
            <ChevronRight size={14} aria-hidden="true" />
          </summary>
          <div className="thread-decision-detail">
            {caption && <span className="t2-muted">{caption}</span>}
            {children}
          </div>
        </details>
      ) : (
        <>
          <div className="t2-event-card-head">
            <span className="thread-decision-icon">{icon}</span>
            <strong id={titleId}>{title}</strong>
            {caption && <span className="t2-muted">{caption}</span>}
            {otherBranch}
            {action}
            {busy && <span role="status"><LoadingIndicator /> 提交中</span>}
          </div>
          {children}
        </>
      )}
    </section>
  );
}

export function ThreadPlanDecision({ onApprove, ...props }: DecisionProps & {
  onApprove: (eventId: string) => void;
}) {
  const { event, busyAction } = props;
  const payload = event.payload || {};
  const nodes: TeamPlanNode[] = Array.isArray(payload.nodes) ? payload.nodes : [];
  return (
    <DecisionCard {...props} icon={<Workflow size={16} aria-hidden="true" />} title="执行方案"
      caption={`${nodes.length} 个子线程`} status={payload.automation ? '已自动派发' : '已批准派发'}>
      {event.content && <Markdown>{event.content}</Markdown>}
      <ol className="t2-plan-nodes">
        {nodes.map((node, idx) => (
          <li key={node.key || idx} className="t2-plan-node">
            <span className="thread-decision-index" aria-hidden="true">{idx + 1}</span>
            <div className="t2-plan-node-top">
              <strong>{node.title || '子任务'}</strong>
              <code>{node.key || `step-${idx + 1}`}</code>
              {node.assigneeName && <span className="t2-muted">{node.assigneeName}</span>}
              {node.engineId && <span className="t2-muted">{ENGINE_META[node.engineId]?.shortName || node.engineId}</span>}
              {node.isolation && <span className="t2-muted">{node.isolation === 'worktree' ? '独立工作树' : '共享工作区'}</span>}
            </div>
            {node.description && <p className="t2-plan-node-desc">{node.description}</p>}
            {node.acceptanceCriteria && <p className="t2-plan-node-desc">验收 · {node.acceptanceCriteria}</p>}
            {(!!node.dependsOnKeys?.length || !!node.inputKeys?.length) && (
              <div className="t2-plan-node-meta">
                {!!node.dependsOnKeys?.length && <span>依赖 · {node.dependsOnKeys.join('、')}</span>}
                {!!node.inputKeys?.length && <span>订阅黑板 · {node.inputKeys.join('、')}</span>}
              </div>
            )}
          </li>
        ))}
      </ol>
      {!event.resolved && (
        <div className="t2-event-card-actions">
          <button type="button" className="primary-button t2-btn" disabled={!!busyAction || !nodes.length}
            onClick={() => onApprove(event.id)}>
            <Play size={13} aria-hidden="true" /> 批准并派发
          </button>
        </div>
      )}
    </DecisionCard>
  );
}

export function ThreadPermissionDecision({ onResolve, ...props }: DecisionProps & {
  onResolve: (eventId: string, decision: TeamPermissionDecision) => void;
}) {
  const { event, busyAction } = props;
  const { command, path, toolName, interrupted, decision, canAllowOnce } = event.payload || {};
  const rows = [['命令', command], ['路径', path]].filter((row): row is [string, string] =>
    typeof row[1] === 'string' && !!row[1]);
  const canAllow = canAllowOnce !== false;
  const infoId = useId();
  return (
    <DecisionCard {...props} icon={<ShieldAlert size={16} aria-hidden="true" />} title="需要授权"
      caption={typeof toolName === 'string' ? toolName : undefined}
      status={interrupted ? '授权已失效' : decision === 'deny' ? '已拒绝' : '已放行'}>
      {event.content && !rows.some(([, value]) => value === event.content) && (
        <p className="t2-event-card-desc">{event.content}</p>
      )}
      {rows.length > 0 && (
        <dl className="thread-decision-command">
          {rows.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd><code>{value}</code></dd></div>
          ))}
        </dl>
      )}
      {!event.resolved && (
        <>
          <p id={infoId} className="thread-decision-scope">
            {canAllow ? '选择「此对话始终允许」会将当前对话切换为全自动模式。' : '此引擎不支持单次授权，请在引擎中确认。'}
          </p>
          <div className="t2-event-card-actions">
            {canAllow && <>
              <button type="button" className="primary-button t2-btn" disabled={!!busyAction}
                onClick={() => onResolve(event.id, 'allow_once')}>仅本次允许</button>
              <button type="button" className="secondary-button t2-btn" disabled={!!busyAction}
                onClick={() => onResolve(event.id, 'allow_turn')}>本轮允许</button>
              <button type="button" className="secondary-button t2-btn" disabled={!!busyAction}
                aria-describedby={infoId} onClick={() => onResolve(event.id, 'allow_always')}>此对话始终允许</button>
            </>}
            <button type="button" className="secondary-button t2-btn t2-btn-danger is-danger" disabled={!!busyAction}
              onClick={() => onResolve(event.id, 'deny')}>拒绝</button>
          </div>
        </>
      )}
    </DecisionCard>
  );
}

export type QuestionDraft = { choice?: string; note?: string };

export function ThreadQuestionDecision({ draft = {}, onDraftChange, onReply, ...props }: DecisionProps & {
  draft?: QuestionDraft;
  onDraftChange: (value: QuestionDraft) => void;
  onReply: (eventId: string, reply: string) => void;
}) {
  const { event, busyAction } = props;
  const { options, reply } = event.payload || {};
  const choices = Array.isArray(options)
    ? Array.from(new Set(options.filter((value): value is string => typeof value === 'string' && !!value.trim())))
    : [];
  const composing = useRef(false);
  const submitting = busyAction === event.id;
  const selected = choices.find(option => option === draft.choice);
  const message = [selected, draft.note?.trim()].filter(Boolean).join('\n');
  const disabled = !!busyAction || !message;
  const answer = typeof reply === 'string' ? reply : '';
  return (
    <DecisionCard {...props} icon={<MessageCircleQuestion size={16} aria-hidden="true" />} title="请确认"
      action={selected && !submitting && <button type="button" className="thread-clear-choice"
        onClick={() => onDraftChange({note: draft.note})}>清除选择</button>}
      status={answer ? '已回复' : '已确认'} preview={answer}>
      <Markdown>{event.content}</Markdown>
      {event.resolved ? (
        answer && <div className="t2-event-reply-echo"><strong>你的回复</strong><span>{answer}</span></div>
      ) : (
        <>
          {choices.length > 0 && (
            <ChoiceGroup role="radiogroup" aria-label="选择回复" className="t2-quick-chips">
              {choices.map(option => (
                <button key={option} type="button" role="radio" aria-checked={selected === option}
                  disabled={submitting} onClick={() => onDraftChange({...draft, choice: option})}>
                  <span aria-hidden="true">{selected === option && <Check size={12} strokeWidth={3} />}</span>
                  {option}
                </button>
              ))}
            </ChoiceGroup>
          )}
          <div className="t2-inbox-reply-row">
            <input className="t2-input" aria-label={selected ? '补充说明（可选）' : `回复当前请求：${event.content}`} value={draft.note ?? ''}
              placeholder={selected ? '补充说明（可选）' : choices.length ? '选择上方选项，或直接输入回复…' : '填写回复…'}
              disabled={submitting} onChange={e => onDraftChange({...draft, note: e.target.value})}
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; }}
              onKeyDown={e => {
                if (e.key !== 'Enter' || composing.current || isComposingKey(e.nativeEvent)) return;
                e.preventDefault();
                e.stopPropagation();
                if (!disabled && !e.repeat) onReply(event.id, message);
              }} />
            <button type="button" className="primary-button t2-btn" disabled={disabled}
              onClick={() => onReply(event.id, message)}>
              <Send size={13} aria-hidden="true" /> 回复并继续
            </button>
          </div>
        </>
      )}
    </DecisionCard>
  );
}
