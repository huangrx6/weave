'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-background-'));
process.env.PI_STUDIO_USER_DATA = root;
process.env.PI_STUDIO_DB = path.join(root, 'studio.sqlite');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { bindThreadExecution, withTemporaryTool } = require('../../electron/main/core/conversation-owner.cjs');
const { backgroundProcesses: jobs } = require('../../electron/main/domains/terminal/index.cjs');
const { create } = require('../../electron/main/domains/coding/coding-tools/index.cjs');
const { createSecretAwareRegistry, createSecretRedactor } = require('../../electron/main/domains/secrets/index.cjs');

let bash, env, context;
test.before(async () => {
  const db = getStudioDatabase();
  db.upsertWorkspace({ cwd: root });
  db.insertConversation({ id: '11', publicId: 'active-branch', workspace: root, kind: 'conversation', archived: true });
  const { CodingTools } = await import('@earendil-works/pi-durable/tools');
  const { NodeExecutionEnv } = await import('@earendil-works/pi-durable/env/node');
  const chordContext = await import('@earendil-works/chord/context');
  env = new NodeExecutionEnv({ cwd: root });
  context = chordContext.BACKGROUND_CONTEXT;
  const tools = create({
    codingTools: CodingTools, chordContext,
    backgroundShellEnv: () => ({ PATH: process.env.PATH }),
  }).get('builtin:durable-coding-tools').tools;
  bash = tools.find(tool => tool.name === 'bash');
});
test.afterEach(() => jobs.dispose());
test.after(() => {
  closeStudioDatabase();
  fs.rmSync(root, { recursive: true, force: true });
});

function bind(t, controller = new AbortController()) {
  const unbind = bindThreadExecution('active-branch', 'alpha', 'turn', { cwd: root, roomId: 'room', signal: controller.signal });
  t.after(unbind);
  return unbind;
}
async function submit(command, api = {}, args = {}) {
  const result = await bash.execute({ command, background: true, ...args },
    { env, caller: 'model', conversationId: 11, output() {}, ...api }, context);
  return result.structuredOutput.processId;
}
async function waitFor(id, predicate = job => job.endedAt) {
  const until = Date.now() + 6000;
  while (Date.now() < until) {
    const state = jobs.read('alpha', id);
    if (predicate(state)) return state;
    await delay(20);
  }
  assert.fail(JSON.stringify(jobs.read('alpha', id)).slice(0, 300));
}

test('a managed Durable command outlives its answer, streams and stops only through its owner', async t => {
  const controller = new AbortController();
  const unbind = bind(t, controller);
  assert.equal(bash.parameters.properties.background.type, 'boolean');
  const id = await submit('node -e "console.log(123); setInterval(()=>console.log(456), 100)"');
  unbind();
  controller.abort();
  const job = await waitFor(id, state => state.output.includes('456'));
  assert.equal(job.status, 'running');
  assert.equal(job.title, 'node');
  assert.match(job.output, /123/);
  assert.equal(jobs.active('room'), true);
  assert.equal(jobs.active('alpha'), true);
  assert.deepEqual(jobs.list('beta'), []);
  assert.equal(jobs.list('alpha')[0].output, undefined);
  assert.throws(() => jobs.stop('beta', id), /此会话/);
  assert.throws(() => jobs.read('room', id), /此会话/);
  assert.throws(() => jobs.stop('alpha', process.pid), /此会话/);
  assert.equal(jobs.stop('alpha', id).status, 'stopping');
  const stopped = await waitFor(id);
  assert.equal(stopped.status, 'stopped');
  assert.equal(jobs.active('room'), false);
  assert.ok(stopped.endedAt >= stopped.startedAt);
  assert.equal(jobs.stop('alpha', id).status, 'stopped');
});

