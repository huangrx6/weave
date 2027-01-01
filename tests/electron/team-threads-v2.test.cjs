const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { SCHEMA_VERSION } = require('../../electron/main/core/db/migrations.cjs');
const {
  approveThreadPlan,
  archiveThread,
  continueOrchestratorRelay,
  createAndStartThread,
  createThread,
  deleteThreadCascade,
  deliverThreadWorktree,
  dispatchThread,
  getBlackboardEntry,
  getThread,
  getThreadAttentionCounts,
  getThreadAttentionSnapshot,
  inspectThreadDiff,
  inspectThreadMergeConflicts,
  inspectThreadRuntimeLocation,
  listBlackboardEntries,
  listThreads,
  listThreadEvents,
  pauseInterruptedTeamRuns,
  postThreadEscalation,
  prepareThreadWorktree,
  projectBlackboardForThread,
  proposeThreadPlan,
  readThreadArtifact,
  recoverTeamThreadsOnStartup,
  replyThreadEscalation,
  rerunWorkerFromBlackboard,
  resolveThreadPermission,
  saveTeamBot,
  saveTeamSettings,
  sendThreadMessage,
  setThreadDependencies,
  setThreadExecutorForTest,
  shutdownTeamMcpBridge,
  shutdownTeamOrchestrator,
  updateThread,
  upsertBlackboardEntry,
  waitForTeamExecutionsForTest,
  writeThreadArtifact,
} = require('../../electron/main/domains/team/index.cjs');
const {
  attachThreadTerminal,
  createThreadTerminalManager,
  detachThreadTerminal,
  hibernateThreadTerminal,
  shutdownThreadTerminals,
  startThreadTerminal,
  writeThreadTerminal,
} = require('../../electron/main/domains/team/team-thread-terminal.cjs');

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function createFixture(t, { withGit = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-team-v2-'));
  const userData = path.join(dir, 'user-data');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });

  const prevDb = process.env.PI_STUDIO_DB;
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  process.env.PI_STUDIO_DB = path.join(userData, 'pi-studio.sqlite');
  process.env.PI_STUDIO_USER_DATA = userData;

  if (withGit) {
    gitSync(repo, ['init', '-b', 'main']);
    gitSync(repo, ['config', 'user.name', 'Test User']);
    gitSync(repo, ['config', 'user.email', 'test@example.com']);
    fs.writeFileSync(path.join(repo, 'app.js'), 'export const version = 1;\n', 'utf8');
    gitSync(repo, ['add', 'app.js']);
    gitSync(repo, ['commit', '-m', 'init']);
  }

  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: repo, name: 'repo' });

  t.after(async () => {
    setThreadExecutorForTest(null);
    await waitForTeamExecutionsForTest();
    shutdownThreadTerminals();
    await shutdownTeamOrchestrator();
    await shutdownTeamMcpBridge();
    closeStudioDatabase();
    if (prevDb === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = prevDb;
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return { dir, userData, repo, studio };
}

test('v61 migration strips legacy readingSnapshots from weave_team_thread_events', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-v61-migration-'));
  const dbPath = path.join(tempDir, 'studio.sqlite');
  const { createStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const initial = createStudioDatabase(dbPath);
  const now = Date.now();
  initial.db.prepare(
    'INSERT INTO weave_workspaces (cwd, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
  ).run(tempDir, 'legacy', now, now);
  initial.db.prepare(
    'INSERT INTO weave_team_threads (id, seq_no, workspace, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('t1', 1, tempDir, 'legacy', now, now);
  initial.db.prepare(
    'INSERT INTO weave_team_thread_events (id, thread_id, turn_no, kind, content, payload_json, resolved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    'e1',
    't1',
    1,
    'agent_turn',
    '回答',
    JSON.stringify({ model: 'mock/fast', readingSnapshots: [{ at: 1, tools: 6, chars: 0, hash: 'x' }] }),
    1,
    now,
  );
  initial.db.exec('PRAGMA user_version = 60');
  initial.close();

  const migrated = createStudioDatabase(dbPath);
  try {
    assert.equal(Number(migrated.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
    const row = migrated.db.prepare('SELECT payload_json FROM weave_team_thread_events WHERE id = ?').get('e1');
    const parsed = JSON.parse(row.payload_json);
    assert.equal(Object.hasOwn(parsed, 'readingSnapshots'), false);
    assert.equal(parsed.model, 'mock/fast');
  } finally {
    migrated.close();
  }
});

test('SQLite schema preserves legacy data and team_bots across upgrade without restoring removed fields', (t) => {
  const { studio, repo } = createFixture(t, { withGit: false });
  assert.equal(studio.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.ok(studio.db.prepare('PRAGMA table_info(weave_team_bots)').all().some(column =>
    column.name === 'binding_configured' && column.notnull === 1));

  const threadCols = new Set(
    studio.db.prepare('PRAGMA table_info(weave_team_threads)').all().map((r) => r.name),
  );
  assert.equal(threadCols.has('board_nodes_json'), true, 'missing board_nodes_json column');
  assert.equal(threadCols.has('board_thumbnail_svg'), true, 'missing board_thumbnail_svg column');

  const thread = createThread(repo, { kind: 'standalone', title: '历史会话' });
  studio.db.prepare('UPDATE weave_team_threads SET board_nodes_json = ?, board_thumbnail_svg = ? WHERE id = ?')
    .run('[{"id":"legacy"}]', '<svg/>', thread.id);
  const updated = updateThread(thread.id, { title: '会话', boardNodes: [], boardThumbnailSvg: '' });
  assert.equal(Object.hasOwn(updated, 'boardNodes'), false);
  assert.equal(Object.hasOwn(updated, 'boardThumbnailSvg'), false);
  const original = studio.db.prepare('SELECT board_nodes_json, board_thumbnail_svg FROM weave_team_threads WHERE id = ?').get(thread.id);
  assert.equal(original.board_nodes_json, '[{"id":"legacy"}]');
  assert.equal(original.board_thumbnail_svg, '<svg/>');

  studio.setSetting('studio.teamSettings.v1', { boardAutoDraw: true, boardModelRef: 'old/model' });
  const settings = saveTeamSettings({ boardModelRef: 'ignored/model', defaultIsolation: 'workspace' });
  assert.equal(settings.defaultIsolation, 'workspace');
  assert.equal(Object.hasOwn(settings, 'boardModelRef'), false);
  assert.equal(Object.hasOwn(settings, 'boardAutoDraw'), false);
  assert.equal(studio.getSetting('studio.teamSettings.v1').boardModelRef, 'old/model');

  const tables = studio.db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND (name GLOB 'weave_team_*' OR name GLOB 'team_*') ORDER BY name`)
    .all()
    .map((r) => r.name);
  const tableSet = new Set(tables);
  for (const required of [
    'team_board_images',
    'team_bot_templates',
    'team_bots',
    'team_thread_blackboard',
    'team_thread_dependencies',
    'team_thread_events',
    'team_threads',
  ]) {
    assert.equal(tableSet.has('weave_' + required), true, `missing v2 table ${required}`);
  }
  for (const dropped of [
    'team_rooms',
    'team_room_bots',
    'team_room_messages',
    'team_board_tasks',
    'team_board_task_dependencies',
    'team_board_task_runs',
    'team_squads',
  ]) {
    assert.equal(tableSet.has(dropped) || tableSet.has('weave_' + dropped), false, `legacy v1 table ${dropped} should be dropped`);
  }

  // Simulate upgrading from v50 with legacy v1 tables and an existing bot preset.
  const bot = saveTeamBot({ name: '保留预设', engineId: 'codex', roleKind: 'worker' });
  studio.db.exec(`
    CREATE TABLE team_rooms (id TEXT PRIMARY KEY, workspace TEXT, name TEXT);
    CREATE TABLE team_board_tasks (id TEXT PRIMARY KEY, workspace TEXT, title TEXT);
    PRAGMA user_version = 50;
  `);
  closeStudioDatabase();

  const upgraded = getStudioDatabase();
  const afterTables = upgraded.db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND (name GLOB 'weave_team_*' OR name GLOB 'team_*') ORDER BY name`)
    .all()
    .map((r) => r.name);
  assert.equal(afterTables.includes('team_rooms'), false);
  assert.equal(afterTables.includes('team_board_tasks'), false);
  assert.equal(afterTables.includes('weave_team_threads'), true);
  assert.equal(afterTables.includes('weave_team_thread_blackboard'), true);

  const preserved = upgraded.db.prepare('SELECT id, name FROM weave_team_bots WHERE id = ?').get(bot.id);
  assert.equal(preserved?.id, bot.id);
  assert.equal(preserved.name, '', 'role data only belongs to the profile library');
  assert.equal(require('../../electron/main/domains/team/index.cjs').getTeamBot(bot.id).name, '保留预设');
});

test('2-level thread tree guard rejects 3rd level nesting and DFS cycle guard rejects circular dependencies', (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const root = createThread(repo, { kind: 'orchestrator', title: '项目经理的对话' });
  const workerA = createThread(repo, { kind: 'worker', parentThreadId: root.id, title: '子线程 A' });
  const workerB = createThread(repo, { kind: 'worker', parentThreadId: root.id, title: '子线程 B' });

  // 3rd level nesting must throw!
  assert.throws(
    () => createThread(repo, { kind: 'worker', parentThreadId: workerA.id, title: '非法孙线程' }),
    /两层|子线程/,
  );

  // Valid DAG edge A -> B
  setThreadDependencies(workerB.id, [workerA.id]);
  assert.deepEqual(getThread(workerB.id).dependsOnIds, [workerA.id]);

  // Circular edge B -> A must throw!
  assert.throws(
    () => setThreadDependencies(workerA.id, [workerB.id]),
    /循环依赖|环/,
  );
  // Self-dependency must throw!
  assert.throws(
    () => setThreadDependencies(workerA.id, [workerA.id]),
    /自身|循环/,
  );
});

test('Shared Blackboard (Section 4.6): Scoped Push projection, artifact path-traversal protection, human edit & rerun, and cascade cleanup', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const root = createThread(repo, { kind: 'orchestrator', title: '需求项目经理' });
  const workerA = createThread(repo, { kind: 'worker', parentThreadId: root.id, title: '接口设计师' });
  const workerB = createThread(repo, {
    kind: 'worker',
    parentThreadId: root.id,
    title: '前端接入',
    dependsOnIds: [workerA.id],
    inputKeys: ['api_schema.endpoints'],
  });
  const workerUnrelated = createThread(repo, { kind: 'worker', parentThreadId: root.id, title: '无关旁路' });

  // Write structured artifact & reject path traversal
  const art = writeThreadArtifact(repo, root.id, 'openapi.yaml', 'openapi: 3.1.0\npaths: {}\n');
  assert.match(art.ref, /openapi\.yaml$/);
  const readBack = readThreadArtifact(repo, root.id, art.ref);
  assert.match(readBack.content, /openapi: 3\.1\.0/);
  assert.throws(() => readThreadArtifact(repo, root.id, '../../etc/passwd'), /非法|越界|路径/);

  // Publish entries from workerA and workerUnrelated
  upsertBlackboardEntry(root.id, {
    key: 'api_schema',
    producerThreadId: workerA.id,
    summary: '完成用户与订单接口定义',
    data: {
      endpoints: ['/v1/orders', '/v1/users'],
      internalNotes: '不应该污染只订阅 endpoints 的下游',
    },
    artifacts: [{ ref: art.ref, kind: 'yaml', desc: 'OpenAPI 规范' }],
    codeRef: { branch: 'feat/api', contractFiles: ['src/api.ts'] },
  });
  upsertBlackboardEntry(root.id, {
    key: 'unrelated_secret',
    producerThreadId: workerUnrelated.id,
    summary: '旁路调试信息',
    data: { noise: 'NEVER_LEAK_THIS' },
  });

  // Scoped Push for workerB: ONLY projects `api_schema.endpoints`, NEVER leaks `unrelated_secret` or `internalNotes`!
  const projection = projectBlackboardForThread(getThread(workerB.id));
  assert.equal(projection.entries.length, 1);
  assert.equal(projection.entries[0].key, 'api_schema');
  assert.deepEqual(projection.entries[0].data.endpoints, ['/v1/orders', '/v1/users']);
  assert.equal(JSON.stringify(projection).includes('NEVER_LEAK_THIS'), false);
  assert.equal(JSON.stringify(projection).includes('internalNotes'), false);

  // Mark workerA settled/ready so workerB's dependency is satisfied before human blackboard edit & rerun.
  updateThread(workerA.id, { displayState: 'ready', internalSubstate: 'ready_for_review' });

  // Human edits blackboard entry and reruns downstream workerB -> workerB receives updated value!
  upsertBlackboardEntry(root.id, {
    key: 'api_schema',
    producerThreadId: workerA.id,
    summary: '人工修订：追加分页接口',
    data: { endpoints: ['/v1/orders', '/v1/users', '/v1/orders/paged'] },
  });
  assert.equal(getBlackboardEntry(root.id, 'api_schema').data.endpoints.length, 3);

  let observedPrompt = '';
  setThreadExecutorForTest(async ({ prompt }) => {
    observedPrompt = prompt;
    return { status: 'completed', summary: '已按最新黑板接入分页接口' };
  });
  await rerunWorkerFromBlackboard(workerB.id);
  await waitForTeamExecutionsForTest();
  assert.match(observedPrompt, /\/v1\/orders\/paged/);

  // Cascade delete cleans up blackboard entries AND .weave/threads/<rootId>/artifacts/
  const artifactDir = path.join(repo, '.weave', 'threads', root.id, 'artifacts');
  assert.equal(fs.existsSync(artifactDir), true);
  await deleteThreadCascade(root.id);
  assert.equal(fs.existsSync(artifactDir), false);
  assert.equal(listBlackboardEntries(root.id).length, 0);
  assert.equal(listThreads(repo, { includeSettled: true }).length, 0);
});

test('stopping during a throttled burst retains partial prose, checklist and attempt identity on resume', async t => {
  const { repo } = createFixture(t, { withGit: false });
  const { stopThread } = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
  saveTeamSettings({ defaultIsolation: 'workspace' });
  const pending = Promise.withResolvers();
  let n = 0;
  setThreadExecutorForTest(async ({ onTranscriptUpdate, signal, prompt }) => {
    assert.doesNotMatch(prompt, /:::board|:::card/);
    if (++n === 2) return { status: 'completed', summary:'核对完成，只有 3 个文件。' };
    onTranscriptUpdate([{role:'assistant', content:'第一段'}]);
    onTranscriptUpdate([
      {role:'assistant', content:'第一段，尚未通过测试。'},
      {role:'toolResult',toolName:'todo',details:{tasks:[{title:'核对',status:'in_progress'}]}},
    ]);
    pending.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
    throw new Error('cancelled');
  });
  const {id} = await createAndStartThread(repo, {
    title:'中断测试',prompt:'检查工作树',isolation:'workspace',engineId:'pi-studio',
  });
  await pending.promise;
  await stopThread(id);
  const before = listThreadEvents(id).find(e=>e.kind==='agent_turn');
  assert.equal(before.content,'第一段，尚未通过测试。');
  assert.equal(before.payload.stopped,true);
  assert.equal(before.payload.todos[0].title,'核对');
  dispatchThread(id,{ userEventId:before.payload.userEventId, trigger:'resume' });
  await waitForTeamExecutionsForTest();
  const turns = listThreadEvents(id).filter(e=>e.kind==='agent_turn');
  assert.equal(turns.length,2);
  assert.equal(turns[0].payload.streaming, false);
  assert.equal(turns[1].payload.userEventId,before.payload.userEventId);
  assert.equal(turns[1].content,'核对完成，只有 3 个文件。');
  assert.equal(turns[1].payload.streaming, false);
});

test('compaction status can stream alone and remains a separate step outside the final reply', async t => {
  const { repo } = createFixture(t, { withGit: false });
  saveTeamSettings({ defaultIsolation: 'workspace' });
  const { onTeamStateChanged } = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
  const live = [];
  t.after(onTeamStateChanged(event => {
    if (event.streamEvent) live.push(event.streamEvent.payload.steps);
  }));
  setThreadExecutorForTest(async ({ onTranscriptUpdate }) => {
    const block = { type: 'compaction', id: 'compaction:0', manual: false, status: 'running', error: 'private' };
    onTranscriptUpdate([{ role: 'assistant', content: [block] }]);
    block.status = 'completed';
    onTranscriptUpdate([{ role: 'assistant', content: [block] }]);
    return { status: 'completed', transcript: [{ role: 'assistant', content: [block, { type: 'text', text: '已核对' }] }] };
  });
  const thread = await createAndStartThread(repo, { title: '压缩', prompt: '检查', isolation: 'workspace', engineId: 'pi-studio' });
  await waitForTeamExecutionsForTest();
  const turn = listThreadEvents(thread.id).find(event => event.kind === 'agent_turn');
  assert.equal(turn.content, '已核对');
  assert.deepEqual(live.map(steps => steps[0].status), ['running', 'completed']);
  assert.deepEqual(turn.payload.steps[0], { kind: 'compaction', id: 'compaction:0', manual: false, status: 'completed' });
  assert.deepEqual(turn.payload.toolCalls, []);
});

test('leader and worker replies snapshot only their own usage at settlement, never on stream or replay', async t => {
  const { repo, studio } = createFixture(t, { withGit: false });
  const { createUsageReporter } = require('../../electron/main/domains/team/engines/engine-usage.cjs');
  saveTeamSettings({ defaultIsolation: 'workspace' });
  studio.db.exec('CREATE TABLE weave_durable_submissions (conversation_id INTEGER, request_id TEXT, status TEXT)');
  let workerId;
  let count = 0;
  setThreadExecutorForTest(async ({ thread, bot, run, onTranscriptUpdate }) => {
    if (thread.kind === 'worker') {
      workerId = thread.id;
      const publicId = 'team-task-' + workerId;
      studio.insertConversation({ id: '42', publicId, workspace: repo, kind: 'durable' });
      studio.db.prepare("INSERT INTO weave_durable_submissions VALUES (42, ?, 'done')").run(run.id);
      studio.recordRequestEvent({ requestId: 'member', conversationPublicId: publicId, at: Date.now(),
        inputTokens: 18, outputTokens: 2 });
    } else {
      const report = createUsageReporter({ thread, run, bot, spec: { id: bot.engineId } });
      report({ totalTokens: ++count * 100 }, 'completed', 'cli');
    }
    const transcript = [{ role: 'assistant', content: [{ type: 'text', text: '已核对' }] }];
    onTranscriptUpdate(transcript);
    const current = listThreadEvents(thread.id).find(e => e.id === run.id);
    assert.equal(current.payload.turnMetrics, undefined);
    return { status: 'completed', transcript, tokens: 999 };
  });
  const parent = await createAndStartThread(repo, {
    title: '用量', prompt: '检查', launchMode: 'plan', isolation: 'workspace', engineId: 'codex',
  });
  await waitForTeamExecutionsForTest();
  const worker = saveTeamBot({ name: '用量分析', engineId: 'pi-studio' });
  const plan = proposeThreadPlan(parent.id, { nodes: [{ key: 'spec', title: '分析', botPresetId: worker.id, isolation: 'workspace' }] });
  approveThreadPlan(parent.id, plan.id, { autoAdvance: true });
  await waitForTeamExecutionsForTest();
  studio.db.exec('DELETE FROM weave_request_events; DELETE FROM weave_external_usage');
  const metrics = id => listThreadEvents(id).filter(e => e.kind === 'agent_turn').map(e => e.payload.turnMetrics);
  assert.deepEqual(metrics(parent.id), [{ totalTokens: 100 }, { totalTokens: 200 }]);
  assert.deepEqual(metrics(workerId), [{
    requestCount: 1, inputTokens: 18, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 20,
  }]);
});

test('Codex resume snapshots stay private and only verified turn deltas affect the answer, thread and dashboard', async t => {
  const { repo, studio } = createFixture(t, { withGit: false });
  const { createUsageReporter } = require('../../electron/main/domains/team/engines/engine-usage.cjs');
  const { createStreamAccumulator } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  let n = 0;
  setThreadExecutorForTest(async context => {
    const acc = createStreamAccumulator('prompt', 'codex', context.task);
    const send = frame => acc.ingestLine(JSON.stringify(frame));
    send({ type: 'thread.started', thread_id: 'session-id' });
    send({ type: 'item.completed', item: { type: 'agent_message', text: '完成' } });
    if (++n !== 2) send({ type: 'turn.completed', usage: {
      input_tokens: n * 100, cached_input_tokens: n * 80, output_tokens: n * 20, reasoning_output_tokens: n * 7,
    } });
    const report = createUsageReporter({ ...context, spec: { id: 'codex' } });
    report(acc.readUsage(), 'done', 'stream-json', acc.usageSnapshot());
    return { status: 'completed', engineSessionId: acc.state.sessionId, tokens: acc.state.tokens, transcript: acc.buildTranscript() };
  });
  const { id } = await createAndStartThread(repo, { prompt: '开始', engineId: 'codex', isolation: 'workspace' });
  await waitForTeamExecutionsForTest();
  for (const content of ['未报告用量', '重建基准', '续接']) {
    sendThreadMessage(id, { content });
    await waitForTeamExecutionsForTest();
  }
  const turns = listThreadEvents(id).filter(e => e.kind === 'agent_turn').map(e => e.payload);
  assert.ok(turns.every(p => !p.error), getThread(id).lastError);
  assert.deepEqual(turns.map(p => [p.codexUsage?.scope, p.tokens, p.turnMetrics?.reasoningOutputTokens]), [
    ['turn', 120, 7], ['unavailable', 0, undefined], ['unavailable', 0, undefined], ['turn', 120, 7],
  ]);
  assert.ok(turns.every(p => p.codexUsage.protocol === 'stream-json' && !p.codexUsageBaseline));
  assert.equal(getThread(id).totalTokens, 240);
  assert.equal(studio.db.prepare('SELECT SUM(total_tokens) AS total FROM weave_external_usage').get().total, 240);
});

test('leader and relay preserve literal card syntax as public text without interpreting it', async t => {
  const { repo, studio } = createFixture(t, { withGit: false });
  const { onTeamStateChanged } = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
  saveTeamSettings({ defaultIsolation: 'workspace' });
  const live = [];
  t.after(onTeamStateChanged(event => {
    if (event.streamEvent) live.push(event.streamEvent);
  }));
  let count = 0;
  setThreadExecutorForTest(async ({ thread, onTranscriptUpdate }) => {
    if (thread.kind === 'worker') return { status: 'completed', summary: '通过' };
    const title = ++count === 1 ? '计划' : '验收';
    const text = title + '\n:::card title="进度"\n<h2>' + title + '</h2>\n:::endcard';
    const transcript = [{role:'assistant', content:[{type:'text', text}]}];
    onTranscriptUpdate(transcript);
    return { status:'completed', transcript };
  });
  const parent = await createAndStartThread(repo, {
    title:'回执', prompt:'检查', launchMode:'plan', isolation:'workspace', engineId:'pi-studio',
  });
  await waitForTeamExecutionsForTest();
  const worker = saveTeamBot({ name: '回执分析', engineId: 'pi-studio' });
  const plan = proposeThreadPlan(parent.id, { nodes:[{key:'spec', title:'分析', botPresetId: worker.id, isolation:'workspace'}] });
  approveThreadPlan(parent.id, plan.id, {autoAdvance:true});
  await waitForTeamExecutionsForTest();
  const replies = listThreadEvents(parent.id).filter(e => e.kind === 'agent_turn');
  const expected = ['计划', '验收'].map(title => title + '\n:::card title="进度"\n<h2>' + title + '</h2>\n:::endcard');
  assert.deepEqual(replies.map(e => e.content), expected);
  for (const reply of replies) {
    const patch = live.find(delta => delta.id === reply.id && delta.content === reply.content);
    assert.ok(patch?.payload.streamSeq > 0);
    assert.ok(reply.payload.streamSeq > patch.payload.streamSeq);
    assert.equal(patch.payload.streaming, true);
    assert.equal(reply.payload.streaming, false);
    assert.equal(Object.hasOwn(patch.payload, 'boardPresentation'), false);
  }
  assert.equal(studio.db.prepare("SELECT count(*) AS n FROM weave_team_thread_events WHERE payload_json LIKE '%shellHtml%'").get().n, 0);
});

test('manual plan uses the selected leader, validates edited file ownership and dispatches atomically', async t => {
  const { repo, studio } = createFixture(t, { withGit: false });
  saveTeamSettings({ defaultIsolation: 'workspace' });
  const role = saveTeamBot({ name: 'Reader', roleKind: 'researcher', engineId: 'pi-studio' });
  const nodes = [
    { key: 'format', title: '格式化', engineId: 'codex', acceptanceCriteria: '保留数值精度',
      writePaths: [' src\\value.ts ', 'src/VALUE.ts'] },
    { key: 'audit', title: '核对精度', botPresetId: role.id, dependsOnKeys: ['format'], writePaths: ['SRC/value.ts'] },
  ];
  const calls = [];
  setThreadExecutorForTest(async ({ task, prompt, thread }) => {
    calls.push({ task, prompt, thread });
    if (thread.kind === 'orchestrator') return { status: 'completed', summary: '```pi-dag\n' + JSON.stringify({ nodes }) + '\n```' };
    return { status: 'completed', summary: '已处理' };
  });
  const root = require('./helpers/legacy-team-plan.cjs')(repo, { title: '精度', prompt: '修复小数值', engineId: 'codex', launchMode: 'plan' });
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(root.id).internalSubstate, 'awaiting_plan', getThread(root.id).lastError);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].thread.engineId, 'codex');
  assert.equal(calls[0].task.manualLead, true);
  assert.equal(calls[0].task.fileAccess, 'read-only');
  assert.match(calls[0].prompt, /writePaths/);
  assert.equal(calls[0].task.displayText, '修复小数值');
  assert.equal(calls[0].prompt.match(/修复小数值/g)?.length, 1);
  assert.ok(calls[0].prompt.includes(role.id));
  const plan = listThreadEvents(root.id).find(e => e.kind === 'plan_proposal');
  const answer = listThreadEvents(root.id).find(e => e.kind === 'agent_turn');
  assert.equal(answer.payload.finalContent, plan.content);
  assert.match(answer.payload.steps.at(-1).text, /pi-dag/);
  assert.deepEqual(plan.payload.nodes[0].writePaths, ['src/value.ts']);
  const approve = nodesOverride => approveThreadPlan(root.id, plan.id, { autoAdvance: false, nodesOverride });
  assert.throws(() => approve(), /唯一负责人/);
  for (const file of ['../a', 'a/../b', '/tmp/a', 'C:\\a', 'src//a', './x', 'a?b', 'a*', 'a[0]', 'a\nb']) {
    assert.throws(() => approve([{ ...nodes[0], writePaths: [file] }]), /项目相对路径/);
  }
  const amended = [nodes[0], { ...nodes[1], writePaths: [] }];
  assert.throws(() => approve([amended[0], { ...amended[1], engineId: 'codex' }]), /不一致/);
  assert.throws(() => approve([amended[0], { ...amended[1], dependsOnKeys: 'format' }]), /键数组/);
  studio.db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON weave_team_threads
      WHEN NEW.title = '核对精度' BEGIN SELECT RAISE(ABORT, 'second insert failed'); END`);
  assert.throws(() => approve(amended), /second insert failed/);
  studio.db.exec('DROP TRIGGER fail_second');
  assert.equal(listThreads(repo).filter(t => t.parentThreadId === root.id).length, 0);
  const approved = approve(amended);
  assert.throws(() => approve(amended), /已审批/);
  await waitForTeamExecutionsForTest();
  assert.deepEqual(calls.slice(1).map(c => c.thread.id), approved.event.payload.createdThreadIds);
  assert.equal(calls[1].thread.isolation, 'worktree', 'shared team defaults cannot bypass group integration');
  assert.equal(calls[1].task.fileAccess, 'read-only', 'a non-Git workspace cannot isolate code changes');
  assert.equal(calls[2].task.fileAccess, 'read-only');
  assert.equal(calls[1].task.manualLead, undefined);
  assert.equal(calls[1].task.displayText, '格式化\n\n验收要求\n保留数值精度');
  assert.equal(calls[2].task.displayText, '核对精度');
  assert.match(calls[2].prompt, /team_publish_result.*audit/);
  assert.match(calls[1].prompt, /保留数值精度/);
  assert.match(calls[1].prompt, /src\/value\.ts/);
  assert.match(calls[2].prompt, /本次没有分配写入文件/);
  assert.equal(calls[2].thread.botPresetId, role.id);
  assert.equal(calls[2].thread.engineId, 'pi-studio');
  assert.equal(getThread(root.id).displayState, 'ready');
  const { areThreadDependenciesSatisfied } = require('../../electron/main/domains/team/index.cjs');
  const [first, second] = approved.threads;
  const accept = id => archiveThread(id, { acceptResult: true });
  updateThread(first.id, { verifyStatus: 'failed', reviewVerdict: 'changes_requested' });
  assert.throws(() => accept(first.id), /尚未通过/);
  setThreadExecutorForTest(async ({ thread }) => {
    assert.equal(thread.resultEnvelope, null);
    return { status: 'completed', summary: '已补充分支条件' };
  });
  sendThreadMessage(first.id, { content: '补充分支条件', rework: true });
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(first.id).verifyStatus, 'none');
  assert.equal(getThread(first.id).reviewVerdict, '');
  assert.equal(getThread(first.id).resultEnvelope.summary, '已补充分支条件');
  assert.equal(accept(first.id).internalSubstate, 'accepted');
  assert.equal(areThreadDependenciesSatisfied(second), true);
  assert.throws(() => accept(first.id), /已完成/);
  assert.throws(() => archiveThread(second.id), /单独归档/);
  await assert.rejects(deleteThreadCascade(second.id), /单独删除/);
  assert.throws(() => archiveThread(root.id), /仍有成员/);
  assert.equal(accept(second.id).internalSubstate, 'accepted');
  assert.equal(archiveThread(root.id).internalSubstate, 'archived');
  assert.equal(areThreadDependenciesSatisfied({ dependsOnIds: [second.id] }), true);
});

test('manual plan lead stays read-only during receipts and human follow-ups without proposing again', async t => {
  const { repo } = createFixture(t, { withGit: false });
  saveTeamSettings({ defaultIsolation: 'workspace' });
  const calls = [];
  setThreadExecutorForTest(async ({ task, prompt, thread }) => {
    calls.push({ task, prompt, thread });
    return { status: 'completed', summary: calls.length === 1
      ? JSON.stringify({ nodes: [{ key: 'notes', title: '总结' }] }) : '已汇总' };
  });
  const root = require('./helpers/legacy-team-plan.cjs')(repo, { title: '总结项目', prompt: '按步骤总结', engineId: 'codex', launchMode: 'plan' });
  await waitForTeamExecutionsForTest();
  const proposal = listThreadEvents(root.id).find(e => e.kind === 'plan_proposal');
  approveThreadPlan(root.id, proposal.id, { autoAdvance: true });
  await waitForTeamExecutionsForTest();
  sendThreadMessage(root.id, { content: '请再解释一下' });
  await waitForTeamExecutionsForTest();
  const leads = calls.filter(c => c.thread.id === root.id);
  assert.equal(leads.length, 3);
  for (const { task } of leads) {
    assert.equal(task.manualLead, true);
    assert.equal(task.fileAccess, 'read-only');
  }
  for (const { prompt } of leads.slice(1)) assert.match(prompt, /本轮项目经理只读/);
  assert.equal(listThreadEvents(root.id).filter(e => e.kind === 'plan_proposal').length, 1);
  assert.equal(getThread(root.id).displayState, 'ready');
});

test('manual rework retains failed diff checks and successful rechecks dispatch waiting tasks exactly once', async t => {
  const { repo } = createFixture(t);
  const { triggerThreadAutoReview, verifyThreadAndResume } = require('../../electron/main/domains/team/index.cjs');
  const nodes = [{ key: 'a', title: '修订' }, { key: 'b', title: '下游', isolation: 'workspace', dependsOnKeys: ['a'] }];
  let attempts = 0;
  let downstream = 0;
  let reviewAccess;
  setThreadExecutorForTest(async ({ task, thread, worktreeInfo }) => {
    if (task.ephemeral) {
      reviewAccess = task.fileAccess;
      return { status: 'completed', summary: '{"verdict":"approved","notes":[],"summary":"通过"}' };
    }
    if (thread.kind === 'orchestrator') return { status: 'completed', summary: JSON.stringify({ nodes }) };
    if (thread.title === '修订') {
      attempts++;
      fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), 'export const version = ' + (attempts + 1) + ';\n');
      if (attempts === 1) updateThread(thread.id, { verifyStatus: 'failed', reviewVerdict: 'changes_requested' });
    } else downstream++;
    return { status: 'completed', summary: '已处理' };
  });
  const root = require('./helpers/legacy-team-plan.cjs')(repo, { title: '版本更新', prompt: '版本更新', launchMode: 'plan', engineId: 'pi-studio' });
  await waitForTeamExecutionsForTest();
  const proposal = listThreadEvents(root.id).find(e => e.kind === 'plan_proposal');
  const { threads: [source] } = approveThreadPlan(root.id, proposal.id, { autoAdvance: false });
  await waitForTeamExecutionsForTest();
  assert.throws(() => archiveThread(source.id, { acceptResult: true }), /工作树/);
  sendThreadMessage(source.id, { content: '退回修订', rework: true });
  await waitForTeamExecutionsForTest();
  assert.equal(attempts, 2);
  assert.equal(getThread(source.id).verifyStatus, 'failed');
  assert.equal(getThread(source.id).reviewVerdict, 'changes_requested');
  assert.equal(downstream, 0);
  const passed = await verifyThreadAndResume(source.id, { command: 'exit 0' });
  assert.equal(passed.ok, true);
  assert.equal(downstream, 0);
  await triggerThreadAutoReview(source.id);
  await waitForTeamExecutionsForTest();
  assert.equal(reviewAccess, 'read-only');
  assert.equal(downstream, 1);
  assert.equal(getThread(root.id).displayState, 'ready');
});

test('CLI turns keep completed Codex messages separate and never count a completion notice as a reply', async t => {
  const { repo } = createFixture(t, { withGit: false });
  const { createStreamAccumulator } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const message = (id, text, phase) => ({ type: 'item.completed', item: { type: 'agent_message', id, text, phase } });
  const run = async events => {
    const acc = createStreamAccumulator('核对', 'codex');
    for (const event of events) acc.ingestLine(JSON.stringify(event));
    acc.ingestLine(JSON.stringify({ type: 'turn.completed' }));
    setThreadExecutorForTest(async () => ({ status: 'completed', transcript: acc.buildTranscript(), summary: acc.summary() }));
    const thread = await createAndStartThread(repo, { title: '核对', prompt: '核对', engineId: 'codex', isolation: 'workspace' });
    await waitForTeamExecutionsForTest();
    return listThreadEvents(thread.id).find(event => event.kind === 'agent_turn');
  };
  const answer = '先检查入口。\n\n然后确认依赖。';
  for (const ids of [['progress', 'answer'], [undefined, undefined]]) {
    const split = await run([message(ids[0], '正在核对'), message(ids[1], answer)]);
    assert.equal(split.content, '正在核对\n\n' + answer);
    assert.equal(split.payload.finalContent, answer);
    assert.deepEqual(split.payload.steps.map(step => step.text), ['正在核对', answer]);
    assert.equal(split.payload.hasAnswer, true);
  }
  const single = await run([{ ...message('answer', '先检查'), type: 'item.updated' }, message('answer', answer)]);
  assert.equal(single.content, answer);
  assert.equal(single.payload.finalContent, undefined);
  assert.equal(single.payload.steps.length, 1);
  const progress = await run([message('intro', '已检查入口'), message('more', '继续核对', 'commentary')]);
  assert.equal(progress.payload.finalContent, '');
  assert.equal(progress.payload.hasAnswer, false);
  assert.equal(progress.payload.continuation, 'blocked');
  const empty = await run([{ type: 'item.completed', item: {
    type: 'command_execution', id: 'cmd', command: 'pwd', exit_code: 0,
  } }]);
  assert.equal(empty.content, '已完成本轮执行');
  assert.equal(empty.payload.steps[0].kind, 'tool');
  assert.equal(empty.payload.hasAnswer, false);
  assert.equal(empty.payload.continuation, 'blocked');
});

test('a manual CLI plan accepts strict JSON without MCP, supersedes previous drafts and never dispatches prose', async t => {
  const { repo } = createFixture(t, { withGit: false });
  const { createStreamAccumulator } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
  const role = saveTeamBot({ name: 'Planner', engineId: 'claude-code', enableTeamMcp: false });
  const proposal = title => JSON.stringify({ summary: title, nodes: [{ key: 'analyse', title }] });
  const outputs = [proposal('第一次'), '修订如下\n```json\n' + proposal('修订') + '\n```'];
  const seen = [];
  setThreadExecutorForTest(async ({ task, bot, prompt }) => {
    seen.push([task.fileAccess, bot.enableTeamMcp]);
    const text = outputs.shift();
    const acc = createStreamAccumulator(prompt);
    if (bot.engineId === 'claude-code') {
      acc.ingestLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }));
      acc.ingestLine(JSON.stringify({ type: 'result', is_error: false, result: text }));
    } else {
      acc.ingestLine(JSON.stringify({ type: 'item.completed', item: { id: 'final', type: 'agent_message', text } }));
    }
    return { status: 'completed', transcript: acc.buildTranscript(), summary: acc.summary() };
  });
  const root = await createAndStartThread(repo, { title: '规划', prompt: '分析需求', launchMode: 'plan', botPresetId: role.id });
  await waitForTeamExecutionsForTest();
  const drafts = () => listThreadEvents(root.id).filter(e => e.kind === 'plan_proposal');
  assert.equal(drafts()[0]?.payload.nodes[0].title, '第一次', getThread(root.id).lastError);
  sendThreadMessage(root.id, { content: '请调整分工' });
  await waitForTeamExecutionsForTest();
  const [original, revised] = drafts();
  assert.deepEqual(seen, [['read-only', false], ['read-only', false]]);
  assert.equal(drafts().filter(e => !e.resolved).length, 1);
  assert.equal(revised.payload.nodes[0].title, '修订');
  const latestAnswer = listThreadEvents(root.id).filter(e => e.kind === 'agent_turn').at(-1);
  assert.equal(revised.payload.summaryInAnswer, true);
  assert.equal(latestAnswer.payload.finalContent, '修订');
  assert.equal(latestAnswer.payload.steps.at(-1).text, latestAnswer.content);
  assert.ok(latestAnswer.content.includes(proposal('修订')));
  assert.equal(original.payload.supersededByEventId, revised.id);
  assert.throws(() => approveThreadPlan(root.id, original.id), /新方案替代/);
  assert.equal(listThreads(repo).filter(t => t.parentThreadId).length, 0);

  outputs.push(proposal('Codex 的计划'), '| 执行者 | 任务 |\n| --- | --- |\n| A | 修改 |', proposal('普通对话的 JSON'));
  const codex = await createAndStartThread(repo, { title: '提案', prompt: '分析', launchMode: 'plan', engineId: 'codex' });
  await waitForTeamExecutionsForTest();
  assert.equal(listThreadEvents(codex.id).find(e => e.kind === 'plan_proposal')?.content, 'Codex 的计划');
  const malformed = await createAndStartThread(repo, { title: '无效计划', prompt: '分析', launchMode: 'plan', engineId: 'codex' });
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(malformed.id).displayState, 'needs_you');
  assert.match(getThread(malformed.id).lastError, /未返回可审批的分工/);
  const direct = await createAndStartThread(repo, { title: '普通对话', prompt: '返回 JSON', launchMode: 'direct', engineId: 'codex', isolation: 'workspace' });
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(direct.id).kind, 'standalone');
  assert.equal(listThreadEvents(direct.id).some(e => e.kind === 'plan_proposal'), false);
  assert.equal(seen.at(-1)[0], undefined);
});

test('stopped workers and discarded, unverified or rejected predecessors never unlock downstream work', async t => {
  const { repo } = createFixture(t, { withGit: false });
  const { areThreadDependenciesSatisfied } = require('../../electron/main/domains/team/team-thread-store.cjs');
  saveTeamSettings({ defaultIsolation: 'workspace' });
  const root = createThread(repo, { kind: 'orchestrator', title: '发布准备' });
  const plan = proposeThreadPlan(root.id, { nodes: [
    { key: 'prepare', title: '收集' },
    { key: 'check', title: '复核', dependsOnKeys: ['prepare'] },
  ] });
  const calls = [];
  setThreadExecutorForTest(async ({ thread }) => {
    calls.push(thread.id);
    return { status: 'stopped' };
  });
  const { threads: [source, target] } = approveThreadPlan(root.id, plan.id, { autoAdvance: false });
  await waitForTeamExecutionsForTest();
  assert.deepEqual(calls, [source.id]);
  assert.equal(getThread(target.id).internalSubstate, 'waiting_deps');
  assert.equal(listThreadEvents(root.id).find(e => e.kind === 'child_receipt').payload.failed, true);
  assert.equal(getThread(source.id).resultEnvelope, null);
  updateThread(source.id, { displayState: 'ready' });
  assert.equal(areThreadDependenciesSatisfied(target), false);
  const dep = createThread(repo, { kind: 'worker', title: '测试', parentThreadId: root.id, displayState: 'ready' });
  const downstream = { dependsOnIds: [dep.id] };
  assert.equal(areThreadDependenciesSatisfied(downstream), true);
  for (const patch of [{ verifyStatus: 'running' }, { verifyStatus: 'failed' },
    { verifyStatus: 'passed', reviewVerdict: 'changes_requested' },
    { reviewVerdict: '', displayState: 'settled', internalSubstate: 'discarded' }, { internalSubstate: 'archived' }]) {
    updateThread(dep.id, patch);
    assert.equal(areThreadDependenciesSatisfied(downstream), false);
  }
  await deleteThreadCascade(source.id);
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(target.id).displayState, 'needs_you');
  assert.deepEqual(calls, [source.id]);
});

test('worker result preserves JS boundary cases and quoted code for the declared downstream key', async t => {
  const { repo } = createFixture(t, { withGit: false });
  saveTeamSettings({ defaultIsolation: 'workspace' });
  const parent = createThread(repo, { kind: 'orchestrator', title: '分页验证', isolation: 'workspace' });
  const plan = proposeThreadPlan(parent.id, { nodes: [
    { key: 'spec', title: '分析' },
    { key: 'tests', title: '实现', dependsOnKeys: ['spec'], inputKeys: ['spec'] },
  ] });
  const code = 'const cases = ["NaN", undefined, Infinity, -Infinity]';
  let received;
  setThreadExecutorForTest(async ({ thread }) => {
    if (thread.title === '分析') return {
      status: 'completed',
      summary: '```pi-result\n{"key":"spec","data":{"values":[0,NaN,Infinity,-Infinity,undefined],"code":'
        + JSON.stringify(code) + '}}\n```',
    };
    if (thread.title === '实现') received = projectBlackboardForThread(thread).entries[0]?.data;
    return { status: 'completed', summary: '完成' };
  });
  approveThreadPlan(parent.id, plan.id, { autoAdvance: true });
  await waitForTeamExecutionsForTest();
  assert.deepEqual(received, { values: [0, 'NaN', 'Infinity', '-Infinity', 'undefined'], code });
});

