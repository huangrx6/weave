import { useRef, useState, type RefObject } from 'react';
import { ArrowUpRight, ChevronDown, CircleAlert, CircleCheck, CircleDashed, Clock3, Folder, GitBranch, MessageSquare, Play, RotateCw } from 'lucide-react';
import { guardDecisionClick } from '../../shared/lib/decision-click';
import { Markdown } from '../../shared/markdown/Markdown';
import { ReplyCardMark } from '../../shared/ui/ReplyCard';
import { Disclosure } from '../../shared/ui/useDisclosure';
import type { TeamAttentionNeedsYouItem as Request, TeamAttentionReadyItem as Review,
  TeamPermissionDecision, TeamPlanNode } from '../../types/team';
import { attentionChoices, attentionLabels, remoteAttentionLabel, type AttentionChoice, type AttentionTarget } from './attention-actions';
import { DecisionOption } from './DecisionOption';
import type { InboxRow } from './inbox-rows';
import { formatRelativeTime, workspaceLabel } from './team-display';
import { summarizeThreadError } from './thread-error';

const symbols = {
  permission_request: 'permission', confirmation: 'permission', plan_proposal: 'plan', escalation: 'question',
  failed: 'error', relay_cap: 'pause', interrupted: 'pause', review: 'changes',
} as const;

function InboxSymbol({ kind }: { kind: keyof typeof symbols }) {
  const mark = symbols[kind];
  return <span className="ny-symbol" data-mark={mark}><ReplyCardMark name={mark} /></span>;
}

const permissionHints: Record<TeamPermissionDecision, string> = {
  allow_once: '只放行当前操作',
  allow_turn: '本轮结束后重新询问',
  allow_always: '将此对话切换为全自动模式',
  deny: '阻止当前操作',
};

function permissionFields({ payload }: Request) {
  return [
    ['工具', payload.toolName],
    ['命令', payload.command],
    ['路径', payload.path],
  ].filter((pair): pair is [string, string] => typeof pair[1] === 'string' && !!pair[1]);
}

export type Draft = { choice?: AttentionChoice; text?: string; savedText?: string };
function typedReply(text: string): Draft {
  return { text, choice: text.trim() ? { kind: 'reply', label: text.trim() } : undefined };
}
export type Grant = { item: Request; choice: Extract<AttentionChoice, { kind: 'permission' }> };
export type GrantReview = { targets: AttentionTarget[]; grants: Grant[]; index: number };

