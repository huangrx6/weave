import { usesManagedCli } from './engine-selection';
import { guardDecisionClick } from '../../shared/lib/decision-click';
import { errorText } from '../../shared/lib/error-text';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Box, ChevronUp, Eye, FilePenLine, Folder, GitBranch, Link2, PencilLine, Play, Plus, RotateCcw, Server,
  Trash2, TriangleAlert, UserRoundPlus,
} from 'lucide-react';
import { Disclosure } from '../../shared/ui/useDisclosure';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import type { TeamBot, TeamEngineInfo, TeamPlanConsent, TeamPlanNode, TeamThread } from '../../types/team';
import { ParallelOptionsForm } from '../board/compare/ParallelOptions';
import { createParallelDraft, type ParallelDraft } from '../board/compare/parallel-options';
import { rolePortrait, visibleDraftMembers } from './member-identity';
import { legacyRoomMember, roomChoices, taskMemberChoices, type RoomChoice } from './room-choices';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { TeamBotAvatar } from './TeamBotAvatar';
import {
  assignExecutor, assignWriteOwner, checkParallelDraft, checkPlan, dependentKeys, executorValue, expandedInputLabels, MAX_PLAN_NODES, needsExecutor, nextPlanNode,
  remoteTaskIssue, reviewRoleBindings, reviewRoomInputs, ROOM_WORKSPACES, roomInputLabels, roomTaskWorkspace, type ParallelEdit,
} from './plan-editor';
import './styles/plan-editor.css';
import { remoteTaskOptions, selectTextTask, textTaskConsent } from './remote-text-task';

type EditorProps = {
  children?: ReactNode;
  groupReview?: boolean;
  roomPlan?: boolean;
  manualAssignment?: boolean;
  parallel?: ParallelEdit;
  onCancel?: () => void;
  leader?: TeamThread;
  members?: TeamThread[];
  nodes: TeamPlanNode[];
  proposed?: TeamPlanNode[];
  bots: TeamBot[];
  engines: TeamEngineInfo[];
  disabled: boolean;
  onChange: (nodes: TeamPlanNode[]) => void;
  onApprove: (nodes: TeamPlanNode[], consent?: TeamPlanConsent) => void | Promise<void>;
  onReset?: () => void;
};

function executorOptions(bots: TeamBot[], engines: TeamEngineInfo[]): SelectOption[] {
  return [
    { value: 'inherit', label: '沿用项目经理引擎' },
    ...bots.map(bot => ({
      value: 'bot:' + bot.id,
      label: bot.name,
      icon: <TeamBotAvatar id={bot.avatarId} name={bot.name} className="t2-avatar-sm" />,
      description: [bot.title, ENGINE_META[bot.engineId || 'pi-studio']?.shortName,
        bot.executionHostId && bot.executionHostId !== 'local' ? '远程' : ''].filter(Boolean).join(' · '),
    })),
    ...engines.filter(engine => engine.available && engine.group !== 'custom').map(engine => ({
      value: 'engine:' + engine.id,
      label: engine.group === 'builtin' ? 'Weave' : engine.name,
      icon: <TeamEngineIcon engineId={engine.id} />,
      description: '引擎',
    })),
  ];
}

const isolationOptions = [
  { value: '', label: '默认工作区设置' },
  { value: 'worktree', label: '独立工作树' },
  { value: 'workspace', label: '共享工作区' },
];

type ExecutorOption = SelectOption & { role?: RoomChoice };

function roleOption(role: RoomChoice): ExecutorOption {
  const { value, label, bot, engineId, joined, model } = role;
  return {
    value, label, role,
    icon: <TeamBotAvatar id={rolePortrait(bot)} name={label} className="t2-avatar-sm" />,
    description: [joined ? '已加入' : '派发时加入', ENGINE_META[engineId]?.shortName || engineId, model].filter(Boolean).join(' · '),
  };
}