test('no background authority from persisted, read-only, temporary, stale or nested calls', async t => {
  const forbidden = /本地可写/;
  await assert.rejects(submit('echo refused'), forbidden);
  const noGrant = bindThreadExecution('active-branch', 'alpha', 'turn');
  t.after(noGrant);
  await assert.rejects(submit('echo refused'), forbidden);
  const controller = new AbortController();
  bind(t, controller);
  await assert.rejects(withTemporaryTool(11, () => submit('echo refused')), forbidden);
  await assert.rejects(submit('echo refused', { caller: 'tools' }), forbidden);
  await assert.rejects(submit('echo refused', { env: { cwd: os.tmpdir(), exec: env.exec } }), forbidden);
  await assert.rejects(submit('echo refused', { conversationId: 12 }), forbidden);
  await assert.rejects(submit('echo refused', {}, { timeout: -1 }), /超时/);
  await assert.rejects(submit('echo refused &'), /脱离终端/);
  await assert.rejects(submit('nohup echo refused'), /脱离终端/);
  controller.abort();
  await assert.rejects(submit('echo refused'), forbidden);
  assert.deepEqual(jobs.list('alpha'), []);
});

test('foreground bash preserves its exit and output contract and creates no background entry', async () => {
  let text = '';
  const result = await bash.execute({ command: 'echo hello' }, {
    caller: 'model', conversationId: 11, env, output: chunk => { text += chunk; },
    retainedOutput: () => ({ text, truncated: false }),
  }, context);
  assert.equal(result.structuredOutput.exitCode, 0);
  assert.match(result.structuredOutput.output, /hello/);
  assert.deepEqual(jobs.list('alpha'), []);
});

test('nonzero exits and timeouts are failures, normal exits succeed, shutdown clears owned history', async t => {
  bind(t);
  const failed = await waitFor(await submit('node -e "console.error(789); process.exitCode=7"'));
  assert.equal(failed.status, 'failed');
  assert.equal(failed.exitCode, 7);
  assert.match(failed.output, /789/);
  const completed = await waitFor(await submit('echo hello'));
  assert.equal(completed.status, 'completed');
  assert.equal(completed.exitCode, 0);
  const timed = await waitFor(await submit('node -e "setInterval(()=>{}, 1000)"', {}, { timeout: 0.2 }));
  assert.equal(timed.status, 'failed');
  assert.match(timed.reason, /超时/);
  await submit('node -e "setInterval(()=>{}, 1000)"');
  await jobs.dispose('alpha');
  assert.deepEqual(jobs.list('alpha'), []);
});

test('stream uses the actual tool credential snapshot after invocation ends and the vault rotates', async t => {
  bind(t);
  let wrapped, reads = 0;
  const registry = createSecretAwareRegistry({ install(ext) { wrapped = ext.tools[0]; } },
    async () => ({ TOKEN: ++reads === 1 ? 'historical-test-value' : 'rotated' }));
  registry.install({ tools: [bash] });
  const result = await wrapped.execute({ command: 'echo {{secret:TOKEN}}', background: true },
    { caller: 'model', conversationId: 11, env, output() {} }, context);
  const job = await waitFor(result.structuredOutput.processId);
  assert.match(job.output, /REDACTED/);
  assert.doesNotMatch(job.output, /historical-test-value/);
  assert.equal(reads, 1);
});

test('bound output ring masks split vault values, flags and ANSI codes without retaining launch arguments', async () => {
  const { id } = jobs.start({
    command: 'pnpm run web --token=fixture-only', mask: createSecretRedactor({ TEST: 'sample-vault-value' }), threadId: 'alpha',
    execute: async (_, send) => {
      send('x\n'.repeat(40_000));
      send('\x1b[32mready\x1b[0m\nsample-vau');
      send('lt-value\ntoken=other-credential\n');
      return { ok: true, value: { exitCode: 0 } };
    },
  });
  const job = await waitFor(id);
  assert.equal(job.truncated, true);
  assert.equal(job.title, 'pnpm run web');
  assert.ok(job.output.length <= 65536);
  assert.match(job.output, /ready/);
  assert.doesNotMatch(JSON.stringify(job), /sample-vau|lt-value|other-credential|fixture-only|u001b/);
});
