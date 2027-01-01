'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const childProcess = require('node:child_process');
const discovery = require('../../electron/main/domains/team/engines/discovery.cjs');
const adapter = '../../electron/main/domains/team/engines/adapters/stream-cli-adapter.cjs';
const { createStreamAccumulator } = require(adapter);

const assistant = (...content) => ({ type: 'assistant', message: { content } });
const text = value => ({ type: 'text', text: value });
const tool = { type: 'tool_use', id: 'read', name: 'Read', input: { file_path: 'app.ts' } };
const output = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: 'ok' }] } };
const success = result => ({ type: 'result', subtype: 'success', is_error: false, result });
const plan = JSON.stringify({ nodes: [{ key: 'check', title: '检查接口' }] });

function replay(events, engineId = 'claude-code') {
  const acc = createStreamAccumulator('plan', engineId);
  for (const event of events) acc.ingestLine(JSON.stringify(event));
  return acc;
}

const delta = (value, index = 0) => ({ type: 'stream_event', event: {
  type: 'content_block_delta', index, delta: { type: 'text_delta', text: value },
} });
const startTool = block => ({ type: 'stream_event', event: { type: 'content_block_start', content_block: block } });
const trace = acc => acc.buildTranscript()[1].content.map(block => block.text ?? block.id);

test('Claude reconciles streamed text before and after the same tool in place', () => {
  const acc = replay([delta('查看'), delta('配置'), startTool(tool), delta('查看配置', 2)]);
  assert.deepEqual(trace(acc), ['查看配置', 'read', '查看配置']);
  acc.ingestLine(JSON.stringify(assistant(text('查看配置'), tool, text('查看配置'))));
  acc.ingestLine(JSON.stringify(output));
  assert.deepEqual(trace(acc), ['查看配置', 'read', '查看配置']);
  assert.equal(acc.buildTranscript()[1].content[1].output, 'ok');
});

test('Claude preserves committed progress when the following message streams without a tool', () => {
  const acc = replay([assistant(text('已核对目录')), delta('找到')]);
  assert.deepEqual(trace(acc), ['已核对目录', '找到']);
  acc.ingestLine(JSON.stringify(assistant(text('找到配置文件'))));
  assert.deepEqual(trace(acc), ['已核对目录', '找到配置文件']);
});

test('Claude keeps independently delivered text and tool blocks in order', () => {
  const next = { ...tool, id: 'second' };
  const acc = replay([delta('查目录'), startTool(tool), assistant(text('查目录'), tool), output,
    delta('查配置'), startTool(next), assistant(next), delta('查目录'), assistant(text('查目录'))]);
  assert.deepEqual(trace(acc), ['查目录', 'read', '查配置', 'second', '查目录']);
});

test('Claude uses the complete block order when a tool was absent from partial events', () => {
  const acc = replay([delta('确定目录', 0), delta('找到配置', 2)]);
  assert.deepEqual(trace(acc), ['确定目录', '找到配置']);
  acc.ingestLine(JSON.stringify(assistant(text('确定目录'), tool, text('找到配置'))));
  assert.deepEqual(trace(acc), ['确定目录', 'read', '找到配置']);
  const toolFirst = replay([delta('找到配置', 1), assistant(tool, text('找到配置'))]);
  assert.deepEqual(trace(toolFirst), ['read', '找到配置']);
});

test('Claude keeps both tool anchors when the full message arrives after a tool result', () => {
  const next = { ...tool, id: 'second' };
  const acc = replay([delta('查目录'), startTool(tool), output, delta('查文件', 2), startTool(next),
    assistant(text('查目录'), tool, text('查文件'), next)]);
  assert.deepEqual(trace(acc), ['查目录', 'read', '查文件', 'second']);
  assert.equal(acc.buildTranscript()[1].content[1].status, 'completed');
});

test('a result-only plan survives earlier progress, without dropping or duplicating tool results', () => {
  const acc = replay([assistant(text('正在检查'), tool), output, success(plan)]);
  const content = acc.buildTranscript()[1].content;
  assert.deepEqual(content.map(block => block.type), ['text', 'toolCall', 'text']);
  assert.equal(content[0].text, '正在检查');
  assert.equal(content[1].status, 'completed');
  assert.equal(content[1].output, 'ok');
  assert.equal(content[2].text, plan);
  assert.equal(acc.summary(), plan);
  assert.deepEqual(acc.buildTranscript()[1].content, content);
});

