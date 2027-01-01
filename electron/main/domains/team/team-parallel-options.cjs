'use strict';

// The host approves and schedules room tasks. This module never creates a batch
// or starts a model. The resolved plan owns the
// two bindings and the receipt. No patch or checkout path is saved in the plan.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { inspectManagedWorktree, discardManagedWorktree, applyManagedWorktree } = require('../subagents/index.cjs');
const { getTeamBot, getTeamSettings } = require('./team-store.cjs');
const { git, assertNoGitOperation } = require('./team-git.cjs');
const { groupBusy, runGroupJob } = require('./team-group-state.cjs');
const { validateRoomAgent, roomBoard, parallelPlanId, latestPlanId, hasOpenTasks } = require('./team-room-board.cjs');
const {
  createThread, getThread, getThreadEvent, hasUsableThreadResult, latestTurnEvent, listChildThreads, updateThread, updateThreadEvent,
} = require('./team-thread-store.cjs');
const {
  prepareThreadWorktree, resolveThreadExecutionCwd, readWorktreeSetupStatus, runThreadVerification,
  inspectThreadDiff, checkedSnapshot, refreshRoomWorktreeStats, releaseWorktreePort, withRepositoryDelivery, roomCommandRunning,
} = require('./team-worktree.cjs');

const ids = ['A', 'B'];
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stale = '批次、成员或工作树已变化，请重新核对。';
const inFlight = new Map();

function requireState(ok, message = stale) {
  if (!ok) throw Object.assign(new Error(message), { code: 'PARALLEL_OPTIONS' });
}

function text(value, size) {
  requireState(typeof value === 'string' && value.trim() && value.length <= size, '请填写有效的目标、执行者、要求和共同验收条件。');
  return value.trim();
}

function writePaths(paths) {
  requireState(Array.isArray(paths) && paths.length && paths.length <= 100, '请指定每个方案的写入范围。');
  return [...new Set(paths.map(raw => {
    const file = text(raw, 512).replaceAll('\\', '/').normalize('NFC');
    requireState(!/^[a-z]:/i.test(file) && !/[\u0000-\u001f\u007f*?[\]]/.test(file) &&
      !file.split('/').some(item => !item || item === '.' || item === '..' || item.toLowerCase() === '.git'),
    '写入范围只能包含项目相对文件路径。');
    return file;
  }))];
}

// Call before approval and again on the approved proposal. Neither the other
// candidate's requirements nor a remembered grant belongs in a worker prompt.
function parallelPlanNodes(draft, batchId) {
  requireState(batchId && Array.isArray(draft?.candidates) && draft.candidates.length === 2 &&
    ids.every((id, i) => draft.candidates[i]?.id === id && draft.candidates[i].independent === true),
  '并行试做需要 A、B 两个独立工作树。');
  requireState(!draft.autoDelivery && !draft.automation, '并行试做不能启用自动交付。');
  requireState(Array.isArray(draft.criteria) && draft.criteria.length, '请填写共同验收条件。');
  const goal = text(draft.goal, 8000);
  const acceptanceCriteria = text(draft.criteria.map(item => text(item, 4000)).join('\n'), 4000);
  return draft.candidates.map(({ id, requirement, roleId, writePaths: paths }) => ({
    key: 'option-' + id, title: '方案 ' + id,
    description: goal + '\n\n' + text(requirement, 8000), acceptanceCriteria,
    botPresetId: text(roleId, 256), writePaths: writePaths(paths), isolation: 'worktree',
    parallelGroupId: batchId, candidateId: id, dependsOnKeys: [],
  }));
}

function canShareParallelPath(a, b) {
  return !!a?.parallelGroupId && a.parallelGroupId === b?.parallelGroupId &&
    a.isolation === 'worktree' && b.isolation === 'worktree' &&
    ids.includes(a.candidateId) && ids.includes(b.candidateId) && a.candidateId !== b.candidateId;
}

// The approval dialog sends both the review nodes and the raw trial fields.
// Keep only the reviewed values, never renderer-supplied grants, dependencies
// or arbitrary keys. Candidate ids and the group come from the approved event.
function parallelApproval(draft, batchId, overrides) {
  const intended = parallelPlanNodes(draft, batchId);
  const nodes = overrides ?? intended;
  requireState(Array.isArray(nodes) && nodes.length === 2);
  const bound = intended.map((node, i) => {
    const raw = nodes[i];
    requireState(raw && !raw.remoteText && !raw.automation && !raw.autoDelivery &&
      !raw.inputKeys?.length && !raw.model && !raw.assigneeName &&
      Object.entries(node).every(([key, value]) => {
        if (key === 'dependsOnKeys' && raw[key] === undefined) return true;
        if (['candidateId', 'parallelGroupId'].includes(key) && raw[key] === undefined) return true;
        return digest(raw[key] ?? null) === digest(value);
      }), '并行试做与已核对的两份任务不一致，请重新确认。');
    return { ...node, engineId: raw.engineId || '', model: '', inputKeys: [] };
  });
  const parallelOptions = {
    goal: draft.goal.trim(), criteria: draft.criteria.map(item => item.trim()),
    candidates: bound.map(({ candidateId: id, botPresetId: roleId, writePaths }, i) => ({
      id, roleId, independent: true, writePaths, requirement: draft.candidates[i].requirement.trim(),
    })),
  };
  return { nodes: bound, parallelOptions };
}

