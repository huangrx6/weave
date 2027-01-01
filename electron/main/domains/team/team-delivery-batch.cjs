'use strict';

const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  appendThreadEvent, createThread, getThread, getThreadEvent, listChildThreads, updateThread, updateThreadEvent,
} = require('./team-thread-store.cjs');
const { prepare, normalizeDraft, roomReady, bindingFor, cleanRoomTree, target, digest } = require('./team-delivery-authorization.cjs');
const { inspectGroupPublication } = require('./team-group-git.cjs');
const { git } = require('./team-git.cjs');

// A preview is not a grant. Only the main process knows its complete binding.
// A resolved notice on the room is the persistent request/receipt; its id is
// also the batch id. The dedicated DAG never owns the room's shared checkout.
const previews = new Map();
const boardReaders = new Map();
const starting = new Map();
const publishing = new Set();
const deletingRooms = new Set();
const reconciling = new Map();
const terminal = new Set(['manual', 'cancelled', 'delivered']);
const orchestrator = () => require('./team-thread-orchestrator.cjs');

function read(roomId, batchId) {
  const event = getThreadEvent(batchId);
  const batch = event?.payload.deliveryBatch;
  if (!batch || event.kind !== 'system_notice' || event.threadId !== roomId || batch.roomId !== roomId ||
      batch.batchId !== batchId || getThread(roomId)?.roomId !== roomId) throw new Error('未找到此工作空间的交付批次。');
  return event;
}

function project(batch) {
  // The user may have deleted the completed execution group independently.
  // Retain the room's receipt but never navigate to a missing conversation.
  if (!getThread(batch.threadId)) return { ...batch, threadId: '', tasks: [] };
  const tasks = listChildThreads(batch.threadId).map(t => ({
    threadId: t.id, title: t.title, state: t.displayState, changed: !!t.worktreeId,
    name: batch.roles.find(r => r.id === t.botPresetId)?.name || '未知角色',
  }));
  return { ...batch, tasks };
}

function get(roomId, batchId) {
  const { deliveryBatch, deliveryPatch } = read(roomId, batchId).payload;
  return { ...project(deliveryBatch), ...(deliveryPatch && { patch: deliveryPatch }) };
}

function active(roomId) {
  if (!roomId) return;
  return getStudioDatabase().db.prepare("SELECT id FROM weave_team_thread_events WHERE thread_id=? AND kind='system_notice' AND json_extract(payload_json,'$.deliveryBatch.stage') NOT IN ('manual','cancelled','delivered') LIMIT 1").get(roomId)?.id;
}

function origin(thread) {
  if (!thread || thread.roomId) return;
  const row = getStudioDatabase().db.prepare("SELECT payload_json FROM weave_team_thread_events WHERE thread_id=? AND kind='user_message' AND json_extract(payload_json,'$.automation.batchId') IS NOT NULL LIMIT 1").get(thread.parentThreadId || thread.id);
  return row && JSON.parse(row.payload_json).automation;
}

