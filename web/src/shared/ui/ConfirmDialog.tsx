/**
 * 对话中的工具确认卡片和应用级确认弹窗。两种工具确认共用风险信息和
 * 授权范围，权限判断与决策持久化由主进程负责。
 */

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Bot, ChevronRight, FilePenLine, FileSearch, Globe2, Monitor, ShieldAlert, Terminal, X } from 'lucide-react';
import type {
  PermissionConfirmRequest,
  PermissionConfirmResponse,
  PermissionRememberScope,
} from '../../types/permission-types';
import { guardDecisionClick } from '../lib/decision-click';
import { Select } from './Select';
import { ChoiceGroup } from './ChoiceGroup';
import { ReplyCard, ReplyCardHeader, ReplyCardMark } from './ReplyCard';
import { Disclosure } from './useDisclosure';
import { useModalDialog, type DialogSize, type ModalDismiss } from './useModalDialog';
import '../styles/confirm-shell.css';

export type ConfirmRequest = PermissionConfirmRequest;
export type ConfirmResult = Omit<PermissionConfirmResponse, 'id'>;

export type ActionConfirmOptions = {
  title: string;
  description?: string;
  checkbox?: { label: string; onChange: (checked: boolean) => void };
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  cardClassName?: string;
  /** Operation intent determines initial focus and warning cues. */
  kind?: 'delete' | 'discard' | 'save' | 'risk' | 'default';
};

type ConfirmKind = 'command' | 'read' | 'file' | 'network' | 'sensitive' | 'tool';

type ParsedConfirm = { kind: ConfirmKind; tool?: string; detail: string; explanation?: string; risk?: string };

const KIND_META: Record<ConfirmKind, { icon: ReactNode; acceptLabel: string }> = {
  command: { icon: <Terminal />, acceptLabel: '允许执行' },
  read: { icon: <FileSearch />, acceptLabel: '允许读取' },
  file: { icon: <FilePenLine />, acceptLabel: '允许写入' },
  network: { icon: <Globe2 />, acceptLabel: '允许访问' },
  sensitive: { icon: <ShieldAlert />, acceptLabel: '仍然发送' },
  tool: { icon: <Terminal />, acceptLabel: '允许' },
};

function kindForTool(tool: string, detail?: string): ConfirmKind {
  if (tool === 'sensitive-input') return 'sensitive';
  if (tool === 'bash') return 'command';
  if (['read', 'ls', 'find', 'grep'].includes(tool)) return 'read';
  if (['write', 'edit'].includes(tool)) return 'file';
  if (tool.startsWith('mcp__')) return 'network';
  if (detail && /^https?:/i.test(detail)) return 'network';
  return 'tool';
}

/**
 * 解析权限守卫传来的描述文本：
 *  - `执行命令 · <command>`
 *  - `<tool> → <path|url|query>`
 */
function parseConfirmMessage(request: ConfirmRequest): ParsedConfirm {
  const text = request.message.trim();
  // The command or target is already rendered in full above. Repeating its 500
  // character risk detail here made long approvals grow horizontally and added
  // no useful information.
  const riskLabel = request.risk?.level === 'high'
    ? '高风险'
    : request.risk?.level === 'medium'
      ? '中风险'
      : '低风险';
  const info = {
    explanation: request.explanation,
    risk: request.risk ? `${riskLabel} · ${request.risk.title}` : undefined,
  };
  if (request.tool) {
    const detail = request.tool === 'bash'
      ? text.replace(/^执行命令\s*·\s*/, '')
      : text.startsWith(`${request.tool} →`) || text.startsWith('Computer Use →')
        ? text.slice(text.indexOf('→') + 1).trim()
        : text;
    return {
      kind: kindForTool(request.tool, detail),
      tool: request.tool,
      detail,
      ...info,
    };
  }
  if (text.startsWith('执行命令')) return { kind: 'command', detail: text.replace(/^执行命令\s*·\s*/, ''), ...info };
  const arrow = /^([\w.-]+)\s*→\s*([\s\S]+)$/.exec(text);
  if (arrow) return { kind: kindForTool(arrow[1], arrow[2]), tool: arrow[1], detail: arrow[2], ...info };
  return { kind: 'tool', detail: text, ...info };
}

