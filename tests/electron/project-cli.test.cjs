'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const test = require('node:test');

test('a managed project CLI uses a scoped Durable session with Weave read-only tools, no native resume or flags',
  { skip: process.platform === 'win32', timeout: 30000 }, async t => {
    const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
    const { closeStudioModelsRuntime } = require('../../electron/main/domains/models/index.cjs');
    const { getDurableRuntime, closeDurableRuntime } = require('../../electron/main/runtime/durable-runtime.cjs');
    const { executeWithEngineAdapter } = require('../../electron/main/domains/team/engines/index.cjs');
    const { createThread, saveTeamSettings } = require('../../electron/main/domains/team/index.cjs');
    const dir = process.env.PI_STUDIO_USER_DATA;
    const workspace = path.join(dir, 'project');
    fs.mkdirSync(workspace);
    const binaryOverride = path.join(dir, 'project-cli');
    const prior = process.env.CODEX_HOME;
    process.env.CODEX_HOME = dir;
    t.after(async () => {
      await closeDurableRuntime();
      closeStudioModelsRuntime();
      closeStudioDatabase();
      if (prior === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = prior;
    });
    fs.writeFileSync(binaryOverride, `#!${process.execPath}
const send = obj => console.log(JSON.stringify(obj));
if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(); }
if (process.argv.includes('debug')) { send({models:[{slug:'demo'}]}); process.exit(); }
if (!process.argv.includes('--ephemeral') || /resume|dangerously|unsafe/.test(process.argv.join(' '))) process.exit(1);
const input = require('node:fs').readFileSync(0, 'utf8');
const tools = JSON.parse(input.split('\\n').find(line => line.startsWith('[{"name":')) || '[]').map(t => t.name);
const weave = /"weave":"([\\w-]+)"/.exec(input)?.[1];
const text = tools.includes('write') || !tools.includes('read') ? 'unsafe tools ' + tools
  : input.includes('PRIVATE_READ') ? 'read success'
  : input.includes('toolResult') ? 'blocked' : JSON.stringify({weave,name:'read',arguments:{path:'test.txt'}});
send({type:'item.completed',item:{type:'agent_message',text}});
send({type:'turn.completed',usage:{input_tokens:11,output_tokens:1}});`, { mode: 0o700 });
    fs.writeFileSync(path.join(workspace, 'test.txt'), 'PRIVATE_READ');
    getStudioDatabase().upsertWorkspace({ cwd: workspace, name: 'project' });
    saveTeamSettings({ engines: { codex: { enabled: true, binaryOverride, extraArgs: '--unsafe' } } });
    const thread = createThread(workspace, { title: 'cli', engineId: 'codex', model: 'demo' });
    const run = conversationId => executeWithEngineAdapter({
      task: { id: thread.id, workspace, title: 'cli', managedCli: true, fileAccess: 'read-only', conversationId },
      thread, bot: { engineId: 'codex', engineModel: 'demo', enginePermissionMode: 'full_auto' },
      worktreeInfo: { cwd: workspace }, prompt: 'Read test.txt', run: { id: randomUUID() },
    });
    const before = Date.now();
    const result = await run('');
    assert.equal(result.summary, 'read success');
    assert.equal(result.engineSessionId, '');
    assert.ok(result.conversationId);
    const events = getStudioDatabase().db.prepare("SELECT * FROM weave_request_events WHERE api='weave-cli' ORDER BY rowid").all();
    assert.deepEqual(events.map(row => [row.provider_id, row.stop_reason, row.input_tokens, row.output_tokens]),
      [['cli:codex', 'toolUse', 11, 1], ['cli:codex', 'stop', 11, 1]]);
    const { readConversationMetricsSummary, readTeamTurnMetrics } = require('../../electron/main/domains/usage/request-events.cjs');
    const scope = { conversationId: 'thread:' + thread.id };
    const current = readConversationMetricsSummary(scope);
    assert.equal(current.steps, 2);
    assert.equal(current.totalTokens, 24);
    assert.equal(current.latestTtftMs, null);
    assert.equal(current.externalUsage, undefined);
    const metrics = readTeamTurnMetrics({ threadId: thread.id, engineId: 'codex', managedCli: true,
      answerEventId: 'answer', sessionId: result.conversationId, startedAt: before, durationMs: Date.now() - before });
    assert.equal(metrics.totalTokens, 24);
    assert.equal((await run(result.conversationId)).summary, 'read success');
    assert.equal((await getDurableRuntime()).cliSessions.size, 0);
  });
