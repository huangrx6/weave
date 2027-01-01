'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { StudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { usageDashboard } = require('../../electron/main/domains/usage/usage-dashboard.cjs');
const {
  listRequestEventFilterOptions, queryRequestEventsPage, serializeRequestEventsExport,
} = require('../../electron/main/domains/usage/request-events.cjs');

test('request detail, pagination, filters and export preserve the dashboard project scope', t => {
  const database = new StudioDatabase(path.join(process.env.PI_STUDIO_USER_DATA, 'request-filter.sqlite'));
  t.after(() => database.close());
  const options = { database };
  const at = new Date(2026, 3, 5, 12).getTime();
  const day = '2026-04-05';
  const active = '/project/active', removed = '/project/removed';
  database.upsertWorkspace({ cwd: active });
  for (const [id, workspace, cost] of [['current', active, 1], ['removed', removed, 3], ['unassigned', '', 2]]) {
    const row = {
      workspace, requestId: id, conversationPublicId: id, at: at + cost,
      providerId: 'test', modelId: id, cost, pricingStatus: 'provider_reported', input: cost,
    };
    database.recordUsageRequest(row);
    database.recordRequestEvent(row);
  }
  const scope = { includeRemoved: false, sinceDay: day, untilDay: day };
  const { range } = usageDashboard({ ...scope, database, now: at });
  const first = queryRequestEventsPage({ ...scope, limit: 1 }, options);
  assert.equal(first.totalCount, 2);
  assert.equal(first.totalCount, range.internalRequests);
  assert.equal(first.summary.totalCostUsd, 3);
  assert.equal(first.summary.totalCostUsd, range.cost);
  assert.ok(first.nextCursor);
  const next = queryRequestEventsPage({ ...scope, limit: 1, cursor: first.nextCursor }, options);
  assert.equal(next.nextCursor, null);
  assert.deepEqual(queryRequestEventsPage({ ...scope, limit: 1, offset: 1 }, options).items, next.items);
  const items = [...first.items, ...next.items];
  assert.deepEqual(items.map(item => item.requestId), ['unassigned', 'current']);
  assert.doesNotMatch(serializeRequestEventsExport(items), /removed/);
  assert.deepEqual(JSON.parse(serializeRequestEventsExport(items, 'json')).map(row => row.requestId), ['unassigned', 'current']);

  const filters = listRequestEventFilterOptions(scope, options);
  assert.deepEqual(filters.projects.map(p => p.workspace).sort(), ['', active]);
  assert.deepEqual(filters.conversations.map(c => c.id).sort(), ['current', 'unassigned']);
  assert.deepEqual(filters.models.filter(m => m.inUse).map(m => m.modelId).sort(), ['current', 'unassigned']);
  assert.equal(queryRequestEventsPage({ ...scope, workspace: '' }, options).totalCount, 1);
  assert.equal(queryRequestEventsPage({ ...scope, workspace: removed }, options).totalCount, 0);
  assert.equal(queryRequestEventsPage({ ...scope, includeRemoved: true }, options).totalCount, 3);
  assert.equal(queryRequestEventsPage({}, options).totalCount, 3);
  database.upsertWorkspace({ cwd: removed });
  assert.equal(queryRequestEventsPage(scope, options).totalCount, 3);
});