export function GrantDetails({ grants, index, targets }: GrantReview) {
  const { item, choice } = grants[index];
  return <div className="ny-scroll" key={item.id}>
    <div className="ny-heading">
      <h3>授权给「{item.threadTitle}」？</h3>
      <div className="ny-meta">
        <span className="ny-location"><Folder aria-hidden />{workspaceLabel(item.workspace)} #{item.threadSeqNo}</span>
        {item.botName && item.botName !== item.threadTitle && <span>{item.botName}</span>}
        {targets.length > 1 && <span>核对授权 {index + 1} / {grants.length}</span>}
      </div>
    </div>
    <dl className="ny-operation">
      <div><dt>范围</dt><dd><strong>{choice.label}</strong> · {permissionHints[choice.decision]}</dd></div>
      <div><dt>项目</dt><dd>{item.workspace}</dd></div>
      {permissionFields(item).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
    </dl>
    {item.content && <p>{item.content}</p>}
    {targets.length > 1 && <p>逐项核对授权后，一并提交所选的 {targets.length} 项决定。</p>}
  </div>;
}

function FailureDetails({ content }: { content: string }) {
  const [showRaw, setShowRaw] = useState(false);
  const summary = summarizeThreadError(content);
  return <>
    {summary && <p>{summary}</p>}
    {content.trim() && content.trim() !== summary.trim() &&
      <button type="button" className="ny-link dialog-text-action" aria-expanded={showRaw} onClick={() => setShowRaw(!showRaw)}>
        {showRaw ? '收起原始错误' : '查看原始错误'}<ChevronDown size={13} />
      </button>}
    <Disclosure open={showRaw} className="ny-error-details"><pre>{content}</pre></Disclosure>
  </>;
}

function RequestDetails({ item, draft, disabled, update, options }: {
  item: Request; draft?: Draft; disabled: boolean; update: (draft: Draft) => void; options: AttentionChoice[];
}) {
  const replyField = useRef<HTMLTextAreaElement>(null);
  const savedText = draft?.savedText;
  const permissions = item.kind === 'permission_request' ? permissionFields(item) : [];
  const steps = item.kind === 'plan_proposal' && Array.isArray(item.payload.nodes) ? item.payload.nodes as TeamPlanNode[] : [];
  return <>
    {item.content && !permissions.some(([, value]) => value === item.content) && <Markdown codeChrome>{item.content}</Markdown>}
    {permissions.length > 0 && <dl className="ny-operation">
      {permissions.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
    </dl>}
    {item.kind === 'permission_request' && item.payload.canAllowOnce === false &&
      <p>此引擎不支持单次授权，请在引擎中确认。</p>}
    {steps.length > 0 && <section>
      <h4>计划步骤 · {steps.length}</h4>
      <ol className="ny-plan">{steps.map((node, index) => <li key={node.key || index}>
        <span aria-hidden="true">{index + 1}</span>
        <div><strong>{node.title}</strong>{node.description && <p>{node.description}</p>}</div>
      </li>)}</ol>
    </section>}
    {options.length > 0 && <section>
      <div className="ny-choice-title">
        <h4>{item.kind === 'permission_request' ? '授权范围' : '选择回复'}</h4>
        {savedText && <button className="ny-link dialog-text-action" type="button" disabled={disabled} onClick={() => {
          update(typedReply(savedText));
          replyField.current?.focus();
        }}>恢复草稿</button>}
      </div>
      <div className="ny-options" data-permission={item.kind === 'permission_request'} role="group" aria-label={attentionLabels[item.kind]}>
        {options.map(choice => {
          const active = !draft?.text && draft?.choice?.label === choice.label;
          return <DecisionOption key={choice.label} label={choice.label} toggle selected={active}
            disabled={disabled} onChoose={() => update({
              choice: active ? undefined : choice, savedText: draft?.text?.trim() ? draft.text : draft?.savedText,
            })}
            hint={choice.kind === 'permission' ? permissionHints[choice.decision] : undefined} />;
        })}
      </div>
    </section>}
    {item.kind === 'escalation' && <textarea ref={replyField} rows={2} name="inbox-reply" autoComplete="off" aria-label="自定义回复" disabled={disabled}
      placeholder="或输入自己的回复…" value={draft?.text ?? ''}
      onChange={e => update(typedReply(e.target.value))} />}
  </>;
}

const verification = {
  running: [Clock3, '验证中'], passed: [CircleCheck, '验证通过'],
  failed: [CircleAlert, '验证失败'], none: [CircleDashed, '尚未验证'],
} as const;
const verdicts = {
  approved: [CircleCheck, '审查通过'], commented: [MessageSquare, '已批注'],
  changes_requested: [CircleAlert, '建议修改'],
} as const;

function ReviewDetails({ item }: { item: Review }) {
  const [VerifyIcon, status] = verification[item.verifyStatus] ?? verification.none;
  const verdict = Object.hasOwn(verdicts, item.reviewVerdict)
    ? verdicts[item.reviewVerdict as keyof typeof verdicts] : undefined;
  const ReviewIcon = verdict?.[0];
  return <div className="ny-review">
    <div className="ny-stats">
      <strong>{item.changedFiles.toLocaleString()} 个文件有改动</strong>
      <span className="spatial-diff-add">+{item.addedLines.toLocaleString()}</span>
      <span className="spatial-diff-del">−{item.removedLines.toLocaleString()}</span>
    </div>
    <dl className="ny-review-info">
      {item.branchName && <div><dt>分支</dt><dd><GitBranch size={14} aria-hidden /><code>{item.branchName}</code></dd></div>}
      <div><dt>验证状态</dt><dd data-status={item.verifyStatus}><VerifyIcon size={14} aria-hidden />{status}</dd></div>
      {verdict && ReviewIcon && <div><dt>AI 初审</dt><dd data-status={item.reviewVerdict}>
        <ReviewIcon size={14} aria-hidden />{verdict[1]}
      </dd></div>}
    </dl>
  </div>;
}

type InboxDetailProps = {
  row: InboxRow;
  draft?: Draft;
  heading: RefObject<HTMLHeadingElement>;
  confirm: RefObject<HTMLButtonElement>;
  busy: boolean;
  submitting: boolean;
  open?: () => void;
  update: (draft: Draft) => void;
  submit: (target: AttentionTarget) => void;
};

export function InboxDetail({ row, draft, heading, confirm, busy, submitting, open, update, submit }: InboxDetailProps) {
  const request = 'threadTitle' in row.item ? row.item : undefined;
  const remote = request && remoteAttentionLabel(request);
  const options = request ? attentionChoices(request) : [];
  const recovery = options.find(choice => choice.kind === 'retry' || choice.kind === 'relay');
  const selected = draft?.choice;
  const outcome = !!recovery || !!remote || row.kind === 'confirmation';
  const time = formatRelativeTime(row.time);
  const status = <span className="ny-status"><InboxSymbol kind={row.kind} />{row.label}</span>;

  function content() {
    if (row.kind === 'confirmation') return <p>请到来源对话核对操作内容和授权范围。</p>;
    if (!('threadTitle' in row.item)) return <ReviewDetails item={row.item} />;
    const item = row.item;
    if (remote) return <p>{item.content || '请在成员对话中核对远程任务状态。'}</p>;
    if (item.kind === 'failed') return <FailureDetails content={item.content} />;
    if (recovery) return item.content && <Markdown codeChrome>{item.content}</Markdown>;
    return <RequestDetails item={item} draft={draft} disabled={busy} update={update} options={options} />;
  }

  return <>
    <div className="ny-scroll" data-outcome={outcome}>
      <div className="ny-heading">
        <h3 ref={heading} tabIndex={-1} data-overflow-hint="fields" data-hint-text="">{row.title}</h3>
        <div className="ny-meta">
          {!outcome && status}
          {(row.project !== row.title || row.seq != null) && <span className="ny-location"
            title={row.kind === 'confirmation' ? undefined : row.item.workspace}>
            <Folder aria-hidden />{row.project}{row.seq != null && ' #' + row.seq}
          </span>}
          {row.member && row.member !== row.title && <span>{row.member}</span>}
          {time && <span>{time}</span>}
        </div>
      </div>
      {outcome && status}
      {content()}
    </div>
    <footer className="needs-you-footer dialog-frame-footer" onClickCapture={guardDecisionClick}>
      {request && recovery ? <>
        <button type="button" className="dialog-text-action" disabled={busy} onClick={open}>
          打开对话<ArrowUpRight aria-hidden />
        </button>
        {/* A recovery is still a draft until explicitly confirmed here or in a batch. */}
        <button type="button" className={selected ? 'secondary-button' : 'primary-button'}
          disabled={busy} onClick={() => update(selected ? {} : { choice: recovery })}>
          {selected ? '取消选择' : <>{row.kind === 'failed' ? <RotateCw aria-hidden /> : <Play aria-hidden />}{recovery.label}</>}
        </button>
        {selected && <button type="button" className="primary-button" disabled={busy}
          onClick={() => submit({ item: request, choice: selected })}>
          {submitting ? '提交中…' : '确认' + recovery.label}
        </button>}
      </> : request && !remote && request.kind !== 'plan_proposal' ? <>
        <button type="button" className="secondary-button" disabled={busy} onClick={open}>打开对话</button>
        <button type="button" ref={confirm} className="spatial-primary-btn primary-button" disabled={busy || !selected}
          onClick={() => selected && submit({ item: request, choice: selected })}>
          {submitting ? '提交中…' : request.kind === 'escalation' ? '回复并继续' : '确认决定'}
        </button>
      </> : <button type="button" className="spatial-primary-btn primary-button" disabled={busy || !open} onClick={open}>
        {row.kind === 'confirmation' ? '打开对话' : remote ? '打开成员对话' : request ? '审阅计划' : '查看改动'}
        {outcome && <ArrowUpRight aria-hidden />}
      </button>}
    </footer>
  </>;
}
