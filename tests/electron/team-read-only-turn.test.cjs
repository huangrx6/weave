'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { nativeThread } = require('./helpers/team-thread-runtime.cjs');
const { readOnlyTurnHook, roomReviewToolHook, reviewCountWarnings } = require('../../electron/main/domains/team/read-only-turn.cjs');

test('review compares explicit subtotals only and never promotes member labels to instructions', () => {
  assert.deepEqual(reviewCountWarnings([{ total: 3, parts: { one: 1, two: 2 } },
    { total: 100, examples: ['sample'] }, null, { total: 2, parts: { invalid: 'three' } }]), []);
  const warnings = reviewCountWarnings([{ total: 3, parts: { untrusted: 1, second: 4 } }]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /申报 3，分项合计 5/);
  assert.doesNotMatch(warnings[0], /untrusted/);
  assert.match(reviewCountWarnings([{ total: 2, parts: [{ count: 3 }, { count: 4 }] }])[0], /分项合计 7/);
});

test('review budget uses Durable task order even when a provider repeats call IDs', async () => {
  const { beforeTool } = roomReviewToolHook({ hook: (_, hooks) => hooks });
  const run = { first: 5, turns: 1 };
  const data = { roomSummary: true };
  const tools = [1, 2, 3, 4].map(taskId => ({ taskId, callId: 'same' }));
  const api = { snapshot: async () => ({ run, tools }), entry: async () => ({ kind: 'studio.user', data }) };
  const check = taskId => beforeTool({ id: 'same', name: 'read' }, { ...api, taskId });
  assert.ok((await check(4)).block);
  assert.equal(await check(1), undefined);
  run.turns++;
  assert.ok((await check(1)).block);
  data.roomSummary = false;
  assert.equal(await check(4), undefined);
});

test('the room manager assignment schema is local to one outgoing request', async () => {
  const { beforeRequest } = readOnlyTurnHook({ hook: (_, hooks) => hooks });
  const entry = { kind: 'studio.user', data: {} };
  const api = { snapshot: async () => ({ run: { first: 1 } }), entry: async () => entry };
  const items = { properties: { botPresetId: { description: 'optional' } }, required: ['key', 'title'] };
  const proposal = { name: 'team_propose_plan', parameters: { properties: { nodes: { items } } } };
  const messages = [{ role: 'system', toolsAdded: [proposal] }, { role: 'user' }];
  assert.equal(await beforeRequest({ messages }, api), undefined);
  entry.data.roomPlanProposal = true;
  const request = await beforeRequest({ messages }, api);
  const sent = request.messages[0].toolsAdded[0].parameters.properties.nodes.items;
  assert.deepEqual(sent.required, ['key', 'title', 'botPresetId', 'description', 'acceptanceCriteria']);
  assert.deepEqual(items.required, ['key', 'title']);
  assert.equal(items.properties.botPresetId.description, 'optional');
  entry.data = {};
  assert.equal(await beforeRequest({ messages }, api), undefined);
});

test('only an approved read-only assignment narrows its search, then hands off with the evidence intact', async () => {
  const { beforeRequest } = readOnlyTurnHook({ hook: (_, hooks) => hooks });
  const input = { kind: 'studio.user', data: {} };
  const run = { first: 8, turns: 12 };
  const api = { snapshot: async () => ({ run }), entry: async id => id === run.first && input };
  const system = { role: 'system', toolsAdded: [{ name: 'read' }] };
  const result = { role: 'toolResult', content: [{ type: 'text', text: 'evidence' }] };
  const messages = [system, { role: 'user' }, result];
  assert.equal(await beforeRequest({ messages }, api), undefined);
  input.data.readOnlyRoomTask = true;
  run.turns = 6;
  const soft = await beforeRequest({ messages }, api);
  assert.equal(soft.messages[0], system);
  assert.match(soft.messages.at(-1).content.at(-1).text, /关键缺口/);
  run.turns = 12;
  const last = await beforeRequest({ messages }, api);
  assert.deepEqual(last.messages[0].toolsAdded, []);
  assert.match(last.messages.at(-1).content.at(-1).text, /pi-result.*blocked/);
  assert.equal(last.messages.at(-1).content[0].text, 'evidence');
  assert.equal(system.toolsAdded.length, 1);
  assert.equal(result.content.length, 1);
  run.turns = 1;
  const large = { role: 'toolResult', content: [{ type: 'text', text: 'x'.repeat(192000) }] };
  assert.deepEqual((await beforeRequest({ messages: [...messages, large] }, api)).messages[0].toolsAdded, []);
  assert.equal(await beforeRequest({ messages: [...messages, large, { role: 'user' }, result] }, api), undefined);
  const batch = [...messages, ...Array(40).fill(result)];
  const narrow = await beforeRequest({ messages: batch }, api);
  assert.equal(narrow.messages[0], system);
  assert.match(narrow.messages.at(-1).content.at(-1).text, /关键缺口/);
  assert.deepEqual((await beforeRequest({ messages: [...batch, ...Array(23).fill(result)] }, api)).messages[0].toolsAdded, []);
});

