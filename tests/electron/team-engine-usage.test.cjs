'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createCliUsage, createUsageReporter } = require('../../electron/main/domains/team/engines/engine-usage.cjs');
const { createStreamAccumulator } = require('../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs');
const { executeRemoteHostTask } = require('../../electron/main/domains/team/engines/adapters/remote-adapter.cjs');

test('Codex counts one final turn, excluding cache reads from fresh input and reasoning from extra output', () => {
  const acc = createStreamAccumulator('private prompt', 'codex');
  const emit = frame => acc.ingestLine(JSON.stringify(frame));
  emit({ type: 'thread.started', thread_id: 'resumed', usage: { total_tokens: 10000 } });
  emit({ type: 'token_count', usage: { total_tokens: 20000 } });
  assert.equal(acc.readUsage(), undefined);
  const usage = { input_tokens: 100, cached_input_tokens: 85, cache_write_input_tokens: 5, output_tokens: 20, reasoning_output_tokens: 8 };
  emit({ type: 'turn.completed', usage });
  emit({ type: 'turn.completed', usage });
  assert.deepEqual(acc.readUsage(), { input: 10, cacheRead: 85, cacheWrite: 5, output: 20, reasoningOutputTokens: 8, totalTokens: 120 });
  assert.equal(acc.state.tokens, 120);
});

test('Codex resume uses only a matching consecutive snapshot and recovers after an unknown baseline', () => {
  const id = 'private-session';
  const report = (task, input, output, cacheRead, reasoning) => {
    const meter = createCliUsage('codex', task);
    meter.observe({ type: 'thread.started', thread_id: id });
    meter.observe({ type: 'turn.completed', usage: {
      input_tokens: input, output_tokens: output, cached_input_tokens: cacheRead,
      reasoning_output_tokens: reasoning, cache_write_input_tokens: 0, text: 'private',
    } });
    return meter;
  };
  const resumed = { engineSessionId: id };
  const first = report(resumed, 101, 21, 50, 10);
  assert.equal(first.read(), undefined);
  assert.doesNotMatch(JSON.stringify(first.snapshot()), /private/);
  const withBaseline = { ...resumed, codexUsageBaseline: first.snapshot() };
  const second = report(withBaseline, 203, 43, 100, 20);
  assert.deepEqual(second.read(), { input: 52, output: 22, cacheRead: 50, cacheWrite: 0, totalTokens: 124, reasoningOutputTokens: 10 });
  assert.equal(report({ ...withBaseline, engineSessionId: 'other' }, 203, 43, 100, 20).read(), undefined);
  assert.equal(report(withBaseline, 100, 43, 100, 20).read(), undefined);
  assert.equal(report(withBaseline, 110, 43, 100, 20).read(), undefined);
  assert.equal(report(withBaseline, 110, 22, 50, 20).read(), undefined);
  assert.equal(report({ ...withBaseline, resetSession: true }, 50, 20, 10, 2).read().totalTokens, 70);
});

test('explicit Codex thread totals need a baseline, and cache writes are a delta inside input', () => {
  const first = createCliUsage('codex');
  const start = { type: 'thread.started', thread_id: 'session' };
  const completed = n => ({ type: 'turn.completed', usage: {
    scope: 'thread', input_tokens: 100 * n, cached_input_tokens: 60 * n, cache_write_input_tokens: 15 * n,
    output_tokens: 40 * n, reasoning_output_tokens: 10 * n,
  } });
  first.observe(start);
  first.observe(completed(2));
  assert.equal(first.read(), undefined);
  const resume = createCliUsage('codex', { engineSessionId: 'session', codexUsageBaseline: first.snapshot() });
  resume.observe(start);
  resume.observe(completed(3));
  assert.deepEqual(resume.read(), {
    input: 25, cacheRead: 60, cacheWrite: 15, output: 40, reasoningOutputTokens: 10, totalTokens: 140,
  });
});

