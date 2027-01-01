'use strict';

const { randomUUID, createHash } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { isManualPlan, groupBusy, groupBusyId, stopGroupCheck, runGroupJob } = require('./team-group-state.cjs');
const {
  appendThreadEvent, getThread, getThreadEvent, hasUsableThreadResult, latestTurnEvent,
  listChildThreads, listThreadEvents, updateThread, updateThreadEvent,
} = require('./team-thread-store.cjs');
const { emitTeamChange, reviewGroupPatch } = require('./team-thread-orchestrator.cjs');
const {
  allocateWorktreePort, releaseWorktreePort, cleanupGroupSource, execShellCommand, readWorktreeSetupStatus, inspectThreadDiff,
} = require('./team-worktree.cjs');
const {
  buildGroupCandidate, checkGroupCandidate, restoreGroupCandidate, discardGroupCandidate, mergeGroupCandidate, inspectGroupPublication,
} = require('./team-group-git.cjs');
const { git } = require('./team-git.cjs');
const { disposeThreadTerminal } = require('./team-thread-terminal.cjs');

// Candidate files live in a separate managed checkout. Persist just enough on
// the approved plan to reconstruct and revalidate the checkout after restart.
const candidates = new Map();
const staleMessage = '成员、目标分支或验收配置已变化，请重新生成集成版本。';
const notify = parent => emitTeamChange({ kind: 'thread', workspace: parent.workspace, id: parent.id, meta: true });
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function groupContext(id) {
  const parent = getThread(id);
  if (!parent || parent.kind !== 'orchestrator' || parent.parentThreadId || !isManualPlan(id)) {
    throw new Error('请回到项目经理的对话，对已批准的计划进行整组验收。');
  }
  const events = listThreadEvents(id);
  const plans = events.filter(e => e.kind === 'plan_proposal' && e.resolved && e.payload.createdThreadIds?.length && !e.payload.automation);
  const plan = plans.at(-1);
  if (!plan) throw new Error('请先批准分工。');
  const expected = plans.flatMap(p => p.payload.createdThreadIds);
  const unresolved = events.some(e => !e.resolved && ['permission_request', 'plan_proposal', 'escalation'].includes(e.kind));
  return { parent, plan, expected, unresolved, saved: plan.payload.groupAcceptance };
}

function verificationConfig(workspace) {
  const setup = readWorktreeSetupStatus(workspace);
  const { verifyCommand, setupCommand } = setup.config;
  const error = setup.parseError ? '工作树配置解析失败，请修正后重新集成。'
    : !setup.trusted && (verifyCommand || setupCommand) ? '请先检查并信任项目工作树的初始化和验证命令。' : '';
  const command = error ? '' : verifyCommand || 'node --test';
  return { command, error, fallback: !verifyCommand, setup: setup.trusted ? setupCommand : '',
    key: digest([command, setup.contentHash, setup.trusted]) };
}

function groupMember(t, state, reason, files = []) {
  return { id: t.id, title: t.title, state, reason, files };
}