// Called by the approval transaction in place of role-based member reuse.
function createParallelMember(root, node) {
  const bot = getTeamBot(node.botPresetId, root.workspace);
  requireState(root.roomId === root.id && root.isolation === 'worktree' && node.isolation === 'worktree' &&
    ids.includes(node.candidateId) && node.parallelGroupId && bot && bot.id !== root.botPresetId &&
    bot.executionHostId === 'local', '并行试做需要独立的本地成员。');
  validateRoomAgent(bot.engineId, bot, getTeamSettings());
  return createThread(root.workspace, {
    parentThreadId: root.id, kind: 'worker', title: bot.name + ' · 方案 ' + node.candidateId,
    engineId: bot.engineId, botPresetId: bot.id, model: node.model || bot.engineModel, isolation: 'worktree',
    displayState: 'pending', internalSubstate: 'waiting_task',
  });
}

function context({ roomId, batchId }) {
  const root = getThread(roomId);
  const plan = getThreadEvent(batchId);
  requireState(root && roomId && root.roomId === roomId && root.id === roomId && root.isolation === 'worktree' &&
    plan?.kind === 'plan_proposal' && plan.threadId === roomId && plan.resolved && plan.payload.approvedAt,
  '请先在当前工作空间批准本批分工。');
  const { parallelOptions: draft, parallelTrial: saved, createdThreadIds, taskIds, nodes, automation, autoDelivery } = plan.payload;
  requireState(!automation && !autoDelivery, '并行试做不能沿用自动交付授权。');
  const intended = parallelPlanNodes(draft, batchId);
  const tasks = roomBoard(roomId, false, batchId).tasks;
  requireState(nodes?.length === 2 && tasks.length === 2 && taskIds?.length === 2 && createdThreadIds?.length === 2 &&
    new Set(createdThreadIds).size === 2 && new Set(taskIds).size === 2, '两个方案必须各自绑定独立的任务和执行会话。');
  const entries = intended.map((node, i) => {
    const member = getThread(createdThreadIds[i]);
    const task = tasks.find(row => row.id === taskIds[i]);
    const actual = nodes[i];
    requireState(task && member && task.memberId === member.id && member.kind === 'worker' &&
      member.parentThreadId === roomId && member.roomId === roomId && member.executionHostId === 'local' &&
      member.isolation === 'worktree' && member.botPresetId === node.botPresetId &&
      member.botPresetId !== root.botPresetId && actual?.botPresetId === node.botPresetId &&
      actual.isolation === node.isolation && actual.description === node.description && actual.title === node.title &&
      actual.acceptanceCriteria === node.acceptanceCriteria && !actual.dependsOnKeys?.length &&
      digest(actual.writePaths) === digest(node.writePaths) && actual.key === node.key && task.key === node.key &&
      (!actual.candidateId || actual.candidateId === node.candidateId) &&
      (!actual.parallelGroupId || actual.parallelGroupId === batchId));
    return { id: ids[i], task, node, member, binding: saved?.bindings[i] };
  });
  for (const field of ['engineSessionId', 'durableConversationId', 'worktreeId']) {
    requireState(!entries[0].member[field] || entries[0].member[field] !== entries[1].member[field],
      '两个方案不能复用同一个执行会话或工作树。');
  }
  const identity = digest([roomId, batchId, draft, nodes, createdThreadIds, taskIds, plan.payload.approvedAt, plan.payload.handoffId]);
  if (saved) requireState(saved.identity === identity);
  return { root, plan, draft, entries, saved, identity };
}

function save(ctx, patch) {
  const current = getThreadEvent(ctx.plan.id);
  requireState(current && digest(current.payload.parallelTrial ?? null) === digest(ctx.saved ?? null));
  const saved = { ...ctx.saved, ...patch };
  requireState(updateThreadEvent(ctx.plan.id, { payload: { parallelTrial: saved } }));
  ctx.saved = saved;
}

// Guard for the common delivery/discard paths. Only a live candidate binding
// is protected. No option in a renderer request can bypass the decision.
function assertParallelMutationAllowed(thread) {
  if (!thread?.roomId || !thread.parentThreadId || !thread.worktreeId) return;
  requireState(!parallelPlanId(thread.id), '请在任务看板的并行试做中确认单个方案，或明确清理未采纳副本。');
}

function assertParallelExecution(thread) {
  if (!thread?.roomId || !thread.parentThreadId) return;
  const batchId = parallelPlanId(thread.id);
  if (!batchId) return;
  const ctx = context({ roomId: thread.roomId, batchId });
  const { saved } = ctx;
  const entry = ctx.entries.find(e => e.member.id === thread.id);
  requireState(saved?.phase === 'ready' && !saved.pending && !saved.winner && !saved.declined && !entry?.binding?.final &&
    entry?.task.status !== 'cancelled' && entry?.binding?.worktreeId && thread.worktreeId === entry.binding.worktreeId &&
    thread.branchName === entry.binding.branch && ctx.root.worktreeId === saved.targetId,
  '本批试做尚未就绪、已经结束或副本已变化，请在任务看板核对。');
}