test('Claude uses disjoint cache counters, keeps explicit zero dollars and ignores intermediate updates', () => {
  const meter = createCliUsage();
  meter.observe({ type: 'system', subtype: 'init', model: 'active-model' });
  meter.observe({ type: 'assistant', message: { usage: { input_tokens: 100, output_tokens: 1 } } });
  assert.equal(meter.read(), undefined);
  meter.observe({ type: 'result', total_cost_usd: 0, usage: {
    input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 80, cache_creation_input_tokens: 2,
  } });
  assert.deepEqual(meter.read(), {
    modelId: 'active-model', input: 10, output: 5, cacheRead: 80, cacheWrite: 2, totalTokens: 97, costUsd: 0,
  });
});

test('CLI usage ignores cumulative counters and preserves unknown costs', () => {
  const usage = frame => {
    const meter = createCliUsage();
    meter.observe({ type: 'result', usage: frame });
    return meter.read();
  };
  assert.equal(usage({ scope: 'session', totalTokens: 9000 }), undefined);
  assert.equal(usage({ inputTokens: -1, outputTokens: NaN, costUsd: Infinity }), undefined);
  assert.deepEqual(usage({ totalTokens: 120, cost: { amount: 10, currency: 'EUR' } }), { totalTokens: 120 });
});

test('CLI steps deduplicate by ID, sum known counters and defer to a final report', () => {
  const meter = createCliUsage();
  const step = { id: 'a', cost: 0.01, tokens: { input: 2, output: 4, cache: { read: 3, write: 1 } } };
  meter.observe({ type: 'step_finish', part: step });
  meter.observe({ type: 'step_finish', part: step });
  meter.observe({ type: 'step_finish', part: { ...step, id: 'b', cost: undefined } });
  assert.deepEqual(meter.read(), { input: 4, output: 8, cacheRead: 6, cacheWrite: 2, totalTokens: 20 });
  meter.observe({ type: 'step_finish', part: { id: 'c' } });
  assert.equal(meter.read(), undefined);
  meter.observe({ type: 'result', stats: { total_tokens: 25 } });
  assert.deepEqual(meter.read(), { totalTokens: 25 });
  const pi = createCliUsage();
  const message = { role: 'assistant', responseId: 'r1', usage: { totalTokens: 321, cost: { total: 0.0042 } } };
  pi.observe({ type: 'message_end', message });
  pi.observe({ type: 'message_end', message });
  assert.deepEqual(pi.read(), { totalTokens: 321, costUsd: 0.0042 });
});

test('external reporting is once per run, omits private text and never duplicates native Weave', () => {
  const context = {
    task: { id: 'task', workspace: '/workspace', title: 'private task' },
    thread: { id: 'thread', title: 'private prompt' },
    bot: { roleId: '', id: 'thread-agent:thread', name: 'private prompt', instructions: 'private role', engineModel: 'configured' },
    run: { id: 'run' }, spec: { id: 'codex', name: 'Codex CLI' },
  };
  const calls = [];
  const save = input => calls.push(input);
  const report = createUsageReporter(context, save);
  report(undefined, 'done', 'stream-json');
  report({ totalTokens: 123, modelId: 'actual', text: 'private answer' }, 'stopped', 'stream-json');
  report({ totalTokens: 123 }, 'done', 'stream-json');
  createUsageReporter({ ...context, spec: { id: 'pi-studio' } }, save)({ totalTokens: 123 }, 'done', 'durable');
  assert.equal(calls.length, 1);
  const [row] = calls;
  assert.equal(row.requestId, 'external:thread:run');
  assert.equal(row.engineName, 'Codex CLI');
  assert.equal(row.workspace, '/workspace');
  assert.equal(row.modelId, 'actual');
  assert.equal(row.totalTokens, 123);
  assert.equal(row.costUsd, undefined);
  assert.equal(row.status, 'stopped');
  assert.equal(row.agentName, '');
  assert.doesNotMatch(JSON.stringify(row), /private/);
  const next = { ...context, run: { id: 'run2' }, bot: { ...context.bot, roleId: 'dev', name: 'Developer' } };
  createUsageReporter(next, save)({ costUsd: 0.5 }, 'failed', 'stream-json');
  assert.equal(calls[1].requestId, 'external:thread:run2');
  assert.equal(calls[1].agentName, 'Developer');
  assert.equal(calls[1].modelId, 'configured');
  const unavailable = createUsageReporter(context, () => { throw new Error('unavailable'); });
  assert.doesNotThrow(() => unavailable({ totalTokens: 456 }, 'done', 'stream-json'));
});

