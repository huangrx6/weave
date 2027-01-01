import type { TeamBot, TeamDeliveryDraft, TeamPlanNode, TeamThread, TeamThreadEvent } from '../../types/team';
import type { ParallelDraft } from '../board/compare/parallel-options.ts';
import { supportsPlanning } from './engine-selection.ts';
import type { RoomChoice } from './room-choices.ts';

export const MAX_PLAN_NODES = 24;

export const ROOM_WORKSPACES = [
  { value: 'workspace', label: '共享工作树' },
  { value: 'worktree', label: '独立工作树' },
];

// A proposal tool can put the manager in awaiting_plan before its reply ends.
// A queued correction can also leave the previous proposal visible.
export function roomManagerBusy(thread: TeamThread, events: readonly TeamThreadEvent[]) {
  return thread.displayState === 'running' || thread.internalSubstate === 'awaiting_permission'
    || thread.internalSubstate === 'queued' || thread.internalSubstate === 'summary_queued'
    || events.some(event => event.kind === 'agent_turn' && event.threadId === thread.id
      && !event.resolved && event.payload.streaming === true);
}

// Only the current manager's live proposal can own a draft. Automatic plans
// can block a new request but have their own authorization and cancellation.
export function planDecisions(threadId: string, events: readonly TeamThreadEvent[]) {
  let proposal: TeamThreadEvent | undefined;
  let decision = false;
  for (const event of events) {
    if (event.threadId !== threadId || event.resolved) continue;
    if (event.kind === 'plan_proposal') {
      const { cancelled, interrupted, supersededByEventId } = event.payload;
      if (cancelled || interrupted || supersededByEventId) continue;
      proposal = event;
      decision = true;
    } else if (event.kind === 'escalation' || event.kind === 'permission_request') {
      decision = true;
    }
  }
  return { proposal: proposal?.payload.automation || proposal?.payload.autoDelivery ? undefined : proposal, decision };
}

export function planStatus(payload: Record<string, unknown>) {
  if (payload.cancelled === true) return '计划已取消';
  if (payload.supersededByEventId) return '已被新方案替代';
  if (payload.interrupted) return '方案已失效';
  return payload.automation ? '已自动派发' : '已批准派发';
}

export function roomTaskWorkspace(node: TeamPlanNode) {
  if (node.remoteText) return { value: 'remote', label: '文本交接 · ' + (node.remoteText.hostName || '选择远程成员') };
  return node.isolation === 'worktree' ? ROOM_WORKSPACES[1] : ROOM_WORKSPACES[0];
}

// Both the board and editor must refer to the same already-invited member,
// not another conversation using the same role or a now-rebound host.
export function remoteTaskIssue(node: TeamPlanNode, member: TeamThread | undefined, bot: TeamBot | undefined, roomId: string) {
  const bound = node.remoteText;
  const remote = member?.remote;
  if (!bound || !member || !remote || !bot || !roomId || member.roomId !== roomId || member.parentThreadId !== roomId
      || member.id !== bound.memberId || member.botPresetId !== bot.id || node.botPresetId !== bot.id) {
    return '请选择已加入本工作空间的远程成员';
  }
  if (remote.issue) return remote.issue;
  if (remote.pending) return '请先核实该成员的原远程派发';
  const { target } = remote;
  if (remote.candidate || !bound.version || target.version !== bound.version || target.hostName !== bound.hostName
      || target.workdir !== bound.workdir || target.hostId === 'local' || target.hostId !== bot.executionHostId
      || target.hostId !== member.executionHostId || target.engineId !== member.engineId || target.engineId !== bot.engineId
      || target.model !== member.model || member.displayState === 'settled' || member.isolation !== 'workspace' || member.worktreeId) {
    return '远程成员或执行位置已变化，请重新核对';
  }
  return '';
}

export function nextPlanNode(nodes: TeamPlanNode[], roomPlan = false, proposed: TeamPlanNode[] = []): TeamPlanNode {
  const keys = new Set([...nodes, ...proposed].map(node => node.key));
  let index = nodes.length + 1;
  while (keys.has('step-' + index)) index++;
  const node: TeamPlanNode = { key: 'step-' + index, title: '' };
  return roomPlan ? { ...node, isolation: 'workspace', writePaths: [] } : node;
}