test('Deterministic Parent Relay: plan approval -> worker A completes -> wakes parent with child_receipt & unlocks worker B -> respects maxAutoRelays cap', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  saveTeamSettings({ maxAutoRelays: 1, defaultIsolation: 'workspace' });

  const parent = createThread(repo, {
    kind: 'orchestrator',
    title: '全栈需求项目经理',
    isolation: 'workspace',
  });

  const planEvent = proposeThreadPlan(parent.id, {
    summary: '拆分为后端与前端两个串行子线程',
    nodes: [
      { key: 'backend', title: '后端 API', isolation: 'workspace' },
      { key: 'frontend', title: '前端页面', isolation: 'workspace', dependsOnKeys: ['backend'], inputKeys: ['backend_out'] },
    ],
  });
  assert.equal(getThread(parent.id).displayState, 'needs_you');
  assert.equal(getThread(parent.id).internalSubstate, 'awaiting_plan');

  const execOrder = [];
  setThreadExecutorForTest(async ({ thread }) => {
    execOrder.push(thread.title);
    if (thread.title === '后端 API') {
      upsertBlackboardEntry(parent.id, {
        key: 'backend_out',
        producerThreadId: thread.id,
        summary: 'API 完成',
        data: { route: '/api/v2' },
      });
      return { status: 'completed', summary: '后端 API 就绪' };
    }
    if (thread.title === '前端页面') {
      return { status: 'completed', summary: '前端页面已联调' };
    }
    return { status: 'completed', summary: '项目经理已收到回执并记录汇总' };
  });

  assert.throws(() => approveThreadPlan(parent.id, planEvent.id, { nodesOverride: [] }), /1 至 24/);
  assert.throws(() => approveThreadPlan(parent.id, planEvent.id, {
    nodesOverride: [planEvent.payload.nodes[1]],
  }), /不存在的前置键/);
  const approved = approveThreadPlan(parent.id, planEvent.id, { autoAdvance: true });
  assert.equal(approved.threads.length, 2);
  await waitForTeamExecutionsForTest();

  // Backend ran before Frontend; Parent received structured child_receipt(s)
  assert.ok(execOrder.indexOf('后端 API') >= 0);
  assert.ok(execOrder.indexOf('前端页面') > execOrder.indexOf('后端 API'));

  const parentEvents = listThreadEvents(parent.id);
  const receipts = parentEvents.filter((e) => e.kind === 'child_receipt');
  assert.equal(receipts.length, 2);

  // Because maxAutoRelays=1 and 2 workers settled, parent hit relay_cap on the 2nd receipt!
  const parentAfter = getThread(parent.id);
  assert.equal(parentAfter.displayState, 'needs_you');
  assert.equal(parentAfter.internalSubstate, 'relay_cap');

  // continueOrchestratorRelay resets cap and wakes parent cleanly
  continueOrchestratorRelay(parent.id);
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(parent.id).displayState, 'ready');
});

