'use strict';

const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { backgroundProcesses } = require('../terminal/index.cjs');

// Only interactive plan roots and their own workers participate. Standalone
// workers and automatic integrations keep their own rules.
function isManualPlan(threadId) {
  return Boolean(threadId && getStudioDatabase().db.prepare(`
    SELECT 1 FROM weave_team_thread_events
    WHERE thread_id = ? AND kind = 'user_message' AND json_valid(payload_json)
      AND json_extract(payload_json, '$.launchMode') = 'plan' LIMIT 1
  `).get(threadId)) && !getStudioDatabase().db.prepare('SELECT 1 FROM weave_team_collaboration_rooms WHERE root_thread_id = ?').get(threadId);
}

// Settings may reveal all managed directories. A retired directory can
// be explicitly discarded, but never applied a second time.
function groupWorktreePolicy(id) {
  if (id?.startsWith('team-integration-')) {
    return getStudioDatabase().getManagedWorktree(id)?.status === 'finished' ? 'retained' : 'locked';
  }
  if (!id?.startsWith('team-thread-')) return '';
  if (backgroundProcesses.active(id.slice('team-thread-'.length))) return 'locked';
  if (getStudioDatabase().db.prepare(`SELECT 1 FROM weave_team_threads t
    JOIN weave_team_collaboration_rooms r ON r.root_thread_id = COALESCE(t.parent_thread_id, t.id)
    WHERE t.worktree_id = ?`).get(id)) return 'locked';
  const owner = getStudioDatabase().db.prepare(`
    SELECT t.parent_thread_id AS root, p.internal_substate AS state
    FROM weave_team_threads t JOIN weave_team_threads p ON p.id = t.parent_thread_id WHERE t.id = ?
  `).get(id.slice('team-thread-'.length));
  if (owner?.root) {
    const delivery = require('./team-delivery-batch.cjs');
    const grant = delivery.origin({ id: owner.root });
    if (grant && delivery.active(grant.roomId) === grant.batchId) return 'locked';
    if (grant && owner.state === 'merged') return 'retained';
  }
  if (!isManualPlan(owner?.root)) return '';
  return owner.state === 'merged' && !groupBusy(owner.root) ? 'retained' : 'locked';
}

const jobs = new Map();
function groupBusy(id) { return jobs.get(id)?.action || ''; }

// Pass a freshly read row, or an id when a caller may hold a stale snapshot.
// A retired seat still owns its history, but never another write or tool call.
function assertActiveMember(thread) {
  const state = typeof thread === 'string'
    ? getStudioDatabase().db.prepare('SELECT internal_substate FROM weave_team_threads WHERE id = ?').get(thread)?.internal_substate
    : thread?.internalSubstate ?? thread?.internal_substate;
  if (state === 'removed') throw new Error('该成员已从工作空间移除，只能查看历史记录。');
}

function assertGroupEditable(thread) {
  assertActiveMember(thread);
  const rootId = thread.parentThreadId || thread.id;
  if (groupBusy(rootId) === 'merge') throw new Error('正在合入整组变更，请等待合入结束。');
  if (thread.groupMerged) throw new Error('该组变更已合入，请从项目发起新的任务。');
}

function assertThreadTitleEditable(thread) {
  if (thread.roomId && thread.parentThreadId) throw new Error('工作空间成员使用 Bot 名称，不能单独命名。');
}

function groupBusyId(id) { return jobs.get(id)?.jobId || ''; }

// A late Stop from another window must never cancel a newer check, even
// when the exact same candidate and command are being run again.
function stopGroupCheck(rootId, jobId) {
  const job = jobs.get(rootId);
  if (!jobId || job?.jobId !== jobId || job.controller.signal.aborted) return false;
  const message = job.action === 'review' ? '整组初审已停止，请重新初审。' : '整组验证已停止，请重新验证。';
  job.controller.abort(new Error(message));
  return true;
}

async function runGroupJob(rootId, action, fn, requestId) {
  if (jobs.has(rootId)) throw new Error('整组验收已有操作在进行，请等当前操作完成。');
  const controller = new AbortController();
  const cancellable = action === 'verify' || action === 'review';
  const jobId = cancellable ? requestId ?? randomUUID() : '';
  if (cancellable && (typeof jobId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(jobId))) {
    throw new Error('无效的验收操作标识。');
  }
  const { promise: done, resolve } = Promise.withResolvers();
  jobs.set(rootId, { action, controller, jobId, done });
  try {
    return await fn(controller.signal);
  } catch (cause) {
    controller.signal.throwIfAborted();
    throw cause;
  } finally {
    jobs.delete(rootId);
    resolve();
  }
}

function abortGroupJobs() {
  const pending = [...jobs.values()];
  for (const { controller } of pending) controller.abort();
  return Promise.allSettled(pending.map(job => job.done));
}

module.exports = { groupWorktreePolicy, isManualPlan, assertActiveMember, assertGroupEditable, assertThreadTitleEditable,
  groupBusy, groupBusyId, stopGroupCheck, runGroupJob, abortGroupJobs };
