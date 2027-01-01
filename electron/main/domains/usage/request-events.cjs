/**
 * Request Events service:
 * - Resolves request attribution (conversation / temporary chat / subagent / plan / compaction / title)
 * - Settles multi-provider, multi-currency costs via pricing-engine.cjs
 * - Persists to Studio SQLite `request_events` + updates `usage_daily`
 * - Serves paginated, filterable Request Events queries, detail + lazy trace payloads,
 *   per-turn request lookup, CSV/JSON export, and historical cost recalculation.
 */

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  getStudioModelsRuntimeSync,
  loadCachedModelsDevCatalog,
  modelSources,
} = require('../models/index.cjs');
const { METRICS_EXTENSION_ID, getActiveMetricsRuntime } = require('./index.cjs');
const {
  DEFAULT_USD_TO_CNY_RATE,
  normalizeCurrency,
  normalizeFxRate,
  settleRequestEventCost,
} = require('./pricing-engine.cjs');
const { getWindow } = require('../../core/state.cjs');
const { listExternalTurns, readExternalTurn } = require('./external-turns.cjs');

const USAGE_DISPLAY_CURRENCY_KEY = 'studio.usage.displayCurrency';
const USAGE_USD_TO_CNY_RATE_KEY = 'studio.usage.usdToCnyRate';

function readUsageCurrencySettings(db) {
  const displayCurrency = normalizeCurrency(db.getSetting(USAGE_DISPLAY_CURRENCY_KEY, 'USD'), 'USD');
  const usdToCnyRate = normalizeFxRate(db.getSetting(USAGE_USD_TO_CNY_RATE_KEY, DEFAULT_USD_TO_CNY_RATE));
  return { displayCurrency, usdToCnyRate };
}

function saveUsageCurrencySettings(db, patch = {}) {
  const current = readUsageCurrencySettings(db);
  const displayCurrency = patch.displayCurrency !== undefined
    ? normalizeCurrency(patch.displayCurrency, current.displayCurrency)
    : current.displayCurrency;
  const usdToCnyRate = patch.usdToCnyRate !== undefined
    ? normalizeFxRate(patch.usdToCnyRate)
    : current.usdToCnyRate;
  db.setSetting(USAGE_DISPLAY_CURRENCY_KEY, displayCurrency);
  db.setSetting(USAGE_USD_TO_CNY_RATE_KEY, usdToCnyRate);
  return { displayCurrency, usdToCnyRate };
}

function resolveRequestAttribution(db, request = {}) {
  const rawId = String(request.conversationId ?? '').trim();
  const taskName = String(request.taskName || '').toLowerCase();
  const isCompaction = taskName.includes('compact');
  let sourceKind = request.sourceKind || (isCompaction ? 'compaction' : 'conversation');
  let conversationPublicId = '';
  let conversationTitle = '';
  let workspace = '';
  let traceConversationKey = '';

  if (rawId.startsWith('temp:') && ['temporary', 'title', 'compaction'].includes(sourceKind)) {
    // Chat and project stores have independent numeric sequences.
    const chat = db.getTemporaryChat(rawId.slice(5));
    conversationPublicId = rawId;
    // Until a real title exists this field is a prefix of the first prompt.
    // Live titles come from the chat join. Do not copy that prompt into the ledger.
    conversationTitle = ['manual', 'group', 'auto-generated'].includes(chat?.titleSource)
      ? chat.title : '聊天空间';
  } else if (rawId) {
    // 1. Direct Studio conversation
    const direct = db.getConversation(rawId);
    if (direct) {
      conversationPublicId = direct.publicId || direct.id;
      conversationTitle = direct.title || '';
      workspace = direct.workspace || '';
      traceConversationKey = conversationPublicId;
      if (!isCompaction && !request.sourceKind) {
        try {
          const planRun = db.db.prepare(
            'SELECT 1 AS found FROM weave_plan_runs WHERE session_id = ? OR session_id = ? LIMIT 1',
          ).get(direct.id, conversationPublicId);
          if (planRun) sourceKind = 'plan';
        } catch {
          // Best-effort plan detection.
        }
      }
    } else if (/^\d+$/.test(rawId)) {
      // 2. Temporary chat
      try {
        const temp = db.db.prepare(
          'SELECT id, title FROM weave_temporary_chats WHERE durable_id = ? LIMIT 1',
        ).get(Number(rawId));
        if (temp) {
          sourceKind = isCompaction ? 'compaction' : 'temporary';
          conversationPublicId = `temp:${temp.id}`;
          conversationTitle = temp.title || '聊天空间';
          traceConversationKey = conversationPublicId;
        }
      } catch {
        // Ignore if table unavailable in minimal test DBs.
      }

      // 3. Subagent child conversation -> walk durable_conversations.owner_conversation_id
      if (!conversationPublicId) {
        try {
          const hasDurableTable = db.db.prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'weave_durable_conversations'",
          ).get();
          if (hasDurableTable) {
            const owner = db.db.prepare(`
              WITH RECURSIVE owners(id, depth) AS (
                SELECT CAST(? AS INTEGER), 0
                UNION ALL
                SELECT c.owner_conversation_id, owners.depth + 1
                FROM weave_durable_conversations c
                JOIN owners ON c.id = owners.id
                WHERE c.owner_conversation_id IS NOT NULL AND owners.depth < 12
              )
              SELECT o.depth, conv.id, conv.public_id, conv.title, conv.workspace
              FROM owners o
              JOIN weave_conversations conv ON conv.id = CAST(o.id AS TEXT)
              ORDER BY o.depth ASC
              LIMIT 1
            `).get(rawId);
            if (owner) {
              sourceKind = isCompaction ? 'compaction' : (owner.depth > 0 ? 'subagent' : 'conversation');
              conversationPublicId = owner.public_id || owner.id;
              conversationTitle = owner.title || '';
              workspace = owner.workspace || '';
              traceConversationKey = rawId;
            }
          }
        } catch {
          // Best-effort subagent attribution.
        }
      }
    }
  } else if (!request.sourceKind) {
    sourceKind = 'other';
  }

  const taskId = String(request.taskId ?? '').trim();
  const attempt = Number.isSafeInteger(Number(request.attempt)) && Number(request.attempt) > 0
    ? Number(request.attempt)
    : 1;
  // Room selection has its own request ID and no Durable task.
  const traceRequestId = sourceKind === 'temporary' && rawId.startsWith('temp:') && request.requestId?.startsWith('discussion:')
    ? request.requestId : taskId ? `${taskId}:${attempt}` : '';

  return {
    sourceKind,
    conversationId: rawId,
    conversationPublicId,
    conversationTitle,
    workspace,
    traceConversationKey: traceConversationKey || conversationPublicId || rawId,
    traceRequestId,
    durableTaskId: taskId,
    attempt,
  };
}