test('badge counts match the full inbox across workspaces, concurrent requests and fallback states', t => {
  const { dir, repo } = createFixture(t, { withGit: false });
  const { appendThreadEvent, updateThreadEvent } = require('../../electron/main/domains/team/index.cjs');
  function check(cwd, needsYou, ready, running) {
    const counts = getThreadAttentionCounts(cwd);
    assert.deepEqual(counts, { total: needsYou + ready, needsYou, ready, running });
    assert.deepEqual(counts, getThreadAttentionSnapshot(cwd).counts);
  }
  check(undefined, 0, 0, 0);
  const other = path.join(dir, 'other');
  fs.mkdirSync(other);
  const make = (displayState, workspace = repo) => createThread(workspace, { displayState, isolation: 'workspace' });
  const waiting = make('needs_you');
  const permission = appendThreadEvent(waiting.id, { kind: 'permission_request' });
  const question = appendThreadEvent(waiting.id, { kind: 'escalation' });
  appendThreadEvent(waiting.id, { kind: 'system_notice' });
  appendThreadEvent(make('settled').id, { kind: 'permission_request' });
  appendThreadEvent(make('running').id, { kind: 'plan_proposal' });
  make('ready'); // A text-only result does not need code review.
  const review = make('ready');
  updateThread(review.id, { changedFiles: 1 });
  make('needs_you', other);
  make('running', other);
  check(repo + '/.', 3, 1, 1);
  check(other, 1, 0, 1);
  check(undefined, 4, 1, 2);
  check(' ', 4, 1, 2);
  updateThreadEvent(permission.id, { resolved: true });
  check(repo, 2, 1, 1);
  updateThreadEvent(question.id, { resolved: true });
  check(repo, 2, 1, 1); // The thread still needs attention independently of any event.
  updateThread(waiting.id, { displayState: 'settled' });
  updateThread(review.id, { changedFiles: 0 });
  check(repo, 1, 0, 1);
});