// Search and old conversation links need both ends of an execution. Join
// once for the listed rooms, without exposing the grant or reading patches
// into JS. A receipt without the request pointer can locate a unique matching
// execution for display only. Grant checks in request() still require it.
function navigationThreads(threads) {
  const rooms = threads.filter(t => t.roomId === t.id && !t.parentThreadId);
  if (!rooms.length || !threads.some(t => t.kind === 'orchestrator' && !t.roomId && !t.parentThreadId)) return threads;
  const rows = getStudioDatabase().db.prepare(`
    SELECT notice.thread_id AS roomId, notice.id AS batchId, request.thread_id AS execution
    FROM weave_team_thread_events notice
    JOIN weave_team_thread_events request ON request.thread_id = json_extract(notice.payload_json, '$.deliveryBatch.threadId')
    WHERE notice.thread_id IN (SELECT value FROM json_each(?)) AND notice.kind = 'system_notice'
      AND request.kind = 'user_message'
      AND (json_type(notice.payload_json, '$.deliveryRequest') IS NULL OR request.id = json_extract(notice.payload_json, '$.deliveryRequest'))
      AND notice.thread_id = json_extract(notice.payload_json, '$.deliveryBatch.roomId')
      AND notice.id = json_extract(notice.payload_json, '$.deliveryBatch.batchId')
      AND json_extract(notice.payload_json, '$.deliveryBatch.requestId') IS json_extract(request.payload_json, '$.automation.requestId')
      AND notice.thread_id = json_extract(request.payload_json, '$.automation.roomId')
      AND notice.id = json_extract(request.payload_json, '$.automation.batchId')
      AND request.thread_id = json_extract(request.payload_json, '$.automation.threadId')
    GROUP BY request.thread_id HAVING count(*) = 1
  `).all(JSON.stringify(rooms.map(t => t.id)));
  if (!rows.length) return threads;
  const byId = new Map(threads.map(t => [t.id, t]));
  const origins = new Map();
  for (const { roomId, batchId, execution } of rows) {
    const root = byId.get(execution);
    if (root?.kind === 'orchestrator' && !root.parentThreadId && !root.roomId &&
        root.workspace === byId.get(roomId)?.workspace) origins.set(execution, { roomId, batchId });
  }
  return threads.map(thread => {
    const id = thread.parentThreadId || thread.id;
    const deliveryOrigin = origins.get(id);
    return deliveryOrigin && !thread.roomId && thread.workspace === byId.get(id).workspace
      ? { ...thread, deliveryOrigin } : thread;
  });
}

function assertEditable(thread, { discarding = false } = {}) {
  if (active(thread?.roomId)) throw new Error('此工作空间正在自动交付，请在任务看板查看或取消本批。');
  const config = origin(thread);
  // Older versions deleted only the source room. Permit explicit disposal of
  // those orphaned records, never a new turn, merge or replay of their grant.
  if (discarding && config?.roomId && config.threadId === (thread.parentThreadId || thread.id) &&
      !getThread(config.roomId) && !getThreadEvent(config.batchId)) return;
  if (config && !terminal.has(read(config.roomId, config.batchId).payload.deliveryBatch.stage)) {
    throw new Error('正在自动交付，不能更改本批执行记录。');
  }
}

// The two-level thread tree stores each delivery DAG as a separate root.
// Check both ends before deleting any copy. A copied title or workspace path
// must never grant ownership of an unrelated root.
function reserveDeletion(room, execution) {
  const roomId = room.id;
  if (deletingRooms.has(roomId) || active(roomId)) throw new Error('工作空间正在删除或交付中。');
  const rows = execution ? [{ id: execution.batchId }] : getStudioDatabase().db.prepare(`SELECT id FROM weave_team_thread_events
    WHERE thread_id=? AND kind='system_notice' AND json_type(payload_json,'$.deliveryBatch')='object'`).all(roomId);
  const roots = [];
  for (const row of rows) {
    const event = read(roomId, row.id);
    const batch = event.payload.deliveryBatch;
    if (execution && (batch.threadId !== execution.threadId || batch.pendingCommit)) {
      throw new Error('请先回到工作空间核对原批次及合入结果。');
    }
    const root = getThread(batch.threadId);
    if (!root) continue; // The execution group may already have been deleted in an older version.
    if (!terminal.has(batch.stage) || publishing.has(row.id) || reconciling.has(row.id) ||
        root.workspace !== room.workspace || root.roomId || root.parentThreadId || root.kind !== 'orchestrator' ||
        request(event).payload.automation.threadId !== root.id || origin(root)?.batchId !== row.id) {
      throw new Error('无法核对自动交付记录，请检查执行和合入状态后再删除。');
    }
    if (!execution) roots.push(root);
  }
  deletingRooms.add(roomId);
  return { roots, release() { deletingRooms.delete(roomId); } };
}