async function checkout(thread, expectedId) {
  requireState(expectedId && thread.worktreeId === expectedId);
  const record = getStudioDatabase().getManagedWorktree(expectedId);
  const location = resolveThreadExecutionCwd(thread);
  requireState(location.isolated && record.branchName.startsWith('pi-team/t' + thread.seqNo + '-'));
  const [ref, head, top, trees] = await Promise.all([
    git(record.path, ['symbolic-ref', '--quiet', 'HEAD']),
    git(record.path, ['rev-parse', '--verify', 'HEAD']),
    git(record.path, ['rev-parse', '--show-toplevel']),
    git(record.repositoryRoot, ['worktree', 'list', '--porcelain', '-z']),
  ]);
  const absolute = fs.realpathSync(record.path);
  const registration = trees.split('\0\0').find(item => item.startsWith('worktree ' + absolute + '\0'));
  requireState(ref.trim() === 'refs/heads/' + record.branchName && fs.realpathSync(top.trim()) === absolute &&
    registration?.split('\0').includes('branch ' + ref.trim()) && !registration.includes('\0locked') &&
    !registration.includes('\0prunable') && getThread(thread.id)?.worktreeId === expectedId);
  return { ...record, absolute, head: head.trim(), prefix: path.relative(record.path, location.cwd).split(path.sep).join('/') };
}

async function cleanTarget(root, saved) {
  const target = await checkout(root, saved.targetId);
  const directory = (await git(target.path, ['rev-parse', '--absolute-git-dir'])).trim();
  try { assertNoGitOperation(directory); }
  catch { requireState(false, '工作空间有未完成的 Git 操作，请先处理。'); }
  requireState(!fs.existsSync(path.join(directory, 'index.lock')), '工作空间的 Git 索引被占用，请稍后再试。');
  requireState(target.absolute !== fs.realpathSync(target.repositoryRoot) &&
    target.branchName === saved.targetBranch && target.head === saved.baseline &&
    !(await git(target.path, ['status', '--porcelain', '-z', '--untracked-files=all'])),
  '工作空间提交或文件已变化，请先核对并恢复干净的共同基线。');
  return target;
}

async function readyToDispatch(ctx, validateSources) {
  const { root, entries, plan } = ctx;
  require('./team-delivery-batch.cjs').assertEditable(root);
  requireState(!plan.payload.cancelled && root.displayState !== 'settled' && entries.every(({ task }) =>
    ['queued', 'assigned'].includes(task.status)), '本批已取消、已执行或不再可派发。');
  const busy = [root, ...listChildThreads(root.id)].some(t => t.verifyStatus === 'running' ||
    t.internalSubstate === 'awaiting_permission' || t.displayState === 'running' && t.internalSubstate !== 'orchestrating');
  const conflict = roomBoard(root.id).tasks.some(t => t.planId !== plan.id && !['done', 'cancelled'].includes(t.status));
  requireState(!busy && !conflict && !roomCommandRunning(root.id), '工作空间仍有冲突任务或验证正在执行。');
  for (const { member } of entries) {
    const bot = getTeamBot(member.botPresetId, root.workspace);
    requireState(bot && bot.engineId === member.engineId && bot.executionHostId === 'local' &&
      !member.engineSessionId && !member.durableConversationId && !latestTurnEvent(member.id, 'agent_turn'),
    '请为两个方案分配新的本地执行会话。');
    validateRoomAgent(member.engineId, bot, getTeamSettings());
    if (plan.payload.handoffId) {
      requireState(await validateSources?.({ roomId: root.id, batchId: plan.id,
        handoffId: plan.payload.handoffId, roleId: bot.id }) === true, '交接来源或接收权限已失效。');
    }
  }
}

async function checkStarts(ctx) {
  const target = await cleanTarget(ctx.root, ctx.saved);
  const seen = new Set([target.absolute, fs.realpathSync(target.repositoryRoot)]);
  for (const { member, binding } of ctx.entries) {
    const tree = await checkout(member, binding.worktreeId);
    requireState(!seen.has(tree.absolute) && tree.repositoryRoot === target.absolute && member.baseBranch === target.branchName &&
      tree.head === target.head && tree.baseCommit === target.head &&
      !await git(tree.path, ['status', '--porcelain', '-z', '--untracked-files=all']),
    '两份独立副本必须从同一干净提交开始。');
    seen.add(tree.absolute);
  }
  await cleanTarget(ctx.root, ctx.saved);
}

// Integration calls this after approval has reserved two fresh task seats and
// before releasing either executor. A failed setup never falls back to the room.
function reserveParallelOptions(scope) {
  const ctx = context(scope);
  requireState(!ctx.saved && ctx.entries.every(({ member }) => !member.worktreeId), '不能接管已有成员的独立副本。');
  save(ctx, { identity: ctx.identity, phase: 'preparing', bindings: ctx.entries.map(() => ({})) });
}