export type AssignmentFields = Pick<TeamPlanNode, 'title' | 'description' | 'acceptanceCriteria' | 'writePaths'>;

// A manual proposal never carries automatic delivery consent or an executor.
// [] means read-only. Only an explicit repository-wide scope maps to an
// unrestricted write list, still subject to approval and engine permissions.
export function deliveryAssignment(draft: TeamDeliveryDraft, materials: string[] = []): AssignmentFields {
  const [first, ...rest] = draft.goal.trim().split(/\r?\n/);
  const title = first.length <= 160 ? first.trim() : '普通分工';
  const description = first.length <= 160 ? rest.join('\n').trim() : draft.goal.trim();
  const paths = draft.scope.split(/\r?\n/).map(path => path.trim()).filter(Boolean);
  return {
    title, description: [description, ...materials].filter(Boolean).join('\n\n'),
    acceptanceCriteria: draft.acceptanceCriteria.trim(),
    writePaths: paths.length === 1 && paths[0] === '.' ? undefined : paths,
  };
}

// A confirmed handoff appends a populated task to the editor. Fill the
// untouched server placeholder in place, retaining its stable focus key.
// Regular "添加任务" appends a blank row and must not consume the first row.
export function fillEmptyAssignment(original: TeamPlanNode[], next: TeamPlanNode[]) {
  const [empty, incoming] = next;
  if (original.length !== 1 || next.length !== 2 || empty !== original[0] || empty.title ||
    empty.description || empty.botPresetId || !incoming.title.trim() || !incoming.description?.trim() ||
    incoming.dependsOnKeys?.length) return next;
  return [{ ...incoming, key: empty.key }];
}

// A task key may itself contain dots. Match the same longest prefix as the
// room's handoff projection before interpreting the remainder as a field.
function inputOwner(input: string, deps: string[]) {
  let owner = '';
  for (const key of deps) {
    if (key.length > owner.length && (input === key || input.startsWith(key + '.'))) owner = key;
  }
  return owner;
}

export function roomInputLabels(node: TeamPlanNode, nodes: TeamPlanNode[]) {
  return node.inputKeys?.map(input => {
    const owner = inputOwner(input, node.dependsOnKeys || []);
    const task = nodes.find(n => n.key === owner);
    if (!task) return input;
    const field = input.slice(owner.length + 1);
    return (task.title || '未命名任务') + (field ? '（' + field + '）' : '');
  }).join('、');
}

/** Always derive from the proposal so undoing a checkbox edit restores field filters. */
export function reviewRoomInputs(draft: TeamPlanNode[], proposed: TeamPlanNode[]) {
  const confirmAll: number[] = [];
  const nodes = draft.map((node, i) => {
    const source = proposed.find(n => n.key === node.key);
    // Remote tasks wait for prerequisites without receiving their artifacts.
    if (!source || node.remoteText) return node;
    const before = source.dependsOnKeys || [];
    const after = node.dependsOnKeys || [];
    const added = after.filter(key => !before.includes(key));
    // A fresh manual task has no previous sharing scope. Once the proposal
    // specifies inputs, adding a producer also grants its full result.
    if (added.length && (before.length || source.inputKeys?.length)) confirmAll.push(i + 1);
    if (!source.inputKeys?.length) return node;
    if (!added.length && after.length === before.length) return { ...node, inputKeys: source.inputKeys };
    if (added.length === after.length) return { ...node, inputKeys: [] };
    const inputs = source.inputKeys.filter(input => {
      const owner = inputOwner(input, before);
      return !owner || after.includes(owner); // A published result alias may still be valid.
    });
    // Empty selectors mean full results. Do not silently widen an existing
    // prerequisite that was previously used only for ordering.
    if (!inputs.length && !added.length) confirmAll.push(i + 1);
    return { ...node, inputKeys: [...new Set([...inputs, ...added])] };
  });
  return { nodes, confirmAll };
}