test('Pure 2-bucket Attention Inbox, escalation reply, and permission resolution with hiddenAfterAllow', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const th = createThread(repo, { title: '数据库迁移', isolation: 'workspace' });

  const esc = postThreadEscalation(th.id, {
    question: '是否同步清理旧字段？',
    options: ['保留兼容', '直接删除'],
  });
  let snap = getThreadAttentionSnapshot(repo);
  assert.equal(snap.needsYou.length, 1);
  assert.equal(snap.needsYou[0].kind, 'escalation');
  assert.equal(snap.counts.needsYou, 1);

  setThreadExecutorForTest(async () => ({ status: 'completed', summary: '已完成保留兼容迁移' }));
  replyThreadEscalation(th.id, esc.id, { reply: '保留兼容', resume: true });
  await waitForTeamExecutionsForTest();

  snap = getThreadAttentionSnapshot(repo);
  assert.equal(snap.needsYou.length, 0);
  assert.equal(snap.readyForReview.length, 0);
  assert.equal(getThread(th.id).internalSubstate, 'answered');
  updateThread(th.id, { internalSubstate: 'in_review', changedFiles: 0, addedLines: 5 });
  assert.equal(getThread(th.id).internalSubstate, 'answered');
  assert.equal(getThreadAttentionSnapshot(repo).readyForReview.length, 0);
  updateThread(th.id, { internalSubstate: 'in_review', changedFiles: 1, addedLines: 0 });
  snap = getThreadAttentionSnapshot(repo);
  assert.equal(snap.readyForReview.length, 1);
  assert.equal(snap.readyForReview[0].threadId, th.id);

  // An expired callback can never raise the thread permission level.
  const { appendThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
  const permEv = appendThreadEvent(th.id, {
    kind: 'permission_request',
    content: '运行 pnpm test',
    payload: { toolName: 'bash', command: 'pnpm test' },
    resolved: false,
  });
  assert.throws(() => resolveThreadPermission(th.id, permEv.id), /明确选择/);
  assert.throws(() => resolveThreadPermission(th.id, permEv.id, 'allow_always'), /失效/);
  const permRes = resolveThreadPermission(th.id, permEv.id, 'deny');
  assert.throws(() => resolveThreadPermission(th.id, permEv.id, 'deny'), /未找到/);
  assert.equal(permRes.event.resolved, true);
  assert.equal(permRes.event.payload.hiddenAfterAllow, false);
  assert.notEqual(getThread(th.id).permissionMode, 'full_auto');
});