function blockPreparation(scope) {
  const ctx = context(scope);
  if (ctx.saved?.phase !== 'preparing') return;
  // A crash can occur after a checkout is registered but before the next
  // binding write. Only recover the reserved member's own managed checkout.
  const bindings = ctx.entries.map(({ binding, member }) => binding.worktreeId || !member.worktreeId
    ? binding : { worktreeId: member.worktreeId, branch: member.branchName });
  const error = '准备失败，请核对空间基线、权限和已创建的独立副本。未派发任务。';
  save(ctx, { phase: 'blocked', bindings, error });
  updateThreadEvent(ctx.plan.id, { payload: { parallelBlocked: true } });
  if (!ctx.plan.payload.cancelled) {
    updateThread(ctx.root.id, { displayState: 'needs_you', internalSubstate: 'failed', lastError: error });
  }
}

function recoverParallelPreparations() {
  const rows = getStudioDatabase().db.prepare(`SELECT thread_id AS roomId, id AS batchId FROM weave_team_thread_events
    WHERE kind='plan_proposal' AND json_extract(payload_json, '$.parallelTrial.phase')='preparing'`).all();
  for (const scope of rows) {
    if (!groupBusy(scope.roomId)) getStudioDatabase().transaction(() => blockPreparation(scope));
  }
}

async function prepareParallelOptions(scope, { validateSources, dispatch } = {}) {
  return runGroupJob(scope.roomId, 'prepare', async signal => {
    let ctx = context(scope);
    if (!dispatch) {
      if (ctx.saved) return inspectParallelOptions(scope);
      await readyToDispatch(ctx, validateSources);
      reserveParallelOptions(scope);
      ctx = context(scope);
    }
    requireState(ctx.saved?.phase === 'preparing');
    try {
      if (dispatch) await readyToDispatch(ctx, validateSources);
      const owner = await prepareThreadWorktree(ctx.root, { signal });
      requireState(owner.isolated, '并行试做需要有可用提交的 Git 工作空间。');
      const root = getThread(scope.roomId);
      const target = await checkout(root, owner.worktreeId);
      save(ctx, { targetId: owner.worktreeId, targetBranch: target.branchName, baseline: target.head });
      await cleanTarget(root, ctx.saved);
      for (const [i, { member }] of ctx.entries.entries()) {
        signal.throwIfAborted();
        requireState(!getThreadEvent(scope.batchId).payload.cancelled);
        try {
          await prepareThreadWorktree(member, { signal });
        } finally {
          // Setup hooks may fail after the managed checkout is registered.
          const actual = getThread(member.id);
          const next = [...ctx.saved.bindings];
          next[i] = { worktreeId: actual.worktreeId, branch: actual.branchName };
          save(ctx, { bindings: next });
        }
      }
      await checkDispatch(context(scope), validateSources);
      signal.throwIfAborted();
      getStudioDatabase().transaction(() => {
        ctx = context(scope);
        requireState(!ctx.plan.payload.cancelled);
        save(ctx, { phase: 'ready' });
        dispatch?.();
      });
    } catch {
      getStudioDatabase().transaction(() => blockPreparation(scope));
    }
    if (!dispatch) return inspectParallelOptions(scope);
  });
}

async function checkDispatch(ctx, validateSources) {
  await readyToDispatch(ctx, validateSources);
  await checkStarts(ctx);
  requireState(!context({ roomId: ctx.root.id, batchId: ctx.plan.id }).plan.payload.cancelled);
}

async function assertParallelDispatch(scope, { validateSources } = {}) {
  const ctx = context(scope);
  requireState(ctx.saved?.phase === 'ready' && !ctx.saved.pending && !ctx.saved.winner, '两个独立副本尚未准备就绪。');
  await checkDispatch(ctx, validateSources);
}

function verificationConfig(root) {
  const setup = readWorktreeSetupStatus(root.workspace);
  return {
    automatic: !!(setup.trusted && !setup.parseError && setup.config.verifyCommand),
    key: digest([setup.contentHash, setup.trusted]),
  };
}

function taskState(entry) {
  const { task, member } = entry;
  if (member.displayState === 'running' || member.verifyStatus === 'running' ||
    ['awaiting_permission', 'awaiting_answer'].includes(member.internalSubstate)) return 'running';
  if (task.status === 'cancelled') return 'cancelled';
  if (task.status === 'queued' || task.status === 'assigned') return 'queued';
  const answer = latestTurnEvent(member.id, 'agent_turn');
  const original = getThreadEvent(task.answerId);
  if (task.status === 'blocked' || member.displayState !== 'ready' || original?.threadId !== member.id ||
      original.kind !== 'agent_turn' || original.payload.roomTaskId !== task.id || !answer ||
      (answer.payload.roomTaskId && answer.payload.roomTaskId !== task.id) || answer.payload.streaming || answer.payload.error ||
      answer?.payload.interrupted || answer?.payload.stopped || answer?.payload.cancelled) return 'error';
  return task.status === 'done' ? 'done' : 'running';
}

