'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setWindow } = require('../../electron/main/core/state.cjs');
const { nativeThread } = require('./helpers/team-thread-runtime.cjs');
const { create } = require('../../electron/main/domains/coding/coding-tools/index.cjs');
const { backgroundProcesses } = require('../../electron/main/domains/terminal/index.cjs');
const { createPermissionsExtension, subscribeConfirmations, resolveConfirmation } = require('../../electron/main/domains/permissions/index.cjs');

test('native chat binds the managed bash tool to its thread through the real Durable scheduler', async t => {
  const durable = await import('@earendil-works/pi-durable');
  const { CodingTools } = await import('@earendil-works/pi-durable/tools');
  const { NodeExecutionEnv } = await import('@earendil-works/pi-durable/env/node');
  const coding = create({
    codingTools: CodingTools, chordContext: await import('@earendil-works/chord/context'),
    backgroundShellEnv: () => ({ PATH: process.env.PATH }),
  }).get('builtin:durable-coding-tools');
  const { cwd, team, models, providerId, modelId } = await nativeThread(t, {
    selectTools: true, extensions: [coding, createPermissionsExtension(durable)],
    env: options => new NodeExecutionEnv({ cwd: options.cwd }),
  });
  const lead = team.saveTeamBot({
    name: '项目经理', engineId: 'pi-studio', model: providerId + '/' + modelId, roleKind: 'lead',
  });
  const { id } = await team.createAndStartThread(cwd, {
    title: '进程', botPresetId: lead.id, memberBotIds: [], isolation: 'workspace',
  });
  const requests = [], approvals = [];
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false, send() {} }),
  });
  setWindow(win);
  t.after(() => { win.emit('closed'); setWindow(undefined); });
  t.after(subscribeConfirmations(event => {
    if (event.type !== 'requested') return;
    approvals.push(event.confirmation);
    resolveConfirmation(event.confirmation.id, { accepted: approvals.length > 1 });
  }));
  const stream = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (selected, input, options) => stream(selected, input, {
    ...options, apiKey: 'test-key',
    fetch: async (url, init) => {
      requests.push(await new Request(url, init).json());
      const args = { command: 'node -e "console.log(123); setInterval(()=>{}, 1000)"', background: true, timeout: 30 };
      const reply = requests.length <= 2 ? {
        delta: { tool_calls: [{ index: 0, id: 'start-' + requests.length, type: 'function',
          function: { name: 'bash', arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls',
      } : { delta: { content: '已接收请求' }, finish_reason: 'stop' };
      return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, ...reply }] }) + '\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } });
    },
  }));
  await team.sendThreadMessage(id, { content: '请将示例命令放入后台。' });
  await team.waitForTeamExecutionsForTest();
  assert.equal(requests.length, 3, team.getThread(id).lastError);
  assert.ok(requests[0].tools.find(t => t.function.name === 'bash')?.function.parameters.properties.background);
  assert.equal(approvals.length, 2);
  assert.match(JSON.stringify(approvals[1]), /回复结束后继续运行/);
  const [job, other] = backgroundProcesses.list(id);
  assert.equal(other, undefined);
  assert.equal(job?.status, 'running', JSON.stringify(requests[2].messages.at(-1)));
  assert.match(JSON.stringify(requests[2].messages), new RegExp(job.id));
  assert.throws(() => team.archiveThread(id), /后台进程/);
  await team.deleteThreadCascade(id);
  assert.deepEqual(backgroundProcesses.list(id), []);
});
