const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { METRICS_EXTENSION_ID } = require('../../electron/main/domains/usage/runtime.cjs');
const { recordExternalEngineUsage, usageDashboard } = require('../../electron/main/domains/usage/usage-dashboard.cjs');
const {
  handleCompletedModelRequest, queryRequestEventsPage, readRequestEventDetail, recalculateModelCosts,
} = require('../../electron/main/domains/usage/request-events.cjs');

const at = day => new Date(2026, 3, day, 12).getTime();
const workspace = '/workspace/app';
const model = { providerId: 'fixture', modelId: 'same-model' };

function setup(t) {
  const database = createStudioDatabase(':memory:');
  t.after(() => database.close());
  const base = { at: at(15), workspace, ...model };
  return {
    database,
    read: options => usageDashboard({ database, all: true, now: at(15), ...options }),
    native(requestId, values) {
      const row = { ...base, requestId, pricingStatus: values.cost ? 'user_override' : 'unpriced', ...values };
      assert.equal(database.recordUsageRequest(row), true);
      assert.equal(database.recordRequestEvent(row), true);
    },
    external: (requestId, values) => recordExternalEngineUsage({
      ...base, requestId, engine: 'codex', engineName: 'Codex CLI', ...values,
    }, { database }),
  };
}

test('cache hits are weighted by known prompt tokens and a genuine miss is distinct from missing data', t => {
  const { read, native } = setup(t);
  assert.equal(read().range.cacheHitRatio, null);
  native('hit', { at: at(14), input: 10, cacheRead: 80, cacheWrite: 10, output: 20 });
  native('miss', { input: 900, output: 100 });
  native('unknown', { providerId: 'other', input: 1_000 });

  const { range, daily, groups } = read();
  assert.deepEqual(daily.map(d => [d.day, d.cacheHitRatio]), [['2026-04-14', 0.8], ['2026-04-15', 0]]);
  assert.equal(range.totalTokens, 2_120);
  assert.equal(range.eligibleInput, 1_000);
  assert.equal(range.cacheHitRatio, 0.08);
  const known = groups.model.find(m => m.providerId === 'fixture');
  assert.equal(known.cacheHitRatio, 0.08);
  assert.equal(known.daily.find(d => d.day === '2026-04-14').cacheHitRatio, 0.8);
  assert.equal(known.daily.find(d => d.day === '2026-04-15').totalTokens, 1_000);
  assert.equal(groups.model.find(m => m.providerId === 'other').cacheHitRatio, null);
  assert.equal(read({ sinceDay: '2026-04-15' }).range.cacheHitRatio, 0);
});

test('external executions are counted once alongside native requests without synthesizing request events', t => {
  const { read, native, external, database } = setup(t);
  native('native', { input: 60, output: 5, cacheRead: 40, cost: 0.1, sourceKind: 'subagent' });
  const usage = { agent: 'developer', agentName: '开发', input: 20, cacheRead: 70, cacheWrite: 10, output: 10, costUsd: 0.2 };
  assert.equal(external('run', usage), true);
  assert.equal(external('run', usage), false);
  assert.equal(external('no-metrics', {}), false);
  assert.equal(external('native', { engine: 'pi-studio', totalTokens: 123 }), false);
  assert.equal(external('total-only', { totalTokens: 400 }), true);
  assert.equal(external('overlap', { totalTokens: 20, input: 20, cacheRead: 12 }), true);
  assert.equal(external('cost-only', { costUsd: 0, modelId: '' }), true);

  const { range, groups, daily } = read();
  assert.equal(range.requests, 5);
  assert.equal(range.internalRequests, 1);
  assert.equal(range.pricedRequests, 3);
  assert.equal(range.missingTokens, 1);
  assert.equal(range.totalTokens, 635);
  assert.equal(range.cost, 0.3);
  assert.equal(range.cacheHitRatio, 110 / 200);
  assert.equal(daily[0].cacheHitRatio, range.cacheHitRatio);
  assert.equal(groups.agent.find(a => a.key === 'subagent').cost, 0.1);
  assert.equal(groups.agent.find(a => a.key === 'developer').label, '开发');
  assert.equal(groups.model.filter(m => m.modelId === model.modelId).length, 2);
  const missing = groups.model.find(m => !m.modelId);
  assert.equal(missing.missingTokens, 1);
  assert.equal(missing.input, null);
  assert.equal(missing.cacheHitRatio, null);
  for (const [name, rows] of Object.entries(groups)) {
    for (const key of ['requests', 'totalTokens', 'eligibleInput', 'eligibleRead', 'pricedRequests']) {
      assert.equal(rows.reduce((sum, row) => sum + row[key], 0), range[key], name + '.' + key);
    }
  }
  assert.equal(database.usageTotals().requests, 1);
  assert.deepEqual(queryRequestEventsPage({}, { database }).items.map(i => i.requestId), ['native']);
});