async function inspectCandidate(ctx, entry) {
  const { id, member, binding, node, task } = entry;
  const state = taskState(entry);
  const item = {
    id, roleId: member.botPresetId, taskId: task.id, branch: binding.branch || '',
    status: state === 'done' ? 'manual' : state, files: [], revision: '', bytes: 0, cleaned: false,
    canApply: false, canVerify: false, canClean: false,
  };
  if (binding.final) return { item: { ...item, ...binding.final } };
  if (!binding.worktreeId || ctx.saved.phase === 'preparing' || state === 'running') return { item };
  const record = getStudioDatabase().getManagedWorktree(binding.worktreeId);
  if (record?.status === 'removed' && (!member.worktreeId || member.worktreeId === record.id)) {
    return { item: { ...item, branch: '', message: '没有代码变更，可将文字成果放到画板。' } };
  }
  const source = await checkout(member, binding.worktreeId);
  const target = await (ctx.target ??= checkout(ctx.root, ctx.saved.targetId));
  requireState(source.repositoryRoot === target.absolute && source.branchName === binding.branch &&
    member.baseBranch === target.branchName && source.baseCommit === ctx.saved.baseline && source.absolute !== target.absolute);
  const snapshot = await inspectManagedWorktree(source.id, { includePatch: true });
  requireState(!snapshot.inspectionError && snapshot.directoryExists);
  item.bytes = snapshot.sizeBytes;
  item.files = snapshot.files.map(file => file.path);
  const config = verificationConfig(ctx.root);
  const answer = latestTurnEvent(member.id, 'agent_turn');
  const version = digest([ctx.saved.identity, task.id, member.id, source.id, source.head, target.id,
    target.head, snapshot.patch, answer?.id, config.key]);
  const evidence = binding.evidence?.version === version ? binding.evidence : null;
  // The confirmation also covers the verification the user actually saw.
  item.revision = digest([version, state, evidence, member.reviewVerdict, member.verifyStatus]);
  const allowed = new Set(node.writePaths.map(file => path.posix.join(source.prefix, file)));
  if (state === 'done' && item.files.length && !task.awaitingMerge) {
    item.status = 'error';
    item.message = '无法确认本批任务的工作树归属。';
  } else if (item.files.some(file => !allowed.has(file.normalize('NFC')))) {
    item.status = 'error';
    item.message = '实际改动超出批准的写入范围，请核对成员变更。';
  } else if (state === 'done' && item.files.length) {
    item.status = evidence?.status || (config.automatic ? 'pending' : 'manual');
    item.canVerify = item.status !== 'accepted';
    if (evidence) item.message = evidence.message;
    else if (binding.evidence) item.message = '版本或验收配置已变化，请重新验收。';
    if (member.reviewVerdict === 'changes_requested') {
      item.status = 'failed';
      item.message = '审查要求修改，请先处理审查意见。';
      item.canVerify = false;
    }
  } else if (state === 'done') {
    item.message = '没有代码变更，可将文字成果放到画板。';
  } else if (state === 'error') item.message = '请回到原任务核对执行结果。';
  return { item, version, patch: snapshot.patch, source };
}

async function reviewedDiff(member, patch) {
  const diff = await inspectThreadDiff(member.id);
  requireState(diff.revision && diff.patch === patch && !diff.inspectionError, '候选变更已更新，请重新核对。');
  return diff;
}

function operationView({ kind, operationId, candidateId, revision }) {
  return { kind, operationId, candidateId, revision };
}

async function readGroup(scope) {
  const ctx = context(scope);
  const { root, plan, draft, saved } = ctx;
  requireState(saved, '尚未准备并行试做。');
  const results = await Promise.all(ctx.entries.map(async entry => {
    try {
      return await inspectCandidate(ctx, entry);
    } catch {
      return { item: {
        id: entry.id, roleId: entry.node.botPresetId, taskId: entry.task.id, branch: entry.binding.branch || '',
        status: 'error', files: [], revision: '', bytes: 0, cleaned: false, canApply: false, canClean: false,
        canVerify: false, message: '副本不可用或工作树归属已变化，请核对原任务。',
      } };
    }
  }));
  const candidates = results.map(result => result.item);
  // Trial seats and their checkouts are never reused. A newer completed
  // batch does not invalidate an outstanding choice on the same baseline.
  const otherWork = latestPlanId(root.id) !== plan.id && hasOpenTasks(root.id);
  const stopped = ctx.entries.every(entry => !['queued', 'running'].includes(taskState(entry)));
  const finished = stopped && (saved.declined || candidates.every(item => !['queued', 'running', 'pending'].includes(item.status)));
  let phase = saved.phase;
  if (phase === 'preparing' && groupBusy(root.id) !== 'prepare') phase = 'blocked';
  if (phase === 'ready') phase = finished ? 'finished' : 'running';
  if (saved.winner) phase = 'applied';
  if (saved.pending) phase = inFlight.has(saved.pending.operationId) && saved.pending.kind === 'apply' ? 'applying' : 'unknown';
  const group = { roomId: root.id, batchId: plan.id, roomName: root.title, goal: draft.goal, criteria: draft.criteria,
    baseline: saved.baseline || '', phase, candidates,
    ...(saved.winner && { winner: saved.winner }),
    ...(saved.declined && { declined: true }),
    ...(saved.pending && { operation: operationView(saved.pending) }),
    ...(saved.error && { error: saved.error }),
  };
  const editable = !saved.pending && root.displayState !== 'settled' && !require('./team-delivery-batch.cjs').active(root.id);
  if (editable && stopped && saved.phase === 'ready' && !saved.winner && !saved.declined &&
      candidates.some(item => item.revision && !item.cleaned && item.files.length)) {
    group.declineRevision = digest([saved.identity, candidates.map(c => [c.id, c.status, c.revision, c.cleaned])]);
  }
  for (const { item, source } of results) {
    if (!editable || otherWork || saved.declined || saved.winner || saved.phase !== 'ready') item.canVerify = false;
    if (!editable || !source || !item.revision || item.cleaned) continue;
    item.canApply = !otherWork && !saved.declined && phase === 'finished' && item.files.length > 0 && ['passed', 'accepted'].includes(item.status);
    item.canClean = phase === 'applied' && saved.winner !== item.id || phase === 'blocked' ||
      phase === 'finished' && (saved.declined || !candidates.some(candidate => ['passed', 'accepted'].includes(candidate.status)));
  }
  return { ctx, group, results };
}