function readCall(id, content) {
  return {
    delta: { content, tool_calls: [{ index: 0, id: 'read-' + id, type: 'function',
      function: { name: 'read', arguments: '{}' } }] }, finish_reason: 'tool_calls',
  };
}

test('Durable read-only room assignments', async t => {
  const durable = await import('@earendil-works/pi-durable');
  const { createStudioTeamExtension } = require('../../electron/main/domains/team/extension.cjs');
  const { createStudioRequestTraceExtension } = require('../../electron/main/domains/coding/request-trace/index.cjs');
  let reads = 0;
  const read = durable.defineTool({
    name: 'read', description: 'read', parameters: { type: 'object', properties: {} },
    replay: 'safe', execute: async () => {
      reads++;
      return { output: [{ type: 'text', text: 'verified evidence' }] };
    },
  });
  const runtime = await nativeThread(t, {
    selectTools: true,
    extensions: [
      createStudioTeamExtension(durable),
      durable.defineExtension({ name: 'coding-tools', tools: [read] }),
      createStudioRequestTraceExtension(durable),
    ],
  });
  const model = runtime.providerId + '/' + runtime.modelId;
  runtime.lead = runtime.team.saveTeamBot({ name: '项目经理', engineId: 'pi-studio', model, roleKind: 'lead' });
  runtime.worker = runtime.team.saveTeamBot({ name: '资料核查', engineId: 'pi-studio', model });
  await t.test('repeated reads lead to a tool-free reply and the next task can read again', async t => {
    await checkReadBudget(t, runtime);
    assert.equal(reads, 3);
  });
  await t.test('the manager receives only final evidence and no malformed or oversized handoff',
    t => checkHandoff(t, runtime));
  await t.test('an incomplete manager review retries only the summary with the same sealed handoff',
    t => checkSummaryRetry(t, runtime));
  await t.test('a parallel review executes at most three checks then closes tools', async t => {
    const before = reads;
    const { requests, assign } = await readOnlyRoom(t, runtime, n => n === 2
      ? { delta: { tool_calls: Array.from({ length: 5 }, (_, index) =>
        ({ ...readCall(index).delta.tool_calls[0], index })) }, finish_reason: 'tool_calls' }
      : { delta: { content: n === 1 ? '已核实入口' : '建议通过' }, finish_reason: 'stop' });
    await assign('review-cap', 'done', true);
    assert.equal(requests.length, 3);
    assert.equal(reads - before, 3);
    assert.ok(requests[1].tools.some(tool => tool.function.name === 'read'));
    assert.equal(requests[2].tools?.length ?? 0, 0);
    assert.match(JSON.stringify(requests[2].messages), /抽查结束/);
  });
  await t.test('textual calls are never executed, one correction can deliver but a second fake answer blocks', async t => {
    const before = reads;
    const fake = '<tool_calls:6124c78e><tool_call:6124c78e>read<arg_key:6124c78e>path</arg_key:6124c78e>' +
      '<arg_value:6124c78e>fake.cjs</arg_value:6124c78e></tool_call:6124c78e></tool_calls:6124c78e>';
    const { requests, assign, team, id, member } = await readOnlyRoom(t, runtime, n =>
      n === 1 || n === 4 ? readCall(n, 'Checking the source') :
      { delta: { content: n === 3 ? '核实入口完成' : fake }, finish_reason: 'stop' });
    const result = await assign('corrected');
    assert.equal(result.summary, '核实入口完成');
    assert.equal(requests.length, 3);
    assert.equal(requests[2].tools?.length ?? 0, 0);
    assert.match(JSON.stringify(requests[2].messages), /verified evidence.*工具已关闭/);
    assert.doesNotMatch(JSON.stringify(requests[2].messages), /6124c78e/);
    const blocked = await assign('invalid', 'blocked');
    assert.match(blocked.summary, /工具调用/);
    assert.equal(requests.length, 6);
    assert.equal(requests[5].tools?.length ?? 0, 0);
    assert.equal(reads - before, 2);
    assert.equal(team.getThread(member.id).resultEnvelope, null);
    assert.equal(team.listThreadEvents(id).at(-1).payload.failed, true);
    const events = team.listThreadEvents(member.id);
    assert.doesNotMatch(JSON.stringify(events), /6124c78e/);
    const turn = events.findLast(e => e.kind === 'agent_turn');
    assert.equal(turn.payload.error, true);
    assert.equal(turn.payload.hasAnswer, false);
  });
});

