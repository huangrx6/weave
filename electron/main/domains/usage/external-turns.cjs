'use strict';

const { redactString } = require('../logs/index.cjs');

// The external ledger belongs to one exact answer. It can predate turnMetrics,
// and interrupted runs can have an answer without any usage row at all.
const projection = `
  SELECT a.id AS eventId, a.thread_id AS threadId,
    COALESCE(NULLIF(json_extract(a.payload_json, '$.engineId'), ''), u.engine_id, t.engine_id) AS engineId,
    COALESCE(NULLIF(u.model_id, ''), json_extract(a.payload_json, '$.model')) AS model,
    COALESCE(json_extract(a.payload_json, '$.startedAt'), a.created_at) AS at,
    json_extract(a.payload_json, '$.durationMs') AS durationMs,
    CASE WHEN json_extract(a.payload_json, '$.stopped') OR json_extract(a.payload_json, '$.interrupted')
              OR json_extract(a.payload_json, '$.cancelled') THEN 'aborted'
         WHEN json_extract(a.payload_json, '$.error') THEN 'failed' ELSE 'done' END AS outcome,
    json_extract(a.payload_json, '$.codexUsage.scope') AS scope,
    json_extract(a.payload_json, '$.codexUsage.protocol') AS protocol,
    CASE WHEN json_type(a.payload_json, '$.turnMetrics') = 'object'
         THEN json_extract(a.payload_json, '$.turnMetrics') END AS snapshot,
    json_extract(a.payload_json, '$.tokens') AS legacyTokens,
    json_extract(a.payload_json, '$.costUsd') AS legacyCost,
    u.total_tokens AS totalTokens, u.input_tokens AS inputTokens, u.output_tokens AS outputTokens,
    u.cache_read_tokens AS cacheReadTokens, u.cache_write_tokens AS cacheWriteTokens, u.cost_usd AS costUsd
  FROM weave_team_thread_events a
  JOIN weave_team_threads t ON t.id = a.thread_id
  LEFT JOIN weave_external_usage u ON u.request_id = 'external:' || a.thread_id || ':' || a.id
    AND u.engine_id = COALESCE(NULLIF(json_extract(a.payload_json, '$.engineId'), ''), u.engine_id)
  WHERE a.kind = 'agent_turn' AND a.resolved = 1 AND json_valid(a.payload_json)
`;

function toTurn(row) {
  const { eventId, threadId, engineId, model, at, durationMs, outcome } = row;
  const turn = { eventId, threadId, engineId, at, outcome, metrics: {} };
  if (typeof model === 'string' && model) turn.model = model;
  if (Number.isFinite(durationMs) && durationMs >= 0) turn.durationMs = durationMs;
  // Historical rows retain the original transport even after an engine is rebound.
  if (row.protocol === 'stream-json' || row.protocol === 'acp') turn.protocol = row.protocol;
  if (row.scope === 'unavailable' || row.scope === 'turn') turn.scope = row.scope;
  if (turn.scope === 'unavailable') return turn;
  const snapshot = typeof row.snapshot === 'string' && row.snapshot.startsWith('{') ? JSON.parse(row.snapshot) : {};
  for (const key of ['totalTokens', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningOutputTokens', 'costUsd']) {
    const value = snapshot[key] ?? row[key];
    if (Number.isFinite(value) && value >= 0) turn.metrics[key] = value;
  }
  // Legacy payloads used zero as a placeholder whenever the CLI omitted a value.
  if (Number.isSafeInteger(row.legacyTokens) && row.legacyTokens > 0) turn.metrics.totalTokens ??= row.legacyTokens;
  if (Number.isFinite(row.legacyCost) && row.legacyCost > 0) turn.metrics.costUsd ??= row.legacyCost;
  return turn;
}

function listExternalTurns(db, threadIds, { query, outcome, offset, limit }) {
  const needle = typeof query === 'string' ? query.trim() : '';
  const status = outcome && outcome !== 'all' ? outcome : '';
  const size = Number.isSafeInteger(limit) ? Math.max(1, Math.min(200, limit)) : 50;
  const skip = Number.isSafeInteger(offset) ? Math.max(0, offset) : 0;
  // Reuse the same bounded set of owners as the model request list. Filtering
  // and paging are independent so turns never inflate the request count.
  const rows = db.prepare(`
    WITH candidates AS (${projection} AND a.thread_id IN (SELECT value FROM json_each(?))),
    matches AS MATERIALIZED (
      SELECT * FROM candidates WHERE engineId NOT IN ('pi-studio', '')
        AND (? = '' OR outcome = ?)
        AND (? = '' OR instr(lower(engineId || ' ' || COALESCE(model, '') || ' ' || eventId), lower(?)) > 0)
    )
    SELECT * FROM (SELECT COUNT(*) AS count FROM matches)
    LEFT JOIN (SELECT * FROM matches ORDER BY at DESC, eventId DESC LIMIT ? OFFSET ?) ON 1
    ORDER BY at DESC, eventId DESC
  `).all(JSON.stringify(threadIds), status, status, needle, needle, size, skip);
  return { externalTurns: rows.filter(row => row.eventId).map(toTurn), externalTotalCount: rows[0].count };
}

function readExternalTurn(db, eventId) {
  if (typeof eventId !== 'string' || !eventId) return;
  const row = db.prepare(projection + ' AND a.id = ?').get(eventId);
  if (!row?.engineId || row.engineId === 'pi-studio') return;
  const turn = toTurn(row);
  // Only expose bounded, public tool labels. Never serialize a transcript,
  // command arguments, patches, credentials or raw model messages here.
  const detail = db.prepare(`
    SELECT CASE WHEN json_type(payload_json, '$.toolCalls') = 'array'
             THEN json_extract(payload_json, '$.toolCalls') END AS calls,
           CASE WHEN json_extract(payload_json, '$.error') AND NOT COALESCE(json_extract(payload_json, '$.hasAnswer'), 0)
             THEN substr(content, 1, 500) END AS error
    FROM weave_team_thread_events WHERE id = ?
  `).get(eventId);
  if (detail.error) turn.errorMessage = redactString(detail.error);
  if (typeof detail.calls === 'string' && detail.calls.startsWith('[')) {
    const calls = JSON.parse(detail.calls);
    turn.tools = calls.slice(-120).filter(call => typeof call?.name === 'string').map(call => ({
      name: redactString(call.name.slice(0, 100)),
      summary: typeof call.summary === 'string' ? redactString(call.summary.slice(0, 140)) : '',
      ...(Number.isSafeInteger(call.exitCode) ? { exitCode: call.exitCode } : {}),
      ...(Number.isSafeInteger(call.durationMs) && call.durationMs >= 0 ? { durationMs: call.durationMs } : {}),
      status: ['completed', 'failed'].includes(call.status) ? call.status : 'unknown',
    }));
  }
  return turn;
}

module.exports = { listExternalTurns, readExternalTurn };