function assertConversation(thread) {
  if (origin(thread)) throw new Error('本批执行记录不能重放，请回到原工作空间重新准备一批。');
  if (thread?.roomId) assertEditable(thread);
}

function notify(batch) {
  orchestrator().emitTeamChange({ workspace: getThread(batch.roomId)?.workspace, kind: 'thread', id: batch.roomId, meta: true });
}

function save(batch, extra = {}) {
  if (terminal.has(batch.stage)) boardReaders.delete(batch.batchId);
  const detail = batch.receipt ? '已合入 ' + batch.branch + '（' + batch.receipt.sha.slice(0, 10) + '）'
    : batch.reason || '在任务看板查看进度';
  updateThreadEvent(batch.batchId, {
    content: '自动交付 · ' + batch.goal.slice(0, 100) + ' · ' + detail,
    payload: { ...extra, deliveryBatch: batch },
  });
  notify(batch);
}

async function preview(roomId, input, owner, boardReader) {
  if (deletingRooms.has(roomId)) throw new Error('工作空间正在删除。');
  const requestId = randomUUID();
  if (active(roomId)) throw new Error('请先处理本空间尚未结束的交付。');
  const snapshot = await prepare(roomId, normalizeDraft(input), requestId, boardReader);
  previews.set(requestId, { ...snapshot, owner, boardReader });
  if (previews.size > 64) previews.delete(previews.keys().next().value);
  return structuredClone(snapshot.preview);
}

function dismiss(roomId, requestId, owner) {
  const saved = previews.get(requestId);
  if (saved && saved.owner === owner && saved.roomId === roomId && !starting.has(requestId)) previews.delete(requestId);
}

async function start(roomId, requestId, owner) {
  if (typeof requestId !== 'string' || !requestId || typeof roomId !== 'string') throw new Error('请重新预检交付。');
  const prior = getStudioDatabase().db.prepare("SELECT id FROM weave_team_thread_events WHERE thread_id=? AND kind='system_notice' AND json_extract(payload_json,'$.deliveryBatch.requestId')=?").get(roomId, requestId);
  if (prior) return get(roomId, prior.id);
  const saved = previews.get(requestId);
  if (!saved || saved.roomId !== roomId || saved.owner !== owner) throw new Error('预览已失效，请重新预检交付。');
  if (starting.has(requestId)) return starting.get(requestId);
  const pending = confirm(saved, requestId);
  starting.set(requestId, pending);
  try {
    return await pending;
  } finally {
    previews.delete(requestId);
    starting.delete(requestId);
  }
}

async function confirm(saved, requestId) {
  const { roomId, draft } = saved;
  const checked = await prepare(roomId, draft, requestId, saved.boardReader);
  if (saved.version !== checked.version) throw new Error('预览内容、Bot 或目标已变化，请重新预检并确认。');
  const batch = getStudioDatabase().transaction(() => {
    if (deletingRooms.has(roomId)) throw new Error('工作空间正在删除。');
    if (active(roomId)) throw new Error('已有未结束的交付批次。');
    const room = roomReady(roomId);
    const batchId = appendThreadEvent(roomId, { kind: 'system_notice', resolved: true }).id;
    const parent = createThread(room.workspace, {
      kind: 'orchestrator', botPresetId: room.botPresetId, title: draft.goal,
      model: room.model, reasoning: room.reasoning, description: checked.prompt,
      acceptanceCriteria: draft.acceptanceCriteria, isolation: 'workspace',
      internalSubstate: 'queued', displayState: 'pending', autoAdvance: true,
    });
    const automation = { ...checked.automation, batchId, threadId: parent.id };
    const initial = appendThreadEvent(parent.id, {
      kind: 'user_message', content: checked.prompt, resolved: true,
      payload: { launchMode: 'autonomous', automation, parentAnswerEventId: null },
    });
    const { materials, ...details } = checked.preview;
    const batch = { ...details, roomId, batchId, threadId: parent.id, stage: 'planning', reason: '' };
    updateThreadEvent(batchId, {
      content: '自动交付 · ' + draft.goal.slice(0, 100) + ' · 在任务看板查看进度',
      payload: { deliveryBatch: batch, deliveryRequest: initial.id, deliveryBinding: digest(automation) },
    });
    return batch;
  });
  if (saved.boardReader) boardReaders.set(batch.batchId, saved.boardReader);
  notify(batch);
  await orchestrator().pumpThreadQueue();
  return get(roomId, batch.batchId);
}

