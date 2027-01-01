'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { StudioDatabase, SCHEMA_VERSION } = require('../../electron/main/core/studio-db.cjs');
const { worktreesDirectory } = require('../../electron/main/core/studio-paths.cjs');
const { usageDashboard, recordExternalEngineUsage } = require('../../electron/main/domains/usage/usage-dashboard.cjs');
const { listRequestEventFilterOptions, queryRequestEventsPage, readRequestEventDetail } = require('../../electron/main/domains/usage/request-events.cjs');

const project = '/projects/repo/web';
const leaf = 'mx14bne0-t1-thread-adf241';
const tree = id => path.join(worktreesDirectory(), 'abce0101a0b1', leaf + id);

test('v62 upgrade covers worktree lookups, including profiles without an event table', t => {
  for (const missing of [false, true]) {
    const file = path.join(process.env.PI_STUDIO_USER_DATA, 'index-' + missing + '.sqlite');
    const old = new StudioDatabase(file);
    old.recordRequestEvent({ requestId: 'before', workspace: project, input: 42 });
    old.db.exec('DROP INDEX request_events_workspace_session_idx; PRAGMA user_version = 62');
    if (missing) old.db.exec('DROP TABLE weave_request_events');
    old.close();
    const next = new StudioDatabase(file);
    t.after(() => next.close());
    assert.equal(next.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    assert.deepEqual(next.db.prepare('PRAGMA index_info(request_events_workspace_session_idx)').all().map(row => row.name),
      ['workspace', 'conversation_public_id']);
    assert.equal(next.getRequestEvent('before')?.inputTokens, missing ? undefined : 42);
  }
});

function setup(t, file) {
  const database = new StudioDatabase(path.join(process.env.PI_STUDIO_USER_DATA, file));
  t.after(() => database.close());
  const at = Date.now() - 10000;
  const options = { database };
  database.upsertWorkspace({ cwd: project, name: '主项目' });
  return {
    database, options,
    dashboard: scope => usageDashboard({ ...scope, ...options }),
    thread(id, workspace = project) {
      database.db.prepare(`
        INSERT INTO weave_team_threads(id, seq_no, workspace, title, created_at, updated_at)
        VALUES (?, 1, ?, 'Task', ?, ?)
      `).run(id, workspace, at, at);
    },
    register(id, cwd, workspace) {
      database.insertManagedWorktree({ id, path: cwd, workspace, repositoryRoot: workspace,
        name: 'Internal', parentConversationId: 'team:' + workspace, baseCommit: 'HEAD' });
    },
    record(requestId, workspace, conversationPublicId = '') {
      const row = { workspace, requestId, conversationPublicId, at, providerId: 'p', modelId: 'm',
        input: 3, output: 2, cost: 0.01, pricingStatus: 'provider_reported' };
      assert.equal(database.recordUsageRequest(row), true);
      assert.equal(database.recordRequestEvent(row), true);
    },
  };
}

test('team worktrees roll up to their project without merging original daily billing buckets', t => {
  const { database, options, dashboard, thread, register, record } = setup(t, 'team-owners.sqlite');
  thread('a');
  const registered = '/other/storage/exact-registration';
  register('team-thread-a', registered, '/projects/repo');
  record('tree', registered);
  database.insertConversation({ id: '305', publicId: 'team-task-a-branch-answer', workspace: tree('1'), kind: 'durable' });
  record('branch', tree('1'));
  record('reset', tree('2'), 'team-task-a-ctx-first');
  record('moved', tree('3'), 'team-task-a-0123456789abcdef');
  record('root', project, 'team-task-a');
  recordExternalEngineUsage({ requestId: 'external', engine: 'codex', workspace: tree('1'), totalTokens: 10 }, options);

  const scope = { workspace: project, includeRemoved: false };
  const raw = () => database.db.prepare('SELECT * FROM weave_usage_daily ORDER BY workspace').all();
  const before = raw();
  const summary = dashboard(scope);
  assert.deepEqual(summary.projects, [{ workspace: project, name: '主项目', removed: false }]);
  assert.deepEqual(summary.groups.project.map(p => [p.workspace, p.requests, p.totalTokens]), [[project, 6, 35]]);
  assert.equal(summary.range.detailRequests, 5);
  assert.equal(summary.range.cost, 0.05);
  assert.equal(database.usageTotals(scope).requests, 5);
  assert.equal(database.usageDaily(scope)[0].totalTokens, 25);
  assert.equal(database.usageModels(scope)[0].requests, 5);
  const first = queryRequestEventsPage({ ...scope, limit: 2 }, options);
  const rest = queryRequestEventsPage({ ...scope, cursor: first.nextCursor }, options);
  assert.equal(first.totalCount, 5);
  assert.equal(rest.items.length, 3);
  assert.ok([...first.items, ...rest.items].every(e => e.workspace === project && e.workspaceName === '主项目'));
  assert.equal(readRequestEventDetail({ requestId: 'moved' }, options).event.workspace, project);
  const filters = listRequestEventFilterOptions(scope, options);
  assert.deepEqual(filters.projects, summary.projects);
  assert.ok(filters.conversations.every(c => c.workspace === project));
  assert.deepEqual(raw(), before);
});

test('reclaimed internal directories with missing or conflicting ownership are unassigned, ordinary lookalikes stay distinct', t => {
  const { database, options, dashboard, thread, record } = setup(t, 'orphans.sqlite');
  const ordinary = path.join('/normal/worktrees', 'abce0101a0b1', leaf);
  database.upsertWorkspace({ cwd: ordinary, name: '普通工作树' });
  thread('a');
  thread('b', ordinary);
  record('ordinary', ordinary, 'team-task-a');
  record('unknown', tree(''));
  record('migrated', '/previous/.weave-dev/data/worktrees/abce0101a0b1/' + leaf);
  record('conflict-1', tree('2'), 'team-task-a');
  record('conflict-2', tree('2'), 'team-task-b');
  record('no-project', '');
  const all = dashboard({});
  assert.equal(all.range.requests, 6);
  assert.deepEqual(new Set(all.projects.map(p => p.workspace)), new Set([project, ordinary, '']));
  assert.equal(dashboard({ workspace: ordinary }).range.requests, 1);
  assert.equal(dashboard({ workspace: project }).range.requests, 0);
  const unassigned = { workspace: '', includeRemoved: false };
  assert.equal(dashboard(unassigned).range.requests, 5);
  assert.equal(queryRequestEventsPage(unassigned, options).totalCount, 5);
  assert.equal(readRequestEventDetail({ requestId: 'unknown' }, options).event.workspaceName, '未归属用量');
});

test('a removed project retains the name and totals of registered worktrees even without direct requests', t => {
  const { database, options, dashboard, register, record } = setup(t, 'removed-owner.sqlite');
  register('team-thread-gone', tree('4'), project);
  record('owned', tree('4'));
  database.upsertWorkspace({ cwd: tree('4'), name: leaf });
  database.removeWorkspace(project);
  assert.deepEqual(dashboard({}).projects, [{ workspace: project, name: '主项目', removed: true }]);
  assert.equal(dashboard({ workspace: project }).range.requests, 1);
  assert.equal(dashboard({ includeRemoved: false }).range.requests, 0);
  assert.equal(queryRequestEventsPage({ includeRemoved: false }, options).totalCount, 0);
  assert.equal(queryRequestEventsPage({ workspace: project }, options).totalCount, 1);
  database.upsertWorkspace({ cwd: project, name: '重开' });
  assert.equal(dashboard({ includeRemoved: false }).groups.project[0].label, '重开');
  assert.equal(queryRequestEventsPage({ includeRemoved: false }, options).totalCount, 1);
});
