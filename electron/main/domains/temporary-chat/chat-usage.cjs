'use strict';

const { randomUUID } = require('node:crypto');
const { createRequestTrace } = require('../coding/request-trace/index.cjs');
const usage = require('../usage/index.cjs');

function missingCounts({ input, output, cacheRead, cacheWrite, cacheWrite1h }) {
  return ![input, output, cacheRead, cacheWrite, cacheWrite1h].some(value => Number.isFinite(value) && value > 0);
}

// Never use a project session for chat telemetry. Even the first request
// already has a public mapping, created before Durable admits the question.
function createChatMetrics(db, activeTurn = () => undefined) {
  return usage.createMetricsRuntime({
    enabled: usage.isUsageCollectionEnabled(db),
    collectionEnabled: () => usage.isUsageCollectionEnabled(db),
    onRequestCompleted(request) {
      const chat = db.db.prepare('SELECT id FROM weave_temporary_chats WHERE durable_id = ?')
        .get(request.conversationId);
      if (!chat) return;
      const { inserted } = usage.handleCompletedModelRequest({
        ...request, requestId: 'chat:' + request.requestId, conversationId: 'temp:' + chat.id,
        sourceKind: /compact/i.test(request.taskName) ? 'compaction' : 'temporary',
        usageIncomplete: request.usageIncomplete || missingCounts(request),
        // Provider errors can contain the question or private transport details.
        errorMessage: '',
      }, { database: db });
      const turn = activeTurn(chat.id);
      if (!turn || /compact/i.test(request.taskName)) return;
      turn.receiptId = inserted ? 'chat:' + request.requestId : undefined;
      turn.approvals = [];
      writeReceipt(db, turn);
    },
  });
}

// Store only public display names and decisions in the bounded usage ledger.
// Never match the closest timestamp: several speakers can reply in one second.
function writeReceipt(db, turn, call, decision) {
  if (!turn?.receiptId) return;
  try {
    if (!usage.isUsageCollectionEnabled(db)) return;
    const speaker = turn.group?.recipients[turn.group.index] || turn.bot;
    if (call && turn.approvals.length < 100) turn.approvals.push({ tool: call.name, decision });
    db.db.prepare(`UPDATE weave_request_events SET chat_receipt_json=?
      WHERE request_id=? AND conversation_id=? AND source_kind='temporary'`).run(
      JSON.stringify({ speaker: speaker?.name || '普通聊天', skills: turn.skills, approvals: turn.approvals }),
      turn.receiptId, 'temp:' + turn.chatId);
  } catch { /* Observability must never cause a tool or provider retry. */ }
}

// Snapshot only the selector's filtered, tool-free input. No reply, transport
// options or chat history outside that input belongs in the trace or ledger.
function selectionTrace(db, chatId, requestId, model, context, at) {
  try {
    if (db.getExtension('builtin:studio-request-trace')?.enabled === false) return;
    const chat = db.getTemporaryChat(chatId);
    if (!chat?.group) return;
    const trace = createRequestTrace({
      conversationId: 'temp:' + chatId, requestId, createdAt: at,
      model: { provider: model.provider, modelId: model.id },
      messages: [{ role: 'system', content: context.systemPrompt }, ...context.messages],
    });
    return () => {
      if (db.getExtension('builtin:studio-request-trace')?.enabled !== false
        && db.getTemporaryChat(chatId)?.durableId === chat.durableId) {
        db.saveRequestTrace(trace.conversationId, trace);
      }
    };
  } catch { /* Never interrupt selection or metering on a capture failure. */ }
}

// Selection and automatic naming run outside Durable. Keep the usage ledger
// free of message content, even for calls with a separately stored snapshot.
function startAuxiliaryUsage(db, chatId, model, kind, context, peer) {
  if (!usage.isUsageCollectionEnabled(db)) return () => {};
  const at = Date.now();
  const requestId = kind + (peer === 'review' ? ':review:' : ':') + randomUUID();
  const saveTrace = kind === 'discussion' && context ? selectionTrace(db, chatId, requestId, model, context, at) : undefined;
  return (result, done, aborted) => {
    try {
      const { input, output, cacheRead, cacheWrite, cacheWrite1h, cost } = result?.usage || {};
      const finishedAt = Date.now();
      const { inserted } = usage.handleCompletedModelRequest({
        requestId, conversationId: 'temp:' + chatId,
        sourceKind: kind === 'discussion' ? 'temporary' : kind,
        providerId: model.provider, modelId: model.id, api: model.api, at, finishedAt, durationMs: finishedAt - at,
        // The usage dashboard distinguishes a stopped request from a failure
        // by the combination of a settled span and the aborted stop reason.
        status: done || aborted ? 'done' : 'failed',
        stopReason: aborted ? 'aborted' : ['stop', 'error', 'length', 'toolUse', 'aborted'].includes(result?.stopReason)
          ? result.stopReason : 'error',
        input, output, cacheRead, cacheWrite, cacheWrite1h, cost: cost?.total, costFromProvider: cost?.totalFromProvider,
        usageIncomplete: missingCounts(result?.usage || {}),
      }, { database: db });
      if (inserted) saveTrace?.();
    } catch { /* Failure to store telemetry must never cause a paid retry. */ }
  };
}

module.exports = { createChatMetrics, startAuxiliaryUsage, writeReceipt };
