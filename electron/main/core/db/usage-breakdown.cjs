'use strict';

const { usageDay } = require('./db-helpers.cjs');

// Daily history survives request pruning. A known provider/model can have
// cold requests with neither cache reads nor writes.
const cacheModels = `
  SELECT DISTINCT provider_id, model_id FROM weave_usage_daily
  WHERE cache_read_tokens > 0 OR cache_write_tokens > 0
`;

// External engines report per execution, not per Durable model request. Never
// replay their thread's cumulative counter, or infer input from a token total.
function insertExternalUsage(db, row) {
  return db.prepare(`
    INSERT OR IGNORE INTO weave_external_usage (
      request_id, day, workspace, engine_id, engine_name, model_id, bot_preset_id, agent_name,
      total_tokens, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(row.requestId, usageDay(undefined, row.at), row.workspace, row.engine, row.engineName,
    row.modelId, row.agent, row.agentName, row.totalTokens, row.input, row.output, row.cacheRead,
    row.cacheWrite, row.costUsd).changes > 0;
}

function readUsageBreakdown(db, { where, params }) {
  // Filter before joining. A session can belong to more than one fork, so
  // only attribute a role when the whole mapping is unambiguous.
  const requests = db.prepare(`
    WITH roles AS (
      SELECT t.durable_conversation_id AS session, MIN(b.id) AS bot, MIN(b.name) AS name
      FROM weave_team_threads t LEFT JOIN weave_team_bots b ON b.id = t.bot_preset_id
      WHERE t.durable_conversation_id <> ''
      GROUP BY t.durable_conversation_id
      HAVING COUNT(DISTINCT b.id) = 1 AND COUNT(b.id) = COUNT(*)
    )
    SELECT e.workspace, e.day, e.provider_id AS provider, e.model_id AS model,
      CASE WHEN e.source_kind = 'subagent' THEN 'subagent' ELSE r.bot END AS agent,
      CASE WHEN e.source_kind = 'subagent' THEN '子智能体' ELSE r.name END AS agentName,
      COUNT(*) AS requests, SUM(e.input_tokens) AS input, SUM(e.output_tokens) AS output,
      SUM(e.cache_read_tokens) AS cacheRead, SUM(e.cache_write_tokens) AS cacheWrite,
      SUM(e.cost_usd) AS cost,
      SUM(CASE WHEN e.cost_currency = 'CNY' THEN e.cost_native ELSE 0 END) AS nativeCny,
      SUM(CASE WHEN e.cost_currency = 'USD' THEN e.cost_usd ELSE 0 END) AS nativeUsd,
      SUM(e.pricing_status = 'plan') AS plans,
      SUM(e.pricing_status = 'free') AS free, SUM(e.pricing_status = 'unpriced') AS unpriced,
      SUM(e.usage_incomplete) AS missingTokens
    FROM (SELECT * FROM weave_request_events ${where}) e
    LEFT JOIN roles r ON r.session = e.conversation_public_id
    GROUP BY e.workspace, e.day, e.provider_id, e.model_id, agent, agentName
  `).all(...params);
  const native = db.prepare(`
    WITH capable AS (${cacheModels})
    SELECT d.workspace, d.day, d.provider_id AS provider, d.model_id AS model,
      d.requests, d.cost, d.input_tokens AS input, d.output_tokens AS output,
      d.cache_read_tokens AS cacheRead, d.cache_write_tokens AS cacheWrite,
      c.model_id IS NOT NULL AS cacheKnown
    FROM (SELECT * FROM weave_usage_daily ${where}) d
    LEFT JOIN capable c USING (provider_id, model_id)
  `).all(...params);
  const external = db.prepare(`
    SELECT workspace, day, engine_id AS engine, engine_name AS engineName, model_id AS model,
      bot_preset_id AS agent, agent_name AS agentName, COUNT(*) AS requests,
      SUM(total_tokens) AS totalTokens, SUM(total_tokens IS NULL) AS missingTokens,
      SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cache_read_tokens) AS cacheRead,
      SUM(cache_write_tokens) AS cacheWrite, SUM(cost_usd) AS cost, SUM(cost_usd IS NULL) AS unpriced,
      SUM(CASE WHEN input_tokens IS NOT NULL AND cache_read_tokens IS NOT NULL
        THEN input_tokens + cache_read_tokens + COALESCE(cache_write_tokens, 0) ELSE 0 END) AS eligibleInput,
      SUM(CASE WHEN input_tokens IS NOT NULL THEN COALESCE(cache_read_tokens, 0) ELSE 0 END) AS eligibleRead
    FROM weave_external_usage ${where}
    GROUP BY workspace, day, engine_id, engine_name, model_id, bot_preset_id, agent_name
  `).all(...params);
  return { native, requests, external };
}

module.exports = { cacheModels, insertExternalUsage, readUsageBreakdown };