async function readOnlyRoom(t, { cwd, models, team, lead, worker }, nextReply) {
  const { onRequestTrace } = require('../../electron/main/domains/coding/request-trace/index.cjs');
  const { roomBoard } = require('../../electron/main/domains/team/team-room-board.cjs');
  const { id } = await team.createAndStartThread(cwd, {
    title: '查证', botPresetId: lead.id, memberBotIds: [worker.id], isolation: 'workspace',
  });
  const [member] = team.listChildThreads(id);
  const requests = [];
  const traces = [];
  t.after(onRequestTrace(trace => traces.push(trace)));
  const stream = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (selected, input, options) => stream(selected, input, {
    ...options, apiKey: 'test-key',
    fetch: async (url, init) => {
      requests.push(await new Request(url, init).json());
      const reply = nextReply(requests.length);
      return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, ...reply }] }) + '\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } });
    },
  }));
  const assign = async (key, expected = 'done', autoAdvance = false) => {
    const nodesOverride = [{ key, title: '核查', botPresetId: worker.id, writePaths: [] }];
    team.approveThreadPlan(id, team.editRoomPlan(id).id, { nodesOverride, autoAdvance });
    await team.waitForTeamExecutionsForTest();
    const task = roomBoard(id).tasks.at(-1);
    assert.equal(task.status, expected, team.getThread(member.id).lastError);
    assert.equal(task.memberId, member.id);
    return task;
  };
  return { team, id, member, requests, traces, assign, roomBoard };
}

async function checkReadBudget(t, runtime) {
  let response = { delta: { content: '已核实' }, finish_reason: 'stop' };
  const room = await readOnlyRoom(t, runtime, n => n <= 3 ? readCall(n) : response);
  const { team, id, member, requests, traces, assign, roomBoard } = room;
  await assign('one');
  assert.equal(requests.length, 4);
  assert.equal(requests[2].tools[0].function.name, 'read');
  assert.match(JSON.stringify(requests[2].messages), /关键缺口/);
  assert.equal(requests[3].tools?.length ?? 0, 0);
  assert.match(JSON.stringify(requests[3].messages), /verified evidence.*工具已关闭/);
  await assign('two');
  assert.equal(requests[4].tools[0].function.name, 'read');
  assert.doesNotMatch(JSON.stringify(requests[4].messages), /工具已关闭/);
  assert.deepEqual(traces.map(t => t.stats.toolDefinitionCount), requests.map(r => r.tools?.length ?? 0));
  assert.deepEqual(traces[3].tools, []);
  response = { delta: { content: ' ' }, finish_reason: 'stop' };
  await assign('empty', 'blocked');
  assert.match(team.getThread(member.id).lastError, /未返回最终结论/);
  // Durable can commit partial text as a completed submission. Neither this
  // prefix nor the same member's previous successful answer is a delivery.
  for (const [reason, error] of [['length', /结论已截断/], ['tool_calls', /未返回最终结论/]]) {
    response = { delta: { content: '初步结论为' }, finish_reason: reason };
    team.dispatchThread(member.id);
    await team.waitForTeamExecutionsForTest();
    const task = roomBoard(id).tasks.at(-1);
    assert.equal(task.status, 'blocked');
    assert.match(task.summary, error);
    assert.equal(team.getThread(member.id).resultEnvelope, null);
    assert.equal(team.listThreadEvents(id).at(-1).payload.failed, true);
  }
  response = { delta: { content: '本次完整结论' }, finish_reason: 'stop' };
  team.dispatchThread(member.id);
  await team.waitForTeamExecutionsForTest();
  const retried = roomBoard(id).tasks.at(-1);
  assert.equal(retried.status, 'done');
  assert.equal(retried.summary, '本次完整结论');
}