export function expandedInputLabels(node: TeamPlanNode, nodes: TeamPlanNode[], proposed: TeamPlanNode[]) {
  const before = proposed.find(n => n.key === node.key)?.dependsOnKeys || [];
  const after = node.dependsOnKeys || [];
  const added = after.filter(key => !before.includes(key));
  // Without new prerequisites, the last explicit field selector was removed.
  return (added.length ? added : after).map(key => {
    const index = nodes.findIndex(task => task.key === key);
    return index < 0 ? key : (index + 1) + '. ' + (nodes[index].title.trim() || '未命名任务');
  }).join('、');
}

/** A name-only proposal may be ambiguous. Never silently pick the first match. */
export function executorValue(node: TeamPlanNode, bots: TeamBot[]): string {
  if (node.botPresetId || node.assigneeName) {
    const name = node.assigneeName?.toLocaleLowerCase();
    const matches = bots.filter(bot => node.botPresetId
      ? bot.id === node.botPresetId : bot.name.toLocaleLowerCase() === name);
    const bot = matches[0];
    if (matches.length !== 1 || (name && bot.name.toLocaleLowerCase() !== name)
        || (node.engineId && bot.engineId !== node.engineId)) return 'unresolved';
    return 'bot:' + bot.id;
  }
  return node.engineId ? 'engine:' + node.engineId : 'inherit';
}

export function reviewRoleBindings(nodes: TeamPlanNode[], bots: TeamBot[]) {
  const selected = new Set(nodes.map(node => executorValue(node, bots)));
  const issues = bots.filter(bot => bot.roomRoleIssue && selected.has('bot:' + bot.id));
  const missing = issues.filter(bot => bot.roomRoleIssue?.kind === 'harness');
  return {
    blocked: issues.find(bot => bot.roomRoleIssue?.kind !== 'harness')?.roomRoleIssue?.message,
    missingPromptRoles: missing,
    workspaceHarnessConsents: missing.map(bot => ({ roleId: bot.id, harnessId: bot.harnessId || '' })),
  };
}

export function assignExecutor(node: TeamPlanNode, selection: string | RoomChoice, bots: TeamBot[]): TeamPlanNode {
  // The previous model may be valid only for the previous binding.
  const clean = { ...node, model: '', engineId: '', botPresetId: '', assigneeName: '' };
  const value = typeof selection === 'string' ? selection : 'bot:' + selection.bot.id;
  if (value === 'inherit') return clean;
  if (value.startsWith('engine:')) return { ...clean, engineId: value.slice(7) };
  const bot = bots.find(item => 'bot:' + item.id === value);
  const model = typeof selection !== 'string' && selection.value !== value ? selection.model : '';
  return bot ? { ...clean, botPresetId: bot.id, assigneeName: bot.name, model } : node;
}

type WriteConflict = { path: string; owners: string[] };
const cleanPath = (path: string) => path.trim().replaceAll('\\', '/').normalize('NFC');
const pathKey = (path: string) => cleanPath(path).toLowerCase();

export type ParallelEdit = {
  groupId: string;
  active: boolean;
  value?: ParallelDraft;
  onChange: (value: ParallelDraft, active: boolean) => void;
};

type PlanTask = TeamPlanNode & { parallelGroupId?: string; candidateId?: 'A' | 'B' };

// Keep the raw editor fields in ParallelDraft. The board and role/permission
// checks see only what this candidate would receive on approval.
export function parallelPlanNodes(value: ParallelDraft, groupId: string): PlanTask[] {
  const acceptanceCriteria = value.criteria.map(item => item.trim()).filter(Boolean).join('\n');
  return value.candidates.map(({ id, roleId, requirement, writePaths }) => ({
    key: 'option-' + id, title: '方案 ' + id, botPresetId: roleId,
    description: value.goal.trim() + '\n\n' + requirement.trim(), acceptanceCriteria,
    writePaths, isolation: 'worktree', dependsOnKeys: [], parallelGroupId: groupId, candidateId: id,
  }));
}