function request(event) {
  const { deliveryBatch: batch, deliveryRequest, deliveryBinding } = event.payload;
  const original = getThreadEvent(deliveryRequest);
  const config = original?.payload.automation;
  if (!config || original.kind !== 'user_message' || original.threadId !== batch.threadId ||
      config.requestId !== batch.requestId || config.batchId !== batch.batchId || config.roomId !== batch.roomId ||
      config.threadId !== batch.threadId || digest(config) !== deliveryBinding) throw new Error('交付请求与原授权不一致。');
  return original;
}

function assertAuthorized(config, thread, writing = false) {
  if (!config?.batchId) return;
  const event = read(config.roomId, config.batchId);
  const batch = event.payload.deliveryBatch;
  const original = request(event);
  if (terminal.has(batch.stage) || ['checking', 'merging'].includes(batch.stage) !== writing ||
      digest(config) !== event.payload.deliveryBinding) throw new Error('本批自动交付授权已结束。');
  const room = roomReady(config.roomId, config.batchId);
  const { goal, scope, acceptanceCriteria, materialIds, boardHandoff } = batch;
  const draft = { goal, scope, acceptanceCriteria, boardHandoff, materialIds };
  const { signature, prompt } = bindingFor(room, draft, boardReaders.get(batch.batchId), batch.batchId);
  const parent = getThread(batch.threadId);
  if (signature !== config.signature || parent?.workspace !== room.workspace || parent.botPresetId !== room.botPresetId ||
      parent.description !== prompt || original.content !== prompt || parent.acceptanceCriteria !== acceptanceCriteria ||
      parent.model !== room.model || parent.reasoning !== room.reasoning || parent.engineId !== 'pi-studio' ||
      parent.permissionMode !== 'full_auto' || parent.executionHostId !== 'local' || !parent.autoAdvance) {
    throw new Error('授权范围、材料、Bot 或验收配置已变化，请重新预检。');
  }
  if (thread?.parentThreadId) {
    const role = config.roles.find(r => r.id === thread.botPresetId);
    if (thread.parentThreadId !== parent.id || !role || thread.model !== role.model || thread.engineId !== 'pi-studio'
        || thread.permissionMode !== 'full_auto' || thread.executionHostId !== 'local' || thread.isolation !== 'worktree') {
      throw new Error('本批执行者或工作树绑定已变化。');
    }
  }
  return batch;
}

function recordDispatch(config) {
  if (!config?.batchId) return;
  const batch = assertAuthorized(config);
  if (batch.boardHandoff) boardReaders.get(batch.batchId)(batch.batchId, true);
}

function advance(config, stage, changes = {}, extra = {}) {
  const batch = assertAuthorized(config);
  if (!batch) return;
  save({ ...batch, stage, ...changes }, extra);
}

function pause(batch, stage, reason) {
  if (terminal.has(batch.stage)) return;
  const parent = getThread(batch.threadId);
  if (parent) {
    for (const t of [parent, ...listChildThreads(parent.id)]) {
      if (t.displayState === 'pending' || (t.id === parent.id && t.displayState !== 'settled')) {
        updateThread(t.id, { displayState: 'needs_you', internalSubstate: stage === 'cancelled' ? 'stopped' : 'interrupted',
          lastError: reason, autoAdvance: false });
      }
    }
  }
  save({ ...batch, stage, reason });
}