async function inspectParallelOptions(scope) {
  return (await readGroup(scope)).group;
}

function findAction(view, action) {
  const index = ids.indexOf(action.candidateId);
  const result = view.results[index];
  requireState(result?.item.revision && action.revision === result.item.revision,
    '候选版本或验收结果已变化，请重新查看变更。');
  return { ...result, entry: view.ctx.entries[index], index };
}

function updateBinding(ctx, index, patch, extra = {}) {
  const bindings = [...ctx.saved.bindings];
  bindings[index] = { ...bindings[index], ...patch };
  save(ctx, { bindings, ...extra });
}

async function verify(action) {
  const view = await readGroup(action);
  const { ctx } = view;
  const { entry, item, index, version, patch } = findAction(view, action);
  requireState(item.canVerify && entry.member.verifyStatus !== 'running', '当前候选不能验收。');
  const manual = action.kind === 'accept';
  requireState(manual === !verificationConfig(ctx.root).automatic, '验收方式已变化，请重新核对。');
  let status, message;
  const diff = await reviewedDiff(entry.member, patch);
  if (manual) {
    requireState(item.status === 'manual' && Array.isArray(action.checked) &&
      digest(action.checked) === digest(ctx.draft.criteria), '请核对实际改动并逐项确认验收条件。');
    await checkedSnapshot(entry.member, diff.revision);
    status = 'accepted';
    message = '已人工核对变更和全部验收条件。';
  } else {
    // Never accept a renderer-supplied command or a fallback shell command.
    const result = await runThreadVerification(entry.member.id, { expectedRevision: diff.revision });
    status = result.ok ? 'passed' : 'failed';
    message = result.ok ? '可信验证命令已通过。' : '验证失败，请在原任务中检查结果。';
  }
  const latest = await readGroup(action);
  requireState(latest.results[index].version === version && latest.results[index].item.canVerify, stale);
  updateBinding(latest.ctx, index, { evidence: { version, operationId: action.operationId, status, message, at: Date.now() } });
  return inspectParallelOptions(action);
}