function resolveCatalogsForPricing() {
  const runtime = getStudioModelsRuntimeSync();
  const modelsDev = loadCachedModelsDevCatalog();
  const official = runtime?.officialCatalog || [];
  return [modelsDev, official].filter((c) => Array.isArray(c) && c.length > 0);
}

function resolveCredentialType(db, providerId) {
  if (!providerId) return '';
  try {
    if (typeof db.readCredential === 'function') {
      return db.readCredential(providerId)?.type || '';
    }
    const row = db.db.prepare('SELECT value FROM weave_credentials WHERE provider_id = ?').get(providerId);
    if (!row?.value) return '';
    const parsed = JSON.parse(row.value);
    return parsed?.type || '';
  } catch {
    return '';
  }
}

function isUsageCollectionEnabled(db) {
  try {
    return db.getExtension(METRICS_EXTENSION_ID)?.enabled !== false;
  } catch {
    // If the opt-out state cannot be read, skip collection without blocking chat.
    return false;
  }
}

function broadcastRequestEventRecorded(payload) {
  try {
    const win = getWindow();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('pi:request-event-recorded', payload);
  } catch {
    // Notification is best-effort.
  }
}

/**
 * Settle cost, attribute source, and persist a completed model request into both
 * `usage_daily` and `request_events` (plus `conversation_metric_requests` when applicable).
 */
function handleCompletedModelRequest(request, options = {}) {
  const db = options.database || getStudioDatabase();
  // The user can disable collection while a request is still in flight.
  // Refuse the entire write, including daily totals, detail and notifications.
  if (!isUsageCollectionEnabled(db)) return { inserted: false };
  const attribution = resolveRequestAttribution(db, request);
  const provider = db.getProvider(request.providerId);
  const modelRow = request.providerId && request.modelId
    ? db.getModel(request.providerId, request.modelId)
    : undefined;
  const allCatalogs = options.allCatalogs || resolveCatalogsForPricing();
  const exactCatalogSources = modelSources(allCatalogs, {
    providerId: request.providerId,
    baseUrl: provider?.baseUrl || '',
    modelId: request.modelId,
  });
  const { usdToCnyRate } = readUsageCurrencySettings(db);
  const credentialType = resolveCredentialType(db, request.providerId);
  const settled = settleRequestEventCost(request, {
    provider,
    modelRow,
    exactCatalogSources,
    allCatalogs,
    credentialType,
    fxRate: usdToCnyRate,
  });

  // Share a single day and workspace between the durable total and its
  // retained detail, including standalone calls with only a start time.
  const startedAt = Number.isFinite(request.at ?? request.startedAt) ? request.at ?? request.startedAt : Date.now();
  const workspace = attribution.workspace || (typeof request.workspace === 'string' ? request.workspace.trim().slice(0, 4096) : '');
  const recordForLegacy = {
    ...request, at: startedAt, workspace,
    cost: settled.costUsd,
  };
  db.recordUsageRequest(recordForLegacy);
  if (attribution.conversationId && db.hasDurableConversation(attribution.conversationId)) {
    db.recordMetricRequest(recordForLegacy);
  }

  const inserted = db.recordRequestEvent({
    requestId: request.requestId,
    startedAt, day: request.day,
    finishedAt: request.finishedAt,
    conversationId: attribution.conversationId,
    conversationPublicId: attribution.conversationPublicId,
    conversationTitle: attribution.conversationTitle,
    workspace,
    sourceKind: attribution.sourceKind,
    providerId: request.providerId,
    modelId: request.modelId,
    api: request.api || modelRow?.api || provider?.api || '',
    reasoning: request.reasoning || '',
    serviceTier: request.serviceTier || '',
    status: request.status,
    stopReason: request.stopReason || '',
    errorMessage: request.errorMessage || '',
    providerResponseId: request.providerResponseId || '',
    tps: request.tps,
    ttftMs: request.ttftMs,
    durationMs: request.durationMs,
    inputTokens: request.input,
    outputTokens: request.output,
    cacheReadTokens: request.cacheRead,
    cacheWriteTokens: request.cacheWrite,
    cacheWrite1hTokens: request.cacheWrite1h,
    usageIncomplete: settled.usageIncomplete,
    costUsd: settled.costUsd,
    costNative: settled.costNative,
    costCurrency: settled.costCurrency,
    fxRateToUsd: settled.fxRateToUsd,
    pricingStatus: settled.pricingStatus,
    costBreakdown: settled.costBreakdown,
    durableTaskId: attribution.durableTaskId,
    attempt: attribution.attempt,
    traceConversationKey: attribution.traceConversationKey,
    traceRequestId: attribution.traceRequestId,
  });

  if (inserted && options.broadcast !== false) {
    broadcastRequestEventRecorded({
      requestId: request.requestId,
      finishedAt: request.finishedAt || Date.now(),
      status: request.status === 'failed' ? 'failed' : 'done',
      conversationPublicId: attribution.conversationPublicId,
    });
  }
  return { inserted, settled, attribution };
}

// Historical drawing calls stay readable in the request ledger.
const BOARD_PHASES = new Set(['sketch', 'check', 'compose', 'final', 'manual']);