test('external cache telemetry is evaluated per execution and collection opt-out preserves history', t => {
  const { read, external, database } = setup(t);
  external('read', { input: 10, cacheRead: 90 });
  external('explicit-miss', { input: 100, cacheRead: 0 });
  external('unknown-cache', { input: 500 });
  external('unknown-input', { cacheRead: 300 });
  database.upsertExtension({
    id: METRICS_EXTENSION_ID, name: 'Studio Metrics', version: '1', scope: 'builtin', source: 'builtin', enabled: false,
  });
  assert.equal(external('disabled', { input: 10, cacheRead: 90 }), false);
  const { range, collection, groups } = read();
  assert.equal(collection.enabled, false);
  assert.equal(range.requests, 4);
  assert.equal(range.internalRequests, 0);
  assert.equal(range.pricedRequests, 0);
  assert.equal(range.cacheRead, 390);
  assert.equal(range.eligibleRead, 90);
  assert.equal(range.eligibleInput, 200);
  assert.equal(groups.model[0].daily[0].cacheHitRatio, 0.45);
});

test('bound agents use the current role library without attributing ambiguous or child sessions to a role', t => {
  const { database, read, native } = setup(t);
  database.upsertWorkspace({ cwd: workspace, name: '主项目' });
  database.setSetting('studio.subagentProfiles.v1', [
    { id: 'role-a', name: '开发', instructions: 'private instructions' },
    { id: 'role-b', name: '审阅' },
  ]);
  database.db.exec("INSERT INTO weave_team_bots(id, name) VALUES ('role-a', ''), ('role-b', '')");
  const thread = database.db.prepare(`
    INSERT INTO weave_team_threads(id, seq_no, workspace, title, bot_preset_id, durable_conversation_id, created_at, updated_at)
    VALUES (?, ?, ?, 'private title', ?, ?, 0, 0)
  `);
  thread.run('one', 1, workspace, 'role-a', 'session-a');
  thread.run('two', 2, workspace, 'role-b', 'session-b');
  thread.run('three', 3, workspace, 'role-a', 'fork');
  thread.run('four', 4, workspace, 'role-b', 'fork');
  native('a', { conversationPublicId: 'session-a', input: 10 });
  native('b', { conversationPublicId: 'session-b', input: 20 });
  native('child', { conversationPublicId: 'session-a', sourceKind: 'subagent', input: 30 });
  native('fork', { conversationPublicId: 'fork', input: 40 });

  const agents = read().groups.agent;
  assert.deepEqual(Object.fromEntries(agents.map(a => [a.key, [a.label, a.totalTokens]])), {
    'role-a': ['开发', 10], 'role-b': ['审阅', 20], subagent: ['子智能体', 30], '': ['未归属智能体', 40],
  });
  assert.doesNotMatch(JSON.stringify(agents), /private/);
  database.setSetting('studio.subagentProfiles.v1', [{ id: 'role-a', name: '研发' }]);
  assert.equal(read().groups.agent.find(a => a.key === 'role-a').label, '研发');
});

test('missing agent profiles get distinct anonymous labels and recorded names survive grouping', t => {
  const { database, read, external } = setup(t);
  database.setSetting('studio.subagentProfiles.v1', [{ id: 'one', name: '新名称' }]);
  external('a', { agent: 'one', at: at(14), totalTokens: 2 });
  external('b', { agent: 'one', agentName: '历史名称', totalTokens: 3 });
  external('c', { agent: 'two', agentName: '历史名称', totalTokens: 7 });
  external('d', { agent: 'missing-b', at: at(14), totalTokens: 11 });
  external('e', { agent: 'missing-a', totalTokens: 13 });
  const agents = read().groups.agent;
  assert.deepEqual(Object.fromEntries(agents.map(a => [a.key, [a.label, a.totalTokens]])), {
    one: ['历史名称', 5], two: ['历史名称', 7],
    'missing-a': ['未命名智能体 1', 13], 'missing-b': ['未命名智能体 2', 11],
  });
});

test('inclusive day and project filters apply to both engines and to native drill-down', t => {
  const { read, native, external, database } = setup(t);
  const other = '/workspace/other';
  database.upsertWorkspace({ cwd: workspace, name: '主项目' });
  database.upsertWorkspace({ cwd: other, name: '其他项目' });
  native('before', { at: at(12), input: 100 });
  native('start', { at: at(13), input: 10, cost: 0.02 });
  external('end', { at: at(14), totalTokens: 20, costUsd: 0.03 });
  external('after', { totalTokens: 200 });
  external('other', { at: at(13), workspace: other, totalTokens: 300 });
  native('other-native', { at: at(13), workspace: other, input: 100 });
  database.removeWorkspace(other);

  const period = { sinceDay: '2026-04-13', untilDay: '2026-04-14' };
  const filtered = read({ ...period, workspace });
  assert.equal(filtered.range.cost, 0.05);
  assert.equal(filtered.range.totalTokens, 30);
  assert.equal(filtered.groups.project[0].label, '主项目');
  assert.deepEqual(filtered.daily.map(d => d.internalRequests), [1, 0]);
  assert.deepEqual(queryRequestEventsPage({ ...period, workspace }, { database }).items.map(i => i.requestId), ['start']);
  assert.equal(read(period).range.totalTokens, 430);
  assert.equal(read({ ...period, includeRemoved: false }).range.totalTokens, 30);
  const active = queryRequestEventsPage({ ...period, includeRemoved: false }, { database });
  assert.deepEqual(active.items.map(i => i.requestId), ['start']);
  assert.equal(read({ ...period, workspace: other }).range.cacheHitRatio, null);
  assert.deepEqual(filtered.projects.find(p => p.workspace === other), { workspace: other, name: '其他项目', removed: true });
});