async function collect(ctx) {
  const { parent, expected, unresolved } = ctx;
  const threads = listChildThreads(parent.id);
  const config = verificationConfig(parent.workspace);
  let reason = '';
  if (parent.displayState === 'settled') reason = '与项目经理的对话已结束，不能继续合入。';
  else if (unresolved || (parent.displayState === 'running' && parent.internalSubstate !== 'orchestrating')) {
    reason = '项目经理仍在处理请求，请先确认对话中的待办事项。';
  }
  if (expected.length !== threads.length || expected.some(id => !threads.some(t => t.id === id))) {
    reason = '成员与已批准的分工不一致，请核对被移除或新增的任务。';
  }
  const sources = [];
  const members = [];
  const fingerprints = [];
  for (const t of threads) {
    const answer = latestTurnEvent(t.id, 'agent_turn');
    let member;
    let revision = '';
    if (!hasUsableThreadResult(t)) {
      const waiting = t.displayState === 'running' || t.displayState === 'pending' || t.verifyStatus === 'running';
      const note = t.reviewVerdict === 'changes_requested' ? '初审要求修改，请处理并重新初审'
        : t.verifyStatus === 'failed' ? '成员验证未通过，请重做或重新验证'
        : waiting ? '等待任务完成' : t.internalSubstate === 'discarded' ? '已放弃改动' : '请检查成员结果';
      member = groupMember(t, waiting ? 'waiting' : 'blocked', note);
    } else if (t.displayState === 'settled' && t.internalSubstate !== 'accepted') {
      member = groupMember(t, 'blocked', '该项已单独交付，不能重复合入');
    } else if (!t.worktreeId) {
      member = t.changedFiles ? groupMember(t, 'blocked', '缺少原工作树，无法核实变更')
        : groupMember(t, 'result', t.internalSubstate === 'accepted' ? '已收下结果' : '无独立代码变更');
    } else {
      const diff = await inspectThreadDiff(t.id).catch(() => null);
      if (!diff || diff.inspectionError || !diff.changed || !diff.revision || diff.worktreeId !== t.worktreeId) {
        member = groupMember(t, 'blocked', '工作树不可用或变更已撤销，请检查后重试');
      } else {
        revision = diff.revision;
        sources.push({ id: t.id, title: t.title, worktreeId: t.worktreeId, branchName: t.branchName, baseBranch: t.baseBranch, revision });
        member = groupMember(t, 'code', '', diff.files.map(f => f.path));
      }
    }
    members.push(member);
    fingerprints.push([t.id, t.title, t.acceptanceCriteria, answer?.id, t.worktreeId, revision, t.displayState, t.internalSubstate, t.verifyStatus, t.reviewVerdict]);
  }
  if (!reason && members.some(m => ['blocked', 'waiting'].includes(m.state))) reason = '请先处理未完成或被阻塞的成员任务。';
  if (!reason && !sources.length) reason = '没有可集成的代码变更，可打开成员收下文字结果。';
  return { members, sources, config, reason, signature: digest([ctx.plan.id, parent.title, parent.acceptanceCriteria, config.key, fingerprints]) };
}

function storeReceipt(ctx, saved) {
  const updated = updateThreadEvent(ctx.plan.id, { payload: { groupAcceptance: saved } });
  if (!updated) throw new Error('原分工已移除，不能保存验收结果。');
  ctx.saved = saved;
}

function recordMatches(ctx, revision) {
  const saved = getThreadEvent(ctx.plan.id)?.payload.groupAcceptance;
  return saved && !saved.sha && saved.revision === revision;
}

// A recheck can complete between a window's last inspect and the IPC
// invocation. Bind the confirmation to the exact evidence under the job lock.
function evidenceId(saved) {
  return digest([saved.revision, saved.signature, saved.verification, saved.review, saved.reviewPending, saved.reviewId]);
}

function evidencePassed(saved) {
  return saved?.verification?.ok === true && !saved.reviewPending && saved.review?.verdict !== 'changes_requested';
}

function publicDiff(threadId, revision, diff) {
  return { threadId, worktreeId: '', revision, branchName: diff.branchName, baseBranch: diff.baseBranch,
    status: diff.status, changed: diff.changed, files: diff.files, changedFiles: diff.changedFiles,
    totalAdded: diff.totalAdded, totalRemoved: diff.totalRemoved, patch: diff.patch };
}

async function loadCandidate(saved) {
  let candidate = candidates.get(saved.revision);
  if (candidate) await checkGroupCandidate(candidate);
  else {
    candidate = await restoreGroupCandidate(saved);
    candidates.set(saved.revision, candidate);
  }
  return candidate;
}

async function retire(saved) {
  if (!saved || saved.sha || !saved.worktreeId) return '';
  try {
    const result = await discardGroupCandidate(candidates.get(saved.revision) || saved);
    if (result.removed) return '';
    const db = getStudioDatabase();
    if (saved.worktreeId.startsWith('team-integration-') && db.getManagedWorktree(saved.worktreeId)?.status === 'active') {
      db.updateManagedWorktree(saved.worktreeId, { status: 'finished', finishedAt: Date.now() });
    }
    return '旧集成版本有额外文件，已保留。请到设置中的隔离工作树检查。';
  } catch {
    return '旧候选无法安全清理，已保留供检查。';
  } finally {
    candidates.delete(saved.revision);
    releaseWorktreePort(saved.worktreeId);
  }
}

async function releaseGroupForDeletion(t) {
  const rootId = t.parentThreadId || t.id;
  if (!isManualPlan(rootId)) return;
  if (groupBusy(rootId)) throw new Error('整组验收进行中，请稍后删除线程。');
  for (const event of listThreadEvents(rootId)) {
    if (event.kind === 'plan_proposal') await retire(event.payload.groupAcceptance);
  }
}

