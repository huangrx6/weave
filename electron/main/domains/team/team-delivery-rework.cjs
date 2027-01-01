'use strict';

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getTeamSettings } = require('./team-store.cjs');
const {
  appendThreadEvent, deleteBlackboardEntry, getThread, getThreadEvent, latestTurnEvent,
  listBlackboardEntries, listThreadEvents, updateThread, updateThreadEvent,
} = require('./team-thread-store.cjs');
const batches = require('./team-delivery-batch.cjs');

// An integration verdict can identify approved task keys, never create a new
// assignment or change an assignee. Recompute all transitive consumers, even
// for plans that were supplied in reverse dependency order.
function affectedIds(plan, keys) {
  const { nodes, createdThreadIds } = plan.payload;
  const affected = new Set(keys);
  const approved = new Set(nodes.slice(0, -1).map(node => node.key));
  if (!keys.length || affected.size !== keys.length || keys.some(key => !approved.has(key))) {
    throw new Error('项目经理未指明有效的原分工，已暂停自动交付。');
  }
  const consumers = new Map();
  for (const node of nodes) {
    for (const key of node.dependsOnKeys) {
      if (!consumers.has(key)) consumers.set(key, []);
      consumers.get(key).push(node.key);
    }
  }
  // Set iteration visits newly added keys once, including shared downstream tasks.
  for (const key of affected) {
    for (const consumer of consumers.get(key) || []) affected.add(consumer);
  }
  return createdThreadIds.filter((_, i) => affected.has(nodes[i].key));
}

function queueRework(thread, automation, keys, reason, signal) {
  const { config, integration } = automation;
  if (!config.batchId || !config.reworkLimit) return false;
  return getStudioDatabase().transaction(() => {
    signal.throwIfAborted();
    const batch = batches.assertAuthorized(config, getThread(thread.id));
    const plan = getThreadEvent(automation.plan.id);
    const parent = getThread(thread.parentThreadId);
    const turn = latestTurnEvent(thread.id, 'agent_turn');
    if (parent?.internalSubstate !== 'orchestrating' || parent.id !== config.threadId ||
        plan?.threadId !== parent.id || !turn?.resolved || turn.payload.deliveryReworked ||
        batch.stage !== (integration ? 'integrating' : 'executing') ||
        listThreadEvents(thread.id).some(e => !e.resolved && ['permission_request', 'escalation', 'plan_proposal'].includes(e.kind))) {
      return false;
    }
    const history = batch.reworks || [];
    const limit = Math.min(2, config.reworkLimit, getTeamSettings().maxAutoRelays);
    if (history.length >= limit) throw new Error('已达到本批自动退回上限（' + limit + ' 次），请人工检查。' + reason);
    // A malformed reply failed before settlement, so its consumers are
    // already waiting. Only that one producer needs to be queued again.
    const ids = new Set(keys ? affectedIds(plan, keys) : [thread.id]);
    const tasks = Array.from(ids, id => getThread(id));
    for (const task of tasks) {
      batches.assertAuthorized(config, task);
      if (!task || task.parentThreadId !== parent.id ||
          task.displayState !== (task.id === thread.id ? 'running' : 'ready')) return false;
    }
    const titles = tasks.filter(t => !keys || t.id !== thread.id).map(t => t.title);
    // A malformed response can arrive while another member is still
    // correcting a rejected delivery. Preserve the other members' scopes
    // and feedback without using those reasons for unrelated tasks.
    const rounds = keys ? {} : { ...plan.payload.retryRounds };
    const round = history.length + 1;
    for (const id of ids) rounds[id] = [...(rounds[id] || []), round];
    updateThreadEvent(turn.id, { payload: { deliveryReworked: true } });
    updateThreadEvent(plan.id, { payload: {
      retryRounds: rounds, ...(integration ? { integrationStarted: false } : {}),
    } });
    for (const entry of listBlackboardEntries(parent.id)) {
      if (ids.has(entry.producerThreadId)) deleteBlackboardEntry(parent.id, entry.key);
    }
    for (const task of tasks) {
      updateThread(task.id, {
        displayState: 'pending', internalSubstate: task.dependsOnIds.some(id => ids.has(id)) ? 'waiting_deps' : 'queued',
        resultEnvelope: null, reviewVerdict: '', verifyStatus: 'none', verifySummary: {},
        engineSessionId: '', durableConversationId: '', lastError: '',
      });
    }
    appendThreadEvent(parent.id, {
      kind: 'system_notice', resolved: true,
      content: '第 ' + round + ' 次自动退回 · ' + titles.join('、') + '\n' + reason,
      payload: { planEventId: plan.id, answerEventId: plan.payload.answerEventId, rejectedAnswerId: turn.id },
    });
    batches.advance(config, 'executing', { reworks: [...history, { titles, reason }] });
    return true;
  });
}

function returnRejected(thread, automation, result, signal) {
  if (!automation.integration || result?.data?.ready !== false || !automation.config.batchId) return false;
  const keys = result.data.returnKeys ?? (automation.sources.length === 1 ? [automation.plan.payload.nodes[0].key] : []);
  if (!Array.isArray(keys)) throw new Error('退回任务列表无效，请人工检查。');
  const reason = typeof result.summary === 'string' && result.summary.trim().slice(0, 2000);
  if (!reason) throw new Error('项目经理没有给出修改意见，请人工检查。');
  return queueRework(thread, automation, keys, reason, signal);
}

module.exports = { returnRejected, queueRework };