export function checkParallelDraft(value: ParallelDraft, groupId: string, bots: TeamBot[]) {
  const nodes = parallelPlanNodes(value, groupId);
  const review = checkPlan(nodes, bots, undefined, groupId);
  const criteria = value.criteria.map(item => item.trim()).filter(Boolean);
  let error = '';
  if (('autoDelivery' in value && value.autoDelivery) || ('automation' in value && value.automation)) {
    error = '并行试做不能启用自动交付';
  }
  if (!groupId || value.candidates.length !== 2 || value.candidates.some((item, i) =>
    item.id !== (i ? 'B' : 'A') || item.independent !== true)) error = '并行试做需要 A、B 两个独立工作树';
  if (!value.goal.trim() || value.goal.length > 8000) error ||= '请填写共同目标，最多 8000 字';
  const candidates = value.candidates.map((item, i) => {
    const prefix = '方案 ' + item.id;
    const writePaths = review.normalized[i].writePaths || [];
    const role = bots.find(bot => bot.id === item.roleId);
    if (!role || (role.executionHostId && role.executionHostId !== 'local')) error ||= prefix + ' 需要选择本地执行者';
    if (!item.requirement.trim() || item.requirement.length > 8000) error ||= prefix + ' 需要填写补充要求，最多 8000 字';
    if (!writePaths.length) error ||= prefix + ' 需要指定写入文件';
    if (writePaths.some(file => file.toLowerCase().split('/').includes('.git'))) error ||= prefix + ' 不能写入 .git 目录';
    return { id: item.id, independent: item.independent, roleId: item.roleId, requirement: item.requirement.trim(), writePaths };
  });
  if (!criteria.length || criteria.join('\n').length > 4000) error ||= '请填写共同验收条件，最多 4000 字';
  return { ...review, error: error || review.error, parallelOptions: { goal: value.goal.trim(), candidates, criteria } };
}

export function assignWriteOwner(nodes: TeamPlanNode[], path: string, owner: string): TeamPlanNode[] {
  const key = pathKey(path);
  if (!nodes.some(n => n.key === owner && n.writePaths?.some(p => pathKey(p) === key))) return nodes;
  return nodes.map(node => {
    if (node.key === owner || !node.writePaths) return node;
    return { ...node, writePaths: node.writePaths.filter(p => pathKey(p) !== key) };
  });
}

/** Already selected prerequisites must stay removable, even in a malformed proposal. */
export function dependentKeys(nodes: TeamPlanNode[], key: string): Set<string> {
  const blocked = new Set([key]);
  for (const source of blocked) {
    for (const node of nodes) if (node.dependsOnKeys?.includes(source)) blocked.add(node.key);
  }
  return blocked;
}

export function needsExecutor(node: TeamPlanNode) {
  return !node.engineId && !node.assigneeName && !node.botPresetId;
}

function dependencyError(nodes: TeamPlanNode[]): string {
  const byKey = new Map(nodes.map(node => [node.key, node]));
  const active = new Set<string>();
  const visited = new Set<string>();
  function visit(node: TeamPlanNode): string {
    if (active.has(node.key)) return '「' + node.title + '」存在循环依赖，请调整开始条件';
    if (visited.has(node.key)) return '';
    active.add(node.key);
    for (const key of node.dependsOnKeys || []) {
      const parent = byKey.get(key);
      if (!parent) return '「' + node.title + '」的前置任务不存在';
      const error = visit(parent);
      if (error) return error;
    }
    active.delete(node.key);
    visited.add(node.key);
    return '';
  }
  for (const node of nodes) {
    const error = visit(node);
    if (error) return error;
  }
  return '';
}

