import { guardDecisionClick } from '../../shared/lib/decision-click';
import { useId, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, ChevronRight, Play, Send } from 'lucide-react';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { Markdown } from '../../shared/markdown/Markdown';
import { ChoiceGroup } from '../../shared/ui/ChoiceGroup';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { ReplyCard, ReplyCardHeader, ReplyCardMark } from '../../shared/ui/ReplyCard';
import type { TeamBot, TeamEngineInfo, TeamPermissionDecision, TeamPlanConsent, TeamPlanNode, TeamRoomBoard, TeamThread, TeamThreadEvent } from '../../types/team';
import { DecisionOption } from './DecisionOption';
import { projectManagerLabel } from './member-identity';
import { ENGINE_META } from './TeamEngineBadge';
import { TeamPlanEditor } from './TeamPlanEditor';
import { TaskRecordHeader } from './TaskRecordHeader';
import { taskSubject } from './room-batches';
import { taskProgressLabel } from './room-review';
import { planActivity } from './thread-task-board';
import { planStatus, roomInputLabels, roomTaskWorkspace } from './plan-editor';
import './styles/thread-decisions.css';

type DecisionProps = {
  event: TeamThreadEvent;
  otherBranch?: ReactNode;
  busyAction: string;
};

function DecisionCard({
  event, otherBranch, busyAction, icon, title, caption, status, preview, batch, action, children,
}: DecisionProps & {
  icon: ReactNode;
  title: string;
  caption?: string;
  status: string;
  preview?: string;
  batch?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  const busy = busyAction === event.id;
  const plan = event.kind === 'plan_proposal';
  const attrs = {
    id: 'turn-' + event.id, 'data-decision': event.kind, 'aria-busy': busy,
    'aria-labelledby': titleId,
    className: `t2-event-card thread-decision${plan ? '' : ' is-warning'}${event.resolved ? ' is-resolved' : ''}`,
  };
  if (event.resolved) {
    const statusIcon = event.kind === 'permission_request' || event.payload?.cancelled ||
      (plan && (event.payload?.supersededByEventId || event.payload?.interrupted))
      ? icon : plan && preview ? <Send /> : <CheckCircle2 aria-hidden />;
    if (plan && preview) return <ReplyCard {...attrs} className={attrs.className + ' thread-task-record'} as="details">
      <TaskRecordHeader icon={statusIcon}
        id={titleId} subject={preview} batch={batch} status={status} />
      {children}
    </ReplyCard>;
    return <ReplyCard {...attrs} as="details" tone="neutral">
      <ReplyCardHeader as="summary" icon={statusIcon}>
        <span id={titleId}>{status}</span>
        <span className="thread-decision-preview">{plan ? caption : [caption, preview || event.content || title].filter(Boolean).join(' · ')}</span>
      </ReplyCardHeader>
      {children}
    </ReplyCard>;
  }
  return <ReplyCard {...attrs} as="section" tone={plan ? 'info' : 'warning'}>
    <ReplyCardHeader icon={icon} actions={busy ? <span role="status"><LoadingIndicator /> 提交中</span> : action}>
      <span id={titleId}>{title}</span>
      {caption && <span className="thread-decision-caption">{caption}</span>}
      {otherBranch}
    </ReplyCardHeader>
    {children}
  </ReplyCard>;
}

type InspectTask = (task: TeamRoomBoard['tasks'][number]) => void;

function PlanNode({ node, index, nodes, bots, groupReview, roomPlan, compact, progress, onInspectTask }: {
  node: TeamPlanNode;
  index: number;
  nodes: TeamPlanNode[];
  bots?: TeamBot[];
  groupReview: boolean;
  roomPlan: boolean;
  compact: boolean;
  progress?: NonNullable<ReturnType<typeof planActivity>>['tasks'][number];
  onInspectTask?: InspectTask;
}) {
  const owner = node.assigneeName || bots?.find(bot => bot.id === node.botPresetId)?.name || node.botPresetId;
  const number = <span className="plan-task-number" aria-hidden="true">{index + 1}</span>;
  const title = <strong>{node.title || '子任务'}</strong>;
  const assignee = owner && <span className="t2-muted">{owner}</span>;
  const inspect = progress && onInspectTask && <button type="button" className="reply-card-action"
    aria-label={'查看任务详情 · ' + node.title} onClick={() => onInspectTask(progress.task)}>
    {owner && owner + ' · '}{taskProgressLabel(progress.task, progress.verdict)}<ChevronRight size={13} aria-hidden />
  </button>;
  const metadata = <>
    {!roomPlan && <code>{node.key || `step-${index + 1}`}</code>}
    {!compact && !inspect && assignee}
    {node.engineId && <span className="t2-muted">{ENGINE_META[node.engineId]?.shortName || node.engineId}</span>}
    {roomPlan
      ? <span className="t2-muted">{roomTaskWorkspace(node).label}{node.writePaths?.length === 0 && ' · 只读分析'}</span>
      : node.isolation && <span className="t2-muted">{groupReview && node.writePaths?.length === 0
        ? '只读分析' : node.isolation === 'worktree' ? '独立工作树' : '共享工作区'}</span>}
  </>;
  const description = <>
    {node.description && <p className="t2-plan-node-desc">{node.description}</p>}
    {node.acceptanceCriteria && <p className="t2-plan-node-desc">验收 · {node.acceptanceCriteria}</p>}
    {!!node.writePaths?.length && <p className="t2-plan-node-desc">预计写入 · {node.writePaths.join('、')}</p>}
    {(!!node.dependsOnKeys?.length || !!node.inputKeys?.length) && (
      <div className="t2-plan-node-meta">
        {!!node.dependsOnKeys?.length && <span>依赖 · {node.dependsOnKeys.map(key =>
          nodes.find(task => task.key === key)?.title || key).join('、')}</span>}
        {!!node.inputKeys?.length && <span>{roomPlan
          ? '接收产物 · ' + roomInputLabels(node, nodes) : '订阅黑板 · ' + node.inputKeys.join('、')}</span>}
      </div>
    )}
  </>;
  // Long, settled plans expose the constraints of each task on demand.
  if (compact) return <li className="t2-plan-node">
    <details className="thread-plan-task">
      <summary className="thread-disclosure">
        {number}{title}{!inspect && assignee}<ChevronRight aria-hidden />
      </summary>
      <div className="thread-plan-description">
        {description}
        <div className="t2-plan-node-meta">{metadata}</div>
      </div>
    </details>
    {inspect}
  </li>;
  return <li className="t2-plan-node plan-step">
    {number}
    <div className="t2-plan-node-top">{title}{inspect}{metadata}</div>
    {description}
  </li>;
}

export function PlanDetails({ nodes, bots, groupReview, roomPlan, closed, progress, onInspectTask, children }: {
  nodes: TeamPlanNode[];
  bots?: TeamBot[];
  groupReview: boolean;
  roomPlan: boolean;
  closed: boolean;
  progress?: ReturnType<typeof planActivity>;
  onInspectTask?: InspectTask;
  children?: ReactNode;
}) {
  return <div className="reply-card-body thread-decision-detail">
    {children}
    <ol className="t2-plan-nodes">
      {nodes.map((node, index) => <PlanNode key={node.key || index}
        node={node} index={index} nodes={nodes} bots={bots} groupReview={groupReview}
        roomPlan={roomPlan} compact={closed && nodes.length > 1}
        progress={progress?.tasks[index]} onInspectTask={onInspectTask} />)}
    </ol>
  </div>;
}

export function ThreadPlanDecision({ onApprove, onCancel, bots, engines, leadName, leader, members, draft, parallel, readOnlyPlan, onDraftChange, batch, roomBoard, ended, onInspectTask, ...props }: DecisionProps & {
  batch?: number;
  roomBoard?: TeamRoomBoard;
  ended?: ReadonlySet<string>;
  onInspectTask?: InspectTask;
  onCancel?: () => void;
  bots?: TeamBot[];
  engines?: TeamEngineInfo[];
  leader?: TeamThread;
  members?: TeamThread[];
  leadName?: string;
  draft?: TeamPlanNode[];
  parallel?: import('./plan-editor').ParallelEdit;
  readOnlyPlan?: boolean;
  onDraftChange?: (nodes?: TeamPlanNode[]) => void;
  onApprove: (eventId: string, nodesOverride?: TeamPlanNode[], consent?: TeamPlanConsent) => void | Promise<void>;
}) {
  const { event, busyAction } = props;
  const payload = event.payload || {};
  const roomPlan = payload.roomPlan === true;
  const manualAssignment = roomPlan && payload.manualAssignment === true;
  const closed = event.resolved || payload.cancelled === true || !!payload.interrupted || !!payload.supersededByEventId;
  const [localDraft, setLocalDraft] = useState<TeamPlanNode[]>();
  const proposed: TeamPlanNode[] = Array.isArray(payload.nodes) ? payload.nodes : [];
  const locked = roomPlan && (readOnlyPlan || !!payload.automation || !!payload.autoDelivery
    || leader?.displayState === 'settled' || (!!leader && leader.id !== event.threadId));
  const editable = !closed && !locked && !payload.automation && !!(bots || engines);
  const nodes = editable ? (onDraftChange ? draft : localDraft) ?? proposed : proposed;
  const update = onDraftChange || setLocalDraft;
  const caption = (editable && parallel?.active ? 2 : nodes.length) + ' 项任务';
  const progress = roomPlan && closed ? planActivity(event, roomBoard, ended) : undefined;
  const status = progress?.status || planStatus(payload);
  const summary = !manualAssignment && event.content && !payload.summaryInAnswer && <Markdown>{event.content}</Markdown>;
  return (
    <DecisionCard {...props} event={closed && !event.resolved ? { ...event, resolved: true } : event}
      icon={<ReplyCardMark name="plan" />} title={manualAssignment ? '分配任务' : roomPlan ? '确认分工' : '执行方案'}
      caption={caption} status={status} batch={batch} preview={closed ? taskSubject(nodes) : undefined}
      action={leadName && editable && !manualAssignment &&
        <span className="thread-decision-caption">{projectManagerLabel(leadName)}</span>}>
      {editable ? <TeamPlanEditor key={event.id} roomPlan={roomPlan} groupReview={payload.groupReview === true} nodes={nodes} bots={bots || []} engines={engines || []}
        disabled={!!busyAction} onChange={update} leader={leader} members={members} proposed={proposed}
        manualAssignment={manualAssignment} parallel={parallel} onCancel={roomPlan ? onCancel : undefined}
        onReset={nodes === proposed && !parallel?.value ? undefined : () => update(undefined)}
        onApprove={(overrides, consent) => onApprove(event.id, overrides, consent)}>{summary}</TeamPlanEditor> :
        <PlanDetails nodes={nodes} bots={bots} groupReview={payload.groupReview === true} roomPlan={roomPlan}
          closed={closed} progress={progress} onInspectTask={onInspectTask}>{summary}</PlanDetails>}
      {!closed && !locked && !editable && (
        <div className="reply-card-footer">
          <button type="button" className="reply-card-action is-primary" disabled={!!busyAction || !nodes.length}
            onClickCapture={guardDecisionClick} onClick={() => onApprove(event.id)}>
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
    <DecisionCard {...props} icon={<ReplyCardMark name="permission" />} title="需要授权"
      caption={typeof toolName === 'string' ? toolName : undefined}
      status={interrupted ? '授权已失效' : decision === 'deny' ? '已拒绝' : '已放行'}>
      <div className="reply-card-body thread-decision-detail">
        {event.resolved && typeof toolName === 'string' && toolName && <span className="t2-muted">{toolName}</span>}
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
          <p id={infoId} className="thread-decision-scope">
            {canAllow ? '选择「此对话始终允许」会将当前对话切换为全自动模式。' : '此引擎不支持单次授权，请在引擎中确认。'}
          </p>
        )}
      </div>
      {!event.resolved && (
        <div className="reply-card-footer thread-permission-actions">
          {canAllow && <>
            <button type="button" className="reply-card-action is-primary" disabled={!!busyAction}
              onClickCapture={guardDecisionClick} onClick={() => onResolve(event.id, 'allow_once')}>仅本次允许</button>
            <button type="button" className="reply-card-action" disabled={!!busyAction}
              onClickCapture={guardDecisionClick} onClick={() => onResolve(event.id, 'allow_turn')}>本轮允许</button>
            <button type="button" className="reply-card-action" disabled={!!busyAction}
              aria-describedby={infoId} onClickCapture={guardDecisionClick} onClick={() => onResolve(event.id, 'allow_always')}>此对话始终允许</button>
          </>}
          <button type="button" className="reply-card-action is-danger" disabled={!!busyAction}
            onClickCapture={guardDecisionClick} onClick={() => onResolve(event.id, 'deny')}>拒绝</button>
        </div>
      )}
    </DecisionCard>
  );
}

export type QuestionDraft = { choice?: string; note?: string; savedText?: string };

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
  const replyField = useRef<HTMLTextAreaElement>(null);
  const submitting = busyAction === event.id;
  const custom = draft.note?.trim();
  const selected = custom ? undefined : choices.find(option => option === draft.choice);
  const message = custom || selected || '';
  const disabled = !!busyAction || !message;
  const answer = typeof reply === 'string' ? reply : '';
  return (
    <DecisionCard {...props} icon={<ReplyCardMark name="question" />} title="待回复"
      action={selected && !submitting && <button type="button" className="reply-card-action"
        onClick={() => {
          onDraftChange({ note: draft.savedText });
          replyField.current?.focus();
        }}>{draft.savedText ? '恢复草稿' : '清除选择'}</button>}
      status={event.payload.cancelled ? '提问已取消' : answer ? '已回复' : '已确认'} preview={answer}>
      <div className="reply-card-body thread-decision-detail">
        <Markdown>{event.content}</Markdown>
        {event.resolved ? (
          answer && <div className="t2-event-reply-echo"><strong>你的回复</strong><span>{answer}</span></div>
        ) : choices.length > 0 && (
          <ChoiceGroup role="radiogroup" aria-label="选择回复" className="t2-quick-chips">
            {choices.map(option => (
              <DecisionOption key={option} label={option} selected={selected === option}
                disabled={submitting} onChoose={() => onDraftChange({
                  choice: option, savedText: custom ? draft.note : draft.savedText,
                })} />
            ))}
          </ChoiceGroup>
        )}
      </div>
      {!event.resolved && (
        <div className="reply-card-footer t2-inbox-reply-row">
          <textarea ref={replyField} rows={1} className="t2-input" aria-label={`自定义回复：${event.content}`} value={draft.note ?? ''}
            name="question-reply" autoComplete="off"
            placeholder={choices.length ? '或输入自定义回复…' : '填写回复…'}
            disabled={submitting} onChange={e => onDraftChange({ choice: draft.choice, note: e.target.value })}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={e => {
              if (e.key !== 'Enter' || composing.current || isComposingKey(e.nativeEvent)) return;
              e.stopPropagation();
              if (e.shiftKey) return;
              e.preventDefault();
              if (!disabled && !e.repeat) onReply(event.id, message);
            }} />
          <button type="button" className="reply-card-action is-primary" disabled={disabled}
            onClickCapture={guardDecisionClick} onClick={() => onReply(event.id, message)}>
            <Send size={13} aria-hidden="true" /> 回复并继续
          </button>
        </div>
      )}
    </DecisionCard>
  );
}