test('final Claude text reconciles with full blocks, unfinished deltas and coalesced progress', () => {
  const partial = { type: 'stream_event', event: { type: 'content_block_delta', delta: {
    type: 'text_delta', text: plan.slice(0, 10),
  } } };
  for (const events of [
    [assistant(text(plan)), success(plan)],
    [partial, success(plan)],
    [partial, assistant(text(plan)), success(plan)],
    [assistant(text('正在检查')), assistant(text(plan)), success(plan)],
    [assistant(text(plan), tool), output, success(plan)],
  ]) {
    const content = replay(events).buildTranscript()[1].content;
    const texts = content.filter(block => block.type === 'text').map(block => block.text);
    assert.equal(texts.at(-1), plan);
    assert.equal(texts.join('').split(plan).length, 2);
    assert.ok(texts.every(value => value === plan || value === '正在检查'));
  }
});

test('tool-only success stays tool-only and errors take precedence over any assistant text', () => {
  const toolOnly = replay([assistant(tool), output, success(undefined)]);
  assert.equal(toolOnly.state.claudeCompleted, true);
  assert.deepEqual(toolOnly.buildTranscript()[1].content.map(block => block.type), ['toolCall']);
  for (const event of [
    { ...success('Not logged in'), is_error: true },
    { type: 'result', subtype: 'error_max_turns', is_error: false, errors: ['exceeded turn limit'] },
  ]) {
    const failed = replay([assistant(text('进度')), event]);
    assert.equal(failed.state.terminalError, true);
    assert.match(failed.state.errors.at(-1), /Not logged in|exceeded turn limit/);
    assert.equal(failed.summary(), '进度');
  }
  const other = replay([assistant(text('进度')), { ...success(plan), subtype: 'error_budget' }], 'custom-cli');
  assert.equal(other.state.terminalError, false);
  assert.deepEqual(other.buildTranscript()[1].content.map(block => block.text), ['进度']);
});

test('Claude requires a complete result on exit 0, except for manual stop. Codex does not', async t => {
  // Drive real child close and signal handling without resolving installed CLIs.
  const spawn = childProcess.spawn;
  const previous = require.cache[require.resolve(adapter)];
  delete require.cache[require.resolve(adapter)];
  t.after(() => { require.cache[require.resolve(adapter)] = previous; });
  t.mock.method(discovery, 'resolveEngineBinary', async id => ({
    spec: { id, name: id }, probe: { available: true, binaryPath: 'fixture' }, env: {},
  }));
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    assert.equal(file, 'fixture');
    const script = 'console.log(process.argv[1]); if (process.argv[2] === "wait") setTimeout(() => {}, 5000)';
    return spawn(process.execPath, ['-e', script, options.env.EVENTS, options.env.WAIT], options);
  });
  const { executeStreamCliAdapter } = require(adapter);
  const run = (engineId, events, abort) => executeStreamCliAdapter({
    task: { id: 'local' }, prompt: 'test', worktreeInfo: { cwd: process.cwd(), isolated: true },
    bot: { engineId, customEngine: { env: {
      EVENTS: events.map(event => JSON.stringify(event)).join('\n'), WAIT: abort ? 'wait' : 'exit',
    } } },
    signal: abort?.signal,
    onTranscriptUpdate: abort ? () => abort.abort() : undefined,
  });
  const progress = assistant(text('正在检查'));
  await assert.rejects(run('claude-code', [progress]), /未返回完整/);
  await assert.rejects(run('claude-code', [progress, { type: 'result' }]), /未返回完整/);
  await assert.rejects(run('claude-code', [progress, { type: 'result', subtype: 'error_max_turns' }]), /error_max_turns/);
  const stopped = await run('claude-code', [progress], new AbortController());
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.transcript[1].content[0].text, '正在检查');
  const completed = await run('claude-code', [assistant(tool), output, success(undefined)]);
  assert.equal(completed.status, 'completed');
  const codex = await run('codex', [{ type: 'item.completed', item: { type: 'agent_message', text: 'OK' } }]);
  assert.equal(codex.status, 'completed');
  assert.equal(codex.summary, 'OK');
});