// A managed patch cannot represent ignored data, a different staged version,
// submodule repositories or commits reachable only from the temporary branch.
async function assertDisposable(source, files) {
  const [ignored, index, dir] = await Promise.all([
    git(source.path, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']),
    git(source.path, ['ls-files', '--stage', '-z']),
    git(source.path, ['rev-parse', '--absolute-git-dir']),
  ]);
  const busy = ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'];
  // Git leaves empty directories for uninitialized submodules. A populated
  // submodule, even a clean one, can contain private commits or ignored files.
  const nested = index.split('\0').some(row => {
    if (!row.startsWith('160000 ')) return false;
    const location = path.join(source.path, row.slice(row.indexOf('\t') + 1));
    const stat = fs.lstatSync(location, { throwIfNoEntry: false });
    return stat && (!stat.isDirectory() || fs.readdirSync(location).length);
  });
  requireState(source.head === source.baseCommit && !ignored && !nested &&
    !files.some(file => fs.lstatSync(path.join(source.path, file), { throwIfNoEntry: false })?.isDirectory()) &&
    !busy.some(name => fs.existsSync(path.join(dir.trim(), name))),
  '副本有独立提交、忽略文件、嵌套仓库或未结束的 Git 操作，请先核对。');
  await git(source.path, ['diff', '--cached', '--quiet', '--no-ext-diff', source.baseCommit, '--'])
    .catch(() => requireState(false, '副本存在暂存改动，请先核对。'));
}

function recordFailure(ctx, pending) {
  const error = '原操作未完成，副本仍保留。请重新核对并确认。';
  save(ctx, { pending: null, error,
    receipts: [...(ctx.saved.receipts || []), { ...operationView(pending), at: Date.now(), error }] });
}

function finishDecision(ctx, pending, error = '') {
  const index = ids.indexOf(pending.candidateId);
  const entry = ctx.entries[index];
  const applied = pending.kind === 'apply';
  const final = { ...pending.snapshot, cleaned: !applied, bytes: 0 };
  getStudioDatabase().transaction(() => {
    const member = getThread(entry.member.id);
    requireState(!member.worktreeId || member.worktreeId === entry.binding.worktreeId);
    if (member.worktreeId) updateThread(member.id, {
      worktreeId: '', branchName: '', baseBranch: '', changedFiles: 0, addedLines: 0, removedLines: 0,
      verifyStatus: 'none', verifySummary: {}, reviewVerdict: '',
    });
    // A failed seat stays retryable until its explicit cleanup. Preserve the
    // failure in the receipt while releasing the ordinary room queue.
    if (!applied && entry.task.status === 'blocked') {
      const retired = getStudioDatabase().db.prepare(`UPDATE weave_team_room_tasks SET status='cancelled', updated_at=?
        WHERE id=? AND plan_event_id=? AND member_thread_id=? AND status='blocked'`)
        .run(Date.now(), entry.task.id, ctx.plan.id, member.id);
      if (retired.changes) {
        updateThread(member.id, { displayState: 'ready', internalSubstate: 'answered', inputKeys: [], acceptanceCriteria: '' });
        if (!hasOpenTasks(ctx.root.id) && ctx.root.internalSubstate === 'failed') {
          updateThread(ctx.root.id, { displayState: 'ready', internalSubstate: 'answered', lastError: '' });
        }
      }
    }
    updateBinding(ctx, index, { final }, {
      ...(applied && { winner: pending.candidateId }), pending: null, error,
      receipts: [...(ctx.saved.receipts || []), { ...operationView(pending), at: Date.now(), error }],
    });
  });
  releaseWorktreePort(entry.member.id);
}

// A missing directory by itself does not prove delivery. A receipt can only
// be reconstructed when both the managed record and the actual files agree.
async function reconcileDecision(scope) {
  const ctx = context(scope);
  const pending = ctx.saved?.pending;
  if (!pending || inFlight.has(pending.operationId)) return;
  requireState(pending.operationId === scope.operationId && pending.candidateId === scope.candidateId &&
    pending.revision === scope.revision, '请查询原操作的回执。');
  const entry = ctx.entries.find(item => item.id === pending.candidateId);
  const tree = getStudioDatabase().getManagedWorktree(entry.binding.worktreeId);
  if (!tree || tree.branchName !== entry.binding.branch || pending.threadId !== entry.member.id) return;
  const target = await checkout(ctx.root, ctx.saved.targetId);
  if (target.branchName !== ctx.saved.targetBranch ||
      (pending.kind === 'apply' && target.head !== ctx.saved.baseline)) return;
  if (fs.existsSync(tree.path)) {
    // A repeated submit must never authorize a new write. Only an explicit
    // receipt check can retire a pre-write operation with the original copy
    // still intact. Ambiguous or partially written results stay locked.
    if (scope.kind !== 'inspect' || !['active', 'finished', 'failed'].includes(tree.status)) return;
    const result = await inspectCandidate(ctx, entry);
    if (result.item.revision !== pending.revision || result.source?.head !== tree.baseCommit) return;
    if (pending.kind === 'apply') {
      if (digest(result.patch) !== pending.patchHash ||
          !await cleanTarget(ctx.root, ctx.saved).then(() => true, () => false)) return;
    }
    recordFailure(ctx, pending);
    return;
  }
  if (pending.kind === 'apply') {
    if (tree.status !== 'applied') return;
    const actual = await inspectThreadDiff(ctx.root.id);
    if (actual.inspectionError || digest(actual.patch) !== pending.patchHash) return;
  } else if (tree.status !== 'discarded') return;
  const branch = await git(target.path, ['branch', '--list', tree.branchName]);
  finishDecision(ctx, pending, branch.trim() ? '副本已移除，临时分支仍保留，请核对分支。' : '');
}

async function removeBranch(source) {
  const ref = 'refs/heads/' + source.branchName;
  const remaining = await git(source.repositoryRoot, ['worktree', 'list', '--porcelain', '-z']);
  requireState(!remaining.split('\0').includes('branch ' + ref));
  // Never force-delete a branch advanced since the last review.
  await git(source.repositoryRoot, ['update-ref', '--no-deref', '-d', ref, source.baseCommit]);
}

async function decideLocked(action) {
  const view = await readGroup(action);
  const { ctx } = view;
  if (action.kind === 'decline') {
    // This only retires the choice. Each checkout still needs a separate
    // destructive confirmation against its own current revision.
    requireState(view.group.declineRevision === action.revision, '试做结果已变化，请重新核对两个方案。');
    const now = context(action);
    requireState(now.root.displayState !== 'settled' && now.entries.every((entry, i) =>
      entry.member.updatedAt === ctx.entries[i].member.updatedAt && taskState(entry) === taskState(ctx.entries[i])));
    require('./team-delivery-batch.cjs').assertEditable(now.root);
    save(ctx, { declined: true, error: '', receipts: [...(ctx.saved.receipts || []), { ...operationView(action), at: Date.now() }] });
    return inspectParallelOptions(action);
  }
  const { item, source, entry, patch } = findAction(view, action);
  const apply = action.kind === 'apply';
  requireState(apply ? item.canApply : item.canClean, '此版本不能合回或清理，请检查执行和验收状态。');
  const affected = new Set([entry.member.id]);
  if (apply) {
    affected.add(ctx.root.id);
    for (const t of listChildThreads(ctx.root.id)) if (t.isolation === 'workspace') affected.add(t.id);
  }
  const terminals = require('./team-thread-terminal.cjs').listRunningThreadTerminals();
  requireState(!roomCommandRunning(ctx.root.id) && !terminals.some(t => affected.has(t.threadId)),
    '请先结束工作空间命令或关闭相关终端，再核对副本。');
  const diff = apply && await reviewedDiff(entry.member, patch);
  if (apply) {
    await checkedSnapshot(entry.member, diff.revision);
    await cleanTarget(ctx.root, ctx.saved);
    requireState(hasUsableThreadResult(getThread(entry.member.id)), '成员的验证或审查结果已变化。');
  }
  await assertDisposable(source, item.files);
  if (!apply) {
    const snapshot = await inspectManagedWorktree(source.id, { includePatch: true, includeSize: false });
    requireState(!snapshot.inspectionError && snapshot.directoryExists && snapshot.patch === patch,
      '副本文件已变化，请重新核对后再清理。');
  }
  const current = context(action);
  require('./team-delivery-batch.cjs').assertEditable(current.root);
  requireState(current.root.displayState !== 'settled' &&
    (!apply || latestPlanId(current.root.id) === current.plan.id || !hasOpenTasks(current.root.id)) &&
    ![current.root, ...listChildThreads(current.root.id)].some(t => t.verifyStatus === 'running' ||
      t.internalSubstate === 'awaiting_permission' || t.displayState === 'running' && t.internalSubstate !== 'orchestrating') &&
    current.entries.every((other, i) => other.member.worktreeId === ctx.entries[i].member.worktreeId &&
      other.member.updatedAt === ctx.entries[i].member.updatedAt && taskState(other) === taskState(ctx.entries[i])));
  const pending = { ...operationView(action), threadId: entry.member.id,
    snapshot: { revision: item.revision, files: item.files, status: item.status, message: item.message || '' },
    ...(apply && { patchHash: digest(patch) }) };
  save(ctx, { pending });
  try {
    // The shared managed apply re-snapshots the exact patch and runs git
    // apply --check. Its destination is the checked room, never the project.
    let warning = '';
    if (apply) {
      const result = await applyManagedWorktree(source.id, { expectedPatch: patch });
      if (result.cleanupError) warning = '已合回，所选副本清理失败，请检查工作树。';
      await refreshRoomWorktreeStats(entry.member);
    } else {
      const inactive = view.group.phase === 'blocked' || ['blocked', 'cancelled'].includes(entry.task.status);
      await discardManagedWorktree(source.id, { force: inactive });
    }
    if (!warning) {
      try { await removeBranch(source); }
      catch { warning = '副本已移除，临时分支清理失败，请核对分支。'; }
    }
    finishDecision(ctx, pending, warning);
  } catch {
    const record = getStudioDatabase().getManagedWorktree(source.id);
    if (record?.status === source.status && getThread(entry.member.id)?.worktreeId === source.id && fs.existsSync(source.path)) {
      const unchanged = !apply || await cleanTarget(ctx.root, ctx.saved).then(() => true, () => false);
      if (unchanged) recordFailure(ctx, pending);
    }
    throw new Error('未能确认操作结果，请核对原任务及实际文件后查看回执。');
  }
  return inspectParallelOptions(action);
}

async function decide(action) {
  const { saved } = context(action);
  const target = getStudioDatabase().getManagedWorktree(saved.targetId);
  requireState(target);
  // Take both locks *before* inspecting the two results and the target. Calling
  // the ordinary delivery entry here would acquire these same locks twice.
  return withRepositoryDelivery(target.path, () =>
    runGroupJob(action.roomId, 'merge', () => decideLocked(action)));
}

async function performParallelAction(action) {
  const { kind, operationId, candidateId, revision, roomId, batchId } = action;
  requireState(['accept', 'verify', 'apply', 'clean', 'inspect', 'decline'].includes(kind) &&
    typeof operationId === 'string' && /^[\w-]{1,100}$/.test(operationId) &&
    (kind === 'decline' ? candidateId === undefined : ids.includes(candidateId)) && revision,
  '请指定批次、版本和操作标识。');
  const signature = digest([roomId, batchId, candidateId, revision, kind, action.checked ?? null]);
  const running = inFlight.get(operationId);
  if (running && kind !== 'inspect') {
    requireState(running.signature === signature, '操作标识已用于其他版本。');
    return running.promise;
  }
  const { saved } = context(action);
  requireState(saved);
  if (kind === 'inspect') {
    await reconcileDecision(action);
    return inspectParallelOptions(action);
  }
  const previous = [...(saved.receipts || []), saved.pending].find(item => item?.operationId === operationId);
  if (previous) {
    requireState(previous.kind === kind && previous.candidateId === candidateId && previous.revision === revision,
      '操作标识已用于其他版本。');
    await reconcileDecision(action);
    return inspectParallelOptions(action);
  }
  requireState(!saved.pending && (kind === 'clean' || !saved.winner && !saved.declined), '本批已合回、已放弃或有未确认的操作。');
  const promise = ['apply', 'clean', 'decline'].includes(kind) ? decide(action) : verify(action);
  inFlight.set(operationId, { signature, promise });
  try {
    return await promise;
  } finally {
    inFlight.delete(operationId);
  }
}

module.exports = {
  parallelPlanNodes, parallelApproval, canShareParallelPath, createParallelMember, reserveParallelOptions,
  prepareParallelOptions, assertParallelDispatch, recoverParallelPreparations, assertParallelExecution,
  assertParallelMutationAllowed, inspectParallelOptions, performParallelAction,
};