test('direct user turns do not inject progress reminders for built-in or external engines', () => {
  const { buildThreadExecutionPrompt } = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
  const thread = { kind: 'standalone', seqNo: 1, workspace: '/project' };
  const turn = { isolateContext: true, history: [], includeInput: true, question: { payload: { launchMode: 'direct' } } };
  for (const engineId of ['pi-studio', 'codex']) {
    for (const trigger of ['initial', 'user_message', 'queue_unlock']) {
      const prompt = buildThreadExecutionPrompt(thread, { engineId }, { trigger, turn, extraNote: '分析项目架构' });
      assert.match(prompt, /分析项目架构/);
      assert.doesNotMatch(prompt, /\[进展说明\]|short progress note/);
    }
  }
});

test('a structured choice pauses the thread and keeps the confirmed decision in history', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const choice = { question: '如何更新？', options: ['分批更新', '一次更新'] };
  setThreadExecutorForTest(async () => ({ status: 'completed',
    summary: ['两种方案都可行。', '```pi-decision', JSON.stringify(choice), '```'].join('\n') }));
  const th = await createAndStartThread(repo, { prompt: '选择更新策略', isolation: 'workspace', engineId: 'pi-studio' });
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(th.id).internalSubstate, 'awaiting_answer');
  const pending = listThreadEvents(th.id).find(e => e.kind === 'escalation');
  assert.deepEqual(pending.payload.options, choice.options);
  const answer = listThreadEvents(th.id).find(e => e.id === pending.payload.answerEventId);
  assert.equal(answer.payload.finalContent, '两种方案都可行。');
  assert.match(answer.content, /pi-decision/);
  assert.equal(pending.resolved, false);
  setThreadExecutorForTest(async ({ prompt }) => ({ status: 'completed', summary: prompt.includes('先更新一组') ? '已确认' : '缺少选择' }));
  replyThreadEscalation(th.id, pending.id, { reply: '先更新一组', resume: true });
  await waitForTeamExecutionsForTest();
  const events = listThreadEvents(th.id);
  assert.equal(events.find(e => e.id === pending.id).payload.reply, '先更新一组');
  assert.equal(events.filter(e => e.kind === 'agent_turn').at(-1).content, '已确认');
  assert.equal(getThread(th.id).internalSubstate, 'answered');
});

test('an empty room worktree survives the follow-up with prior turns and the selected model', async (t) => {
  const { repo } = createFixture(t, { withGit: true });
  const calls = [];
  const thought = '开始' + '思考摘要'.repeat(2100) + '结束';
  setThreadExecutorForTest(async ({ task, bot, worktreeInfo, prompt }) => {
    calls.push({ cwd: worktreeInfo.cwd, session: task.engineSessionId, model: bot.engineModel, prompt });
    if (calls.length === 2) throw new Error('第二轮失败');
    return { status: 'completed', engineSessionId: 'old-session', transcript: [{ role: 'assistant', content: [
      { type: 'thinking', thinking: thought },
      { type: 'toolCall', name: 'read', id: 'r', status: 'running' },
      { type: 'toolCall', name: 'read', id: 'r', status: 'completed' },
      { type: 'text', text: '第一轮回答' },
    ] }] };
  });
  const th = await createAndStartThread(repo, { prompt: '只读调研', engineId: 'codex', model: 'test-one', isolation: 'worktree' });
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(th.id).internalSubstate, 'answered');
  const worktreeId = getThread(th.id).worktreeId;
  assert.ok(worktreeId);
  assert.equal(fs.existsSync(calls[0].cwd), true);
  assert.equal(getThreadAttentionSnapshot(repo).readyForReview.length, 0);
  const { sendThreadMessage } = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
  updateThread(th.id, { model: 'test-two' });
  sendThreadMessage(th.id, { content: '请继续' });
  await waitForTeamExecutionsForTest();
  assert.equal(calls[0].model, 'test-one');
  assert.equal(calls[1].model, 'test-two');
  assert.equal(calls[1].cwd, calls[0].cwd);
  assert.equal(getThread(th.id).worktreeId, worktreeId);
  assert.equal(calls[1].session, '');
  assert.match(calls[1].prompt, /第一轮回答/);
  const turns = listThreadEvents(th.id).filter(e => e.kind === 'agent_turn');
  assert.deepEqual(turns.map(e => e.content), ['第一轮回答', '第二轮失败']);
  assert.equal(turns[0].payload.steps[0].text, thought);
  assert.equal(turns[0].payload.steps[1].status, 'completed');
  assert.equal(turns[0].payload.steps.length, 3);
});

test('explicit event limits select the most recent records, full history includes older decisions', t => {
  const { repo } = createFixture(t);
  const th = createThread(repo, { title: '长对话' });
  const { appendThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
  for (let i = 0; i < 205; i++) appendThreadEvent(th.id, { kind: 'user_message', content: String(i) });
  assert.equal(listThreadEvents(th.id).length, 205);
  assert.deepEqual(listThreadEvents(th.id, { limit: 2 }).map(e => e.content), ['203', '204']);
});

test('startup pauses only the pending Durable requests for interrupted team turns before retry', async t => {
  const { repo, studio: { db } } = createFixture(t, { withGit: false });
  const { appendThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
  const thread = createThread(repo, { title: '中断恢复' });
  updateThread(thread.id, { displayState: 'running', internalSubstate: 'working' });
  const event = appendThreadEvent(thread.id, { kind: 'agent_turn', payload: {
    streaming: true, steps: [{ kind: 'compaction', id: 'compaction:0', manual: false, status: 'running' }],
  } });
  const waiting = createThread(repo, { title: '请求已中断' });
  const owner = appendThreadEvent(waiting.id, { kind: 'agent_turn', payload: { streaming: true } });
  const permission = appendThreadEvent(waiting.id, {
    kind: 'permission_request', payload: { answerEventId: owner.id, kind: 'acp_permission' },
  });
  updateThread(waiting.id, { displayState: 'needs_you', internalSubstate: 'awaiting_permission' });
  db.exec('CREATE TEMP TABLE weave_durable_submissions (conversation_id INTEGER, request_id TEXT, status TEXT)');
  const add = (id, publicId, requestId, status) => {
    db.prepare(`INSERT INTO weave_conversations(id, public_id, workspace, kind, title, created_at, updated_at)
                VALUES (?, ?, ?, 'durable', 'test', 1, 1)`).run(String(id), publicId, repo);
    db.prepare('INSERT INTO weave_durable_submissions VALUES (?, ?, ?)').run(id, requestId, status);
  };
  const name = `team-task-${thread.id}`;
  add(1, name, event.id, 'placed');
  add(2, name + '-fork', event.id, 'queued');
  add(3, name + '-other', 'another-turn', 'placed');
  add(4, 'unrelated', event.id, 'placed');
  add(5, name + '-done', event.id, 'done');
  const paused = [];
  const context = {};
  const harness = { conversation: async id => ({
    abort: async (ctx, options) => {
      assert.equal(ctx, context);
      assert.equal(options.background, true);
      paused.push(id);
    },
  }) };
  await pauseInterruptedTeamRuns({ harness, context });
  recoverTeamThreadsOnStartup();
  await pauseInterruptedTeamRuns({ harness, context });
  assert.deepEqual(paused.sort(), [1, 2]);
  assert.equal(getThread(thread.id).internalSubstate, 'interrupted');
  assert.equal(listThreadEvents(thread.id)[0].payload.steps[0].status, 'pending');
  const [pausedTurn, stale] = listThreadEvents(waiting.id);
  assert.equal(pausedTurn.payload.interrupted, true);
  assert.equal(stale.resolved, true);
  assert.equal(stale.payload.answerEventId, owner.id);
  assert.equal(stale.payload.allowed, false);
  assert.equal(getThread(waiting.id).internalSubstate, 'interrupted');
  assert.throws(() => resolveThreadPermission(waiting.id, permission.id, 'allow_once'), /未找到/);
  assert.equal(recoverTeamThreadsOnStartup().recoveredEvents, 0);
});

test('conflict rollback and resolved delivery preserve the main index and unstaged edits', async t => {
  const { repo } = createFixture(t);
  const git = (...args) => gitSync(repo, args);
  setThreadExecutorForTest(async ({ worktreeInfo }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), 'export const version = 2;\n');
    return { status: 'completed', summary: '新版本' };
  });
  const th = await createAndStartThread(repo, { prompt: '改版本号', isolation: 'worktree' });
  await waitForTeamExecutionsForTest();
  fs.writeFileSync(path.join(repo, 'app.js'), 'export const version = 3;\n');
  const local = path.join(repo, 'local.txt');
  fs.writeFileSync(local, 'base\n');
  git('add', '.');
  git('commit', '-m', 'parallel edit');
  fs.writeFileSync(local, 'staged\n');
  git('add', 'local.txt');
  fs.appendFileSync(local, 'unstaged\n');
  const before = git('write-tree');
  const report = await inspectThreadMergeConflicts(th.id);
  assert.deepEqual(report.conflicts.map(c => c.filePath), ['app.js']);
  await assert.rejects(deliverThreadWorktree(th.id), /合并存在冲突/);
  assert.equal(git('write-tree'), before);
  assert.ok(getThread(th.id).worktreeId);
  const resolvedFiles = { 'app.js': 'export const version = 4;\n' };
  const result = await deliverThreadWorktree(th.id, { resolvedFiles });
  assert.equal(result.stashPopConflict, false);
  assert.equal(git('show', 'HEAD:app.js'), resolvedFiles['app.js'].trim());
  assert.equal(git('show', 'HEAD:local.txt'), 'base');
  assert.equal(git('show', ':local.txt'), 'staged');
  assert.equal(fs.readFileSync(local, 'utf8'), 'staged\nunstaged\n');
  assert.equal(git('stash', 'list'), '');
});