// Capture the content-sized height once per opening. Edits and later drags must not raise the floor.
function keepInitialHeight(field: HTMLTextAreaElement | null) {
  if (!field) return;
  const height = field.getBoundingClientRect().height;
  if (!height) return;
  // The automatic growth limit must not lock a long initial value at its minimum.
  if (field.scrollHeight > field.clientHeight) {
    field.style.height = height + 'px';
    field.style.maxHeight = 'none';
  }
  field.style.minHeight = height + 'px';
}

function TaskRow({ node, nodes, index, options, bots, disabled, isNew, groupReview, roomPlan, members, onChange, expanded, expand }: Pick<EditorProps,
  'groupReview' | 'roomPlan' | 'members' | 'nodes' | 'bots' | 'disabled' | 'onChange'> & {
  node: TeamPlanNode; index: number; options: ExecutorOption[]; isNew: boolean;
  expanded: boolean; expand: (open: boolean) => void;
}) {
  const title = node.title.trim() || '任务 ' + (index + 1);
  const formId = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  const update = (patch: Partial<TeamPlanNode>) => onChange(nodes.map(n => n === node ? { ...n, ...patch } : n));
  const preset = executorValue(node, bots);
  let value = preset;
  const role = options.find(option => option.value === preset)?.role;
  if (role && node.model && node.model !== role.model) {
    const existing = options.find(option => option.role?.bot.id === role.bot.id && option.role.model === node.model);
    value = existing?.value || 'proposed-model';
    if (!existing) options = [roleOption({ ...role, value, model: node.model, joined: false }), ...options];
  }
  const deps = node.dependsOnKeys || [];
  const dependents = nodes.filter(other => other.dependsOnKeys?.includes(node.key));
  const blocked = expanded ? dependentKeys(nodes, node.key) : new Set<string>();
  const paths = node.writePaths?.map(path => path.trim()).filter(Boolean) || [];
  const readOnly = !!node.writePaths && !paths.length;
  const localPlan = roomPlan && !node.remoteText;
  const mode = readOnly ? '只读分析' : '独立工作树';
  const workspace = roomTaskWorkspace(node);
  const workspaceLabel = roomPlan ? workspace.label : groupReview ? mode
    : isolationOptions.find(option => option.value === (node.isolation || ''))?.label;
  const WorkspaceIcon = node.remoteText ? Server : !roomPlan && groupReview && readOnly ? Eye : GitBranch;
  const ScopeIcon = node.remoteText ? Folder : readOnly && roomPlan ? Eye : FilePenLine;
  const scope = node.remoteText ? node.remoteText.workdir : paths.length ? paths.length + ' 个预计写入文件'
    : roomPlan ? readOnly ? '只读分析' : '未指定写入范围'
      : node.writePaths ? '未分配写入文件' : '设置写入范围';
  const removeHint = dependents.length ? '移除前，请先解除「' + (dependents[0].title.trim() || '未命名任务') + '」对本任务的依赖。' : '';
  return <li className="t2-plan-node plan-task" data-task-key={node.key} data-expanded={expanded}>
    <div className="plan-task-line">
      <span className="plan-task-number">{index + 1}</span>
      <input className="plan-task-title" value={node.title} disabled={disabled} autoFocus={isNew}
        data-overflow-hint={expanded ? undefined : ''} data-hint-text=""
        aria-label={'任务 ' + (index + 1) + ' 名称'} maxLength={160} placeholder="填写任务名称"
        onFocus={() => { if (roomPlan && !expanded) expand(true); }}
        onChange={event => update({ title: event.target.value })} />
      <Select value={value} label={title + ' · 执行者'} options={options} disabled={disabled}
        placeholder={roomPlan ? '选择 Bot' : node.assigneeName || node.engineId || '选择执行者'}
        onChange={next => {
          if (node.remoteText) return update(selectTextTask(members?.find(m => 'bot:' + m.botPresetId === next && m.remote)));
          if (next === value) return;
          const selected = options.find(option => option.value === next)?.role;
          update(assignExecutor(node, selected || next, bots));
        }} />
      <button type="button" ref={editButton} className={roomPlan ? 'reply-card-action' : 'reply-card-icon-action'} aria-label={'编辑分工 · ' + title}
        title={expanded ? '收起任务详情' : '编辑分工与依赖'} aria-expanded={expanded} aria-controls={formId}
        onClick={() => expand(!expanded)}>{roomPlan ? expanded ? '收起' : '调整'
          : expanded ? <ChevronUp aria-hidden /> : <PencilLine aria-hidden />}</button>
    </div>
    <Disclosure open={!expanded}>{() => <div className="plan-task-brief">
      <button type="button" className="plan-task-preview" aria-controls={formId} onClick={() => {
        editButton.current?.focus({ preventScroll: true });
        expand(true);
      }}>
        {node.description?.trim() && node.description.trim() !== node.title.trim() &&
          <span className="plan-task-excerpt"><span>说明</span><span>{node.description}</span></span>}
        {node.acceptanceCriteria?.trim() &&
          <span className="plan-task-excerpt"><span>验收</span><span>{node.acceptanceCriteria}</span></span>}
        <span className="plan-task-meta">
          {!localPlan && <span><WorkspaceIcon aria-hidden />{workspaceLabel}</span>}
          {scope && <span><ScopeIcon aria-hidden />{scope}</span>}
          {!localPlan && node.model && <span><Box aria-hidden />{node.model}</span>}
          {!localPlan && !!deps.length && <span><Link2 aria-hidden />等待 {nodes.filter(n => deps.includes(n.key)).map(n => n.title || '未命名任务').join('、')}</span>}
        </span>
      </button>
      {paths.length > 0 && <div className="plan-task-paths">{paths.slice(0, 3).map((path, i) =>
        <code key={i}>{path}</code>)}{paths.length > 3 && <span>另有 {paths.length - 3} 项</span>}</div>}
    </div>}</Disclosure>
    <Disclosure open={expanded} id={formId}>{() => <div className="plan-task-form">
      <label>任务说明<textarea ref={keepInitialHeight} rows={2} maxLength={8000} disabled={disabled} value={node.description || ''} placeholder="补充背景、做法或限制（选填）"
        onChange={event => update({ description: event.target.value })} /></label>
      <label>验收条件<textarea ref={keepInitialHeight} rows={2} maxLength={4000} disabled={disabled} value={node.acceptanceCriteria || ''} placeholder="完成时需要交付什么（选填）"
        onChange={event => update({ acceptanceCriteria: event.target.value })} /></label>
      <div className="plan-task-group plan-settings">
        {roomPlan && <div className="plan-task-group">
          <span>操作范围</span>
          <Select label={title + ' · 操作范围'} value={node.remoteText ? 'remote' : readOnly ? 'read' : 'write'} disabled={disabled}
            options={[{ value: 'read', label: '只读分析' }, { value: 'write', label: '允许修改' },
              ...(members?.some(m => m.remote) ? [{ value: 'remote', label: '远程文本交接',
                disabled: !!paths.length || !!node.inputKeys?.length,
                description: paths.length || node.inputKeys?.length ? '请先移除写入文件和前置产物' : '仅发送批准的文字，无法保证只读' }] : [])]}
            onChange={next => {
              if (next === 'remote' && node.remoteText) return;
              if (next === 'remote') return update(selectTextTask());
              if (node.remoteText) return update({ remoteText: undefined, engineId: '', botPresetId: '', isolation: 'workspace',
                writePaths: next === 'read' ? [] : undefined });
              if ((next === 'read') !== readOnly) update({ writePaths: next === 'read' ? [] : undefined });
            }} />
        </div>}
        {!node.remoteText && <div className="plan-task-group"><span>工作区</span>
        {groupReview && !roomPlan ? <small>{mode}</small> : <Select options={roomPlan ? ROOM_WORKSPACES : isolationOptions}
          value={roomPlan ? workspace.value : node.isolation || ''} label={title + ' · 工作区'} disabled={disabled}
          onChange={next => update({ isolation: next === 'worktree' || next === 'workspace' ? next : undefined })} />}
        </div>}
        {node.model && <small>模型 · {node.model}</small>}
        {nodes.length > 1 && <button type="button" className="plan-delete" disabled={disabled || !!removeHint}
          onClick={() => onChange(nodes.filter(n => n !== node))}><Trash2 size={13} aria-hidden />移除任务</button>}
      </div>
      {removeHint && <small>{removeHint}</small>}
      {node.remoteText && <small>{node.remoteText.hostName && node.remoteText.hostName + ' · ' + node.remoteText.workdir + '。'}
        仅外发任务名称、说明、验收条件与 Bot 指令。前置任务只决定顺序，按远端权限执行，交接文字结论。</small>}
      {roomPlan && workspace.value === 'worktree' && <small>使用独立成员对话。改动合回工作空间后，其他成员才能继续依赖它的任务。</small>}
      {!node.remoteText && (!roomPlan || !readOnly) && <label>预计写入文件{roomPlan && !paths.length && '（留空则不限定文件）'}<textarea rows={2} className="plan-path-input" disabled={disabled} spellCheck={false}
        value={node.writePaths?.join('\n') || ''} placeholder="每行一个项目相对路径，例如 src/utils.ts"
        onChange={event => update({ writePaths: roomPlan && !event.target.value.trim()
          ? undefined : event.target.value.split('\n') })} />
        {roomPlan && <small>路径用于分工和冲突检查。实际写入权限由执行引擎控制。</small>}
      </label>}
      {nodes.length > 1 && <fieldset disabled={disabled} className="plan-deps">
        <legend>{roomPlan ? '等待以下任务完成' : '等待以下任务完成，留空则立即开始'}</legend>
        {!roomPlan && <small>前置任务决定启动顺序。独立工作树之间不会自动合并代码。</small>}
        {nodes.map((other, i) => other.key === node.key ? null :
          <label key={other.key}><input type="checkbox" disabled={!deps.includes(other.key) && blocked.has(other.key)} checked={deps.includes(other.key)}
            onChange={e => update({ dependsOnKeys: e.target.checked
              ? [...deps, other.key] : deps.filter(k => k !== other.key) })} />
            {i + 1}. {other.title || '未命名任务'}
            {!deps.includes(other.key) && blocked.has(other.key) && <small>已依赖本任务</small>}
          </label>)}
      </fieldset>}
      {node.inputKeys?.length ? <small>{roomPlan
        ? '接收产物 · ' + roomInputLabels(node, nodes) : '订阅黑板 · ' + node.inputKeys.join('、')}</small> : null}
    </div>}</Disclosure>
  </li>;
}