test('remote CLI reports the same structured metering only after receiving complete output', async () => {
  const calls = [];
  const hosts = {
    getHost: id => ({ id, defaultWorkdir: '/workspace' }),
    listWorkspaces: () => [],
    launchPlacement: async () => ({ ok: true, placement: { requestKey: 'req', state: 'exited' } }),
    readPlacementOutput: async () => ({ ok: true, stdout: [
      { type: 'item.completed', item: { type: 'agent_message', id: 'msg', text: 'private answer' } },
      { type: 'turn.completed', usage: { input_tokens: 12, cached_input_tokens: 8, output_tokens: 4 } },
    ].map(frame => JSON.stringify(frame)).join('\n') }),
  };
  const options = {
    task: { id: 'task' }, bot: { engineId: 'codex', executionHostId: 'test' }, prompt: 'private prompt',
    reportUsage: (...args) => calls.push(args),
  };
  const result = await executeRemoteHostTask(options, hosts);
  assert.equal(result.tokens, 16);
  assert.deepEqual(calls, [[{ input: 4, cacheRead: 8, output: 4, totalTokens: 16 }, 'done', 'stream-json', undefined]]);
  hosts.readPlacementOutput = async () => ({ ok: true, truncated: true });
  await assert.rejects(executeRemoteHostTask(options, hosts), /远程输出不完整/);
  assert.equal(calls.length, 1);
});

test('Codex and OpenCode CLI runs reach SQLite once each without carrying session totals', { skip: process.platform === 'win32' }, async t => {
  const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const { executeWithEngineAdapter } = require('../../electron/main/domains/team/engines/index.cjs');
  const workspace = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'engine-usage-'));
  const skipShell = process.env.PI_STUDIO_SKIP_SHELL_ENV;
  process.env.PI_STUDIO_SKIP_SHELL_ENV = '1';
  t.after(() => {
    closeStudioDatabase();
    fs.rmSync(workspace, { recursive: true, force: true });
    if (skipShell === undefined) delete process.env.PI_STUDIO_SKIP_SHELL_ENV;
    else process.env.PI_STUDIO_SKIP_SHELL_ENV = skipShell;
  });
  const binaryPath = path.join(workspace, 'fixture-cli');
  fs.writeFileSync(binaryPath, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
const send = event => console.log(JSON.stringify(event));
if (process.argv.includes('exec')) {
  send({ type: 'item.completed', item: { type: 'agent_message', text: 'private answer' } });
  send({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 8, output_tokens: 4 } });
} else {
  send({ type: 'text', part: { sessionID: 'oc', text: 'private answer' } });
  send({ type: 'step_finish', part: { id: 'step', modelID: 'reported', tokens: { totalTokens: 21 } } });
}`, { mode: 0o755 });
  const { db } = getStudioDatabase();
  for (const engineId of ['codex', 'opencode', 'codex']) {
    const result = await executeWithEngineAdapter({
      task: { id: 'task', workspace }, thread: { id: 'thread', workspace }, run: { id: engineId },
      bot: { id: 'dev', name: 'Developer', engineId, enableTeamMcp: false,
        customEngine: { binaryPath, args: [] } },
      worktreeInfo: { cwd: workspace, isolated: false }, prompt: 'private prompt',
    });
    assert.equal(result.status, 'completed');
  }
  const rows = db.prepare('SELECT * FROM weave_external_usage WHERE workspace = ? ORDER BY engine_id').all(workspace);
  assert.deepEqual(rows.map(r => [r.engine_id, r.input_tokens, r.cache_read_tokens, r.total_tokens, r.cost_usd]), [
    ['codex', 2, 8, 14, null], ['opencode', null, null, 21, null],
  ]);
  assert.equal(rows[1].model_id, 'reported');
  assert.doesNotMatch(JSON.stringify(rows), /private (prompt|answer)/);
});