/** 命令着色：首词、参数、路径/引号内容分别取不同语义色，便于快速扫读。 */
function CommandPreview({ command }: { command: string }) {
  // Large scripts stay fully readable and selectable without creating thousands
  // of React elements on each change of permission scope.
  if (command.length > 8192) return <pre className="confirm-command">{command}</pre>;
  const parts = command.split(/(\s+)/);
  return <pre className="confirm-command">{parts.map((part, index) => {
    if (!part.trim()) return part;
    let tone = 'is-arg';
    if (index === 0) tone = 'is-command';
    else if (/^-{1,2}[\w-]/.test(part)) tone = 'is-flag';
    else if (part.includes('/') || /^["'`]/.test(part)) tone = 'is-path';
    return <span className={`confirm-token ${tone}`} key={index}>{part}</span>;
  })}</pre>;
}

/** 弹窗打开时聚焦指定控件或卡片，支持 Esc 和点击遮罩取消。 */
export function ConfirmShell({
  onCancel,
  label,
  describedBy,
  size = 'sm',
  cardClassName,
  initialFocusRef,
  role = 'dialog',
  children,
}: {
  onCancel: () => void;
  label: string;
  describedBy?: string;
  cardClassName?: string;
  initialFocusRef?: RefObject<HTMLElement>;
  size?: DialogSize;
  role?: 'dialog' | 'alertdialog';
  children: ReactNode | ((dismiss: ModalDismiss) => ReactNode);
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const cancel = () => void dismiss(onCancel);
  useLayoutEffect(() => {
    (initialFocusRef?.current ?? cardRef.current)?.focus({ preventScroll: true });
  }, [initialFocusRef]);

  return createPortal(<dialog
    ref={dialogRef}
    className="confirm-overlay confirm-native-dialog native-dialog-motion"
    role={role}
    aria-modal="true"
    aria-label={label}
    aria-describedby={describedBy}
    onKeyDown={onKeyDown}
    onCancel={(event) => { event.preventDefault(); cancel(); }}
    onMouseDown={(event) => { if (event.target === event.currentTarget) cancel(); }}
  >
    <div
      className={`confirm-card${cardClassName ? ` ${cardClassName}` : ''}`}
      data-dialog-size={size}
      tabIndex={-1}
      ref={cardRef}
    >
      {typeof children === 'function' ? children(dismiss) : children}
    </div>
  </dialog>, document.body);
}

/**
 * 通用产品操作确认：删除、撤销信任、丢弃草稿和切换风险模式统一使用同一套
 * 视觉与键盘行为，避免各页面退回浏览器原生 confirm。
 */
function actionConfirmKind(options: ActionConfirmOptions): NonNullable<ActionConfirmOptions['kind']> {
  if (options.kind) return options.kind;
  const label = `${options.title}${options.confirmLabel || ''}`;
  if (/删除|移除|卸载|清除|清空/.test(label)) return 'delete';
  if (/放弃|丢弃/.test(label)) return 'discard';
  if (/保存|创建|添加|更新|应用|修改|启用|开启/.test(label) && options.tone !== 'danger') return 'save';
  if (options.tone === 'danger' || /风险|危险|完全权限|CDP|外接/.test(label)) return 'risk';
  return 'default';
}

export function ActionConfirmDialog({
  title,
  description,
  checkbox,
  confirmLabel = '继续',
  cancelLabel = '取消',
  tone = 'default',
  kind,
  cardClassName = '',
  onCancel,
  onConfirm,
}: ActionConfirmOptions & { onCancel: () => void; onConfirm: () => void }) {
  const resolvedKind = actionConfirmKind({ title, confirmLabel, tone, kind });
  const descriptionId = useId();
  const initialFocus = useRef<HTMLButtonElement>(null);
  // Neutral styling is also used for discarding unsent replies. Opening the
  // dialog with Enter must never put the destructive action under a held key.
  const warn = resolvedKind === 'delete' || resolvedKind === 'risk';
  const destructive = tone === 'danger' || warn || resolvedKind === 'discard';
  return <ConfirmShell
    label={title}
    describedBy={description ? descriptionId : undefined}
    size="xs"
    initialFocusRef={initialFocus}
    cardClassName={`is-action is-${resolvedKind} ${cardClassName}`.trim()}
    role={tone === 'danger' ? 'alertdialog' : 'dialog'}
    onCancel={onCancel}
  >
    {(dismiss) => <>
    <div className="confirm-body">
      <header className="confirm-head">
        {warn && tone !== 'danger' && <AlertTriangle aria-hidden="true" />}
        <h2>{title}</h2>
        <button type="button" className="icon-button" aria-label="关闭确认" onClick={() => void dismiss(onCancel)}><X aria-hidden="true" /></button>
      </header>
      {description && <p className="confirm-text" id={descriptionId}>{description}</p>}
      {checkbox && <label className="confirm-check">
        <input type="checkbox" defaultChecked={false} onChange={event => checkbox.onChange(event.currentTarget.checked)} />
        {checkbox.label}
      </label>}
    </div>
    <footer className="confirm-actions">
      <button type="button" className="confirm-cancel" onClick={() => void dismiss(onCancel)} ref={destructive ? initialFocus : undefined}>{cancelLabel}</button>
      <button type="button" className={`confirm-accept${tone === 'danger' ? ' danger-button' : ''}`} onClick={() => void dismiss(onConfirm)} ref={destructive ? undefined : initialFocus}>{confirmLabel}</button>
    </footer>
    </>}
  </ConfirmShell>;
}

/**
 * Promise 化的应用内确认。调用方可以自然使用
 * `if (!(await confirmation.confirm(...))) return;`，并把 `dialog` 渲染在当前页面。
 */
export function useActionConfirmation(cardClassName?: string) {
  type Request = ActionConfirmOptions & { id: number; resolve: (accepted: boolean) => void };
  const [request, setRequest] = useState<Request | null>(null);
  const pending = useRef<Request | null>(null);
  const sequence = useRef(0);

  const confirm = useCallback((options: ActionConfirmOptions) => new Promise<boolean>((resolve) => {
    pending.current?.resolve(false);
    const next = { ...options, id: ++sequence.current, resolve };
    pending.current = next;
    setRequest(next);
  }), []);

  useEffect(() => () => {
    pending.current?.resolve(false);
    pending.current = null;
  }, []);

  function settle(accepted: boolean) {
    pending.current?.resolve(accepted);
    pending.current = null;
    setRequest(null);
  }

  return {
    confirm,
    dialog: request && <ActionConfirmDialog
      key={request.id}
      title={request.title}
      description={request.description}
      checkbox={request.checkbox}
      confirmLabel={request.confirmLabel}
      cancelLabel={request.cancelLabel}
      tone={request.tone}
      kind={request.kind}
      cardClassName={request.cardClassName ?? cardClassName}
      onCancel={() => settle(false)}
      onConfirm={() => settle(true)}
    />,
  };
}

type ToolConfirmProps = { request: ConfirmRequest; sendFailed?: boolean; onRespond: (result: ConfirmResult) => void };
function SendFailure() {
  return <p className="confirm-risk" role="alert">
    <AlertTriangle aria-hidden="true" /><span>未能提交决定，请核对后重试。</span>
  </p>;
}

type Remember = Exclude<PermissionRememberScope, 'once'>;
const scopeLabels: Record<Remember, string> = {
  session: '本会话中相同操作',
  workspace: '当前工作区中相同操作',
  always: '所有工作区中的相同操作',
};

function useToolConfirmation({ request, onRespond }: ToolConfirmProps) {
  const parsed = parseConfirmMessage(request);
  const meta = KIND_META[parsed.kind];
  const options: { value: Remember | ''; label: string }[] = [{ value: '', label: '仅本次' }];
  const scopes = new Set(request.rememberScopes);
  for (const scope of scopes) {
    if (scope === 'once' || !Object.hasOwn(scopeLabels, scope)) continue;
    const label = scope === 'session' && parsed.kind === 'sensitive' ? '本会话中相同凭据' : scopeLabels[scope];
    options.push({ value: scope, label });
  }
  // A replacement may change the operation or its allowed scopes, even for the same id.
  const [selection, setSelection] = useState<{ request: ConfirmRequest; value: Remember | '' }>();
  const remember = selection?.request === request ? selection.value : '';
  const choose = (value: Remember | '') => setSelection({ request, value });
  const respond = (accepted: boolean, scope = remember) => {
    if (accepted && scope && !scopes.has(scope)) return;
    onRespond({
      accepted,
      ...(accepted && scope ? { remember: scope } : {}),
    });
  };
  return { parsed, meta, options, scopes, remember, choose, respond };
}

// Only summarize a complete, single task. Extra options, truncated JSON and
// credential notices must remain visible before the user makes a decision.
function subagentTask(parameters: string) {
  try {
    const args: Record<string, unknown> = JSON.parse(parameters);
    if (!args || typeof args !== 'object' || Array.isArray(args)) return;
    if (args.action !== undefined && args.action !== 'run') return;
    if (args.name !== undefined && typeof args.name !== 'string') return;
    const field = args.task === undefined ? 'message' : 'task';
    if (Object.keys(args).some(key => !['action', 'name', field].includes(key))) return;
    const task = args[field];
    if (typeof task === 'string' && task.trim()) return { name: args.name, task };
  } catch {
    return;
  }
}

function SubagentPreview({ name, task, detail }: { name?: string; task: string; detail: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <div className="confirm-agent">
    <div className="confirm-agent-head" data-overflow-hint="fields">
      <Bot aria-hidden="true" />
      <span data-hint-text="">运行子智能体{name && <>「<bdi>{name}</bdi>」</>}</span>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        原始参数<ChevronRight className="reply-card-chevron" aria-hidden="true" />
      </button>
    </div>
    <p className="confirm-text" dir="auto">{task}</p>
    <Disclosure id={id} open={open}>
      <pre className="confirm-command">{detail}</pre>
    </Disclosure>
  </div>;
}

function ToolConfirmContent({ parsed, inline }: { parsed: ParsedConfirm; inline: boolean }) {
  if (parsed.kind === 'command') return <CommandPreview command={parsed.detail} />;
  if (parsed.kind === 'tool') {
    const prefix = parsed.tool && `${parsed.tool}\n\n`;
    if (inline && prefix && parsed.detail.startsWith(prefix)) {
      const agent = parsed.tool === 'subagent' && subagentTask(parsed.detail.slice(prefix.length));
      if (agent) return <SubagentPreview {...agent} detail={parsed.detail} />;
      return <pre className="confirm-command">{parsed.detail}</pre>;
    }
    return <p className="confirm-text">{parsed.detail}</p>;
  }
  return <div className="confirm-target">
    {parsed.tool && <span className="confirm-tool">{parsed.tool}</span>}
    <code title={parsed.detail}>{parsed.detail}</code>
  </div>;
}

function ToolConfirmDetails({ parsed, inline = false }: { parsed: ParsedConfirm; inline?: boolean }) {
  return <>
    {!inline && parsed.risk && <p className="confirm-risk"><AlertTriangle aria-hidden="true" /><span>{parsed.risk}</span></p>}
    <ToolConfirmContent parsed={parsed} inline={inline} />
    {parsed.explanation && <p className="confirm-explanation">{parsed.explanation}</p>}
  </>;
}

/** A pending request belongs to its conversation. Reading or leaving it has no side effects. */
export function ToolConfirmCard({ request, sendFailed, onRespond }: ToolConfirmProps) {
  const { parsed, meta, options, scopes, remember, choose, respond } = useToolConfirmation({ request, onRespond });
  const desktop = request.tool === 'desktop_control_app';
  const title = request.title && request.title !== request.risk?.title ? request.title : '需要授权';
  return <ReplyCard as="section" className="tool-confirm-card" id={'confirm-' + request.id}
    aria-label={title} tone={request.risk?.level === 'high' ? 'error' : 'warning'}>
    <ReplyCardHeader icon={<ReplyCardMark name="permission" />}
      meta={parsed.risk && <span className="confirm-risk">{parsed.risk}</span>}>
      {title}
      {desktop && <span className="tool-confirm-kind">电脑操控</span>}
    </ReplyCardHeader>
    <div className="reply-card-body">
      <ToolConfirmDetails parsed={parsed} inline />
      {sendFailed && <SendFailure />}
    </div>
    <footer className="reply-card-footer">
      {!desktop && options.length > 1 && <ChoiceGroup role="radiogroup" aria-label="记住选择范围" className="settings-segments tool-confirm-scopes">
        {options.map(({ value, label }) => <button type="button" key={value} role="radio"
          aria-checked={remember === value} onClick={() => choose(value)}>{label}</button>)}
      </ChoiceGroup>}
      <div className="reply-card-actions" onClickCapture={guardDecisionClick}>
        {desktop && scopes.has('always') && <button type="button" className="reply-card-action" onClick={() => respond(true, 'always')}>始终允许</button>}
        <button type="button" className="reply-card-action" onClick={() => respond(false)}>
          {parsed.kind === 'sensitive' ? '取消发送' : '拒绝'}
        </button>
        {desktop
          ? scopes.has('session') && <button type="button" className="reply-card-action is-primary" onClick={() => respond(true, 'session')}>允许此对话</button>
          : <button type="button" className="reply-card-action is-primary" onClick={() => respond(true)}>{meta.acceptLabel}</button>}
      </div>
    </footer>
  </ReplyCard>;
}

/** 应用级工具确认兜底。 */
export function ToolConfirmDialog({ request, sendFailed, onRespond }: ToolConfirmProps) {
  const { parsed, meta, options, scopes, remember, choose, respond } = useToolConfirmation({ request, onRespond });

  if (request.tool === 'desktop_control_app') {
    return <ConfirmShell label={request.title} size="xs" cardClassName="confirm-card-desktop" onCancel={() => respond(false)}>
      {(dismiss) => <>
      <header className="confirm-desktop-head">
        <span className="confirm-desktop-badge" aria-hidden="true"><Monitor /></span>
        <span className="confirm-desktop-kicker">Computer Use</span>
        <button type="button" className="confirm-close" aria-label="关闭确认" onClick={() => void dismiss(() => respond(false))}><X /></button>
      </header>
      <div className="confirm-desktop-body">
        <h2>{request.title}</h2>
        {parsed.explanation && <p className="confirm-explanation">{parsed.explanation}</p>}
        {sendFailed && <SendFailure />}
      </div>
      <footer className="confirm-desktop-actions" onClickCapture={guardDecisionClick}>
        {scopes.has('always') && <button
          type="button"
          className="secondary-button confirm-desktop-always"
          onClick={() => void dismiss(() => respond(true, 'always'))}
        >
          始终允许
        </button>}
        <div className="confirm-desktop-right">
          <button type="button" className="confirm-cancel" onClick={() => void dismiss(() => respond(false))}>拒绝</button>
          {scopes.has('session') && <button
            type="button"
            className="confirm-accept"
            onClick={() => void dismiss(() => respond(true, 'session'))}
          >
            允许此对话
          </button>}
        </div>
      </footer>
      </>}
    </ConfirmShell>;
  }

  return <ConfirmShell label={request.title} onCancel={() => respond(false)}>
    {(dismiss) => <>
    <header className="confirm-head">
      <span className={`confirm-icon is-${parsed.kind}`}>{meta.icon}</span>
      <div className="confirm-heading">
        <h2>{request.title}</h2>
      </div>
      <button type="button" className="confirm-close" aria-label="关闭确认" onClick={() => void dismiss(() => respond(false))}><X /></button>
    </header>

    <div className="confirm-body">
      <ToolConfirmDetails parsed={parsed} />
      {options.length > 1 && <div className="confirm-remember">
        <span>允许后记住这次选择</span>
        <Select
          className="confirm-remember-select"
          label="记住选择范围"
          value={remember}
          options={options}
          onChange={(value) => choose(value as typeof remember)}
        />
      </div>}
      {sendFailed && <SendFailure />}
    </div>

    <footer className="confirm-actions" onClickCapture={guardDecisionClick}>
      <button type="button" className="confirm-cancel" onClick={() => void dismiss(() => respond(false))}>取消</button>
      <button type="button" className="confirm-accept" onClick={() => void dismiss(() => respond(true))}>{meta.acceptLabel}</button>
    </footer>
    </>}
  </ConfirmShell>;
}

/** 启用完全权限前的风险确认；必须勾选后才可继续。 */
export function FullPermissionDialog({ acknowledged, onAcknowledgedChange, onConfirm, onCancel }: {
  acknowledged: boolean;
  onAcknowledgedChange: (value: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return <ConfirmShell label="确认启用完全权限" onCancel={onCancel}>
    {(dismiss) => <>
    <header className="confirm-head">
      <span className="confirm-icon is-danger"><AlertTriangle /></span>
      <div className="confirm-heading">
        <h2>确认启用完全权限？</h2>
      </div>
      <button type="button" className="confirm-close" aria-label="关闭确认" onClick={() => void dismiss(onCancel)}><X /></button>
    </header>

    <div className="confirm-body">
      <p className="confirm-text">启用完全权限后，普通工具、跨工作区操作和无法静态确认的脚本会直接执行。你显式设置为“询问/拒绝”的规则仍会生效；明显的删除与系统破坏命令始终拦截。仅建议在你信任当前任务时使用。</p>
      <label className="confirm-check">
        <input type="checkbox" checked={acknowledged} onChange={(event) => onAcknowledgedChange(event.target.checked)} />
        <span>我已了解风险，并愿意继续</span>
      </label>
    </div>

    <footer className="confirm-actions">
      <button type="button" className="confirm-cancel" onClick={() => void dismiss(onCancel)}>取消</button>
      <button type="button" className="confirm-accept danger-button" disabled={!acknowledged} onClick={() => void dismiss(onConfirm)}>启用完全权限</button>
    </footer>
    </>}
  </ConfirmShell>;
}