export function TeamPlanEditor({ nodes: draft, proposed, parallel, bots, engines, disabled, onChange, onReset, onApprove, onCancel, manualAssignment, groupReview, roomPlan, leader, members, children }: EditorProps) {
  const trial = parallel?.active ? parallel.value : undefined;
  const ordinary = useMemo(() => roomPlan && proposed
    ? reviewRoomInputs(draft, proposed) : { nodes: draft, confirmAll: [] }, [roomPlan, draft, proposed]);
  const trialPlan = useMemo(() => trial && parallel ? checkParallelDraft(trial, parallel.groupId, bots) : undefined,
    [trial, parallel?.groupId, bots]);
  const nodes = trialPlan?.normalized ?? ordinary.nodes;
  const confirmAll = trialPlan ? [] : ordinary.confirmAll;
  const [expandedKey, setExpandedKey] = useState(manualAssignment ? nodes[0]?.key : '');
  const [confirm, setConfirm] = useState<'reset' | 'cancel'>();
  const confirming = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const approving = useRef(false);
  useLayoutEffect(() => {
    if (confirm) confirming.current?.focus({ preventScroll: true });
  }, [confirm]);
  function keepEditing() {
    const trigger = confirm === 'cancel' ? cancelButton : resetButton;
    setConfirm(undefined);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  const editConsent = useRef<HTMLInputElement>(null);
  const [promptConsent, setPromptConsent] = useState('');
  const promptConfirmation = useActionConfirmation();
  const [repairing, setRepairing] = useState(false);
  const [repairError, setRepairError] = useState('');
  const [fullInputs, setFullInputs] = useState(false);
  const inputHint = useId();
  const promptHint = useId();
  const editHint = useId();
  function clearConfirmation() {
    setConfirm(undefined);
    setFullInputs(false);
    setPromptConsent('');
    setRepairError('');
  }
  function change(next: TeamPlanNode[]) {
    clearConfirmation();
    onChange(next);
  }
  function changeTrial(value: ParallelDraft, active = true) {
    clearConfirmation();
    parallel?.onChange(value, active);
  }
  const options = useMemo(() => {
    if (!roomPlan) {
      const all = executorOptions(groupReview
        ? bots.filter(bot => !bot.executionHostId || bot.executionHostId === 'local') : bots, engines);
      return { workspace: all, worktree: all };
    }
    function forWorkspace(isolation: 'workspace' | 'worktree') {
      const choices = roomChoices(bots, engines, undefined, leader, members, isolation);
      return taskMemberChoices(choices.filter(item => item.bot.id !== leader?.botPresetId), members || [], isolation).map(roleOption);
    }
    return { workspace: forWorkspace('workspace'), worktree: forWorkspace('worktree') };
  }, [bots, engines, groupReview, roomPlan, leader, members]);
  // A blank manual role is a required choice. It cannot inherit the manager's
  // engine or its read-only limitations before a member is selected.
  const inheritedEngine = manualAssignment ? undefined : leader?.engineId;
  const { normalized, conflicts, error } = useMemo(() => trialPlan ?? checkPlan(nodes, roomPlan ? bots : undefined, inheritedEngine),
    [trialPlan, nodes, bots, roomPlan, inheritedEngine]);
  const first = conflicts[0];
  const executors = nodes.map(node => {
    const value = executorValue(node, bots);
    if (roomPlan && !trial && node.remoteText) {
      const assignee = bots.find(bot => value === 'bot:' + bot.id);
      const member = members?.find(item => item.id === node.remoteText?.memberId);
      const issue = remoteTaskIssue(node, member, assignee, leader?.id || '');
      return { choices: remoteTaskOptions(members || []), valid: !issue && !!textTaskConsent(node, members || []), assignee, issue };
    }
    const choices = node.isolation === 'worktree' ? options.worktree : options.workspace;
    const legacy = roomPlan && legacyRoomMember(node, members || [], leader);
    if (!legacy) return { choices, valid: choices.some(option => option.value === value && !option.disabled),
      assignee: bots.find(bot => value === 'bot:' + bot.id) };
    const label = ENGINE_META[legacy.engineId]?.shortName || legacy.engineId;
    const local = !legacy.executionHostId || legacy.executionHostId === 'local';
    return { choices: [{ value, label, description: local ? '历史成员' : '远程成员暂不能接受分工', disabled: true }, ...choices],
      valid: local, assignee: legacy };
  });
  // Use the roster's binding rules so repeated tasks only list a new member once.
  const recruits = roomPlan && leader && !trial ? visibleDraftMembers(
    nodes.filter((node, i) => !node.remoteText && executors[i].valid), Object.fromEntries(bots.map(bot => [bot.id, bot])),
    leader, members || [], new Map(), ENGINE_META,
  ).filter(member => !member.memberId) : [];
  // A changed assignment, checkout or write list must get a fresh, unchecked
  // control. Keep consent out of the draft and out of model-proposed nodes.
  const editScope = !roomPlan || leader?.isolation !== 'worktree' ? [] : normalized.flatMap((node, index) => {
    const { assignee, valid } = executors[index];
    if (!valid || assignee?.engineId !== 'codex' || (assignee.executionHostId && assignee.executionHostId !== 'local')
      || usesManagedCli(assignee.engineId, 'customEngine' in assignee ? assignee.customEngine : undefined)
      || !node.writePaths?.length) return [];
    const model = node.model || ('model' in assignee ? assignee.model : assignee.engineModel);
    return [[node.key, assignee.id, model, node.isolation, node.writePaths]];
  });
  const missing = executors.findIndex(executor => !executor.valid);
  const { blocked, missingPromptRoles, workspaceHarnessConsents } = reviewRoleBindings(nodes, roomPlan ? bots : []);
  const promptScope = workspaceHarnessConsents.length ? JSON.stringify(workspaceHarnessConsents) : '';
  const waitingForConsent = repairing || (!!promptScope && promptConsent !== promptScope) || (confirmAll.length > 0 && !fullInputs);
  const problem = error || blocked || executors[missing]?.issue || (missing >= 0 ? '请为任务 ' + (missing + 1) + ' 选择执行者' : '');
  const choosingRole = manualAssignment && missing >= 0 && needsExecutor(nodes[missing]) && !nodes[missing].remoteText;
  const pristine = manualAssignment && !onReset;
  const noRoles = roomPlan && missing >= 0 && !nodes[missing].remoteText && !executors[missing].choices.length;
  const remoteScope = nodes.some(node => node.remoteText)
    ? JSON.stringify([leader?.id, normalized, disabled, problem, waitingForConsent, promptScope]) : '';
  const activeScope = useRef('');
  useLayoutEffect(() => {
    activeScope.current = remoteScope;
    return () => { activeScope.current = ''; };
  }, [remoteScope]);
  async function repairPrompt({ id, name, revision, harnessId }: TeamBot) {
    if (!revision || !harnessId) return;
    const accepted = await promptConfirmation.confirm({
      title: `让「${name}」始终跟随工作区？`,
      description: `将解除已失效的提示词方案「${harnessId}」绑定。此 Bot 在所有工作区都将使用各自的提示词方案。工具、权限保持不变，分工仍需你批准。`,
      confirmLabel: '保存 Bot 设置',
    });
    if (!accepted) return;
    setRepairing(true);
    setRepairError('');
    setPromptConsent('');
    try {
      // The bot change event reloads role issues. Never edit the plan or
      // infer approval from a successful change to the shared role.
      await window.piApi.teamSaveBot({ id, name, revision, harnessId: '' });
    } catch (cause) {
      setRepairError(errorText(cause));
    } finally {
      setRepairing(false);
    }
  }
  async function approve() {
    if (disabled || approving.current || waitingForConsent || problem || first) return;
    const allowEdits = editScope.length > 0 && editConsent.current?.checked;
    // Pin every role, including non-Codex roles. If a binding changed since
    // review, the main process must reject it instead of extending the grant.
    const bound = normalized.map((node, index) => {
      const { assignee } = executors[index];
      if (!assignee || (!node.botPresetId && !node.assigneeName)) return node;
      return { ...node, botPresetId: assignee.id, engineId: assignee.engineId || 'pi-studio' };
    });
    approving.current = true;
    try {
      const outbound = bound.flatMap(node => {
        const entry = textTaskConsent(node, members || []);
        return entry ? [entry] : [];
      });
      if (outbound.length !== bound.filter(node => node.remoteText).length) return;
      if (outbound.length && !await promptConfirmation.confirm({
        title: '确认远程文本交接', kind: 'risk', confirmLabel: '批准并发送', cancelLabel: '返回编辑',
        description: ['仅发送以下文字。远端按主机账户和 CLI 权限运行，可能修改远程文件，无法保证只读。',
          ...outbound.map(entry => entry.preview)].join('\n\n'),
      })) return;
      if (outbound.length && activeScope.current !== remoteScope) return;
      if (!allowEdits && !promptScope && !trialPlan && !outbound.length) await onApprove(normalized);
      else await onApprove(bound, {
        ...(outbound.length && { remoteTextConsents: outbound.map(entry => entry.consent) }),
        ...(trialPlan && { parallelOptions: trialPlan.parallelOptions }),
        ...(allowEdits && { allowWorkspaceEdits: true }),
        ...(promptScope && { workspaceHarnessConsents }),
      });
    } finally {
      approving.current = false;
    }
  }
  function add() {
    const task = nextPlanNode(nodes, roomPlan, proposed);
    setExpandedKey(task.key);
    change([...nodes, task]);
  }
  return <div className="team-plan-editor" onKeyDown={event => {
    if (!confirm || disabled || event.key !== 'Escape' || isComposingKey(event.nativeEvent)) return;
    event.preventDefault();
    event.stopPropagation();
    keepEditing();
  }}>
    <div className="reply-card-body thread-decision-detail">
      {children}
      {parallel && <SegmentedControl label="分工方式" value={trial ? 'parallel' : 'ordinary'} disabled={disabled}
        options={[{ value: 'ordinary', label: '普通分工' }, { value: 'parallel', label: '并行试做' }]}
        onChange={mode => {
          const initial = createParallelDraft([...new Set([draft[0]?.title, draft[0]?.description].filter(Boolean))].join('\n\n'));
          initial.criteria = draft[0]?.acceptanceCriteria?.split('\n') || [];
          if (draft[0]?.writePaths?.length) {
            for (const candidate of initial.candidates) candidate.writePaths = [...draft[0].writePaths];
          }
          changeTrial(parallel.value ?? initial, mode === 'parallel');
        }} />}
      {trial ? <ParallelOptionsForm value={trial} disabled={disabled} onChange={changeTrial}
        choices={options.worktree.flatMap((option: ExecutorOption) => option.role ? [option.role] : [])} /> : <>
      {!roomPlan && groupReview && <small className="t2-muted">代码在独立工作树中修改，整组验证后由你确认合入。非 Git 项目仅支持只读分析。</small>}
      {roomPlan && members?.some(m => m.remote) && <p className="plan-guidance">远程成员不能使用本地工作树。需要文字结论时，在操作范围选择「远程文本交接」。</p>}
      <ol className="t2-plan-nodes plan-tasks">
        {nodes.map((node, index) => <TaskRow key={node.key} {...{ node, nodes, index, bots, disabled, groupReview, roomPlan }}
          members={members} options={executors[index].choices}
          onChange={change} expanded={expandedKey === node.key} expand={open => setExpandedKey(open ? node.key : '')}
          isNew={expandedKey === node.key && !node.title} />)}
      </ol>
      {!!recruits.length && <div className="plan-recruits" role="group" aria-label="批准后加入">
        <span><UserRoundPlus aria-hidden />批准后加入</span>
        <div>{recruits.map(({ name, node }) => <span key={node.key}>
          <strong>{name}</strong>
        </span>)}</div>
      </div>}
      {first && <div className="plan-overlap" role="group" aria-label="写入范围重叠">
        <strong><TriangleAlert size={15} aria-hidden />{conflicts.length} 个文件需要指定唯一写入方</strong>
        <code>{first.path}</code>
        {roomPlan && <span>选定后会从其他任务移除该路径。写入列表清空的任务将转为只读。</span>}
        <div className="plan-task-group">{nodes.map((node, i) => first.owners.includes(node.key) &&
          <button type="button" key={node.key} className="reply-card-action" disabled={disabled}
            onClick={() => change(assignWriteOwner(nodes, first.path, node.key))}>
            交给 {i + 1}. {node.title || '未命名任务'}
          </button>)}</div>
      </div>}
      </>}
      {!trial && noRoles ? <span className="plan-error" role="status">暂无可派发的本地成员。请先配置项目经理以外的本地 Bot。</span>
        : problem && !pristine && (!choosingRole || !!blocked || !!error && !trial) &&
          <span className="plan-error" role="status">{problem}</span>}
      {!!confirmAll.length && <div className="plan-edit-permission">
        <label><input type="checkbox" autoComplete="off" checked={fullInputs} disabled={disabled}
          aria-describedby={inputHint} onChange={event => setFullInputs(event.target.checked)} />
          允许扩大交接范围</label>
        <span id={inputHint}>{confirmAll.map(index => '任务 ' + index + ' 将接收「' +
          expandedInputLabels(nodes[index - 1], nodes, proposed || []) + '」的完整产物。').join(' ')}</span>
      </div>}
      {!!promptScope && <div className="plan-edit-permission">
        <label><input type="checkbox" autoComplete="off" checked={promptConsent === promptScope} disabled={disabled || repairing}
          aria-describedby={promptHint} onChange={event => setPromptConsent(event.target.checked ? promptScope : '')} />
          本批使用工作区提示词方案</label>
        <span id={promptHint}>{missingPromptRoles.map(bot => bot.name).join('、')} 的提示词方案已失效。勾选仅对本批生效，Bot 设置、工具和权限保持不变。</span>
        {missingPromptRoles.map(bot => bot.revision && bot.harnessId ? <span key={bot.id}>
          <button type="button" className="settings-text-button" disabled={disabled || repairing}
            onClickCapture={guardDecisionClick} onClick={() => void repairPrompt(bot)}>让「{bot.name}」始终跟随工作区</button>
        </span> : null)}
        {repairError && <span role="alert">{repairError}</span>}
      </div>}
      {editScope.length > 0 && <div className="plan-edit-permission" key={JSON.stringify([leader?.worktreeId, editScope])}>
        <label><input ref={editConsent} type="checkbox" autoComplete="off" defaultChecked={false} disabled={disabled}
          aria-describedby={editHint} />允许本批 Codex 在工作树内编辑</label>
        <span id={editHint}>默认沿用 CLI 权限。勾选后，{editScope.length} 项任务可编辑整个工作树，文件清单仅用于分工。只读任务不变。</span>
      </div>}
    </div>
    <div className="reply-card-footer plan-editor-actions">
      {confirm ? <>
        <span role="status">{confirm === 'reset' ? '恢复原方案会丢弃本次编辑。' : '撤销后将丢弃本次分工，已加入的成员会保留。'}</span>
        <button type="button" className="reply-card-action" ref={confirming} disabled={disabled} onClick={keepEditing}>继续编辑</button>
        <button type="button" className="reply-card-action is-primary" disabled={disabled} onClickCapture={guardDecisionClick} onClick={() => {
          setConfirm(undefined);
          if (confirm === 'cancel') onCancel?.();
          else { setExpandedKey(''); setPromptConsent(''); setFullInputs(false); onReset?.(); }
        }}>{confirm === 'cancel' ? '确认撤销' : '确认恢复'}</button>
      </> : <>
        {!trial && <button type="button" className="text-button plan-add" disabled={disabled || nodes.length >= MAX_PLAN_NODES}
          onClick={add}><Plus size={14} aria-hidden />添加任务</button>}
        {!manualAssignment && onReset && <button type="button" className="text-button plan-reset" ref={resetButton} disabled={disabled}
          onClick={() => roomPlan ? setConfirm('reset') : onReset()}><RotateCcw size={13} aria-hidden />恢复原方案</button>}
        {onCancel && <button type="button" className="text-button plan-cancel" ref={cancelButton} disabled={disabled}
          onClick={() => onReset ? setConfirm('cancel') : onCancel()}>{manualAssignment ? '取消分配' : '撤销方案'}</button>}
        <button type="button" className="reply-card-action is-primary" disabled={disabled || !!problem || !!first || waitingForConsent}
          aria-label={roomPlan && !trial ? '开始 · 批准并派发' : undefined}
          onClickCapture={guardDecisionClick} onClick={approve}>
          <Play size={13} aria-hidden />{roomPlan && !trial ? '开始' : '批准并派发'}
        </button>
      </>}
    </div>
    {promptConfirmation.dialog}
  </div>;
}