function stopped(thread, message) {
  const config = origin(thread);
  if (!config) return;
  const batch = read(config.roomId, config.batchId).payload.deliveryBatch;
  if (terminal.has(batch.stage) || publishing.has(batch.batchId)) return;
  pause(batch, 'manual', message || '自动交付已暂停，请人工检查本批执行记录。');
  const siblings = listChildThreads(batch.threadId).filter(t => t.id !== thread.id && t.displayState === 'running');
  void Promise.allSettled(siblings.map(t => orchestrator().stopThread(t.id)));
}

async function cancel(roomId, batchId) {
  const batch = read(roomId, batchId).payload.deliveryBatch;
  if (terminal.has(batch.stage)) return get(roomId, batchId);
  if (['merging', 'checking'].includes(batch.stage)) {
    save({ ...batch, stage: 'checking', reason: '正在核对交付结果' });
    return reconcile(roomId, batchId);
  }
  // Revoke first, including all queued dependencies, before yielding to abort.
  pause(batch, 'cancelled', '已取消本批自动交付，已有改动保留供检查。');
  await Promise.all([batch.threadId, ...listChildThreads(batch.threadId).map(t => t.id)].map(id => orchestrator().stopThread(id)));
  notify(batch);
  return get(roomId, batchId);
}

async function refreshRoom(batch, sha) {
  const root = getThread(batch.roomId);
  if (!root.worktreeId) return '';
  try {
    if (getStudioDatabase().getManagedWorktree(root.worktreeId)?.baseCommit === sha) {
      await cleanRoomTree(root, sha, batch.branch);
      return '';
    }
    const record = await cleanRoomTree(root, batch.head, batch.branch);
    if (getThread(root.id)?.worktreeId !== record.id) throw new Error();
    await git(record.path, ['merge', '--ff-only', '--no-squash', '--no-autostash', '--no-overwrite-ignore', sha]);
    const current = await target(record.path);
    if (current.head !== sha || current.branch !== record.branchName) throw new Error();
    const changed = getStudioDatabase().db.prepare('UPDATE weave_managed_worktrees SET base_commit=?,updated_at=? WHERE id=? AND base_commit=? AND branch_name=?')
      .run(sha, Date.now(), record.id, batch.head, record.branchName);
    if (!changed.changes) throw new Error();
    updateThread(root.id, { verifyStatus: 'none', verifySummary: {}, reviewVerdict: '', changedFiles: 0, addedLines: 0, removedLines: 0 });
    return '';
  } catch {
    return '工作空间原工作树已保留，请检查其基线和本地改动。';
  }
}

async function reconcile(roomId, batchId) {
  if (deletingRooms.has(roomId)) throw new Error('工作空间正在删除。');
  read(roomId, batchId);
  if (reconciling.has(batchId)) return reconciling.get(batchId);
  const pending = inspectPublication(roomId, batchId);
  reconciling.set(batchId, pending);
  try {
    return await pending;
  } finally {
    reconciling.delete(batchId);
  }
}