function cacheHistoryLookup(db) {
  let known;
  return (providerId, modelId) => {
    known ??= new Set(db.listUsageCacheModels().map(row => JSON.stringify([row.provider_id, row.model_id])));
    return known.has(JSON.stringify([providerId, modelId]));
  };
}

function buildNamingLookup(db, projectIndex = db.usageProjectIndex()) {
  const providers = new Map(db.listProviders().map((entry) => [entry.id, entry.name]));
  const models = new Map(
    db.listModels().map((entry) => [`${entry.providerId}/${entry.modelId}`, entry.name]),
  );
  return {
    providerName: (providerId) => providers.get(providerId) || providerId,
    displayName: (providerId, modelId) => models.get(`${providerId}/${modelId}`) || modelId,
    project(cwd) {
      const workspace = projectIndex.resolve(cwd);
      return { workspace, workspaceName: projectIndex.name(workspace) };
    },
    hasCacheHistory: cacheHistoryLookup(db),
  };
}

function cacheHitRatioForEvent(event, hasCacheHistory) {
  const totalInput = event.inputTokens + event.cacheReadTokens + event.cacheWriteTokens;
  if (totalInput <= 0) return null;
  if (event.cacheReadTokens + event.cacheWriteTokens <= 0 && !hasCacheHistory(event.providerId, event.modelId)) return null;
  return Math.min(1, Math.max(0, event.cacheReadTokens / totalInput));
}

const MIN_TPS_DURATION_MS = 50;
const MIN_DECODE_DURATION_MS = 500;
const BUFFERED_DECODE_RATIO = 0.5;
const BUFFERED_DECODE_TPS_THRESHOLD = 400;
const MAX_REASONABLE_TPS = 2_000;

/**
 * 过滤极短耗时和离群吞吐样本。
 *
 * 历史记录里可能存在两类假峰值：
 * 1. 单包/网关突发返回（decode_ms < 500ms）被极短解码耗时除出假峰值；
 * 2. 思考模型隐式推理或网关攒包：大部分耗时落在首字前（decode_ms / duration_ms < 0.5），
 *    总 output_tokens 却包含首字前产生的推理 token，若除以偏短的尾部解码耗时（如 501ms）
 *    会把速率虚高数倍至数千 tok/s。
 * 两类情况均改按总耗时（outputTokens / durationMs）折算；超出合理上限或总耗时不足 50ms 的样本直接忽略。
 */
function sanitizeTpsSample({ tps, durationMs, ttftMs, outputTokens }) {
  const rawTps = Math.max(0, Number(tps) || 0);
  const dur = Math.max(0, Number(durationMs) || 0);
  if (dur > 0 && dur < MIN_TPS_DURATION_MS) return 0;
  const hasTtft = ttftMs !== null && ttftMs !== undefined && Number.isFinite(Number(ttftMs));
  if (hasTtft && dur > 0) {
    const decodeMs = dur - Math.max(0, Number(ttftMs));
    const decodeRatio = decodeMs / dur;
    const out = Math.max(0, Number(outputTokens) || 0);
    const impliedDecodeTps = decodeMs > 0 && out > 0 ? out / (decodeMs / 1_000) : rawTps;
    const likelyHiddenReasoningOrBuffered =
      decodeMs < MIN_DECODE_DURATION_MS
      || (decodeRatio < BUFFERED_DECODE_RATIO && Math.max(rawTps, impliedDecodeTps) > BUFFERED_DECODE_TPS_THRESHOLD);
    if (likelyHiddenReasoningOrBuffered) {
      if (out <= 0 || dur < MIN_TPS_DURATION_MS) return 0;
      const fallback = out / (dur / 1_000);
      return Number.isFinite(fallback) && fallback <= MAX_REASONABLE_TPS ? fallback : 0;
    }
  }
  return rawTps > 0 && rawTps <= MAX_REASONABLE_TPS ? rawTps : 0;
}

// Snapshot a single submission at settlement. The request drawer intentionally
// merges resumed answers to a question, whereas a reply owns just its attempt.
function readTeamTurnMetrics({ threadId, answerEventId, engineId, managedCli, sessionId, startedAt, durationMs }, options = {}) {
  const db = options.database || getStudioDatabase();
  if (!threadId || !answerEventId || db.getExtension(METRICS_EXTENSION_ID)?.enabled === false) return;
  if (engineId !== 'pi-studio' && !managedCli) {
    // External engines report per execution, without individual request timings.
    const row = db.db.prepare(`
      SELECT total_tokens AS totalTokens, input_tokens AS inputTokens, output_tokens AS outputTokens,
             cache_read_tokens AS cacheReadTokens, cache_write_tokens AS cacheWriteTokens, cost_usd AS costUsd
      FROM weave_external_usage WHERE request_id = ? AND engine_id = ?
    `).get(`external:${threadId}:${answerEventId}`, engineId);
    if (row) return Object.fromEntries(Object.entries(row).filter(([, value]) => Number.isFinite(value)));
    return;
  }

  // Interrupted submissions also own the requests they finished before stopping.
  const session = sessionId || db.teamAnswerSessions(threadId, answerEventId, { doneOnly: false }).get(answerEventId);
  if (!session) return;
  const rows = db.db.prepare(`
    SELECT input_tokens AS inputTokens, output_tokens AS outputTokens, cache_read_tokens AS cacheReadTokens,
           cache_write_tokens AS cacheWriteTokens, duration_ms AS durationMs, ttft_ms AS ttftMs, tps,
           usage_incomplete, cost_usd, pricing_status,
           CASE WHEN json_valid(cost_breakdown_json) THEN json_extract(cost_breakdown_json, '$.referenceCostUsd') END AS reference
    FROM weave_request_events
    WHERE conversation_public_id = ? AND source_kind = 'conversation'
      AND finished_at >= ? AND started_at BETWEEN ? AND ?
  `).all(session, startedAt, startedAt, startedAt + durationMs);
  if (!rows.length) return;

  const tokens = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const tokenKeys = Object.keys(tokens);
  let modelDurationMs = 0, tpsSum = 0, tpsCount = 0, ttftSum = 0, ttftCount = 0;
  let costUsd = 0, referenceCostUsd = 0, priced = true, completeUsage = true;
  for (const row of rows) {
    modelDurationMs += row.durationMs;
    // During streaming a provisional speed can be estimated from character
    // counts. Only retain speeds backed by a completed output token count.
    const tps = row.outputTokens > 0 && !row.usage_incomplete ? sanitizeTpsSample(row) : 0;
    if (tps > 0) { tpsSum += tps; tpsCount++; }
    if (Number.isFinite(row.ttftMs)) { ttftSum += row.ttftMs; ttftCount++; }
    for (const key of tokenKeys) tokens[key] += row[key];
    if (row.usage_incomplete) completeUsage = false;
    if (row.pricing_status === 'unpriced') priced = false;
    costUsd += row.cost_usd;
    referenceCostUsd += row.cost_usd || (Number.isFinite(row.reference) ? row.reference : 0);
  }
  const totalTokens = tokens.inputTokens + tokens.outputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens;
  // A partial sum would look like the cost and usage of the entire answer.
  const costKnown = completeUsage && priced;
  return {
    requestCount: rows.length,
    ...(completeUsage && totalTokens > 0 ? { ...tokens, totalTokens } : {}),
    ...(modelDurationMs > 0 ? { modelDurationMs } : {}),
    ...(tpsCount ? { avgTps: Math.round(tpsSum * 10 / tpsCount) / 10 } : {}),
    ...(ttftCount ? { avgTtftMs: Math.round(ttftSum / ttftCount) } : {}),
    ...(costKnown ? { costUsd } : {}),
    ...(costKnown && referenceCostUsd > costUsd ? { referenceCostUsd } : {}),
  };
}

