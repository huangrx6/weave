const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  handleCompletedModelRequest,
  listRequestEventFilterOptions,
  listTurnRequests,
  queryRequestEventsPage,
  readConversationMetricsSummary,
  readRequestEventDetail,
  readTeamTurnMetrics,
  recalculateModelCosts,
  serializeRequestEventsExport,
} = require('../../electron/main/domains/usage/request-events.cjs');

function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-req-events-'));
  const file = path.join(dir, 'pi-studio.sqlite');
  const db = new StudioDatabase(file);
  return {
    db,
    cleanup: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('historical board redraw stays on its answer and branch, bills once and never borrows the next turn trace', () => {
  const { db, cleanup } = createTempDb();
  try {
    const options = { database: db, broadcast: false, allCatalogs: [] };
    const workspace = '/tmp/board-requests';
    const conv = db.insertConversation({ id: '42', publicId: 'team-task-draw-branch-old', workspace, kind: 'durable' });
    const at = Date.now();
    const common = { providerId: 'test', modelId: 'm', at, finishedAt: at + 400, durationMs: 400 };
    db.saveRequestTrace(conv.publicId, { id: '2:1', requestId: '2:1', taskId: '2', attempt: 1,
      conversationId: conv.publicId, createdAt: at, messages: [], stats: {}, tools: [] });
    handleCompletedModelRequest({ ...common, requestId: 'next', conversationId: '42', taskId: '2', status: 'done' }, options);
    const redraw = { ...common, conversationId: conv.publicId, conversationPublicId: conv.publicId, workspace,
      sourceKind: 'other', requestId: 'board-diagram:old:first', inputTokens: 201, outputTokens: 90 };
    db.recordUsageRequest({ ...redraw, input: 201, output: 90 });
    assert.equal(db.recordRequestEvent(redraw), true);
    assert.equal(db.recordRequestEvent(redraw), false);
    assert.equal(db.usageTotals({ workspace }).requests, 2);
    const filter = { conversationId: 'thread:draw' };
    assert.equal(queryRequestEventsPage(filter, options).totalCount, 2);
    const turn = { conversationId: conv.publicId, fromAt: at, toAt: at + 400 };
    assert.deepEqual(listTurnRequests({ ...turn, boardEventId: 'next' }, options).items.map(i => i.requestId), ['next']);
    assert.equal(listTurnRequests({ conversationId: '', boardEventId: '*' }, options).items.length, 0);
    const [event] = listTurnRequests({ conversationId: 'team-task-draw-branch-new', boardEventId: 'old' }, options).items;
    assert.equal(event.sourceKind, 'diagram');
    assert.equal(event.conversationPublicId, conv.publicId);
    assert.equal(event.requestId, queryRequestEventsPage({ ...filter, sourceKind: 'diagram' }, options).items[0].requestId);
    const detail = readRequestEventDetail({ requestId: event.requestId, includeTrace: true }, options);
    assert.equal(detail.trace, undefined);
    assert.equal(detail.traceUnavailableReason, 'not_captured');
  } finally {
    cleanup();
  }
});

test('a board answer resolves its own live or finished submission across forks, tools and worktree changes', t => {
  const { db, cleanup } = createTempDb();
  t.after(cleanup);
  const options = { database: db, broadcast: false, allCatalogs: [] };
  const at = Date.now() - 120_000;
  const workspace = '/tmp/turn-requests';
  const thread = { id: 'board', workspace, title: 'Test' };
  db.upsertWorkspace({ cwd: workspace });
  db.db.prepare(`INSERT INTO weave_team_threads(id, seq_no, workspace, title, created_at, updated_at)
    VALUES ('board', 1, ?, 'Test', ?, ?)`).run(workspace, at, at);
  db.db.exec('CREATE TABLE weave_durable_submissions (conversation_id INTEGER, request_id TEXT, status TEXT)');
  const insert = db.db.prepare(`INSERT INTO weave_team_thread_events
    (id, thread_id, turn_no, kind, payload_json, created_at) VALUES (?, 'board', ?, 'agent_turn', ?, ?)`);
  insert.run('first', 1, JSON.stringify({ startedAt: at, durationMs: 50 }), at + 1);
  insert.run('second', 2, JSON.stringify({ startedAt: at + 60 }), at + 61);
  insert.run('parallel', 3, '{}', at + 75);
  insert.run('next', 4, '{}', at + 110_000);
  insert.run('orphan', 5, '{}', at + 115_000);
  const head = 'team-task-board-branch-first';
  db.insertConversation({ id: '42', publicId: head, workspace, kind: 'durable' });
  db.insertConversation({ id: '43', publicId: 'team-task-board-ctx-new', workspace, kind: 'durable' });
  db.db.exec(`INSERT INTO weave_durable_submissions VALUES
    (43, 'first', 'done'), (43, 'second', 'placed'), (42, 'parallel', 'done'), (43, 'next', 'done')`);
  assert.equal(db.teamAnswerSessions(thread.id).has('second'), false, 'running answers cannot be resumed as complete');
  const metrics = { providerId: 'test', modelId: 'same-model', status: 'done', durationMs: 1 };
  function main(id, offset, conversationId = '43') {
    handleCompletedModelRequest({ ...metrics, conversationId, requestId: id, taskId: id, at: at + offset,
      finishedAt: at + offset + 1 }, options);
  }
  main('previous', -1);
  main('first-main', 2);
  main('wrong-branch', 100, '42');
  main('pre-tool', 70);
  main('post-tool', 95_000);
  main('after', 110_001);
  const diagram = (answerId, phase, offset) => {
    const row = {
      ...metrics, workspace, conversationId: 'team-task-board', conversationPublicId: 'team-task-board',
      sourceKind: 'other', requestId: 'board-diagram:' + answerId + ':' + phase + ':id-' + offset,
      at: at + offset, finishedAt: at + offset + 1,
    };
    db.recordUsageRequest(row);
    db.recordRequestEvent(row);
  };
  diagram('second', 'sketch', 63);
  diagram('second', 'check', 74);
  diagram('second', 'compose', 95001);
  diagram('second', 'final', 115005);
  diagram('first', 'manual', 88);
  const list = boardEventId => listTurnRequests({ boardEventId, conversationId: head, fromAt: at, toAt: at + 120_000 }, options)
    .items.map(item => item.boardPhase || item.requestId);
  assert.deepEqual(list('first'), ['first-main', 'manual']);
  assert.deepEqual(list('second'), ['sketch', 'pre-tool', 'check', 'post-tool', 'compose', 'final']);
  assert.deepEqual(list('parallel'), ['wrong-branch']);
  assert.deepEqual(list('next'), ['after']);
  assert.deepEqual(list('orphan'), []);
  assert.equal(listTurnRequests({ boardEventId: 'second' }, options).items.length, 6);
  assert.equal(db.usageTotals({ workspace }).requests, 11, 'inspection never bills a second time');

  // The second attempt resumes the same question. Keep requests made before
  // the interruption, even beyond a page, and late drawings for either answer.
  db.db.exec(`UPDATE weave_team_thread_events SET payload_json = json_set(payload_json, '$.userEventId', 'q')
                WHERE id IN ('first', 'second');
              UPDATE weave_durable_submissions SET status = 'failed' WHERE request_id = 'first'`);
  main('between-attempts', 55);
  const batch = Array.from({ length: 35 }, (_, i) => 'before-resume-' + i);
  batch.forEach((id, i) => main(id, i + 3));
  const expected = ['first-main', ...batch, 'sketch', 'pre-tool', 'check', 'manual', 'post-tool', 'compose', 'final'];
  for (const anchor of ['first', 'second']) {
    assert.deepEqual(list(anchor), expected);
    const { items } = listTurnRequests({ boardEventId: anchor }, options);
    assert.equal(items.filter(i => i.boardAttempt === 1).length, 37);
    assert.equal(items.find(i => i.boardPhase === 'manual').boardAttempt, 1);
    assert.equal(items.filter(i => i.boardAttempt === 2).length, 6);
  }
  assert.deepEqual(list('parallel'), ['wrong-branch']);
  const snapshot = (answerEventId, offset, durationMs) => readTeamTurnMetrics({
    threadId: thread.id, answerEventId, engineId: 'pi-studio', startedAt: at + offset, durationMs,
  }, options);
  assert.deepEqual(snapshot('second', 60, 100_000), { requestCount: 2, modelDurationMs: 2 });
  assert.equal(snapshot('first', 0, 50).requestCount, 36);
  assert.equal(snapshot('orphan', 0, 120_000), undefined);
});

test('turn metrics average valid samples only and never attribute concurrent work to this answer', t => {
  const { db, cleanup } = createTempDb();
  t.after(cleanup);
  const at = Date.now() - 30_000;
  const sessionId = 'team-task-member-branch-first';
  const read = () => readTeamTurnMetrics({
    threadId: 'member', answerEventId: 'second', sessionId, engineId: 'pi-studio', startedAt: at, durationMs: 20_000,
  }, { database: db });
  const add = (requestId, fields) => db.recordRequestEvent({
    requestId, conversationPublicId: sessionId, at, durationMs: 1000, pricingStatus: 'provider_reported',
    inputTokens: 30, outputTokens: 8, cacheReadTokens: 10, cacheWriteTokens: 2, tps: 10, ttftMs: 200, ...fields,
  });
  add('compression', { sourceKind: 'compaction' });
  add('subagent', { sourceKind: 'subagent' });
  add('another-member', { conversationPublicId: 'team-task-other' });
  add('before', { at: at - 1 });
  add('after', { at: at + 21_000 });
  assert.equal(read(), undefined);
  add('one', { costUsd: 0.25 });
  add('two', { at: at + 2500, durationMs: 1300, ttftMs: 300, tps: 20, outputTokens: 20,
    pricingStatus: 'plan', costBreakdown: { referenceCostUsd: 0.125 } });
  add('burst', { at: at + 5000, durationMs: 5, ttftMs: null, tps: 5000, pricingStatus: 'free' });
  assert.deepEqual(read(), {
    requestCount: 3, inputTokens: 90, outputTokens: 36, cacheReadTokens: 30, cacheWriteTokens: 6, totalTokens: 162,
    modelDurationMs: 2305, avgTps: 15, avgTtftMs: 250, costUsd: 0.25, referenceCostUsd: 0.375,
  });
  add('estimated', { usageIncomplete: true, tps: 100, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
  assert.equal(read().avgTps, 15);
  assert.equal(read().totalTokens, undefined, 'partial usage cannot be labelled as the total');
  assert.equal(read().costUsd, undefined);
  const { METRICS_EXTENSION_ID } = require('../../electron/main/domains/usage/index.cjs');
  db.upsertExtension({ id: METRICS_EXTENSION_ID, name: 'Studio Metrics', version: '1', scope: 'builtin', source: 'builtin', enabled: false });
  assert.equal(read(), undefined);
});

test('request_events persists, correlates 1:1 with request traces, filters, paginates, and survives conversation deletion', () => {
  const { db, cleanup } = createTempDb();
  try {
    db.upsertWorkspace({ cwd: '/tmp/demo-app', name: 'Demo App' });
    db.upsertProvider({
      id: 'bailian',
      name: '阿里百炼',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      api: 'openai-completions',
      billingMode: 'auto',
      pricingMultiplier: 1,
      pricingCurrency: 'CNY',
    });
    db.upsertModel({
      providerId: 'bailian',
      modelId: 'qwen-max',
      name: 'Qwen Max',
      api: 'openai-completions',
      pricing: {
        billingMode: 'auto',
        currency: 'CNY',
        input: 4,
        output: 12,
        cacheRead: 0.4,
        cacheWrite: 0,
      },
    });
    const conv = db.insertConversation({
      id: '101',
      workspace: '/tmp/demo-app',
      kind: 'durable',
      title: '实现请求事件页面',
    });

    // Save a redacted request trace keyed by taskId:attempt = "42:1"
    db.saveRequestTrace(conv.publicId, {
      id: '42:1',
      requestId: '42:1',
      conversationId: conv.publicId,
      taskId: '42',
      attempt: 1,
      createdAt: 1_760_000_000_000,
      model: { provider: 'bailian', modelId: 'qwen-max' },
      messages: [{ index: 0, role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      tools: [],
      stats: { messageCount: 1, systemChars: 0, userChars: 20, assistantChars: 0, toolResultChars: 0, imageCount: 0, toolCallCount: 0, toolDefinitionCount: 0, estimatedChars: 20 },
      truncated: false,
    });

    // Record 3 requests: success with trace, length-stopped, and failed
    handleCompletedModelRequest({
      requestId: 'span-1',
      at: 1_760_000_000_000,
      finishedAt: 1_760_000_008_000,
      conversationId: '101',
      status: 'done',
      stopReason: 'stop',
      providerId: 'bailian',
      modelId: 'qwen-max',
      api: 'openai-completions',
      reasoning: 'high',
      taskId: '42',
      attempt: 1,
      tps: 150,
      ttftMs: 1200,
      durationMs: 8000,
      input: 100_000,
      output: 10_000,
      cacheRead: 900_000,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    handleCompletedModelRequest({
      requestId: 'span-2',
      at: 1_760_000_010_000,
      finishedAt: 1_760_000_020_000,
      conversationId: '101',
      status: 'done',
      stopReason: 'length',
      providerId: 'bailian',
      modelId: 'unpriced-model',
      api: 'openai-completions',
      taskId: '43',
      attempt: 2,
      tps: 80,
      ttftMs: 500,
      durationMs: 10000,
      input: 20_000,
      output: 4_000,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    handleCompletedModelRequest({
      requestId: 'span-3',
      at: 1_760_000_030_000,
      finishedAt: 1_760_000_032_000,
      conversationId: '101',
      status: 'failed',
      stopReason: 'error',
      errorMessage: '429 rate_limit_exceeded',
      providerId: 'bailian',
      modelId: 'qwen-max',
      taskId: '44',
      attempt: 1,
      tps: 0,
      ttftMs: undefined,
      durationMs: 2000,
      input: 1_000,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    // Page 1 with limit 2
    const page1 = queryRequestEventsPage({ limit: 2 }, { database: db });
    assert.equal(page1.totalCount, 3);
    assert.equal(page1.items.length, 2);
    assert.equal(page1.items[0].requestId, 'span-3');
    assert.equal(page1.items[0].outcome, 'failed');
    assert.equal(page1.items[1].requestId, 'span-2');
    assert.equal(page1.items[1].outcome, 'length');
    assert.equal(page1.items[1].pricingStatus, 'unpriced');
    assert.ok(page1.nextCursor);

    // Page 2 via cursor
    const page2 = queryRequestEventsPage({ limit: 2, cursor: page1.nextCursor }, { database: db });
    assert.equal(page2.items.length, 1);
    assert.equal(page2.items[0].requestId, 'span-1');
    assert.equal(page2.items[0].hasTrace, true);
    assert.equal(page2.items[0].costCurrency, 'CNY');
    assert.equal(page2.items[0].pricingStatus, 'user_override');
    assert.equal(page2.items[0].cacheHitRatio, 0.9);
    assert.equal(page2.nextCursor, null);

    // 1:1 detail + lazy trace read
    const detail = readRequestEventDetail({ requestId: 'span-1', includeTrace: true }, { database: db });
    assert.ok(detail.trace);
    assert.equal(detail.trace.requestId, '42:1');

    // Turn lookup by taskId
    const turn = listTurnRequests({ conversationId: conv.publicId, taskIds: ['42'] }, { database: db });
    assert.equal(turn.items.length, 1);
    assert.equal(turn.items[0].requestId, 'span-1');

    // Filters
    const failedOnly = queryRequestEventsPage({ outcome: 'failed' }, { database: db });
    assert.equal(failedOnly.totalCount, 1);
    const retriesOnly = queryRequestEventsPage({ retriesOnly: true }, { database: db });
    assert.equal(retriesOnly.totalCount, 1);
    assert.equal(retriesOnly.items[0].requestId, 'span-2');
    const filterOpts = listRequestEventFilterOptions({}, { database: db });
    assert.equal(filterOpts.conversations.length, 1);
    assert.equal(filterOpts.conversations[0].requests, 3);

    // Recalculate unpriced model after setting a new custom price
    db.upsertModel({
      providerId: 'bailian',
      modelId: 'unpriced-model',
      name: 'Unpriced Model',
      api: 'openai-completions',
      pricing: { billingMode: 'auto', currency: 'USD', input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    });
    const recalc = recalculateModelCosts({ providerId: 'bailian', modelId: 'unpriced-model', onlyUnpriced: true }, { database: db, allCatalogs: [] });
    assert.equal(recalc.updatedCount, 1);
    const updatedSpan2 = readRequestEventDetail({ requestId: 'span-2' }, { database: db });
    assert.equal(updatedSpan2.event.pricingStatus, 'user_override');
    // 20k * 1/1M + 4k * 2/1M = 0.02 + 0.008 = 0.028
    assert.equal(updatedSpan2.event.costUsd, 0.028);
    assert.equal(db.usageModels({ workspace: conv.workspace }).find(row => row.modelId === 'unpriced-model').cost, 0.028);

    // Conversation metrics summary reads cost_breakdown_json without SQL error
    const summary = readConversationMetricsSummary({ conversationId: conv.publicId }, { database: db });
    assert.equal(summary.hasData, true);
    assert.equal(summary.steps, 3);
    assert.ok(summary.billedCostUsd > 0);
    assert.ok(summary.referenceCostUsd >= summary.billedCostUsd);

    // Offset pagination works cleanly alongside cursor pagination
    const offsetPage2 = queryRequestEventsPage({ limit: 1, offset: 1 }, { database: db });
    assert.equal(offsetPage2.totalCount, 3);
    assert.equal(offsetPage2.items.length, 1);
    assert.equal(offsetPage2.items[0].requestId, 'span-2');
    const offsetPage3 = queryRequestEventsPage({ limit: 1, offset: 2 }, { database: db });
    assert.equal(offsetPage3.items.length, 1);
    assert.equal(offsetPage3.items[0].requestId, 'span-1');
    assert.equal(offsetPage3.nextCursor, null);

    // Export CSV
    const csv = serializeRequestEventsExport(page1.items, 'csv');
    assert.ok(csv.includes('started_at,day,provider'));
    assert.ok(csv.includes('span-3'));

    // Deleting the conversation preserves request_events while marking conversationExists = false
    db.deleteConversation(conv.id);
    const afterDelete = readRequestEventDetail({ requestId: 'span-1' }, { database: db });
    assert.ok(afterDelete);
    assert.equal(afterDelete.event.conversationExists, false);
    assert.equal(afterDelete.event.conversationTitle, '实现请求事件页面');
  } finally {
    cleanup();
  }
});

test('a retained request event prevents double billing after the shorter replay ledger is pruned', t => {
  const { db, cleanup } = createTempDb();
  t.after(cleanup);
  const options = { database: db, allCatalogs: [], broadcast: false };
  const row = { requestId: 'replayed', at: Date.now() - 10000, providerId: 'a', modelId: 'm',
    status: 'done', input: 100, output: 20, cacheRead: 40, cost: 0.2 };
  assert.equal(handleCompletedModelRequest(row, options).inserted, true);
  const original = db.usageTotals();
  assert.equal(original.requests, 1);
  assert.equal(original.cost, 0.2);
  const { USAGE_REQUEST_LEDGER_LIMIT } = require('../../electron/main/core/db/db-helpers.cjs');
  db.db.prepare(`
    WITH RECURSIVE ids(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM ids WHERE i < ?)
    INSERT INTO weave_usage_request_ledger SELECT 'new-' || i, ? + i FROM ids
  `).run(USAGE_REQUEST_LEDGER_LIMIT, row.at);
  db.pruneUsageRequestLedger();
  assert.equal(db.db.prepare('SELECT 1 FROM weave_usage_request_ledger WHERE request_id = ?').get(row.requestId), undefined);
  assert.equal(handleCompletedModelRequest(row, options).inserted, false);
  assert.deepEqual(db.usageTotals(), original);
  assert.equal(queryRequestEventsPage({}, options).totalCount, 1);
  assert.equal(handleCompletedModelRequest({ ...row, requestId: 'different' }, options).inserted, true);
  assert.equal(db.usageTotals().requests, 2);
});

test('repricing keeps pruned requests, provider charges and unattributed daily totals intact', t => {
  const { db, cleanup } = createTempDb();
  t.after(cleanup);
  const model = { providerId: 'one', modelId: 'm' };
  const at = new Date(2026, 9, 30, 12).getTime();
  const workspace = '/tmp/project';
  const save = (requestId, offset, cost, extra) => {
    const row = { ...model, workspace, at: at + offset, requestId, input: 10, output: 2, cost, ...extra };
    db.recordUsageRequest(row);
    db.recordRequestEvent(row);
  };
  save('old', 0, 5);
  save('new', 1, 2, { pricingStatus: 'catalog_inferred' });
  save('reported', 2, 8, { pricingStatus: 'provider_reported' });
  save('other-day', 86_400_000, 1);
  save('unattributed', 3, 0, { workspace: '' });
  save('other-provider', 4, 7, { providerId: 'two' });
  assert.equal(db.pruneRequestEvents({ maxTotal: 5 }), 1);
  assert.equal(db.getRequestEvent('old'), undefined);
  const reprice = (costUsd, onlyUnpriced = false) => db.recalculateModelRequestEventCosts({
    ...model, onlyUnpriced, calculate: () => ({ costUsd, pricingStatus: 'user_override' }),
  });
  assert.equal(reprice(3, true), 3);
  assert.equal(reprice(3, true), 0);
  assert.equal(db.usageTotals({ workspace: '' }).cost, 3);
  assert.deepEqual(db.usageDaily({ workspace }).map(row => row.cost), [5 + 3 + 8 + 7, 3]);
  assert.equal(reprice(0.25), 3);
  assert.equal(reprice(0.25), 3);
  assert.equal(db.getRequestEvent('reported').costUsd, 8);
  assert.deepEqual(db.usageDaily({ workspace }).map(row => row.cost), [5 + 0.25 + 8 + 7, 0.25]);
  assert.equal(db.usageTotals().requests, 6);
  assert.equal(db.usageTotals().totalTokens, 72);
});

test('v61 daily cost repair requires a matching workspace, counts and each token category', t => {
  const { db, cleanup } = createTempDb();
  t.after(cleanup);
  const row = { providerId: 'one', modelId: 'm', at: Date.now(), input: 10, output: 2, cacheRead: 5, cost: 3 };
  for (const workspace of ['complete', 'partial', 'mismatch', '']) {
    db.recordUsageRequest({ ...row, requestId: workspace || 'legacy', workspace });
  }
  db.recordUsageRequest({ ...row, requestId: 'pruned', workspace: 'partial' });
  db.recordRequestEvent({ ...row, requestId: 'complete', workspace: 'complete', costUsd: 1 });
  db.recordRequestEvent({ ...row, requestId: 'partial', workspace: 'partial', costUsd: 1 });
  db.recordRequestEvent({ ...row, requestId: 'mismatch', workspace: 'mismatch', costUsd: 1, cacheRead: 4, cacheWrite: 1 });
  db.recordRequestEvent({ ...row, requestId: 'legacy', workspace: 'elsewhere', costUsd: 1 });
  db.db.exec('DELETE FROM weave_usage_request_ledger');
  for (let i = 0; i < 2; i++) {
    db.migrate(61);
    assert.equal(db.usageTotals({ workspace: 'complete' }).cost, 1);
    assert.equal(db.usageTotals({ workspace: 'partial' }).cost, 6);
    assert.equal(db.usageTotals({ workspace: 'mismatch' }).cost, 3);
    assert.equal(db.usageTotals({ workspace: '' }).cost, 3);
    assert.equal(db.usageTotals({ workspace: 'elsewhere' }).requests, 0);
  }
});

test('a daily cost write failure rolls back the individual price recalculation', t => {
  const { db, cleanup } = createTempDb();
  t.after(cleanup);
  const row = { providerId: 'one', modelId: 'm', requestId: 'x', at: Date.now(), input: 10 };
  db.recordUsageRequest(row);
  db.recordRequestEvent(row);
  db.db.exec(`CREATE TRIGGER prevent_daily_update BEFORE UPDATE OF cost ON weave_usage_daily
    BEGIN SELECT RAISE(ABORT, 'daily failure'); END`);
  assert.throws(() => db.recalculateModelRequestEventCosts({
    ...row, calculate: () => ({ costUsd: 1, pricingStatus: 'user_override' }),
  }), /daily failure/);
  assert.equal(db.usageTotals().cost, 0);
  assert.equal(db.getRequestEvent('x').costUsd, 0);
  assert.equal(db.getRequestEvent('x').pricingStatus, 'unpriced');
});

test('conversation metrics summary filters sub-50ms and single-chunk TPS outliers', () => {
  const { db, cleanup } = createTempDb();
  try {
    const conv = db.insertConversation({
      id: '201',
      workspace: '/tmp/tps',
      kind: 'durable',
      title: 'TPS 离群测试',
    });
    // Normal streaming sample: 160 tok/s
    handleCompletedModelRequest({
      requestId: 'tps-normal',
      at: 1_760_000_000_000,
      finishedAt: 1_760_000_002_000,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 160,
      ttftMs: 400,
      durationMs: 2_000,
      input: 1_000,
      output: 256,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });
    // Historical corrupted single-chunk row: ttftMs ≈ durationMs produced 732313.7 tok/s
    handleCompletedModelRequest({
      requestId: 'tps-single-chunk',
      at: 1_760_000_010_000,
      finishedAt: 1_760_000_012_000,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 732_313.7,
      ttftMs: 1_999,
      durationMs: 2_000,
      input: 1_000,
      output: 400,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });
    // Ultra-short sub-50ms burst: should be ignored
    handleCompletedModelRequest({
      requestId: 'tps-sub50',
      at: 1_760_000_020_000,
      finishedAt: 1_760_000_020_010,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 95_000,
      ttftMs: 5,
      durationMs: 10,
      input: 100,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    const summary = readConversationMetricsSummary({ conversationId: conv.publicId }, { database: db });
    // Single-chunk row falls back to 400 / 2.0s = 200 tok/s; sub-50ms row is excluded.
    assert.equal(summary.peakTps, 200);
    assert.equal(summary.avgTps, 180);
    assert.equal(summary.tpsSeries.length, 2);

    // Call-record list and detail views also sanitize corrupted historical TPS values.
    const page = queryRequestEventsPage({ conversationId: conv.publicId }, { database: db });
    const byId = new Map(page.items.map((item) => [item.requestId, item]));
    assert.equal(byId.get('tps-normal').tps, 160);
    assert.equal(byId.get('tps-single-chunk').tps, 200);
    assert.equal(byId.get('tps-sub50').tps, 0);
  } finally {
    cleanup();
  }
});

test('a Codex lead can opt into its members’ model requests, without changing individual thread metrics', t => {
  const { db, cleanup } = createTempDb();
  t.after(cleanup);
  const options = { database: db, broadcast: false, allCatalogs: [] };
  const workspace = '/tmp/team-requests';
  db.upsertWorkspace({ cwd: workspace });
  db.upsertWorkspace({ cwd: '/tmp/other-team' });
  const add = db.db.prepare(`INSERT INTO weave_team_threads
    (id, seq_no, workspace, parent_thread_id, title, engine_id, durable_conversation_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'Test', ?, ?, 1, 1)`);
  add.run('lead', 1, workspace, null, 'codex', '');
  add.run('dev_%', 2, workspace, 'lead', 'pi-studio', 'custom-session');
  add.run('review', 3, workspace, 'lead', 'pi-studio', '43');
  add.run('lead-other', 4, workspace, null, 'pi-studio', '');
  add.run('foreign', 5, '/tmp/other-team', 'lead', 'pi-studio', '');
  for (const [id, publicId] of [['41', 'custom-session'], ['42', 'team-task-dev_%-branch-a'], ['43', 'review-session']]) {
    db.insertConversation({ id, publicId, workspace, kind: 'durable' });
  }
  const event = (requestId, conversationId, conversationPublicId, status = 'done') => db.recordRequestEvent({
    requestId, conversationId, conversationPublicId, workspace, status,
    startedAt: 100, finishedAt: 120, providerId: 'test', modelId: 'm', inputTokens: 12,
  });
  event('a', '41', '', 'failed');
  event('b', '42', 'team-task-dev_%-branch-a');
  event('c', '87', 'team-task-dev_%-ctx-deleted');
  event('d', '43', 'review-session');
  event('excluded-similar', '51', 'team-task-lead-other-branch-a');
  event('excluded-wildcard', '52', 'team-task-devXYZ-branch-a');
  event('excluded-workspace', '53', 'team-task-foreign');

  const filter = { conversationId: 'thread:lead', includeThreadMembers: true, limit: 2 };
  const page = extra => queryRequestEventsPage({ ...filter, ...extra }, options);
  const first = page();
  assert.equal(first.totalCount, 4);
  assert.equal(first.summary.totalInputTokens, 48);
  assert.equal(first.summary.failedCount, 1);
  const second = page({ cursor: first.nextCursor });
  assert.deepEqual(second.items, page({ offset: 2 }).items);
  assert.deepEqual([...first.items, ...second.items].map(i => [i.requestId, i.threadId]),
    [['d', 'review'], ['c', 'dev_%'], ['b', 'dev_%'], ['a', 'dev_%']]);
  assert.equal(page({ outcome: 'failed', query: 'a' }).totalCount, 1);
  assert.equal(page({ query: 'excluded' }).totalCount, 0);
  assert.equal(page({ conversationId: 'thread:dev_%' }).totalCount, 3);
  assert.equal(page({ includeThreadMembers: ['dev_%', 'foreign'] }).totalCount, 0);
  assert.equal(page({ includeThreadMembers: false }).totalCount, 0);
  assert.equal(readConversationMetricsSummary(filter, options).steps, 0);
  db.deleteConversation('43');
  assert.equal(page().items[0].threadId, 'review', 'a retained numeric binding survives conversation deletion');
  event('e', '66', 'team-task-lead-branch-history');
  assert.equal(page().items[0].threadId, 'lead');
  const lead = queryRequestEventsPage({ conversationId: 'thread:lead' }, options);
  assert.equal(lead.totalCount, 1);
  assert.equal('threadId' in lead.items[0], false);
  assert.equal(readConversationMetricsSummary(filter, options).steps, 1);
});

test('readConversationMetricsSummary aggregates parallel thread branches and reports latestContextTokens', () => {
  const { db, cleanup } = createTempDb();
  try {
    const mainConv = db.insertConversation({
      id: '301',
      publicId: 'team-task-t42',
      workspace: '/tmp/proj',
      kind: 'durable',
      title: '[团队 #42] 主分支',
    });
    const branchConv = db.insertConversation({
      id: '302',
      publicId: 'team-task-t42-branch-r2',
      workspace: '/tmp/proj',
      kind: 'durable',
      title: '[团队 #42] 并行分支',
    });

    handleCompletedModelRequest({
      requestId: 'thread-main-1',
      at: 1_760_000_100_000,
      finishedAt: 1_760_000_102_000,
      conversationId: String(mainConv.id),
      status: 'done',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 100,
      ttftMs: 400,
      durationMs: 2_000,
      input: 4_000,
      output: 500,
      cacheRead: 1_000,
      cacheWrite: 0,
      cost: 0.02,
    }, { database: db, allCatalogs: [], broadcast: false });

    handleCompletedModelRequest({
      requestId: 'thread-branch-1',
      at: 1_760_000_110_000,
      finishedAt: 1_760_000_113_000,
      conversationId: String(branchConv.id),
      status: 'done',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 140,
      ttftMs: 300,
      durationMs: 3_000,
      input: 6_000,
      output: 800,
      cacheRead: 2_000,
      cacheWrite: 200,
      cost: 0.03,
    }, { database: db, allCatalogs: [], broadcast: false });

    const single = readConversationMetricsSummary({ conversationId: mainConv.publicId }, { database: db });
    assert.equal(single.latestContextTokens, 5_500);
    assert.equal(single.latestContextAt, 1_760_000_102_000);
    assert.equal(single.steps, 1);

    const threadAgg = readConversationMetricsSummary({ conversationId: 'thread:t42' }, { database: db });
    assert.equal(threadAgg.hasData, true);
    assert.equal(threadAgg.steps, 2);
    assert.equal(threadAgg.branchCount, 2);
    assert.equal(threadAgg.totalTokens, 5_500 + 9_000);
    assert.equal(threadAgg.peakTps, 140);
    assert.equal(threadAgg.primaryConversationId, 'team-task-t42');

    // The default thread filter includes the main session and parallel branches.
    const otherConv = db.insertConversation({
      id: '303',
      publicId: 'team-task-t99',
      workspace: '/tmp/proj',
      kind: 'durable',
      title: '[团队 #99] 无关线程',
    });
    handleCompletedModelRequest({
      requestId: 'other-thread-1',
      at: 1_760_000_120_000,
      finishedAt: 1_760_000_121_000,
      conversationId: String(otherConv.id),
      status: 'failed',
      stopReason: 'error',
      errorMessage: 'unrelated error',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 0,
      durationMs: 1_000,
      input: 100,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    const threadPage = queryRequestEventsPage({ conversationId: 'thread:t42', limit: 20 }, { database: db });
    assert.equal(threadPage.totalCount, 2);
    assert.deepEqual(
      threadPage.items.map((item) => item.requestId),
      ['thread-branch-1', 'thread-main-1'],
    );
    assert.equal(threadPage.summary.totalRequests, 2);
    assert.equal(
      threadPage.summary.totalInputTokens
        + threadPage.summary.totalCacheReadTokens
        + threadPage.summary.totalCacheWriteTokens
        + threadPage.summary.totalOutputTokens,
      5_500 + 9_000,
    );

    const threadFailed = queryRequestEventsPage({ conversationId: 'thread:t42', outcome: 'failed' }, { database: db });
    assert.equal(threadFailed.totalCount, 0);
    assert.equal(threadFailed.items.length, 0);
  } finally {
    cleanup();
  }
});

test('avgCacheHitRatio includes zero-hit misses for cache-capable models and filters burst-decode peakTps spikes', () => {
  const { db, cleanup } = createTempDb();
  try {
    const conv = db.insertConversation({
      id: '401',
      workspace: '/tmp/stats',
      kind: 'durable',
      title: '缓存与峰值统计口径测试',
    });
    // Cache-capable model: 1 hit (90% hit on 10k prompt) + 1 total miss (0% hit on 10k prompt) -> true avg = 45%
    handleCompletedModelRequest({
      requestId: 'cache-hit-1',
      at: 1_760_000_200_000,
      finishedAt: 1_760_000_204_000,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'opencode-go',
      modelId: 'deepseek-v4.1-flash',
      tps: 150,
      ttftMs: 1_000,
      durationMs: 4_000,
      input: 1_000,
      output: 450,
      cacheRead: 9_000,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    // Burst-buffered 207ms decode with 0% cache hit: raw tps=1172.9 must not become peakTps
    handleCompletedModelRequest({
      requestId: 'cache-miss-burst',
      at: 1_760_000_210_000,
      finishedAt: 1_760_000_223_919,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'opencode-go',
      modelId: 'deepseek-v4.1-flash',
      tps: 1172.9,
      ttftMs: 13_711.8,
      durationMs: 13_919,
      input: 10_000,
      output: 243,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    // Unrelated model that never reports cache tokens should not dilute cache-capable model average
    handleCompletedModelRequest({
      requestId: 'non-cache-model',
      at: 1_760_000_230_000,
      finishedAt: 1_760_000_232_000,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'local',
      modelId: 'no-cache-model',
      tps: 80,
      ttftMs: 500,
      durationMs: 2_000,
      input: 50_000,
      output: 120,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    const page = queryRequestEventsPage({ conversationId: conv.publicId }, { database: db });
    assert.ok(Math.abs(page.summary.avgCacheHitRatio - 0.45) < 1e-6);
    const byId = new Map(page.items.map((item) => [item.requestId, item]));
    assert.equal(byId.get('cache-miss-burst').tps, 17.5);
    assert.equal(byId.get('cache-miss-burst').cacheHitRatio, 0);
    assert.equal(byId.get('non-cache-model').cacheHitRatio, null);

    const summary = readConversationMetricsSummary({ conversationId: conv.publicId }, { database: db });
    assert.equal(summary.peakTps, 150);
    assert.equal(summary.cacheHitRatio, 0.45);
  } finally {
    cleanup();
  }
});

test('low cache matches known cold prompts after a prior cache event is pruned, scoped by provider and model', t => {
  const { db, cleanup } = createTempDb();
  t.after(cleanup);
  const options = { database: db, allCatalogs: [], broadcast: false };
  const conv = db.insertConversation({ id: '402', workspace: '/tmp/stats', kind: 'durable' });
  const filter = { conversationId: conv.publicId };
  const at = Date.now() - 10000;
  const record = (requestId, offset, fields = {}) => handleCompletedModelRequest({
    conversationId: conv.id, providerId: 'a', modelId: 'm', status: 'done', requestId, taskId: requestId,
    at: at + offset, finishedAt: at + offset + 1, input: 100, output: 10, ...fields,
  }, options);
  record('previous', -86400000, { cacheWrite: 10 });
  record('cold', 1);
  record('other-provider', 2, { providerId: 'b' });
  record('other-model', 3, { modelId: 'n' });
  record('no-input', 4, { input: 0 });
  assert.equal(db.pruneRequestEvents({ maxTotal: 4 }), 1);
  assert.equal(db.getRequestEvent('previous'), undefined);
  const page = queryRequestEventsPage({ ...filter, lowCacheOnly: true }, options);
  assert.deepEqual(page.items.map(item => item.requestId), ['cold']);
  assert.equal(page.summary.avgCacheHitRatio, 0);
  assert.equal(readRequestEventDetail({ requestId: 'cold' }, options).event.cacheHitRatio, 0);
  assert.equal(listTurnRequests({ ...filter, taskIds: ['cold'] }, options).items[0].cacheHitRatio, 0);
  assert.equal(readConversationMetricsSummary(filter, options).cacheHitRatio, 0);
  for (const requestId of ['other-provider', 'other-model', 'no-input']) {
    assert.equal(readRequestEventDetail({ requestId }, options).event.cacheHitRatio, null);
  }
  record('half', 5, { cacheRead: 100 });
  assert.equal(queryRequestEventsPage({ ...filter, lowCacheOnly: true }, options).totalCount, 1);
  assert.equal(queryRequestEventsPage(filter, options).summary.avgCacheHitRatio, 1 / 3);
});

test('hidden-reasoning / buffered-tail requests with decodeMs >= 500ms fall back to total duration instead of inflated peakTps', () => {
  const { db, cleanup } = createTempDb();
  try {
    const conv = db.insertConversation({
      id: '402',
      workspace: '/tmp/stats-reasoning',
      kind: 'durable',
      title: '隐式推理假峰值过滤测试',
    });
    // Real-world reasoning model case: 7195ms hidden thinking + 501ms visible dump, 2961 total output tokens
    // Raw tps = 5911.1 tok/s -> must fall back to 2961 / 7.696s = 384.7 tok/s
    handleCompletedModelRequest({
      requestId: 'reasoning-tail-501ms',
      at: 1_760_000_300_000,
      finishedAt: 1_760_000_307_696,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'opencode-go',
      modelId: 'muse-ember-1.1',
      tps: 5911.1,
      ttftMs: 7_195.1,
      durationMs: 7_696.0,
      input: 2_049,
      output: 2_961,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    // Normal long-context prefill (decodeRatio = 0.22, decodeTps = 150 <= 400): must keep true decodeTps=150
    handleCompletedModelRequest({
      requestId: 'long-context-normal',
      at: 1_760_000_320_000,
      finishedAt: 1_760_000_329_000,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'opencode-go',
      modelId: 'deepseek-v4.1-flash',
      tps: 150,
      ttftMs: 7_000,
      durationMs: 9_000,
      input: 120_000,
      output: 300,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    // Genuinely sustained fast decode (decodeRatio = 0.85, decodeTps = 600): must keep 600
    handleCompletedModelRequest({
      requestId: 'genuinely-fast-sustained',
      at: 1_760_000_340_000,
      finishedAt: 1_760_000_342_000,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'fast-asic',
      modelId: 'flash-fast',
      tps: 600,
      ttftMs: 300,
      durationMs: 2_000,
      input: 1_000,
      output: 1_020,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    const page = queryRequestEventsPage({ conversationId: conv.publicId }, { database: db });
    const byId = new Map(page.items.map((item) => [item.requestId, item]));
    assert.equal(byId.get('reasoning-tail-501ms').tps, 384.7);
    assert.equal(byId.get('long-context-normal').tps, 150);
    assert.equal(byId.get('genuinely-fast-sustained').tps, 600);

    const summary = readConversationMetricsSummary({ conversationId: conv.publicId }, { database: db });
    assert.equal(summary.peakTps, 600);
  } finally {
    cleanup();
  }
});

test('external executions are scoped by answer and workspace and never counted as model requests', t => {
  const { db, cleanup } = createTempDb();
  t.after(cleanup);
  const options = { database: db };
  const at = Date.now() - 45000;
  const cwd = '/tmp/usage-codex';
  db.upsertWorkspace({ cwd });
  db.upsertWorkspace({ cwd: cwd + '-other' });
  const create = db.db.prepare(`INSERT INTO weave_team_threads(id,seq_no,workspace,parent_thread_id,title,created_at,updated_at)
    VALUES (?,?,?,?,'Team',?,?)`);
  create.run('lead', 1, cwd, null, at, at);
  create.run('member', 2, cwd, 'lead', at, at);
  create.run('lead-a', 3, cwd, null, at, at);
  create.run('outside', 4, cwd + '-other', 'lead', at, at);
  const insert = db.db.prepare(`INSERT INTO weave_team_thread_events
    (id,thread_id,turn_no,kind,payload_json,created_at,resolved,content) VALUES (?,?,1,'agent_turn',?,?,?,?)`);
  const answer = (id, thread, n, payload, resolved = 1, content = 'PRIVATE') =>
    insert.run(id, thread, JSON.stringify({ engineId: 'codex', ...payload }), at + n, resolved, content);
  answer('saved', 'lead', 1, {
    model: 'gpt-5', durationMs: 1000, tokens: 90, codexUsageBaseline: { key: 'PRIVATE' },
    thinking: 'PRIVATE', toolCalls: [{ name: 'command_execution', summary: 'ls', arguments: 'PRIVATE', output: 'PRIVATE', status: 'completed' }],
  });
  answer('cli', 'lead', 2, {
    codexUsage: { scope: 'turn', protocol: 'stream-json' }, model: 'Model-B',
    turnMetrics: { inputTokens: 8, outputTokens: 2, totalTokens: 10, reasoningOutputTokens: 1, hidden: 'PRIVATE' },
    toolCalls: [{ name: 'read', summary: 'token sk-abcdEFGHIJKLMNOPQRST' }, { name: 'edit', status: 'failed' }],
  });
  answer('cancelled', 'member', 3, { interrupted: true, tokens: 0 });
  answer('err', 'member', 4, { error: true, hasAnswer: false }, 1, 'Timeout Bearer secret00000000000000');
  answer('in-progress', 'lead', 5, {}, 0);
  answer('foreign', 'lead-a', 6, {});
  answer('outside', 'outside', 7, {});
  answer('pi', 'lead', 8, { engineId: 'pi-studio' });
  db.recordExternalUsage({
    requestId: 'external:lead:saved', at, workspace: cwd, engine: 'codex', engineName: 'Codex', modelId: 'Model-A',
    agent: '', agentName: '', totalTokens: 90, input: 20, output: 10, cacheRead: 60, cacheWrite: null, costUsd: 0,
  });
  const page = extra => queryRequestEventsPage({
    conversationId: 'thread:lead', includeExternalTurns: true, includeThreadMembers: true, ...extra,
  }, options);
  assert.equal(page().totalCount, 0);
  assert.equal(page().externalTotalCount, 4);
  const leadStats = readConversationMetricsSummary({ conversationId: 'thread:lead' }, options);
  assert.deepEqual(leadStats.externalUsage, { turns: 1, totalTokens: 90 });
  assert.equal(leadStats.steps, 0);
  assert.equal(readConversationMetricsSummary({ conversationId: 'thread:member' }, options).externalUsage, undefined);
  assert.equal(page({ includeThreadMembers: false }).externalTotalCount, 2);
  assert.equal(page({ includeExternalTurns: false }).externalTurns, undefined);
  assert.equal(page({ conversationId: 'team-task-lead' }).externalTurns, undefined);
  assert.deepEqual(page({ limit: 2, offset: 2 }).externalTurns.map(item => item.eventId), ['cli', 'saved']);
  assert.equal(page({ offset: 12 }).externalTotalCount, 4);
  assert.equal(page({ outcome: 'aborted' }).externalTurns[0].eventId, 'cancelled');
  assert.equal(page({ outcome: 'failed' }).externalTurns[0].eventId, 'err');
  assert.equal(page({ query: 'model-A' }).externalTotalCount, 1);
  assert.equal(page({ query: '%_' }).externalTotalCount, 0);
  assert.doesNotMatch(JSON.stringify(page().externalTurns), /PRIVATE|command_execution/);
  const detail = boardEventId => listTurnRequests({ boardEventId }, options).externalTurn;
  assert.equal(detail('pi'), undefined);
  assert.equal(detail('in-progress'), undefined);
  assert.equal(detail('saved').model, 'Model-A');
  assert.deepEqual(detail('saved').metrics, { totalTokens: 90, inputTokens: 20, outputTokens: 10, cacheReadTokens: 60, costUsd: 0 });
  assert.equal(detail('saved').tools[0].summary, 'ls');
  assert.equal(detail('cli').metrics.reasoningOutputTokens, 1);
  assert.equal(detail('cli').tools[1].status, 'failed');
  assert.equal(detail('cli').scope, 'turn');
  assert.equal(detail('cancelled').metrics.totalTokens, undefined);
  assert.match(detail('err').errorMessage, /Timeout/);
  assert.doesNotMatch(JSON.stringify(['saved', 'cli', 'err'].map(detail)), /PRIVATE|secret0000|sk-abcd/);

  // An engine that supplies neither usage nor a model name still owns its
  // settled answer. The list must not depend on a registry of CLI parsers.
  for (const engineId of ['claude-code', 'opencode', 'antigravity-cli', 'pi-cli', 'new-engine']) {
    const id = 'run-' + engineId;
    answer(id, 'member', 9, { engineId, durationMs: 725 });
    const result = page({ query: engineId.toUpperCase() });
    assert.equal(result.totalCount, 0);
    assert.equal(result.externalTotalCount, 1);
    assert.equal(result.externalTurns[0].eventId, id);
    assert.equal(detail(id).engineId, engineId);
    assert.deepEqual(detail(id).metrics, {});
    assert.equal(page({ query: engineId, includeThreadMembers: false }).externalTotalCount, 0);
  }
});