// A crash after Git moved the branch may precede the SQLite transaction.
// Reconcile from the original branch before allowing a rebuild or second try.
async function reconcile(ctx) {
  const { parent, saved } = ctx;
  if (!saved?.preparedSha || saved.sha) return;
  const publication = await inspectGroupPublication(parent.workspace, saved);
  if (publication.status !== 'published') return;
  if (!recordMatches(ctx, saved.revision)) throw new Error(staleMessage);
  await finishDelivery(ctx, publication);
  notify(parent);
}

function activeWarning(saved) {
  if (!saved.warningWorktreeId) return saved.warning;
  const retained = getStudioDatabase().getManagedWorktree(saved.warningWorktreeId);
  return retained && ['active', 'finished', 'failed'].includes(retained.status) ? saved.warning : '';
}

async function inspectGroup(id) {
  const ctx = groupContext(id);
  if (ctx.saved?.preparedSha && !ctx.saved.sha && !groupBusy(id)) {
    await runGroupJob(id, 'merge', () => reconcile(ctx));
  }
  const { saved } = ctx;
  const snapshot = { threadId: id, status: 'pending', message: '', branch: '', head: '', revision: '',
    members: [], diff: null, evidenceId: '', verifyCommand: '', verification: null, review: null, canMerge: false, sha: '', busy: groupBusy(id), busyId: groupBusyId(id) };
  if (saved?.sha) {
    const { sha, branch, head, revision, members, verification, review } = saved;
    const patch = await git(ctx.parent.workspace, ['diff', '--binary', '--full-index', '--no-ext-diff', '--no-color', '--no-renames', head, sha]).catch(() => '');
    return { ...snapshot, status: 'merged', revision, sha, branch, head, members, verification, review,
      message: activeWarning(saved) || '本组已合入本地分支。', verifyCommand: verification.command,
      diff: patch ? publicDiff(id, revision, { ...saved.stats, status: 'merged', patch }) : null };
  }
  const state = await collect(ctx);
  Object.assign(snapshot, { members: state.members, message: state.reason, verifyCommand: state.config.command });
  if (state.reason) return snapshot;
  if (!saved) return { ...snapshot, status: 'available', message: state.config.error };
  if (state.signature !== saved.signature) return { ...snapshot, status: 'stale', message: staleMessage };
  try {
    const c = await loadCandidate(saved);
    if (!recordMatches(ctx, saved.revision)) throw new Error(staleMessage);
    return { ...snapshot, status: 'candidate', branch: c.branch, head: c.head, revision: saved.revision,
      diff: publicDiff(id, saved.revision, c.diff), verification: saved.verification,
      reviewPending: !!saved.reviewPending,
      review: saved.reviewPending && saved.review?.verdict !== 'changes_requested' ? null : saved.review,
      message: state.config.error || (saved.reviewPending && snapshot.busy !== 'review' ? '上次初审未完成，请重新初审。' : activeWarning(saved) || ''),
      evidenceId: evidenceId(saved), canMerge: !snapshot.busy && evidencePassed(saved) };
  } catch {
    return { ...snapshot, status: 'stale', message: '候选或目标分支已变化，请重新生成并验证。' };
  }
}

async function checkCurrent(ctx, signature, signal) {
  signal.throwIfAborted();
  const current = groupContext(ctx.parent.id);
  if (current.plan.id !== ctx.plan.id || current.saved?.revision !== ctx.saved?.revision || current.saved?.sha) {
    throw new Error(staleMessage);
  }
  const state = await collect(current);
  signal.throwIfAborted();
  if (state.reason || signature !== state.signature) throw new Error(staleMessage);
  return state;
}

async function build(ctx, signal) {
  const state = await collect(ctx);
  if (state.reason) throw new Error(state.reason);
  const previous = ctx.saved;
  const candidate = await buildGroupCandidate(ctx.parent.workspace, state.sources);
  const { head, tree, branch, worktreeId } = candidate;
  const revision = randomUUID();
  let attached = false;
  try {
    await checkCurrent(ctx, state.signature, signal);
    // Rebuilding identical code must not erase an outstanding review.
    const same = previous?.tree === tree && previous.head === head;
    const saved = { revision, head, tree, branch, worktreeId, signature: state.signature, verification: null,
      reviewable: canReviewPatch(candidate.diff),
      review: same ? previous.review : null, reviewPending: same && previous.reviewPending || false };
    storeReceipt(ctx, saved);
    attached = true;
    candidates.set(revision, candidate);
    const warning = await retire(previous);
    if (warning) storeReceipt(ctx, { ...saved, warning, warningWorktreeId: previous.worktreeId });
  } finally {
    if (!attached) await discardGroupCandidate(candidate);
  }
}