async function checkHandoff(t, runtime) {
  const { turnInputs } = require('../../electron/main/domains/team/team-room-board.cjs');
  const fence = (kind, key, summary, data) =>
    ['```' + kind, JSON.stringify({ key, summary, data, artifacts: [] }), '```'].join('\n');
  const receipt = fence('json', 'check', '最终核查结果', { source: 'entry.cjs' });
  const replies = [
    readCall(1, fence('pi-result', 'check', '工具前的猜测', { status: 'blocked' })),
    receipt,
    '开头依据' + '资料'.repeat(3500) + '尾部结论',
    '经理汇总完成',
    '```pi-result\n{"key":"invalid",}\n```',
    fence('pi-result', 'invalid', '超限数据', { evidence: '中'.repeat(45000) }),
  ];
  const { team, id, member, requests, assign, roomBoard } = await readOnlyRoom(t, runtime, () => {
    const next = replies.shift();
    return typeof next === 'string' ? { delta: { content: next }, finish_reason: 'stop' } : next;
  });
  const inputs = task => turnInputs(team.getThread(id), task.planId).entries;
  const checked = await assign('check');
  assert.match(JSON.stringify(requests[1].messages), /工具前的猜测/);
  assert.equal(checked.summary, '最终核查结果');
  assert.deepEqual(inputs(checked)[0].data, { source: 'entry.cjs' });
  const event = team.listThreadEvents(member.id).find(e => e.id === checked.answerId);
  assert.ok(event.content.endsWith(receipt));
  assert.equal(event.payload.finalContent, receipt.replace('```json', '```pi-result'));

  const plain = await assign('plain', 'done', true);
  const { summary } = inputs(plain)[0];
  assert.match(summary, /^开头依据.*省略.*尾部结论$/s);
  assert.ok(summary.length <= 1000);
  assert.match(JSON.stringify(requests[3].messages), /开头依据.*省略.*尾部结论/);

  const invalid = await assign('invalid', 'blocked');
  assert.match(invalid.summary, /无效.*pi-result/);
  assert.deepEqual(inputs(invalid), []);
  assert.equal(team.listThreadEvents(id).at(-1).payload.failed, true);
  team.dispatchThread(member.id);
  await team.waitForTeamExecutionsForTest();
  const oversized = roomBoard(id).tasks.at(-1);
  assert.equal(oversized.status, 'blocked');
  assert.match(oversized.summary, /128 KB/);
  assert.deepEqual(inputs(invalid), []);
  assert.equal(team.listThreadEvents(id).at(-1).payload.failed, true);
  assert.equal(requests.length, 6);
}

async function checkSummaryRetry(t, runtime) {
  const stop = content => ({ delta: { content }, finish_reason: 'stop' });
  const replies = [
    stop('本批已核实入口'),
    readCall('review', '先抽查成员的证据'),
    stop(' '),
    { delta: { content: '初步看' }, finish_reason: 'length' },
    { delta: { content: '准备核查' }, finish_reason: 'tool_calls' },
    stop('核查通过'),
  ];
  const { team, id, member, requests, assign, roomBoard } = await readOnlyRoom(t, runtime, () => replies.shift());
  const task = await assign('review', 'done', true);
  const lastReview = () => team.listThreadEvents(id).findLast(e => e.kind === 'agent_turn');
  for (const reason of [/未返回.*复核结论/, /复核.*截断/, /未返回.*复核结论/]) {
    assert.equal(team.getThread(id).internalSubstate, 'failed');
    assert.match(team.getThread(id).lastError, reason);
    assert.equal(lastReview().payload.roomSummaryPlanId, task.planId);
    assert.equal(lastReview().payload.hasAnswer, false);
    team.dispatchThread(id);
    await team.waitForTeamExecutionsForTest();
  }
  assert.equal(team.getThread(id).internalSubstate, 'answered');
  assert.equal(lastReview().content, '核查通过');
  assert.equal(lastReview().payload.roomSummaryPlanId, task.planId);
  assert.deepEqual(roomBoard(id).tasks, [task]);
  assert.equal(team.listThreadEvents(member.id).filter(e => e.kind === 'agent_turn').length, 1);
  assert.equal(requests.length, 6);
  assert.match(JSON.stringify(requests[2].messages), /先抽查成员的证据/);
  for (const request of requests.slice(3)) {
    assert.match(JSON.stringify(request.messages), /本批已核实入口/);
    assert.doesNotMatch(JSON.stringify(request.messages), /先抽查成员的证据|初步看|准备核查/);
  }
}