test('parallel delivery creates one isolated squash commit per thread in the shared main tree', async t => {
  const { repo } = createFixture(t);
  setThreadExecutorForTest(async ({ worktreeInfo, thread }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, thread.title), thread.title);
    return { status: 'completed', summary: thread.title };
  });
  const tasks = [];
  for (const title of ['first.txt', 'second.txt']) {
    tasks.push(await createAndStartThread(repo, { title, prompt: title, isolation: 'worktree' }));
  }
  await waitForTeamExecutionsForTest();
  const deliveries = await Promise.allSettled(tasks.map(th => deliverThreadWorktree(th.id, { commitMessage: th.title })));
  for (const result of deliveries) if (result.status === 'rejected') throw result.reason;
  for (const rev of ['HEAD', 'HEAD~1']) {
    const message = gitSync(repo, ['show', '-s', '--format=%s', rev]);
    assert.equal(gitSync(repo, ['show', '--name-only', '--format=', rev]), message);
  }
  assert.equal(gitSync(repo, ['status', '--porcelain']), '');
});

test('Worktree Diff, merge-tree conflict inspection, Squash Merge delivery & startup recovery', async (t) => {
  const { repo } = createFixture(t, { withGit: true });

  // 1. Standalone thread in isolated Worktree -> modify app.js -> diff -> Squash Merge delivery
  setThreadExecutorForTest(async ({ worktreeInfo }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), 'export const version = 2;\nexport const ready = true;\n', 'utf8');
    return { status: 'completed', summary: '升级到 v2' };
  });
  const th = await createAndStartThread(repo, {
    title: '升级版本到 v2',
    prompt: '把 version 改为 2',
    isolation: 'worktree',
  });
  await waitForTeamExecutionsForTest();

  const diff = await inspectThreadDiff(th.id);
  assert.equal(diff.changed, true);
  assert.equal(diff.changedFiles, 1);
  assert.equal(diff.files[0].path, 'app.js');

  const noConflicts = await inspectThreadMergeConflicts(th.id);
  assert.equal(noConflicts.conflicts.length, 0);

  const delivered = await deliverThreadWorktree(th.id, { mode: 'merge' });
  assert.equal(delivered.ok, true);
  assert.equal(getThread(th.id).displayState, 'ready');
  assert.equal(getThread(th.id).internalSubstate, 'answered');
  assert.equal(getThread(th.id).worktreeId, '');
  assert.equal(getThreadAttentionSnapshot(repo).readyForReview.length, 0);
  assert.match(fs.readFileSync(path.join(repo, 'app.js'), 'utf8'), /version = 2/);

  // 2. Startup recovery turns stale running threads into needs_you (interrupted)
  const stuck = createThread(repo, { title: '重启中断测试', isolation: 'workspace' });
  updateThread(stuck.id, { displayState: 'running', internalSubstate: 'running' });
  const rec = recoverTeamThreadsOnStartup();
  assert.ok(rec.recoveredThreads >= 1);
  assert.equal(getThread(stuck.id).displayState, 'needs_you');
  assert.equal(getThread(stuck.id).internalSubstate, 'interrupted');

  // 3. Archive sets settled
  archiveThread(stuck.id);
  assert.equal(getThread(stuck.id).displayState, 'settled');
  assert.equal(getThread(stuck.id).internalSubstate, 'archived');
});

test('Per-thread Worktree terminal supports attach/replay, hidden detach 0-IPC, delta re-attach, and hibernate', async (t) => {
  const { repo } = createFixture(t, { withGit: true });
  const th = createThread(repo, { title: '终端测试线程', isolation: 'workspace' });

  const started = await startThreadTerminal(th.id, { cols: 80, rows: 24 });
  assert.equal(started.status, 'running');
  assert.equal(started.cwd, repo);

  await writeThreadTerminal(th.id, 'echo HI_TEAM_V2_TERM\r');
  let snap = null;
  let replayText = '';
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    snap = attachThreadTerminal('viewer-1', th.id, { lastSequence: null });
    replayText = snap.delta
      || (snap.replay?.steps || [])
        .filter((s) => s.type === 'data')
        .map((s) => s.data)
        .join('');
    if (/HI_TEAM_V2_TERM/.test(replayText)) break;
  }
  assert.equal(snap.replayMode, 'snapshot');
  assert.match(replayText, /HI_TEAM_V2_TERM/);

  // Detach (0-IPC while hidden), write more, then delta re-attach
  const seqBefore = snap.sequence;
  detachThreadTerminal('viewer-1', th.id);
  await writeThreadTerminal(th.id, 'echo DELTA_OK_99\r');
  let deltaSnap = null;
  let combinedDelta = '';
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    deltaSnap = attachThreadTerminal('viewer-1', th.id, { lastSequence: seqBefore });
    combinedDelta = deltaSnap.delta
      || (deltaSnap.replay?.steps || []).map((s) => s.data || '').join('');
    if (/DELTA_OK_99/.test(combinedDelta)) break;
  }
  assert.ok(deltaSnap.replayMode === 'delta' || deltaSnap.replayMode === 'snapshot');
  assert.match(combinedDelta, /DELTA_OK_99/);

  // Hibernate cleanly stops PTY while preserving snapshot
  const hib = hibernateThreadTerminal(th.id);
  assert.equal(hib.ok, true);
});

function recordingTerminal(t) {
  const started = [];
  const stopped = [];
  const manager = createThreadTerminalManager({
    enableIdleSweeper: false,
    killGroup: () => {},
    spawnPty: (_file, _args, { cwd }) => {
      started.push(cwd);
      return {
        onData() {}, onExit() {}, write() {}, resize() {},
        kill() { stopped.push(cwd); },
      };
    },
  });
  t.after(() => manager.shutdownThreadTerminals());
  return { manager, started, stopped };
}

test('development terminal refuses a live project session after the thread binds a real worktree', async t => {
  const { repo } = createFixture(t);
  const thread = createThread(repo, { title: 'terminal switch', isolation: 'worktree' });
  const { manager, started, stopped } = recordingTerminal(t);
  const start = options => manager.startThreadTerminal(thread.id, options);
  // A legacy unguarded shell may predate the worktree binding.
  assert.equal((await start()).cwd, repo);
  assert.equal((await start({ expectedCwd: fs.realpathSync(repo) })).cwd, repo);
  const tree = await prepareThreadWorktree(thread);
  assert.equal(tree.isolated, true);
  updateThread(thread.id, { worktreeId: tree.worktreeId, branchName: tree.branchName });
  await assert.rejects(start({ expectedCwd: tree.cwd }), /原工作目录/);
  await assert.rejects(start({ expectedCwd: repo, forceRestart: true }), /工作目录/);
  assert.deepEqual(started, [repo]);
  assert.deepEqual(stopped, []);
  const restarted = await start({ expectedCwd: tree.cwd, forceRestart: true });
  assert.equal(restarted.cwd, tree.cwd);
  assert.equal(restarted.isolated, true);
  assert.deepEqual(stopped, [repo]);
  assert.equal((await start({ expectedCwd: tree.cwd })).cwd, tree.cwd);
  assert.deepEqual(started, [repo, tree.cwd]);
  updateThread(thread.id, { worktreeId: 'missing-worktree' });
  await assert.rejects(start({ expectedCwd: tree.cwd }), /工作树不可用/);
  await assert.rejects(start({ expectedCwd: repo, forceRestart: true }), /工作树不可用/);
  assert.deepEqual(stopped, [repo]);
});

test('development terminal validates the directory and host before spawning and after async setup', async t => {
  const { repo, dir } = createFixture(t, { withGit: false });
  const thread = createThread(repo, { title: 'terminal check', isolation: 'workspace' });
  const { manager, started } = recordingTerminal(t);
  const start = expectedCwd => manager.startThreadTerminal(thread.id, { expectedCwd, mode: 'shell' });
  for (const wrong of [dir, 'repo', '', null, path.join(dir, 'missing')]) {
    await assert.rejects(start(wrong), /工作目录/);
  }
  const pending = start(repo);
  updateThread(thread.id, { worktreeId: 'lost-during-start' });
  await assert.rejects(pending, /工作树不可用/);
  await assert.rejects(start(repo), /工作树不可用/);
  updateThread(thread.id, { worktreeId: '', executionHostId: 'remote' });
  await assert.rejects(start(repo), /远程主机终端/);
  assert.deepEqual(started, []);
  updateThread(thread.id, { executionHostId: 'local' });
  const both = await Promise.all([start(repo), start(repo)]);
  assert.equal(both.filter(result => result.createdNow).length, 1);
  assert.deepEqual(started, [repo]);
  updateThread(thread.id, { executionHostId: 'remote' });
  await assert.rejects(start(repo), /远程主机终端/);
});