async function inspectPublication(roomId, batchId) {
  const event = read(roomId, batchId);
  const { deliveryBatch: batch, deliveryProof: proof } = event.payload;
  const inspectionOnly = batch.stage === 'manual' && batch.pendingCommit && batch.pendingCommit === proof?.preparedSha;
  if (publishing.has(batchId) || (!inspectionOnly && !['merging', 'checking'].includes(batch.stage))) return get(roomId, batchId);
  publishing.add(batchId);
  try {
    const config = request(event).payload.automation;
    const root = getThread(roomId);
    const execution = getThread(batch.threadId);
    if (execution?.workspace !== root.workspace || !proof || proof.requestId !== config.requestId ||
        proof.head !== config.head || proof.branch !== config.branch || proof.receipt.sha !== proof.preparedSha ||
        proof.receipt.review !== 'approved' || !proof.receipt.verified ||
        (await inspectGroupPublication(root.workspace, proof)).status !== 'published') throw new Error();
    const plan = getThreadEvent(proof.planId);
    const integration = getThread(proof.integrationId);
    if (plan?.threadId !== batch.threadId || !plan.resolved || plan.kind !== 'plan_proposal' ||
        plan.payload.automation?.batchId !== batchId || proof.candidate !== batch.candidate ||
        plan.payload.createdThreadIds?.at(-1) !== proof.integrationId || integration?.parentThreadId !== batch.threadId ||
        integration.verifyStatus !== 'passed' || integration.reviewVerdict !== 'approved') throw new Error();
    const reason = inspectionOnly ? '已核实原提交，请人工检查工作空间的基线。' : await refreshRoom(batch, proof.preparedSha);
    getStudioDatabase().transaction(() => {
      for (const id of plan.payload.createdThreadIds) {
        if (getThread(id)?.parentThreadId === batch.threadId) {
          updateThread(id, { displayState: 'settled', internalSubstate: 'merged', lastError: '' });
        }
      }
      updateThread(batch.threadId, { displayState: 'settled', internalSubstate: 'merged', lastError: '',
        verifyStatus: 'passed', verifySummary: integration.verifySummary, reviewVerdict: 'approved',
        changedFiles: proof.receipt.files.length, addedLines: integration.addedLines, removedLines: integration.removedLines });
      const { pendingCommit, ...confirmed } = batch;
      save({ ...confirmed, stage: 'delivered', receipt: proof.receipt, reason });
    });
  } catch {
    const reason = read(roomId, batchId).payload.deliveryWriteIssue;
    pause({ ...batch, pendingCommit: proof?.preparedSha }, 'manual',
      (reason ? reason + ' ' : '') + '无法确认本批合入结果，已停止自动操作。请检查执行记录和目标分支。');
  } finally {
    publishing.delete(batchId);
  }
  return get(roomId, batchId);
}

async function publish(config, proof, write) {
  const { roomId, batchId } = config;
  publishing.add(batchId);
  try {
    // Persist the exact one-parent commit before moving a ref. Recovery may
    // prove the write but is never permitted to perform or retry it.
    advance(config, 'merging', {}, { deliveryProof: proof });
    try { await write(); } catch (error) {
      // A write can fail after the ref moved. Check the proof regardless,
      // and never expose arbitrary Git output, paths or hook stderr.
      const message = String(error?.message || '');
      const issue = /^(?:目标|本地分支|暂存区|本批|授权范围|工作区有未完成)[^\r\n]{1,80}。?$/.test(message)
        ? message : '本地 Git 写入未正常结束。';
      updateThreadEvent(batchId, { payload: { deliveryWriteIssue: issue } });
    }
  } finally {
    publishing.delete(batchId);
  }
  return reconcile(roomId, batchId);
}

function recover() {
  previews.clear();
  boardReaders.clear();
  const rows = getStudioDatabase().db.prepare("SELECT id, thread_id FROM weave_team_thread_events WHERE kind='system_notice' AND json_extract(payload_json,'$.deliveryBatch.stage') NOT IN ('delivered','manual','cancelled')").all();
  for (const row of rows) {
    const batch = read(row.thread_id, row.id).payload.deliveryBatch;
    if (['merging', 'checking'].includes(batch.stage)) {
      pause(batch, 'checking', '正在核对交付结果');
      void reconcile(row.thread_id, row.id).catch(() => {});
    } else pause(batch, 'manual', '上次自动交付被中断，请检查执行记录，重新授权后再开始。');
  }
}

module.exports = { preview, dismiss, start, get, cancel, reconcile, project, active, origin, navigationThreads, assertEditable, assertConversation, assertAuthorized,
  advance, recordDispatch, stopped, notify, publish, recover, reserveDeletion };