function formatEventForRenderer(event, naming) {
  const phase = event.sourceKind === 'diagram' ? event.requestId.split(':', 3)[2] : undefined;
  const cleanTps = sanitizeTpsSample({
    tps: event.tps,
    durationMs: event.durationMs,
    ttftMs: event.ttftMs,
    outputTokens: event.outputTokens,
  });
  return {
    requestId: event.requestId,
    ...(event.chatReceipt && { chatReceipt: event.chatReceipt }),
    startedAt: event.startedAt,
    finishedAt: event.finishedAt,
    day: event.day,
    providerId: event.providerId,
    providerName: naming.providerName(event.providerId),
    modelId: event.modelId,
    displayName: naming.displayName(event.providerId, event.modelId),
    api: event.api,
    reasoning: event.reasoning,
    serviceTier: event.serviceTier,
    status: event.status,
    stopReason: event.stopReason,
    outcome: event.outcome,
    errorMessage: event.errorMessage,
    providerResponseId: event.providerResponseId,
    tps: Math.round(cleanTps * 10) / 10,
    ttftMs: event.ttftMs,
    durationMs: event.durationMs,
    inputTokens: event.inputTokens,
    outputTokens: event.outputTokens,
    cacheReadTokens: event.cacheReadTokens,
    cacheWriteTokens: event.cacheWriteTokens,
    cacheWrite1hTokens: event.cacheWrite1hTokens,
    cacheHitRatio: cacheHitRatioForEvent(event, naming.hasCacheHistory),
    usageIncomplete: event.usageIncomplete,
    costUsd: event.costUsd,
    costNative: event.costNative,
    costCurrency: event.costCurrency,
    fxRateToUsd: event.fxRateToUsd,
    pricingStatus: event.pricingStatus,
    costBreakdown: event.costBreakdown,
    conversationPublicId: event.conversationPublicId,
    conversationTitle: event.conversationTitle,
    conversationExists: event.conversationExists,
    ...naming.project(event.workspace),
    sourceKind: event.sourceKind,
    ...(BOARD_PHASES.has(phase) && { boardPhase: phase }),
    ...(event.boardAttempt && { boardAttempt: event.boardAttempt }),
    durableTaskId: event.durableTaskId,
    attempt: event.attempt,
    hasTrace: event.hasTrace,
  };
}

function decodeCursor(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (Number.isFinite(Number(parsed?.finishedAt)) && typeof parsed?.requestId === 'string' && parsed.requestId) {
      return { finishedAt: Number(parsed.finishedAt), requestId: parsed.requestId };
    }
  } catch {
    // Ignore malformed cursors.
  }
  return null;
}