test('Per-thread terminal auto-hibernates oldest detached background PTY when exceeding active cap', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const t1 = createThread(repo, { title: 'T1', isolation: 'workspace' });
  const t2 = createThread(repo, { title: 'T2', isolation: 'workspace' });
  const t3 = createThread(repo, { title: 'T3', isolation: 'workspace' });
  let clock = 1000;
  let pidSeq = 9000;
  const killedPids = [];
  const mgr = createThreadTerminalManager({
    now: () => (clock += 100),
    maxActiveSessions: 2,
    enableIdleSweeper: false,
    batchOutput: false,
    spawnPty: () => {
      const pid = ++pidSeq;
      return {
        pid,
        onData: () => {},
        onExit: () => {},
        write: () => {},
        resize: () => {},
        kill: () => { killedPids.push(pid); },
      };
    },
    killGroup: () => {},
  });
  t.after(() => mgr.shutdownThreadTerminals());

  // Start t1 (detached) and t2 (actively attached), then start t3 -> t1 must auto-hibernate
  await mgr.startThreadTerminal(t1.id, { cols: 80, rows: 24 });
  mgr.attachThreadTerminal('viewer-a', t2.id);
  await mgr.startThreadTerminal(t2.id, { cols: 80, rows: 24 });
  assert.equal(mgr.listRunningThreadTerminals().length, 2);

  await mgr.startThreadTerminal(t3.id, { cols: 80, rows: 24 });
  const runningIds = mgr.listRunningThreadTerminals().map((s) => s.threadId).sort();
  assert.deepEqual(runningIds, [t2.id, t3.id].sort());
  assert.equal(mgr.attachThreadTerminal('viewer-b', t1.id).status, 'hibernated');
  assert.ok(killedPids.length >= 1);
});

test('CLI permission decisions reach the live callback with their original scope', async t => {
  const { repo } = createFixture(t, { withGit: false });
  const results = [];
  setThreadExecutorForTest(async ({ onPermissionRequest, thread }) => {
    for (const decision of ['allow_once', 'deny', 'allow_turn']) {
      const pending = onPermissionRequest({ title: '测试请求' });
      const event = listThreadEvents(thread.id).find(e => e.kind === 'permission_request' && !e.resolved);
      resolveThreadPermission(thread.id, event.id, decision);
      results.push(await pending);
      assert.throws(() => resolveThreadPermission(thread.id, event.id, 'allow_always'), /未找到/);
    }
    return { status: 'completed', summary: 'ok' };
  });
  await createAndStartThread(repo, { title: '测试授权', prompt: '测试', isolation: 'workspace', engineId: 'codex' });
  await waitForTeamExecutionsForTest();
  assert.deepEqual(results, [
    { allowed: true, decision: 'allow_once' }, { allowed: false, decision: 'deny' }, { allowed: true, decision: 'allow_turn' },
  ]);
});

test('reviewers see a directly requested worktree patch without importing unrelated changes', async t => {
  const { repo } = createFixture(t);
  const reviewer = saveTeamBot({ name: '审查', roleKind: 'reviewer', engineId: 'pi-studio' });
  const parent = createThread(repo, { kind: 'orchestrator', title: '验证', isolation: 'workspace' });
  const plan = proposeThreadPlan(parent.id, { nodes: [
    { key: 'tests', title: '实现', isolation: 'worktree' },
    { key: 'audit', title: '审核', botPresetId: reviewer.id, isolation: 'workspace', dependsOnKeys: ['tests'], inputKeys: ['tests'] },
    { key: 'limited', title: '局部审核', botPresetId: reviewer.id, isolation: 'workspace', dependsOnKeys: ['tests'], inputKeys: ['tests.count'] },
  ] });
  const prompts = new Map();
  setThreadExecutorForTest(async ({ thread, worktreeInfo, prompt }) => {
    prompts.set(thread.title, prompt);
    if (thread.title === '实现') {
      fs.writeFileSync(path.join(worktreeInfo.cwd, 'query.test.mjs'), 'const pageSize = 48;\n');
      upsertBlackboardEntry(parent.id, { key: 'tests', producerThreadId: thread.id, data: { count: 1 }, summary: '就绪' });
    }
    return { status: 'completed', summary: '完成' };
  });
  approveThreadPlan(parent.id, plan.id, { autoAdvance: true });
  await waitForTeamExecutionsForTest();
  assert.equal(fs.existsSync(path.join(repo, 'query.test.mjs')), false);
  assert.match(prompts.get('审核'), /独立工作树[\s\S]*query\.test\.mjs[\s\S]*const pageSize = 48/);
  assert.doesNotMatch(prompts.get('局部审核'), /query\.test\.mjs|const pageSize/);
  assert.match(prompts.get('验证'), /独立工作树 pi-team\//);
});

test('独立审查按指定角色运行并隔离会话，失效的审查角色不会回退到其他执行者', async t => {
  const { triggerThreadAutoReview } = require('../../electron/main/domains/team/index.cjs');
  const { repo } = createFixture(t);
  const reviewer = saveTeamBot({ name: '独立审查员', instructions: '检查边界条件', model: 'test/review' });
  setThreadExecutorForTest(async ({ worktreeInfo }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), 'export const version = 5;\n');
    return { status: 'completed', summary: '已完成' };
  });
  const thread = await createAndStartThread(repo, { title: 'review', prompt: '修改版本', isolation: 'worktree' });
  await waitForTeamExecutionsForTest();
  let calls = 0;
  setThreadExecutorForTest(async ({ task, bot, prompt, signal }) => {
    calls++;
    assert.equal(bot.roleId, reviewer.id);
    assert.equal(bot.engineModel, reviewer.model);
    assert.equal(task.resetSession, true);
    assert.equal(signal.aborted, false);
    assert.match(prompt, /检查边界条件/);
    assert.match(prompt, /version = 5/);
    return { status: 'completed', summary: '{"verdict":"approved","summary":"审核完成"}' };
  });
  const updates = [];
  const { onTeamStateChanged } = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
  t.after(onTeamStateChanged(event => {
    if (event.id === thread.id && event.reviewProgress) updates.push(event.reviewProgress);
  }));
  await assert.rejects(triggerThreadAutoReview(thread.id, { reviewerBotId: 'missing' }), /已不存在/);
  assert.equal(updates.at(-1).stage, 'failed');
  updates.length = 0;
  const result = await triggerThreadAutoReview(thread.id, { reviewerBotId: reviewer.id });
  assert.equal(result.verdict, 'approved');
  assert.equal(calls, 1);
  const events = listThreadEvents(thread.id);
  assert.equal(events.at(-1).payload.answerEventId, events.find(e => e.kind === 'agent_turn').id);
  assert.ok(result.reviewId);
  assert.equal(events.at(-1).payload.reviewId, result.reviewId);
  assert.equal(updates[0].stage, 'preparing');
  assert.equal(updates.at(-1).stage, 'done');
  assert.ok(updates.every(update => update.reviewId === result.reviewId &&
    update.answerEventId === events.at(-1).payload.answerEventId));
  const note = { filePath: 'app.js', startLine: 1, endLine: 2, severity: 'must_fix', body: '核对版本' };
  const report = { verdict: 'changes_requested', summary: '待修正', notes: [note] };
  setThreadExecutorForTest(async () => ({
    status: 'completed', summary: '检查 {a,b} 文件。\n```json\n' + JSON.stringify(report) + '\n```',
  }));
  const reviewed = await triggerThreadAutoReview(thread.id, { reviewerBotId: reviewer.id });
  assert.equal(reviewed.verdict, 'changes_requested');
  assert.notEqual(reviewed.reviewId, result.reviewId);
  const saved = listThreadEvents(thread.id).at(-1).payload;
  assert.equal(saved.mustFixCount, 1);
  assert.equal(saved.summary, '待修正');
  assert.deepEqual(saved.reviewNotes, [note]);
});

for (const scenario of ['success', 'review rejected', 'late blocker', 'target changed', 'test failed']) {
  test(`autonomous local integration from one request with conflicting workers: ${scenario}`, async t => {
    const { repo } = createFixture(t);
    const git = (...args) => gitSync(repo, args);
    const head = git('rev-parse', 'HEAD');
    // Node suppresses nested test runners, even in a separate fixture repository.
    const testContext = process.env.NODE_TEST_CONTEXT;
    delete process.env.NODE_TEST_CONTEXT;
    t.after(() => { if (testContext !== undefined) process.env.NODE_TEST_CONTEXT = testContext; });
    const bot = (name, roleKind) => saveTeamBot({ name, roleKind, engineId: 'pi-studio', enginePermissionMode: 'full_auto' });
    const leader = bot('Leader', 'lead');
    bot('Research', 'researcher');
    bot('Implement', 'worker');
    const reviewer = bot('Review', 'reviewer');
    const nodes = [
      { key: 'spec', title: 'spec', assigneeName: 'Research' },
      ...['a', 'b'].map(key => ({ key, title: key, assigneeName: 'Implement', dependsOnKeys: ['spec'] })),
    ];
    const result = (key, data = {}) => ({ status: 'completed', summary: '```pi-result\n' + JSON.stringify({ key, data }) + '\n```' });
    let reviews = 0;
    setThreadExecutorForTest(async ({ thread, task, worktreeInfo, bot, prompt }) => {
      const file = name => path.join(worktreeInfo.cwd, name);
      if (bot.id === reviewer.id) {
        reviews++;
        assert.equal(task.fileAccess, 'read-only');
        assert.match(prompt, /version = 23/);
        if (scenario === 'late blocker') {
          const notes = [...Array(24).fill({ severity: 'suggestion' }), { severity: 'must_fix' }];
          return { status: 'completed', summary: JSON.stringify({ verdict: 'approved', notes }) };
        }
        if (scenario === 'target changed') fs.writeFileSync(path.join(repo, 'local.txt'), 'pending');
        return { status: 'completed', summary: JSON.stringify({ verdict: scenario === 'review rejected' ? 'changes_requested' : 'approved', notes: [] }) };
      }
      if (thread.kind === 'orchestrator') {
        assert.equal(task.fileAccess, 'read-only');
        assert.match(prompt, /Implement/);
        return { status: 'completed', summary: '```pi-dag\n' + JSON.stringify({ nodes }) + '\n```' };
      }
      assert.notEqual(worktreeInfo.cwd, repo);
      if (thread.title === 'spec') return result('spec');
      if (bot.id === leader.id) {
        assert.equal(task.fileAccess, 'read-write');
        assert.match(fs.readFileSync(file('app.js'), 'utf8'), /<<<<<<</);
        fs.writeFileSync(file('app.js'), 'export const version = 23;\n');
        return result('weave-integration', { ready: true });
      }
      fs.writeFileSync(file('app.js'), `export const version = ${thread.title === 'a' ? 2 : 3};\n`);
      fs.writeFileSync(file(thread.title + '.test.mjs'), scenario === 'test failed' ? 'throw Error("bad");' : 'import "node:test";');
      return result(thread.title);
    });
    const th = await createAndStartThread(repo, { title: 'one request', launchMode: 'autonomous', botPresetId: leader.id, prompt: 'integrate' });
    await waitForTeamExecutionsForTest();
    const root = getThread(th.id);
    const events = listThreadEvents(th.id);
    assert.equal(events.filter(e => e.kind === 'user_message').length, 1);
    assert.equal(reviews, scenario === 'test failed' ? 0 : 1, root.lastError);
    if (scenario !== 'success') {
      assert.equal(root.displayState, 'needs_you');
      assert.equal(git('rev-parse', 'HEAD'), head);
      if (scenario === 'target changed') assert.equal(fs.readFileSync(path.join(repo, 'local.txt'), 'utf8'), 'pending');
      return;
    }
    assert.equal(root.internalSubstate, 'merged', root.lastError);
    assert.equal(root.verifyStatus, 'passed');
    assert.equal(root.reviewVerdict, 'approved');
    assert.equal(root.changedFiles, 3);
    assert.equal(git('show', 'HEAD:app.js'), 'export const version = 23;');
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('worktree', 'list').split('\n').length, 1);
    assert.equal(git('rev-list', '--count', head + '..HEAD'), '1');
    assert.equal(git('branch', '--list', 'pi-team/*'), '');
  });
}