function safeOutput(text, cwd) {
  return String(text || '').replaceAll(cwd, '.')
    .replace(/(authorization\s*[:=]\s*(?:bearer\s+)?|(?:[\w-]*(?:password|token|api[_-]?key|secret))\s*[:=]\s*)[^\s,;]+/gi, '$1[已隐藏]')
    .replace(/\b(?:sk-[\w-]{16,}|gh[pousr]_[a-zA-Z0-9_]{20,})\b/g, '[已隐藏]');
}

async function verify(ctx, c, config, signal) {
  if (!config.command) throw new Error(config.error || '缺少可运行的验证命令。');
  const port = await allocateWorktreePort(c.worktreeId);
  const opts = { env: { PI_WORKTREE_PORT: String(port) }, signal };
  const start = Date.now();
  let result;
  if (config.setup) {
    result = await execShellCommand(c.cwd, config.setup, opts);
    signal.throwIfAborted();
    if (!result.ok) result.stderr = '初始化失败。' + result.stderr;
    else await checkGroupCandidate(c);
  }
  if (!result || result.ok) result = await execShellCommand(c.cwd, config.command, opts);
  signal.throwIfAborted();
  if (result.ok && config.fallback && !/(?:^|\n)(?:ℹ|#)\s+pass [1-9]\d*\b/m.test(result.stdout)) {
    result.ok = false;
    result.stderr = '默认 node --test 没有通过任何用例，请配置有效的项目验证命令。';
  }
  await checkGroupCandidate(c);
  await checkCurrent(ctx, ctx.saved.signature, signal);
  const verification = { ok: result.ok, command: config.command, exitCode: result.exitCode, ranAt: Date.now(),
    stdout: safeOutput(result.stdout, c.cwd), stderr: safeOutput(result.stderr, c.cwd), durationMs: Date.now() - start };
  storeReceipt(ctx, { ...ctx.saved, verification });
}

function canReviewPatch(diff) {
  return !!diff.patch && !diff.files.some(file => file.binary) && Buffer.byteLength(diff.patch) <= 72000;
}

async function review(ctx, c, signal) {
  if (!canReviewPatch(c.diff)) {
    throw new Error('补丁过大或包含二进制文件，请人工检查全部变更。');
  }
  storeReceipt(ctx, { ...ctx.saved, reviewPending: true });
  const result = await reviewGroupPatch(ctx.parent, c, signal);
  await checkGroupCandidate(c);
  await checkCurrent(ctx, ctx.saved.signature, signal);
  if (ctx.saved.review?.verdict === 'changes_requested' && result.verdict !== 'approved') result.verdict = 'changes_requested';
  storeReceipt(ctx, { ...ctx.saved, reviewPending: false, reviewId: randomUUID(),
    review: { ...result, summary: safeOutput(result.summary, c.cwd) } });
}

async function merge(ctx, c, state, signal) {
  const { parent, saved } = ctx;
  if (!evidencePassed(saved)) throw new Error('请先通过整组验证并处理未完成的初审和阻塞意见。');
  const validate = async () => {
    await checkCurrent(ctx, saved.signature, signal);
    if (!recordMatches(ctx, saved.revision)) throw new Error(staleMessage);
  };
  const { patch, ...stats } = publicDiff(parent.id, saved.revision, c.diff);
  const members = state.members.map(m => m.state === 'code' ? { ...m, state: 'merged', reason: '' } : m);
  const publication = await mergeGroupCandidate(c, parent.title, validate, preparedSha => {
    if (!recordMatches(ctx, saved.revision)) throw new Error(staleMessage);
    const sourceRevisions = Object.fromEntries(state.sources.map(source => [source.id, source.revision]));
    storeReceipt(ctx, { ...saved, preparedSha, stats, members, sourceRevisions });
  });
  await finishDelivery(ctx, publication);
}

async function finishDelivery(ctx, { sha, branch }) {
  const { parent, saved } = ctx;
  const { members, stats } = saved;
  if (!members || !stats || saved.preparedSha !== sha) throw new Error('请检查已合入提交与验收回执。');
  getStudioDatabase().transaction(() => {
    storeReceipt(ctx, { ...saved, members, sha, branch, stats, warning: '', warningWorktreeId: '' });
    for (const m of members) {
      updateThread(m.id, { displayState: 'settled', internalSubstate: m.state === 'merged' ? 'merged' : 'accepted' });
    }
    updateThread(parent.id, { displayState: 'settled', internalSubstate: 'merged', autoAdvance: false,
      changedFiles: stats.changedFiles, addedLines: stats.totalAdded, removedLines: stats.totalRemoved,
      verifyStatus: 'passed', verifySummary: saved.verification, reviewVerdict: saved.review?.verdict || '', lastError: '' });
    appendThreadEvent(parent.id, { kind: 'system_notice', content: '已整组合入 ' + branch + '（' + sha.slice(0, 10) + '）',
      payload: { planEventId: ctx.plan.id, delivery: { sha, branch, verified: true } }, resolved: true });
  });
  // Nothing below is allowed to undo delivery or request a second commit.
  // Only remove a checkout whose exact pre-delivery fingerprint still matches.
  const warnings = new Set();
  for (const member of members) {
    try {
      releaseWorktreePort(member.id);
      disposeThreadTerminal(member.id);
      const revision = saved.sourceRevisions?.[member.id];
      if (!revision || member.state !== 'merged') continue;
      const cleaned = await cleanupGroupSource(member.id, saved.head, revision);
      if (!cleaned.removed) warnings.add(cleaned.reason || '已保留成员工作树，请检查。');
    } catch {
      warnings.add('成员工作树未能安全清理，请在设置中检查。');
    }
  }
  const warning = await retire(saved);
  if (warning) warnings.add(warning);
  if (warnings.size) storeReceipt(ctx, { ...ctx.saved, warning: '已合入。' + [...warnings].join(' ') });
}

async function groupAction(id, action, revision, { confirmed, seenEvidenceId, jobId } = {}) {
  const parent = getThread(id);
  try {
    await runGroupJob(id, action, async signal => {
      const ctx = groupContext(id);
      await reconcile(ctx);
      if (ctx.saved?.sha) throw new Error('已整组合入，请勿重复提交。');
      if (action === 'build') return build(ctx, signal);
      if (!revision || ctx.saved?.revision !== revision) throw new Error(staleMessage);
      if (action === 'merge' && confirmed !== true) throw new Error('需要用户明确确认整组合入。');
      if (action === 'merge' && seenEvidenceId !== undefined && seenEvidenceId !== evidenceId(ctx.saved)) {
        throw new Error('验收结果已变化，请重新核对并确认合入。');
      }
      // Invalidate the previous pass even when Stop wins the race with
      // the first Git read. Unsupported patches should still allow manual review.
      if (action === 'verify') storeReceipt(ctx, { ...ctx.saved, verification: null });
      let state, candidate;
      try {
        state = await checkCurrent(ctx, ctx.saved.signature, signal);
        candidate = await loadCandidate(ctx.saved);
        signal.throwIfAborted();
      } catch (error) {
        if (action === 'review' && signal.aborted && ctx.saved.reviewable !== false && recordMatches(ctx, revision)) {
          storeReceipt(ctx, { ...ctx.saved, reviewPending: true });
        }
        throw error;
      }
      if (action === 'verify') return verify(ctx, candidate, state.config, signal);
      if (action === 'review') return review(ctx, candidate, signal);
      return merge(ctx, candidate, state, signal);
    }, jobId);
  } finally {
    if (parent) notify(parent);
  }
  return inspectGroup(id);
}

module.exports = {
  inspectGroup, releaseGroupForDeletion, stopGroupCheck,
  buildGroup: id => groupAction(id, 'build'),
  verifyGroup: (id, revision, jobId) => groupAction(id, 'verify', revision, { jobId }),
  reviewGroup: (id, revision, jobId) => groupAction(id, 'review', revision, { jobId }),
  mergeGroup: (id, revision, confirmed, seenEvidenceId) => groupAction(id, 'merge', revision, { confirmed, seenEvidenceId }),
};