function encodeCursor(cursor) {
  if (!cursor) return null;
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function parseModelKeyFilter(modelKey) {
  if (typeof modelKey !== 'string' || !modelKey || modelKey === '__all__') return {};
  const separator = modelKey.includes('\0') ? '\0' : '/';
  const index = modelKey.indexOf(separator);
  if (index <= 0) return {};
  return {
    providerId: modelKey.slice(0, index),
    modelId: modelKey.slice(index + 1),
  };
}

function queryRequestEventsPage(payload = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const { providerId, modelId } = parseModelKeyFilter(payload.modelKey);
  const rawConversationId = typeof payload.conversationId === 'string' && payload.conversationId !== '__all__'
    ? payload.conversationId.trim()
    : '';
  const includeMembers = payload.includeThreadMembers === true;
  const threadTargets = rawConversationId.startsWith('thread:') && rawConversationId.length > 'thread:'.length
    ? resolveThreadConversationTargets(db, rawConversationId.slice('thread:'.length).trim(), includeMembers)
    : undefined;
  const projectIndex = db.usageProjectIndex();
  const result = db.queryRequestEvents({
    projectIndex,
    query: payload.query,
    providerId: payload.providerId || providerId,
    modelId: payload.modelId || modelId,
    conversationId: threadTargets ? undefined : (rawConversationId || undefined),
    threadTargets,
    workspace: typeof payload.workspace === 'string' && payload.workspace !== 'all' ? payload.workspace : undefined,
    includeRemoved: payload.includeRemoved !== false,
    sourceKind: payload.sourceKind && payload.sourceKind !== 'all' ? payload.sourceKind : undefined,
    outcome: payload.outcome && payload.outcome !== 'all' ? payload.outcome : undefined,
    pricingGroup: payload.pricingGroup && payload.pricingGroup !== 'all' ? payload.pricingGroup : undefined,
    sinceDay: payload.sinceDay,
    untilDay: payload.untilDay,
    lowCacheOnly: Boolean(payload.lowCacheOnly),
    retriesOnly: Boolean(payload.retriesOnly),
    hasTraceOnly: Boolean(payload.hasTraceOnly),
    cursor: decodeCursor(payload.cursor),
    offset: Number.isSafeInteger(Number(payload.offset)) ? Math.max(0, Number(payload.offset)) : 0,
    limit: Number(payload.limit) || 50,
  });
  const naming = buildNamingLookup(db, projectIndex);
  const currency = readUsageCurrencySettings(db);
  return {
    ...(threadTargets && payload.includeExternalTurns === true
      ? listExternalTurns(db.db, threadTargets.threadIds, payload) : {}),
    items: result.items.map((event) => {
      const item = formatEventForRenderer(event, naming);
      if (threadTargets && includeMembers) {
        item.threadId = threadTargets.publicOwners.get(event.conversationPublicId)
          || threadTargets.durableOwners.get(event.conversationId);
      }
      return item;
    }),
    nextCursor: encodeCursor(result.nextCursor),
    totalCount: result.totalCount,
    summary: result.summary,
    collectionEnabled: db.getExtension(METRICS_EXTENSION_ID)?.enabled !== false,
    displayCurrency: currency.displayCurrency,
    usdToCnyRate: currency.usdToCnyRate,
    generatedAt: Date.now(),
  };
}

function readRequestEventDetail({ requestId, includeTrace = false } = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const event = db.getRequestEvent(requestId);
  if (!event) return undefined;
  const naming = buildNamingLookup(db);
  const formatted = formatEventForRenderer(event, naming);
  if (!includeTrace) {
    return { event: formatted };
  }
  let trace;
  if (event.traceConversationKey && event.traceRequestId) {
    trace = db.getRequestTrace(event.traceConversationKey, event.traceRequestId);
  }
  // A room can select several speakers in one second. A timestamp cannot
  // identify a chat request, especially for older rows without a trace key.
  const chat = event.traceConversationKey?.startsWith('temp:') || event.conversationPublicId?.startsWith('temp:');
  if (!trace && !chat && event.traceConversationKey && event.startedAt > 0) {
    trace = db.findMatchingRequestTraceByTime(event.traceConversationKey, event.startedAt);
  }
  let traceUnavailableReason;
  if (!trace) {
    if ((chat && !event.traceRequestId) || event.sourceKind === 'title' || event.sourceKind === 'other' || event.sourceKind === 'diagram') {
      traceUnavailableReason = 'not_captured';
    } else {
      traceUnavailableReason = 'pruned';
    }
  }
  return {
    event: { ...formatted, hasTrace: Boolean(trace) },
    ...(trace ? { trace } : {}),
    ...(traceUnavailableReason ? { traceUnavailableReason } : {}),
  };
}

function listRequestEventFilterOptions(payload = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const projectIndex = db.usageProjectIndex();
  const naming = buildNamingLookup(db, projectIndex);
  const workspace = typeof payload.workspace === 'string' && payload.workspace !== 'all' ? payload.workspace : undefined;
  const includeRemoved = payload.includeRemoved !== false;

  const catalogModels = db.listModels();
  const usedModels = db.listRequestEventModels({ workspace, includeRemoved, projectIndex });
  const usedKeys = new Set(usedModels.map((item) => `${item.providerId}/${item.modelId}`));
  const modelMap = new Map();
  for (const item of catalogModels) {
    const key = `${item.providerId}/${item.modelId}`;
    const inUse = usedKeys.has(key);
    if (!item.enabled && !inUse) continue;
    modelMap.set(key, {
      providerId: item.providerId,
      providerName: naming.providerName(item.providerId),
      modelId: item.modelId,
      displayName: item.name || item.modelId,
      enabled: item.enabled,
      inUse,
    });
  }
  for (const item of usedModels) {
    const key = `${item.providerId}/${item.modelId}`;
    if (modelMap.has(key)) continue;
    modelMap.set(key, {
      providerId: item.providerId,
      providerName: naming.providerName(item.providerId),
      modelId: item.modelId,
      displayName: naming.displayName(item.providerId, item.modelId),
      enabled: false,
      inUse: true,
    });
  }
  const models = [...modelMap.values()].sort((a, b) => (
    Number(b.inUse) - Number(a.inUse)
    || Number(b.enabled) - Number(a.enabled)
    || a.displayName.localeCompare(b.displayName, 'zh-CN')
  ));

  const conversations = db.listRequestEventConversations({
    projectIndex,
    query: payload.conversationQuery,
    workspace,
    includeRemoved,
    limit: 100,
  }).map((item) => ({
    ...item,
    ...naming.project(item.workspace),
  }));

  const projects = projectIndex.projects.filter(project => includeRemoved || !project.removed);
  const currency = readUsageCurrencySettings(db);
  return {
    models,
    conversations,
    projects,
    displayCurrency: currency.displayCurrency,
    usdToCnyRate: currency.usdToCnyRate,
  };
}

function listTurnRequests(payload = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const externalTurn = readExternalTurn(db.db, payload.boardEventId);
  const events = db.listTurnRequestEvents({
    conversationId: payload.conversationId,
    boardEventId: payload.boardEventId,
    taskIds: payload.taskIds,
    fromAt: payload.fromAt,
    toAt: payload.toAt,
    limit: 32,
  });
  const naming = buildNamingLookup(db);
  const currency = readUsageCurrencySettings(db);
  return {
    ...(externalTurn ? { externalTurn } : {}),
    items: events.map((event) => formatEventForRenderer(event, naming)),
    displayCurrency: currency.displayCurrency,
    usdToCnyRate: currency.usdToCnyRate,
  };
}

function recalculateModelCosts({ providerId, modelId, onlyUnpriced = true } = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const provider = db.getProvider(providerId);
  const modelRow = db.getModel(providerId, modelId);
  const allCatalogs = options.allCatalogs || resolveCatalogsForPricing();
  const exactCatalogSources = modelSources(allCatalogs, {
    providerId,
    baseUrl: provider?.baseUrl || '',
    modelId,
  });
  const { usdToCnyRate } = readUsageCurrencySettings(db);
  const credentialType = resolveCredentialType(db, providerId);
  const updatedCount = db.recalculateModelRequestEventCosts({
    providerId,
    modelId,
    onlyUnpriced,
    calculate: (event) => settleRequestEventCost({
      providerId: event.providerId,
      modelId: event.modelId,
      api: event.api,
      serviceTier: event.serviceTier,
      status: event.status,
      input: event.inputTokens,
      output: event.outputTokens,
      cacheRead: event.cacheReadTokens,
      cacheWrite: event.cacheWriteTokens,
      cacheWrite1h: event.cacheWrite1hTokens,
      usageIncomplete: event.usageIncomplete,
      cost: 0,
    }, {
      provider,
      modelRow,
      exactCatalogSources,
      allCatalogs,
      credentialType,
      fxRate: usdToCnyRate,
    }),
  });
  return { updatedCount };
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function serializeRequestEventsExport(items, format = 'csv') {
  if (format === 'json') {
    return JSON.stringify(items, null, 2);
  }
  const headers = [
    'started_at', 'day', 'provider', 'model', 'reasoning', 'source_kind',
    'conversation_title', 'outcome', 'stop_reason', 'tps', 'ttft_ms', 'duration_ms',
    'input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'cache_hit_ratio',
    'output_tokens', 'pricing_status', 'cost_usd', 'cost_native', 'cost_currency', 'request_id',
  ];
  const lines = [headers.join(',')];
  for (const item of items) {
    lines.push([
      new Date(item.startedAt).toISOString(),
      item.day,
      item.providerName,
      item.displayName,
      item.reasoning,
      item.sourceKind,
      item.conversationTitle,
      item.outcome,
      item.stopReason,
      item.tps,
      item.ttftMs ?? '',
      item.durationMs,
      item.inputTokens,
      item.cacheReadTokens,
      item.cacheWriteTokens,
      item.cacheHitRatio === null ? '' : (item.cacheHitRatio * 100).toFixed(2) + '%',
      item.outputTokens,
      item.pricingStatus,
      item.costUsd,
      item.costNative,
      item.costCurrency,
      item.requestId,
    ].map(csvCell).join(','));
  }
  return `\ufeff${lines.join('\n')}`;
}

function resolveThreadConversationTargets(db, threadId, includeMembers = false) {
  const publicOwners = new Map();
  const durableOwners = new Map();
  let primaryConversationId = '';
  const threads = db.db.prepare(`
    SELECT id, durable_conversation_id AS sessionId FROM weave_team_threads
    WHERE id = ? OR (parent_thread_id = ? AND workspace = (
      SELECT workspace FROM weave_team_threads WHERE id = ?
    ))
  `).all(threadId, includeMembers ? threadId : null, threadId);
  // Deleted thread projections can still have historical request records.
  if (!threads.length) threads.push({ id: threadId });

  // "." immediately follows "-" in SQLite's binary collation. This range
  // finds literal "prefix-" branches by index, including ledger records
  // whose conversation was deleted, without treating % or _ as wildcards.
  const sessions = db.db.prepare(`
    SELECT public_id AS publicId, id AS durableId FROM weave_conversations
    WHERE public_id = :prefix OR (public_id >= :prefix || '-' AND public_id < :prefix || '.')
    UNION ALL
    SELECT DISTINCT conversation_public_id, NULL FROM weave_request_events
    WHERE conversation_public_id >= :prefix || '-' AND conversation_public_id < :prefix || '.'
  `);
  const overlapping = db.db.prepare('SELECT id FROM weave_team_threads WHERE id >= ? AND id < ?');
  for (const { id, sessionId } of threads) {
    const prefix = 'team-task-' + id;
    publicOwners.set(prefix, id);
    if (sessionId) {
      const primary = db.getConversation(sessionId);
      publicOwners.set(primary?.publicId || sessionId, id);
      if (primary?.id) durableOwners.set(String(primary.id), id);
      else if (/^\d+$/.test(sessionId)) durableOwners.set(sessionId, id);
      if (id === threadId) primaryConversationId = sessionId;
    }
    // A different thread named "a-b" owns its own branches, even when
    // requesting "a". Do not infer membership from the textual prefix.
    const others = overlapping.all(id + '-', id + '.').map(row => 'team-task-' + row.id);
    for (const { publicId, durableId } of sessions.all({ ':prefix': prefix })) {
      if (others.some(other => publicId === other || publicId.startsWith(other + '-'))) continue;
      publicOwners.set(publicId, id);
      if (durableId != null) {
        durableOwners.set(String(durableId), id);
        if (id === threadId && !primaryConversationId) primaryConversationId = publicId;
      }
    }
  }
  return { publicOwners, durableOwners, threadIds: threads.map(thread => thread.id),
    primaryConversationId: primaryConversationId || 'team-task-' + threadId };
}

function readConversationMetricsSummary(payload = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const rawCid = typeof payload?.conversationId === 'string' ? payload.conversationId.trim() : '';
  const currency = readUsageCurrencySettings(db);
  if (!rawCid) {
    return {
      conversationId: '',
      hasData: false,
      steps: 0,
      compactionCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      cacheHitRatio: null,
      billedCostUsd: 0,
      referenceCostUsd: 0,
      displayCurrency: currency.displayCurrency,
      usdToCnyRate: currency.usdToCnyRate,
      avgTps: 0,
      peakTps: 0,
      latestTps: 0,
      tpsSeries: [],
      modelDurationMs: 0,
      toolDurationMs: 0,
      latestTtftMs: null,
      avgTtftMs: null,
      running: false,
      stage: '空闲',
      recentModel: '',
      recentProvider: '',
      latestContextTokens: 0,
      latestContextAt: null,
      latestTraceStats: null,
      branchCount: 0,
      runningBranches: 0,
      primaryConversationId: '',
    };
  }

  const isChat = rawCid.startsWith('temp:');
  const isThreadScope = rawCid.startsWith('thread:') && rawCid.length > 'thread:'.length;
  let publicId = rawCid;
  let primaryConversationId = rawCid;
  let durableIds = [];
  let externalUsage;
  let rows = [];

  if (isThreadScope) {
    const threadId = rawCid.slice('thread:'.length).trim();
    const targets = resolveThreadConversationTargets(db, threadId);
    // Native external executions only provide turn totals. Keep these separate
    // from managed CLI requests, which are metered by Durable.
    const external = db.db.prepare(`
      SELECT COUNT(*) AS turns,
        CASE WHEN COUNT(u.total_tokens) = COUNT(*) THEN SUM(u.total_tokens) END AS totalTokens
      FROM weave_team_thread_events a JOIN weave_external_usage u
        ON u.request_id = 'external:' || a.thread_id || ':' || a.id
      WHERE a.thread_id = ? AND a.kind = 'agent_turn' AND a.resolved = 1
    `).get(threadId);
    if (external.turns) externalUsage = { ...external };
    publicId = rawCid;
    primaryConversationId = targets.primaryConversationId;
    durableIds = [...targets.durableOwners.keys()];
    const { clauses, params } = db.buildRequestEventsWhere({ threadTargets: targets });
    rows = db.db.prepare(`
      SELECT
        request_id, started_at, finished_at, source_kind, provider_id, model_id,
        status, tps, ttft_ms, duration_ms, usage_incomplete, pricing_status,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        cost_usd, cost_breakdown_json,
        conversation_public_id, trace_conversation_key, trace_request_id
      FROM weave_request_events e
      WHERE ${clauses.join(' AND ')}
      ORDER BY started_at ASC, request_id ASC
    `).all(...params);
  } else {
    const conv = isChat ? undefined : db.getConversation(rawCid);
    const durableId = conv?.id ? String(conv.id) : rawCid;
    publicId = conv?.publicId ? String(conv.publicId) : rawCid;
    primaryConversationId = publicId;
    durableIds = isChat ? [] : [durableId];

    rows = db.db.prepare(`
      SELECT
        request_id, started_at, finished_at, source_kind, provider_id, model_id,
        status, tps, ttft_ms, duration_ms, usage_incomplete, pricing_status,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        cost_usd, cost_breakdown_json,
        conversation_public_id, trace_conversation_key, trace_request_id
      FROM weave_request_events
      WHERE conversation_public_id = ? OR conversation_id = ? OR conversation_id = ?
      ORDER BY started_at ASC, request_id ASC
    `).all(publicId, durableId, rawCid);
  }

  let usageIncomplete = false;
  let costIncomplete = false;
  let steps = 0;
  let compactionCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let cacheEligibleInput = 0;
  const hasCacheHistory = cacheHistoryLookup(db);
  let billedCostUsd = 0;
  let referenceCostUsd = 0;
  let modelDurationMs = 0;
  let tpsSum = 0;
  let tpsCount = 0;
  let peakTps = 0;
  let latestTps = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let latestTtftMs = null;
  let recentModel = '';
  let recentProvider = '';
  let latestContextTokens = 0;
  let latestContextAt = null;
  let latestContextRow = null;
  const seenBranches = new Set();
  const allTpsPoints = [];

  for (const row of rows) {
    if (row.usage_incomplete) usageIncomplete = true;
    if (row.usage_incomplete || row.pricing_status === 'unpriced') costIncomplete = true;
    latestTps = 0;
    latestTtftMs = null;
    if (row.conversation_public_id) seenBranches.add(String(row.conversation_public_id));
    if (row.source_kind === 'compaction') {
      compactionCount += 1;
    } else {
      steps += 1;
    }
    const inp = Math.max(0, Number(row.input_tokens) || 0);
    const out = Math.max(0, Number(row.output_tokens) || 0);
    const cr = Math.max(0, Number(row.cache_read_tokens) || 0);
    const cw = Math.max(0, Number(row.cache_write_tokens) || 0);
    inputTokens += inp;
    outputTokens += out;
    cacheReadTokens += cr;
    cacheWriteTokens += cw;
    if (cr + cw > 0 || (inp > 0 && hasCacheHistory(row.provider_id, row.model_id))) {
      cacheEligibleInput += inp + cr + cw;
    }
    const reqTotal = inp + out + cr + cw;
    if (row.source_kind !== 'compaction' && reqTotal > 0) {
      latestContextTokens = reqTotal;
      latestContextAt = Number(row.finished_at || row.started_at || 0) || null;
      latestContextRow = row;
    }
    const costUsd = Math.max(0, Number(row.cost_usd) || 0);
    billedCostUsd += costUsd;
    let refUsd = costUsd;
    if (refUsd === 0 && typeof row.cost_breakdown_json === 'string' && row.cost_breakdown_json) {
      try {
        const breakdown = JSON.parse(row.cost_breakdown_json);
        if (Number(breakdown?.referenceCostUsd) > 0) {
          refUsd = Number(breakdown.referenceCostUsd);
        }
      } catch {
        // Ignore malformed breakdown json.
      }
    }
    referenceCostUsd += refUsd;
    const dur = Math.max(0, Number(row.duration_ms) || 0);
    modelDurationMs += dur;
    const tps = row.usage_incomplete ? 0 : sanitizeTpsSample({
      tps: row.tps,
      durationMs: dur,
      ttftMs: row.ttft_ms,
      outputTokens: out,
    });
    if (tps > 0) {
      tpsSum += tps;
      tpsCount += 1;
      if (tps > peakTps) peakTps = tps;
      latestTps = tps;
      allTpsPoints.push({
        tps: Math.round(tps * 10) / 10,
        at: Number(row.finished_at || row.started_at || 0),
        modelId: String(row.model_id || ''),
        durationMs: dur,
      });
    }
    if (row.ttft_ms !== null && row.ttft_ms !== undefined && Number.isFinite(Number(row.ttft_ms))) {
      const ttft = Math.max(0, Number(row.ttft_ms));
      ttftSum += ttft;
      ttftCount += 1;
      latestTtftMs = ttft;
    }
    if (row.model_id) recentModel = String(row.model_id);
    if (row.provider_id) recentProvider = String(row.provider_id);
  }

  let latestTraceStats = null;
  if (!isThreadScope && !isChat && latestContextRow) {
    try {
      let trace = null;
      if (latestContextRow.trace_conversation_key && latestContextRow.trace_request_id) {
        trace = db.getRequestTrace(latestContextRow.trace_conversation_key, latestContextRow.trace_request_id);
      }
      if (!trace && latestContextRow.trace_conversation_key && Number(latestContextRow.started_at) > 0) {
        trace = db.findMatchingRequestTraceByTime(
          latestContextRow.trace_conversation_key,
          Number(latestContextRow.started_at),
        );
      }
      if (trace?.stats && typeof trace.stats === 'object') {
        latestTraceStats = trace.stats;
      }
    } catch {
      // Trace lookup is best-effort.
    }
  }

  const runtime = options.metricsRuntime || getActiveMetricsRuntime();
  const liveSnapshots = isChat
    ? [require('../temporary-chat/index.cjs').chatMetricsSnapshot(rawCid.slice(5))].filter(Boolean)
    : runtime?.liveSessionSnapshot
    ? durableIds.map((id) => runtime.liveSessionSnapshot(id)).filter(Boolean)
    : [];
  let sanitizedLiveTps = 0;
  let liveRunning = false;
  let liveSteps = 0;
  let liveToolDurationMs = 0;
  let liveStage = '';
  let runningBranches = 0;
  for (const live of liveSnapshots) {
    if (live.liveDurationMs > 0) modelDurationMs += live.liveDurationMs;
    if (live.liveOutputTokens > 0) outputTokens += live.liveOutputTokens;
    if (live.toolDurationMs > 0) liveToolDurationMs += live.toolDurationMs;
    if (live.running) {
      liveRunning = true;
      runningBranches += 1;
      if (live.liveDurationMs > 0) liveSteps += 1;
      if (live.stage) liveStage = live.stage;
    }
    const candidateTps = sanitizeTpsSample({
      tps: live.liveTps,
      durationMs: live.liveDurationMs,
      ttftMs: live.liveTtftMs,
      outputTokens: live.liveOutputTokens,
    });
    if (candidateTps > 0) {
      sanitizedLiveTps = Math.max(sanitizedLiveTps, candidateTps);
      latestTps = candidateTps;
      if (candidateTps > peakTps) peakTps = candidateTps;
      allTpsPoints.push({
        tps: Math.round(candidateTps * 10) / 10,
        at: Date.now(),
        modelId: live.recentModel || recentModel,
        durationMs: live.liveDurationMs,
        live: true,
      });
    }
    if (live.liveTtftMs !== undefined) {
      latestTtftMs = live.liveTtftMs;
    }
    if (live.running && live.recentModel) recentModel = live.recentModel;
    if (live.running && live.recentProvider) recentProvider = live.recentProvider;
  }

  const totalInput = inputTokens + cacheReadTokens + cacheWriteTokens;
  const totalTokens = totalInput + outputTokens;
  const cacheHitRatio = cacheEligibleInput > 0
    ? Math.min(1, Math.max(0, cacheReadTokens / cacheEligibleInput))
    : null;
  const avgTps = tpsCount > 0 ? tpsSum / tpsCount : sanitizedLiveTps;
  const avgTtftMs = ttftCount > 0 ? ttftSum / ttftCount : latestTtftMs;
  const tpsSeries = allTpsPoints.slice(-20);

  return {
    conversationId: publicId,
    primaryConversationId,
    branchCount: seenBranches.size,
    runningBranches,
    hasData: rows.length > 0 || liveRunning || totalTokens > 0,
    usageIncomplete,
    costIncomplete,
    ...(externalUsage && { externalUsage }),
    steps: steps + liveSteps,
    compactionCount,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    cacheHitRatio,
    billedCostUsd,
    referenceCostUsd,
    displayCurrency: currency.displayCurrency,
    usdToCnyRate: currency.usdToCnyRate,
    avgTps: Math.round(avgTps * 10) / 10,
    peakTps: Math.round(peakTps * 10) / 10,
    latestTps: Math.round(latestTps * 10) / 10,
    tpsSeries,
    modelDurationMs: Math.round(modelDurationMs),
    toolDurationMs: Math.round(liveToolDurationMs),
    latestTtftMs: latestTtftMs === null ? null : Math.round(latestTtftMs),
    avgTtftMs: avgTtftMs === null ? null : Math.round(avgTtftMs),
    running: liveRunning,
    stage: runningBranches > 1
      ? `${runningBranches} 个分支并行生成中`
      : (liveStage || (steps > 0 ? '本轮完成' : '空闲')),
    recentModel,
    recentProvider,
    latestContextTokens,
    latestContextAt,
    latestTraceStats,
  };
}

module.exports = {
  isUsageCollectionEnabled,
  USAGE_DISPLAY_CURRENCY_KEY,
  USAGE_USD_TO_CNY_RATE_KEY,
  handleCompletedModelRequest,
  listRequestEventFilterOptions,
  listTurnRequests,
  queryRequestEventsPage,
  readConversationMetricsSummary,
  readRequestEventDetail,
  readTeamTurnMetrics,
  readUsageCurrencySettings,
  recalculateModelCosts,
  resolveRequestAttribution,
  saveUsageCurrencySettings,
  serializeRequestEventsExport,
};