test('only explicit automatic delivery authorizes local integration, using named eligible roles', async t => {
  const { repo } = createFixture(t);
  const bot = (name, roleKind) => saveTeamBot({ name, roleKind, engineId: 'pi-studio', enginePermissionMode: 'full_auto' });
  const lead = bot('Lead', 'lead');
  const worker = bot('Builder', 'worker');
  const input = { title: 'request', launchMode: 'autonomous', botPresetId: lead.id, prompt: 'create tests' };
  await assert.rejects(createAndStartThread(repo, input), /独立审查/);
  bot('Review', 'reviewer');
  await assert.rejects(createAndStartThread(repo, { ...input, botPresetId: worker.id }), /项目经理/);
  await assert.rejects(createAndStartThread(repo, { ...input, permissionMode: 'workspace_auto' }), /项目经理/);
  fs.writeFileSync(path.join(repo, 'untracked.txt'), 'retain');
  await assert.rejects(createAndStartThread(repo, input), /干净/);
  fs.unlinkSync(path.join(repo, 'untracked.txt'));
  const nodes = [{ key: 'a', title: 'first', assigneeName: worker.name },
    { key: 'b', title: 'second', assigneeName: 'invented' }];
  setThreadExecutorForTest(async ({ task }) => {
    assert.equal(task.fileAccess, 'read-only');
    return { status: 'completed', summary: '```pi-dag\n' + JSON.stringify({ nodes }) + '\n```' };
  });
  const manual = await createAndStartThread(repo, { ...input, launchMode: 'plan' });
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(manual.id).internalSubstate, 'awaiting_plan');
  const automatic = await createAndStartThread(repo, input);
  await waitForTeamExecutionsForTest();
  assert.match(getThread(automatic.id).lastError, /自动分配失败/);
  assert.equal(listThreads(repo).filter(item => item.parentThreadId).length, 0);
});

test('switching thread model while running does not disrupt active turn and applies on next turn', async t => {
  const { repo } = createFixture(t);
  const { handleTeamThreadUpdate } = require('../../electron/main/domains/team/ipc.cjs');
  assert.equal(typeof handleTeamThreadUpdate, 'function');

  // 1. Built-in pi-studio thread: mid-run switch keeps current turn on model-a, next turn uses model-b.
  let releaseFirst;
  const firstStarted = new Promise(resolve => {
    setThreadExecutorForTest(async ({ bot }) => {
      if (bot.engineModel === 'demo/model-a') {
        resolve();
        await new Promise(done => { releaseFirst = done; });
        return { status: 'completed', summary: 'first turn done', modelRef: 'demo/model-a', sessionId: 'conv-1' };
      }
      return { status: 'completed', summary: `second:${bot.engineModel}:${bot.engineReasoning}`, modelRef: bot.engineModel, sessionId: 'conv-1' };
    });
  });

  const th = await createAndStartThread(repo, {
    title: 'mid-run switch',
    engineId: 'pi-studio',
    model: 'demo/model-a',
    reasoning: 'low',
    prompt: 'first turn',
  });
  await firstStarted;
  assert.equal(getThread(th.id).displayState, 'running');

  const updated = handleTeamThreadUpdate(th.id, { model: 'demo/model-b', reasoning: 'high' });
  assert.equal(updated.model, 'demo/model-b');
  assert.equal(updated.reasoning, 'high');
  assert.equal(getThread(th.id).displayState, 'running');

  releaseFirst();
  await waitForTeamExecutionsForTest();

  const afterFirst = getThread(th.id);
  assert.equal(afterFirst.model, 'demo/model-b');
  assert.equal(afterFirst.reasoning, 'high');
  const turnsAfterFirst = listThreadEvents(th.id).filter(e => e.kind === 'agent_turn');
  assert.equal(turnsAfterFirst.at(-1)?.payload?.model, 'demo/model-a');

  sendThreadMessage(th.id, { content: 'second turn' });
  await waitForTeamExecutionsForTest();
  const turnsAfterSecond = listThreadEvents(th.id).filter(e => e.kind === 'agent_turn');
  assert.equal(turnsAfterSecond.at(-1)?.content, 'second:demo/model-b:high');
  assert.equal(turnsAfterSecond.at(-1)?.payload?.model, 'demo/model-b');

  // 2. External CLI engine: mid-run switch clears engineSessionId when the active turn settles.
  let releaseCli;
  const cliStarted = new Promise(resolve => {
    setThreadExecutorForTest(async () => {
      resolve();
      await new Promise(done => { releaseCli = done; });
      return { status: 'completed', summary: 'cli turn done', sessionId: 'cli-sess-old' };
    });
  });
  const cliThread = await createAndStartThread(repo, {
    title: 'cli mid-run switch',
    engineId: 'codex',
    model: 'o3-mini',
    reasoning: 'medium',
    prompt: 'cli turn 1',
  });
  await cliStarted;
  handleTeamThreadUpdate(cliThread.id, { model: 'o4-mini', reasoning: 'high' });
  releaseCli();
  await waitForTeamExecutionsForTest();
  const settledCli = getThread(cliThread.id);
  assert.equal(settledCli.model, 'o4-mini');
  assert.equal(settledCli.reasoning, 'high');
  assert.equal(settledCli.engineSessionId, '');
});

test('persisted agent_turn steps preserve edit patches and compact tool arguments', async t => {
  const { repo } = createFixture(t);
  const samplePatch = [
    'diff --git a/app.py b/app.py',
    '--- a/app.py',
    '+++ b/app.py',
    '@@ -1,2 +1,2 @@',
    '-x = 1',
    '+x = 2',
  ].join('\n');
  setThreadExecutorForTest(async () => ({
    status: 'completed',
    summary: '已更新 app.py',
    transcript: [
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'edit-1',
            name: 'edit',
            arguments: { path: path.join(repo, 'app.py'), edits: [{ oldText: 'x = 1', newText: 'x = 2' }] },
            patch: samplePatch,
            output: `Successfully replaced 1 block(s) in ${path.join(repo, 'app.py')}.`,
            status: 'completed',
          },
          { type: 'text', text: '已更新 app.py' },
        ],
      },
    ],
  }));
  const th = await createAndStartThread(repo, { title: 'edit diff trace', engineId: 'pi-studio', prompt: 'edit app.py' });
  await waitForTeamExecutionsForTest();
  const turn = listThreadEvents(th.id).filter(e => e.kind === 'agent_turn').at(-1);
  assert.ok(turn);
  const step = turn.payload.steps.find(s => s.kind === 'tool' && s.id === 'edit-1');
  assert.ok(step);
  assert.equal(step.patch, samplePatch);
  assert.equal(step.arguments?.path, path.join(repo, 'app.py'));
  const call = turn.payload.toolCalls.find(c => c.id === 'edit-1');
  assert.equal(call?.patch, samplePatch);
});

test('missing worktree stays distinct from a fresh thread and a replacement uses first-run setup checks', async t => {
  const { repo } = createFixture(t);
  const { projectDataDirectory } = require('../../electron/main/core/studio-paths.cjs');
  const thread = createThread(repo, {title: 'temporarily unavailable', isolation: 'worktree'});
  const missing = updateThread(thread.id, {worktreeId: 'missing-tree', branchName: 'pi-team/offline'});
  const unavailable = await inspectThreadRuntimeLocation(missing);
  assert.equal(unavailable.kind, 'worktree_pending');
  assert.equal(unavailable.hadMissingWorktree, true);
  assert.equal(getThread(thread.id).worktreeId, 'missing-tree');

  fs.mkdirSync(projectDataDirectory(repo), {recursive: true});
  fs.writeFileSync(projectDataDirectory(repo, 'worktree-setup.json'), JSON.stringify({setupCommand: 'echo setup'}));
  const replacement = await prepareThreadWorktree(missing);
  assert.equal(replacement.isolated, true);
  assert.equal(replacement.setupSkippedUntrusted, true);
  assert.equal(replacement.setupRan, false);
  const reused = await prepareThreadWorktree({...missing, worktreeId: replacement.worktreeId});
  assert.equal(reused.cwd, replacement.cwd);
  assert.equal(reused.setupSkippedUntrusted, false);
});

test('inspectThreadRuntimeLocation reports live HEAD without rebinding, and finalize cleans externally merged pi-team worktrees', async t => {
  const { repo } = createFixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const mainBranch = git('rev-parse', '--abbrev-ref', 'HEAD');

  // 1. Workspace-shared isolation thread reads live main workspace HEAD.
  const shared = createThread(repo, { title: 'shared loc', isolation: 'workspace' });
  const sharedLoc = await inspectThreadRuntimeLocation(shared);
  assert.equal(sharedLoc?.kind, 'shared');
  assert.equal(sharedLoc?.branch, mainBranch);

  // 2. Worktree-isolated thread with no active worktree yet reports worktree_pending based on live main branch.
  const pending = createThread(repo, { title: 'pending loc', isolation: 'worktree' });
  const pendingLoc = await inspectThreadRuntimeLocation(pending);
  assert.equal(pendingLoc?.kind, 'worktree_pending');
  assert.equal(pendingLoc?.baseBranch, mainBranch);
  assert.equal(getThread(pending.id).branchName, '');

  // 3. Active worktree reports live worktree HEAD, and auto-cleans if merged externally via bash.
  let worktreePath = '';
  setThreadExecutorForTest(async ({ worktreeInfo }) => {
    worktreePath = worktreeInfo.cwd;
    fs.writeFileSync(path.join(worktreePath, 'merged.txt'), 'done\n');
    execFileSync('git', ['add', 'merged.txt'], { cwd: worktreePath, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'worktree commit'], { cwd: worktreePath, stdio: 'pipe' });
    // Simulate AI running `git merge --ff-only` in the main repo via bash.
    execFileSync('git', ['merge', '--ff-only', worktreeInfo.branchName], { cwd: repo, stdio: 'pipe' });
    return { status: 'completed', summary: 'merged via bash' };
  });
  const th = await createAndStartThread(repo, { title: 'bash merge', isolation: 'worktree', prompt: 'commit and merge' });
  await waitForTeamExecutionsForTest();

  const settled = getThread(th.id);
  assert.equal(settled.worktreeId, '');
  assert.equal(settled.branchName, '');
  assert.equal(fs.existsSync(worktreePath), false);
  assert.equal(git('branch', '--list', 'pi-team/*'), '');
  const afterLoc = await inspectThreadRuntimeLocation(settled);
  assert.equal(afterLoc?.kind, 'worktree_pending');
  assert.equal(afterLoc?.baseBranch, mainBranch);
});

test('interrupted streams keep the original reply and do not project archived rendering data', t => {
  const { repo, studio } = createFixture(t, { withGit: false });
  const { appendThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
  const thread = createThread(repo, { title: '恢复会话', engineId: 'pi-studio' });
  const legacy = { boardDrawing: { scene: {} }, liveSketch: { title: '旧草图' }, readingLog: [{}] };
  const event = appendThreadEvent(thread.id, {
    kind: 'agent_turn', content: '正在核对',
    payload: { streaming: true, ...legacy },
  });
  appendThreadEvent(thread.id, {
    kind: 'agent_turn', content: '已完成', resolved: true,
    payload: { streaming: false, boardDrawing: { streaming: true } },
  });
  assert.equal(recoverTeamThreadsOnStartup().recoveredEvents, 1);
  const [restored, finished] = listThreadEvents(thread.id);
  assert.equal(finished.payload.interrupted, undefined);
  assert.equal(restored.content, event.content);
  assert.equal(restored.resolved, true);
  assert.equal(restored.payload.interrupted, true);
  assert.equal(restored.payload.streaming, false);
  assert.equal(restored.payload.hasAnswer, true);
  const stored = JSON.parse(studio.db.prepare('SELECT payload_json FROM weave_team_thread_events WHERE id = ?').get(event.id).payload_json);
  for (const [key, value] of Object.entries(legacy)) {
    assert.equal(Object.hasOwn(restored.payload, key), false);
    assert.deepEqual(stored[key], value);
  }
});