test('retained details enrich complete buckets but cannot replace or double older rollups', t => {
  const { read, native, database } = setup(t);
  database.recordUsageRequest({ ...model, workspace, at: at(14), requestId: 'legacy', input: 80, cost: 0.04 });
  native('retained', { at: at(14), sourceKind: 'subagent', input: 20, cost: 0.01 });
  native('plan', { input: 1, pricingStatus: 'plan' });
  native('free', { input: 2, pricingStatus: 'free' });
  native('unknown', { usageIncomplete: true, pricingStatus: 'unpriced' });
  const { daily, range, groups } = read();
  assert.equal(range.requests, 5);
  assert.equal(range.totalTokens, 103);
  assert.equal(range.cost, 0.05);
  assert.equal(daily[0].totalTokens, 100);
  assert.equal(daily[1].plans, 1);
  assert.equal(daily[1].free, 1);
  assert.equal(daily[1].pricedRequests, 0);
  assert.equal(daily[1].missingTokens, 1);
  assert.equal(groups.agent.find(a => a.key === '').totalTokens, 103);
});

test('repricing updates the dashboard, request detail and all grouped costs together', t => {
  const { read, database, external } = setup(t);
  const options = { database, broadcast: false, allCatalogs: [] };
  const api = 'openai-completions';
  const requestId = 'initially-unpriced';
  database.upsertProvider({ id: model.providerId, name: 'Test', baseUrl: 'https://example.invalid/v1', api });
  handleCompletedModelRequest({
    ...model, requestId, api, at: at(15), finishedAt: at(15) + 100, status: 'done', stopReason: 'stop',
    input: 20_000, output: 4_000, cacheRead: 0, cacheWrite: 0, cost: 0,
  }, options);
  external('reported', { totalTokens: 128, costUsd: 0.015 });
  assert.equal(read().range.pricedRequests, 1);
  database.upsertModel({
    ...model, name: 'Test model', api,
    pricing: { billingMode: 'auto', currency: 'USD', input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  });
  assert.equal(recalculateModelCosts(model, options).updatedCount, 1);
  const { range, groups, daily } = read();
  const { event } = readRequestEventDetail({ requestId }, options);
  assert.equal(event.costUsd, 0.028);
  assert.equal(groups.engine.find(e => e.key === 'pi-studio').cost, event.costUsd);
  assert.equal(range.cost, 0.043);
  assert.equal(range.pricedRequests, 2);
  assert.equal(daily[0].cost, range.cost);
  for (const [name, rows] of Object.entries(groups)) {
    assert.equal(rows.reduce((sum, row) => sum + Math.round(row.cost * 1e6), 0), 43_000, name);
  }
});

test('CNY amounts keep their native price, legacy buckets only expose retained details', t => {
  const { read, native, external, database } = setup(t);
  native('yuan', { cost: 1, costNative: 7, fxRateToUsd: 7, costCurrency: 'CNY', input: 40 });
  external('dollar', { costUsd: 0.028, totalTokens: 100 });
  database.recordUsageRequest({ ...model, workspace, at: at(14), requestId: 'old', input: 12, cost: 0.1 });
  database.recordUsageRequest({ ...model, workspace, at: at(15), requestId: 'partial', input: 5, cost: 0 });
  const { daily, range } = read();
  assert.equal(daily[0].detailRequests, 0);
  assert.equal(daily[0].historicalRequests, 1);
  assert.equal(daily[0].pricedRequests, 0);
  assert.equal(daily[1].detailRequests, 1);
  assert.equal(daily[1].pricedRequests, 2);
  assert.equal(range.nativeCny, 7);
  assert.equal(range.nativeUsd, 0.128);
  assert.equal(range.cost, 1.128);
  assert.equal(range.historicalRequests, 2);
});

test('standalone requests use identical project and local date for totals and details', t => {
  const { read, database } = setup(t);
  handleCompletedModelRequest({
    ...model, workspace, startedAt: at(14), requestId: 'standalone', input: 200, output: 80,
    cost: 0.028, costFromProvider: true, status: 'done',
  }, { database, allCatalogs: [], broadcast: false });
  const scope = { workspace, sinceDay: '2026-04-14', untilDay: '2026-04-14' };
  const { range } = read(scope);
  assert.equal(range.detailRequests, 1);
  assert.equal(range.totalTokens, 280);
  assert.equal(range.cost, 0.028);
  assert.equal(queryRequestEventsPage(scope, { database }).summary.totalCostUsd, range.cost);
});
