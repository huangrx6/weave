const path = require('node:path');
const { worktreesDirectory } = require('../studio-paths.cjs');

const addDailyUsage = `
  INSERT INTO weave_usage_daily(workspace, day, provider_id, model_id, input_tokens, output_tokens,
    cache_read_tokens, cache_write_tokens, cost, requests, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  ON CONFLICT(workspace, day, provider_id, model_id) DO UPDATE SET
    input_tokens = input_tokens + excluded.input_tokens,
    output_tokens = output_tokens + excluded.output_tokens,
    cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
    cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
    cost = cost + excluded.cost,
    requests = requests + 1,
    updated_at = MAX(updated_at, excluded.updated_at)
`;

function usageWorkspace(db, conversationId) {
  if (!conversationId) return '';
  const id = String(conversationId);
  const direct = db.prepare('SELECT workspace FROM weave_conversations WHERE id = ? OR public_id = ?').get(id, id);
  if (direct) return direct.workspace;
  if (!/^\d+$/.test(id) || !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'weave_durable_conversations'").get()) return '';
  // A child agent can have only a Durable row. Its owning Studio conversation supplies the project.
  return db.prepare(`
    WITH RECURSIVE owners(id) AS (
      SELECT CAST(? AS INTEGER)
      UNION SELECT c.owner_conversation_id FROM weave_durable_conversations c JOIN owners ON c.id = owners.id
        WHERE c.owner_conversation_id IS NOT NULL
    )
    SELECT c.workspace FROM owners JOIN weave_conversations c ON c.id = CAST(owners.id AS TEXT) LIMIT 1
  `).get(id)?.workspace || '';
}

// A reclaimed team worktree can outlive its registration in daily totals.
// Only trust the managed location or an exact registration, never a basename,
// branch name, Git worktree flag or a project with a similar name.
const historicTeamTree = /(?:^|[\\/])(?:\.weave(?:-dev)?[\\/]data[\\/]worktrees|Pi-Studio-worktrees)[\\/][a-f0-9]{12}[\\/][a-z0-9]{7,12}-t\d+-[\w-]+-[a-f0-9]{6}$/;

function managedProjectOwners(db, sources, root) {
  const trees = new Map(db.prepare('SELECT id, path, workspace FROM weave_managed_worktrees').all()
    .map(tree => [tree.path, tree]));
  const owners = new Map();
  for (const cwd of sources) {
    if (trees.has(cwd) || (root && path.normalize(cwd).startsWith(root + path.sep)) || historicTeamTree.test(cwd)) {
      owners.set(cwd, new Set());
    }
  }
  if (!owners.size) return owners;
  const sessions = new Map();
  const registrations = new Map();
  function remember(map, id, workspace) {
    if (!id || !workspace) return;
    if (!map.has(id)) map.set(id, new Set());
    map.get(id).add(workspace);
  }
  for (const thread of db.prepare('SELECT id, workspace, worktree_id, durable_conversation_id FROM weave_team_threads').all()) {
    remember(registrations, thread.worktree_id, thread.workspace);
    remember(registrations, 'team-thread-' + thread.id, thread.workspace);
    remember(sessions, thread.durable_conversation_id, thread.workspace);
    remember(sessions, 'team-task-' + thread.id, thread.workspace);
  }
  for (const [cwd, candidates] of owners) {
    const tree = trees.get(cwd);
    if (!tree) continue;
    for (const owner of registrations.get(tree.id) || []) candidates.add(owner);
  }
  function linkSession({ workspace, session }) {
    const candidates = owners.get(workspace);
    if (!candidates || !session) return;
    const base = session.replace(/-(?:(?:branch|ctx)-.+|[a-f0-9]{16})$/, '');
    for (const owner of sessions.get(session) || sessions.get(base) || []) candidates.add(owner);
  }
  const paths = JSON.stringify([...owners.keys()]);
  for (const row of db.prepare(`
    SELECT workspace, public_id AS session FROM weave_conversations
    WHERE workspace IN (SELECT value FROM json_each(?))
  `).all(paths)) linkSession(row);
  const orphaned = [...owners.keys()].filter(cwd => !owners.get(cwd).size && !trees.has(cwd));
  if (orphaned.length && sessions.size) {
    for (const row of db.prepare(`
      SELECT DISTINCT workspace, conversation_public_id AS session FROM weave_request_events
      WHERE workspace IN (SELECT value FROM json_each(?)) AND conversation_public_id GLOB 'team-task-*'
    `).all(JSON.stringify(orphaned))) linkSession(row);
  }
  for (const [cwd, candidates] of owners) {
    if (!candidates.size && trees.has(cwd)) candidates.add(trees.get(cwd).workspace);
    owners.set(cwd, candidates.size === 1 ? candidates.values().next().value : '');
  }
  return owners;
}

// Read-only projection. The raw workspace is still the daily billing key.
function usageProjectIndex(studio) {
  const db = studio.db;
  const profile = process.env.PI_STUDIO_USER_DATA || (studio.filename && path.dirname(studio.filename));
  const root = profile && worktreesDirectory(path.resolve(profile));
  const active = new Set(db.prepare(`
    SELECT cwd FROM weave_workspaces WHERE hidden = 0
    UNION SELECT workspace FROM weave_conversations
      WHERE public_id NOT GLOB 'team-task-*' AND public_id NOT GLOB 'team-chat-*'
  `).all().map(row => row.cwd));
  const used = db.prepare(`
    SELECT workspace FROM weave_usage_daily UNION SELECT workspace FROM weave_external_usage
    UNION SELECT DISTINCT workspace FROM weave_request_events
  `).all().map(row => row.workspace);
  const names = new Map(db.prepare(`
    SELECT workspace AS cwd, name FROM weave_usage_project_names UNION ALL SELECT cwd, name FROM weave_workspaces
  `).all().map(row => [row.cwd, row.name]));
  const owners = managedProjectOwners(db, new Set([...active, ...used]), root);
  function resolve(cwd) {
    const seen = new Set();
    while (owners.has(cwd)) {
      if (seen.has(cwd)) return '';
      seen.add(cwd);
      cwd = owners.get(cwd);
    }
    return cwd;
  }
  const history = new Set(used.map(resolve));
  const visible = new Set([...active].filter(cwd => !owners.has(cwd)));
  const removed = cwd => cwd !== '' && !visible.has(cwd);
  const name = cwd => cwd ? names.get(cwd) || path.basename(cwd) || cwd : '未归属用量';
  const projects = [...new Set([...visible, ...history])].map(workspace => ({
    workspace, name: name(workspace), removed: removed(workspace),
  })).sort((a, b) => Number(!a.workspace) - Number(!b.workspace) || Number(a.removed) - Number(b.removed)
    || a.name.localeCompare(b.name, 'zh-CN') || a.workspace.localeCompare(b.workspace));
  // Select the original storage keys so pagination and totals use exactly
  // the same scope, including removed projects and unresolved internal trees.
  function workspaces(workspace, includeRemoved) {
    const project = workspace === undefined ? undefined : resolve(workspace);
    const keys = project === undefined ? new Set([...visible, '']) : new Set([project]);
    if (project !== undefined && includeRemoved === false && removed(project)) return [];
    for (const cwd of owners.keys()) if (keys.has(resolve(cwd))) keys.add(cwd);
    return [...keys];
  }
  return { projects, history, resolve, name, workspaces };
}

function migrateUsageProjects(db) {
  db.exec('CREATE TABLE IF NOT EXISTS weave_usage_project_names (workspace TEXT PRIMARY KEY, name TEXT NOT NULL)');
  const columns = db.prepare('PRAGMA table_info(weave_usage_daily)').all();
  if (columns.some(column => column.name === 'workspace')) return;
  if (columns.length) db.exec('ALTER TABLE weave_usage_daily RENAME TO usage_daily_v19; DROP INDEX IF EXISTS usage_daily_day_idx');
  db.exec(`
    CREATE TABLE weave_usage_daily (
      workspace TEXT NOT NULL, day TEXT NOT NULL, provider_id TEXT NOT NULL, model_id TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
      PRIMARY KEY (workspace, day, provider_id, model_id)
    );
    CREATE INDEX usage_daily_day_idx ON weave_usage_daily(day);
  `);
  if (!columns.length) return;
  db.exec(`
    INSERT INTO weave_usage_daily SELECT '', day, provider_id, model_id, input_tokens, output_tokens,
      cache_read_tokens, cache_write_tokens, cost, requests, updated_at FROM usage_daily_v19;
    DROP TABLE usage_daily_v19;
  `);
  // Move only requests retained in both ledgers, and only out of a matching aggregate.
  // The unattributed remainder keeps its original day, model and cost.
  const verified = db.prepare(`
    SELECT m.*, date(m.started_at / 1000, 'unixepoch', 'localtime') AS day FROM weave_conversation_metric_requests m
    JOIN weave_usage_request_ledger l ON l.request_id = m.request_id AND l.recorded_at = m.started_at
  `).all();
  const subtract = db.prepare(`
    UPDATE weave_usage_daily SET requests = requests - 1, input_tokens = input_tokens - $input,
      output_tokens = output_tokens - $output, cache_read_tokens = cache_read_tokens - $read,
      cache_write_tokens = cache_write_tokens - $write, cost = MAX(0, cost - $cost)
    WHERE workspace = '' AND day = $day AND provider_id = $provider AND model_id = $model
      AND requests > 0 AND input_tokens >= $input AND output_tokens >= $output
      AND cache_read_tokens >= $read AND cache_write_tokens >= $write AND cost + 1e-12 >= $cost
      AND (requests > 1 OR (input_tokens = $input AND output_tokens = $output
        AND cache_read_tokens = $read AND cache_write_tokens = $write AND abs(cost - $cost) < 1e-12))
  `);
  const add = db.prepare(addDailyUsage);
  const workspaces = new Map();
  for (const row of verified) {
    if (!workspaces.has(row.conversation_id)) workspaces.set(row.conversation_id, usageWorkspace(db, row.conversation_id));
    const workspace = workspaces.get(row.conversation_id);
    if (!workspace) continue;
    const moved = subtract.run({ day: row.day, provider: row.provider_id, model: row.model_id,
      input: row.input_tokens, output: row.output_tokens, read: row.cache_read_tokens, write: row.cache_write_tokens, cost: row.cost });
    if (moved.changes) add.run(workspace, row.day, row.provider_id, row.model_id, row.input_tokens, row.output_tokens,
      row.cache_read_tokens, row.cache_write_tokens, row.cost, row.started_at);
  }
  db.exec("DELETE FROM weave_usage_daily WHERE workspace = '' AND requests = 0");
}

// Run inside the migration or repricing transaction. Request events are pruned
// independently of both daily totals and the much shorter replay ledger.
function repairUsageDailyCosts(db, { providerId, modelId, deltas } = {}) {
  const scoped = providerId && modelId;
  const groups = db.prepare(`
    SELECT workspace, day, provider_id, model_id, COUNT(*) AS requests,
      SUM(input_tokens) AS input, SUM(output_tokens) AS output,
      SUM(cache_read_tokens) AS read, SUM(cache_write_tokens) AS write,
      SUM(cost_usd) AS cost, MAX(started_at) AS latest
    FROM weave_request_events
    ${scoped ? 'WHERE provider_id = ? AND model_id = ?' : ''}
    GROUP BY workspace, day, provider_id, model_id
  `).all(...(scoped ? [providerId, modelId] : []));
  // Only a complete match can replace the whole amount. For a partial day,
  // preserve the cost of missing events and apply only this run's known delta.
  const update = db.prepare(`
    UPDATE weave_usage_daily
    SET cost = CASE WHEN requests = $requests THEN $cost ELSE MAX($cost, cost + $delta) END
    WHERE workspace = $workspace AND day = $day AND provider_id = $provider_id AND model_id = $model_id
      AND updated_at >= $latest AND (
        (requests = $requests AND input_tokens = $input AND output_tokens = $output
          AND cache_read_tokens = $read AND cache_write_tokens = $write AND cost <> $cost)
        OR (requests > $requests AND input_tokens >= $input AND output_tokens >= $output
          AND cache_read_tokens >= $read AND cache_write_tokens >= $write
          AND $delta <> 0 AND cost + $delta + 1e-12 >= $cost)
      )
  `);
  for (const group of groups) {
    const delta = deltas?.get(JSON.stringify([group.workspace, group.day])) ?? 0;
    update.run({ ...group, delta });
  }
}

module.exports = { addDailyUsage, usageProjectIndex, migrateUsageProjects, repairUsageDailyCosts, usageWorkspace };