/** Keep raw textarea lines while editing. Only commit normalized, unique project paths. */
export function checkPlan(nodes: PlanTask[], roomBots?: TeamBot[], leadEngine?: string, parallelGroupId?: string) {
  let error = '';
  if (!nodes.length || nodes.length > MAX_PLAN_NODES) error = '分工需包含 1 至 24 项任务';
  const byPath = new Map<string, WriteConflict>();
  const keys = new Set<string>();
  const normalized = nodes.map((node, i) => {
    const title = node.title.trim();
    if (!title) error ||= '请填写任务 ' + (i + 1) + ' 的名称';
    if (!node.key.trim() || keys.has(node.key.trim())) error ||= '任务 ' + (i + 1) + ' 的标识缺失或重复，请移除后重新添加';
    keys.add(node.key.trim());
    const result = { ...node, title };
    if (roomBots) {
      if (node.inputKeys && (node.inputKeys.length > 64 || node.inputKeys.some(input =>
        input.trim().length > 120 || input.split('.').some(part => !part.trim())))) {
        error ||= '任务 ' + (i + 1) + ' 的交接字段无效，请调整前置任务。最多 64 项，每项至多 120 字';
      }
      if (!node.remoteText) result.isolation ||= 'workspace';
      const value = executorValue(node, roomBots);
      const assignee = roomBots.find(bot => value === 'bot:' + bot.id);
      if (value === 'unresolved') error ||= '请为任务 ' + (i + 1) + ' 重新选择执行者';
      if (node.remoteText) {
        if (!assignee?.executionHostId || assignee.executionHostId === 'local' || !node.remoteText.version) {
          error ||= '请为任务 ' + (i + 1) + ' 选择已邀请的远程成员';
        }
        if (node.isolation || node.writePaths || node.inputKeys?.length || node.model || parallelGroupId) {
          error ||= '远程文本交接不能要求只读、本地工作树、文件或自动接收前置产物';
        }
        if (nodes.some(other => other.dependsOnKeys?.includes(node.key)
          && other.inputKeys?.some(input => input.startsWith(node.key + '.')))) {
          error ||= '远程任务仅交接文字结论，请移除下游任务所需的结构化字段';
        }
      } else if (assignee?.executionHostId && assignee.executionHostId !== 'local') {
        error ||= '「' + assignee.name + '」在远程执行。请选择本地成员，或单独授权远程文本交接';
      }
      const engine = assignee?.engineId || node.engineId || (value === 'inherit' ? leadEngine : '');
      if (engine === 'custom-cli' && !assignee?.customEngine?.binaryPath?.trim()) {
        error ||= '任务 ' + (i + 1) + ' 需要选择已配置命令的 Bot';
      }
      if (node.writePaths && !node.writePaths.some(path => path.trim()) && engine && !supportsPlanning(engine)) {
        error ||= '任务 ' + (i + 1) + ' 需要只读分析，请选择本地 Weave、Claude Code 或 Codex。';
      }
    }
    if (!node.writePaths) return result;
    const unique = new Set<string>();
    const writePaths: string[] = [];
    for (const line of node.writePaths) {
      const path = cleanPath(line);
      if (!path) continue;
      if (path.length > 512 || /^[a-z]:/i.test(path) || /[\u0000-\u001f\u007f*?[\]]/.test(line) ||
          path.split('/').some(part => !part || part === '.' || part === '..')) {
        error ||= '任务 ' + (i + 1) + ' 需要项目内相对文件路径，不含通配符，最多 512 字';
        continue;
      }
      const key = pathKey(path);
      if (unique.has(key)) continue;
      unique.add(key);
      writePaths.push(path);
      const existing = byPath.get(key);
      if (existing) existing.owners.push(node.key);
      else byPath.set(key, { path, owners: [node.key] });
    }
    if (writePaths.length > 100) error ||= '任务 ' + (i + 1) + ' 最多可列出 100 个文件';
    return { ...result, writePaths };
  });
  // A normal proposal cannot opt itself into shared ownership by adding
  // candidate-like fields. The active editor must also supply the batch ID.
  const pair = !!parallelGroupId && nodes.length === 2 && nodes.every((node, i) =>
    node.parallelGroupId === parallelGroupId && node.candidateId === (i ? 'B' : 'A') && node.isolation === 'worktree');
  const conflicts = pair ? [] : Array.from(byPath.values()).filter(item => item.owners.length > 1);
  return { normalized, conflicts, error: error || dependencyError(nodes) };
}
