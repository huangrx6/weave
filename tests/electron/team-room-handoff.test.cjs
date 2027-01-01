'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/team-thread-runtime.cjs');
const { bindThreadExecution } = require('../../electron/main/core/conversation-owner.cjs');
const team = require('../../electron/main/domains/team/index.cjs');
const { roomBoard, roomPlanResults } = require('../../electron/main/domains/team/team-room-board.cjs');
const { getBlackboardEntry, writeThreadArtifact, readThreadArtifact } = require('../../electron/main/domains/team/team-thread-store.cjs');
const { createStudioTeamExtension } = require('../../electron/main/domains/team/extension.cjs');
const { executeTeamBridgeTool } = require('../../electron/main/domains/team/engines/team-mcp-bridge.cjs');
const wait = team.waitForTeamExecutionsForTest;

async function room(t) {
  const { cwd, cleanup } = fixture();
  t.after(async () => {
    await wait();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  const { id } = await team.createAndStartThread(cwd, { title: '门店日结', engineId: 'codex' });
  const worker = team.saveTeamBot({ name: '日结复核', engineId: 'codex' });
  const assign = (nodes, autoAdvance = false) => {
    const plan = team.editRoomPlan(id);
    team.approveThreadPlan(id, plan.id, { autoAdvance, nodesOverride: nodes.map(node => ({
      title: node.key, botPresetId: worker.id, writePaths: [], ...node,
    })) });
    return plan.id;
  };
  return { id, cwd, assign, botPresetId: worker.id };
}

test('repeated filenames preserve old handoff contents and leave original references readable', async t => {
  const { cwd, id } = await room(t);
  const write = value => writeThreadArtifact(cwd, id, 'settlement.csv', value).ref;
  const old = write('13.44');
  const revised = write('11.94');
  assert.notEqual(revised, old);
  assert.equal(readThreadArtifact(cwd, id, old).content, '13.44');
  assert.equal(readThreadArtifact(cwd, id, revised).content, '11.94');
});

test('Durable and CLI lookup follow the same approved inputs even when a later task publishes the same key', async t => {
  const { id, assign } = await room(t);
  const tools = createStudioTeamExtension({ defineTool: tool => tool, defineExtension: ext => ext, hook: (_, spec) => spec }).tools;
  const read = tools.find(tool => tool.name === 'team_read_blackboard');
  const publish = tools.find(tool => tool.name === 'team_publish_result');
  const samples = [];
  let ref, previous;
  team.setThreadExecutorForTest(async ({ thread, run, task }) => {
    const conversationId = 'test-' + run.id;
    const unbind = bindThreadExecution(conversationId, thread.id, run.id);
    const grant = { taskId: thread.id, answerEventId: run.id };
    const cli = args => executeTeamBridgeTool('team_read_blackboard', args, grant);
    const native = async args => (await read.execute(args, { conversationId })).output[0].text;
    try {
      const sample = { native: JSON.parse(await native({})), cli: JSON.parse(cli({})) };
      samples.push(sample);
      if (previous) {
        assert.throws(() => executeTeamBridgeTool('team_read_blackboard', {}, previous), /执行已结束/);
        assert.throws(() => executeTeamBridgeTool('team_publish_result', { key: 'net', summary: '迟到' }, previous), /执行已结束/);
      }
      previous = grant;
      if (['net', 'other'].includes(task.displayText)) {
        const current = task.displayText === 'net';
        const args = { key: 'output', summary: current ? '净额' : '旁路摘要', data: { amount: current ? 1194 : 1, note: '内部' },
          artifactFilename: 'settlement.csv', artifactContent: current ? '11.94' : '0.01' };
        if (current) ref = (await publish.execute(args, { conversationId })).details.artifacts[0].ref;
        else executeTeamBridgeTool('team_publish_result', args, grant);
      } else if (thread.id === id) {
        assert.throws(() => executeTeamBridgeTool('team_publish_result', { key: 'net', summary: '改写' }, grant), /汇总期间/);
      } else if (task.displayText === 'check') {
        sample.net = await native({ key: 'net' });
        sample.cliNet = cli({ key: 'net' });
        sample.other = cli({ key: 'output' });
        sample.context = executeTeamBridgeTool('team_read_context', {}, grant);
        sample.file = await native({ artifactRef: ref });
        const unrelated = getBlackboardEntry(id, 'output').artifacts[0].ref;
        try { sample.unrelated = cli({ artifactRef: unrelated }); } catch (error) { sample.unrelated = error.message; }
      }
      return { status: 'completed', summary: '核对完成' };
    } finally { unbind(); }
  });
  assign([{ key: 'net' }, { key: 'other' }, { key: 'check', dependsOnKeys: ['net'], inputKeys: ['net.amount'] }], true);
  await wait();
  assert.equal(samples.length, 4, team.listChildThreads(id)[0].lastError || team.getThread(id).lastError);
  for (const field of ['native', 'cli']) {
    assert.deepEqual(samples.map(s => s[field].map(e => e.key)), [[], [], ['net'], ['net', 'other', 'check']]);
  }
  const check = samples[2];
  assert.deepEqual(JSON.parse(check.net).data, { amount: 1194 });
  assert.deepEqual(JSON.parse(check.cliNet).data, { amount: 1194 });
  assert.doesNotMatch(check.context + check.other, /内部|旁路摘要/);
  assert.equal(check.file, '11.94');
  assert.match(check.unrelated, /未获|未交接|不可读取/);
  assert.equal(getBlackboardEntry(id, 'output').summary, '旁路摘要');
});

test('an explicit blocked publication never replaces the last completed delivery', async t => {
  const { id, assign } = await room(t);
  let attempts = 0;
  const observed = [];
  team.setThreadExecutorForTest(async ({ run, thread }) => {
    const status = ++attempts === 2 ? 'blocked' : 'ok';
    executeTeamBridgeTool('team_publish_result', { key: 'net', summary: '尝试' + attempts, data: { status } },
      { taskId: thread.id, answerEventId: run.id });
    observed.push(getBlackboardEntry(id, 'net')?.summary);
    return { status: 'completed', summary: '交接' };
  });
  const first = assign([{ key: 'net' }]);
  await wait();
  assert.equal(roomBoard(id).tasks[0].status, 'done', team.listChildThreads(id)[0].lastError);
  const second = assign([{ key: 'net' }]);
  await wait();
  const blocked = roomBoard(id).tasks.at(-1);
  assert.equal(blocked.status, 'blocked');
  assert.equal(getBlackboardEntry(id, 'net').summary, '尝试1');
  assert.deepEqual(roomPlanResults(id, second), []);
  team.dispatchThread(blocked.memberId);
  await wait();
  assert.deepEqual(observed, [undefined, '尝试1', '尝试1']);
  assert.equal(getBlackboardEntry(id, 'net').summary, '尝试3');
  assert.equal(roomPlanResults(id, first)[0].summary, '尝试1');
});

test('invalid input filters cannot become permission to forward a whole result', async t => {
  const { id, botPresetId } = await room(t);
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: '不应执行' }));
  const plan = team.editRoomPlan(id);
  for (const inputKeys of ['net.amount', [null], [' '], ['net.'], ['net..value'], Array(65).fill('net')]) {
    assert.throws(() => team.approveThreadPlan(id, plan.id, { nodesOverride: [
      { key: 'net', title: '结算', botPresetId },
      { key: 'export', title: '导出', botPresetId, dependsOnKeys: ['net'], inputKeys },
    ] }), /交接字段/);
    assert.deepEqual(roomBoard(id).tasks, []);
  }
});

test('a required nested field must arrive before the producer releases its consumers, including zero values', async t => {
  const { id, assign } = await room(t);
  const calls = [];
  team.setThreadExecutorForTest(async ({ prompt, task }) => {
    calls.push(prompt);
    if (task.displayText === 'export') return { status: 'completed', summary: '导出完成' };
    const totals = calls.length === 1 ? { gross: 500 } : { amount: 0, other: '不随交接发送' };
    const result = { key: 'output', summary: '结算完成', data: { totals } };
    return { status: 'completed', summary: ['```pi-result', JSON.stringify(result), '```'].join('\n') };
  });
  assign([{ key: 'net' }, { key: 'export', dependsOnKeys: ['net'], inputKeys: ['net.totals.amount'] }]);
  await wait();
  const cards = roomBoard(id).tasks;
  assert.deepEqual(cards.map(t => t.status), ['blocked', 'queued']);
  assert.match(cards[0].summary, /totals\.amount/);
  assert.equal(getBlackboardEntry(id, 'output'), null);
  team.dispatchThread(cards[0].memberId);
  await wait();
  assert.deepEqual(roomBoard(id).tasks.map(t => t.status), ['done', 'done']);
  assert.equal(calls.length, 3);
  for (const prompt of calls.slice(0, 2)) assert.match(prompt, /totals\.amount/);
  assert.match(calls[2], /"totals\.amount":0/);
  assert.doesNotMatch(calls[2], /不随交接发送/);
});

test('a handoff awaiting a human decision never appears as a member result, even after cancellation', async t => {
  const { id, assign } = await room(t);
  const manager = () => JSON.parse(executeTeamBridgeTool('team_read_context', {}, { taskId: id }));
  let during;
  team.setThreadExecutorForTest(async ({ thread, run }) => {
    executeTeamBridgeTool('team_publish_result', { key: 'net', summary: '尚未确认的退款', data: { refund: 305 } },
      { taskId: thread.id, answerEventId: run.id });
    during = manager().children[0].summary;
    team.postThreadEscalation(thread.id, { question: '是否包含补退？' }, run.id);
    return { status: 'completed', summary: '请确认' };
  });
  const planId = assign([{ key: 'net' }]);
  await wait();
  assert.equal(roomBoard(id).tasks[0].status, 'blocked');
  const [member] = team.listChildThreads(id);
  await team.editRoomPlan(id, { cancelPlanId: planId });
  assert.equal(roomBoard(id).tasks[0].status, 'cancelled');
  assert.equal(getBlackboardEntry(id, 'net'), null);
  assert.deepEqual([during, member.resultEnvelope, team.getThread(member.id).resultEnvelope, manager().children[0].summary],
    ['', null, null, '']);
});

test('a delayed member draft or retry cannot be redirected to a different card or a private chat', async t => {
  const { id, assign } = await room(t);
  const calls = [];
  team.setThreadExecutorForTest(async ({ task }) => {
    calls.push(task.displayText);
    if (calls.length === 2) throw new Error('需要补充凭证');
    return { status: 'completed', summary: '核对完成' };
  });
  assign([{ key: 'a' }, { key: 'b' }]);
  await wait();
  const [a, b] = roomBoard(id).tasks;
  assert.equal(b.status, 'blocked');
  const attention = () => team.getThreadAttentionSnapshot().needsYou.find(item => item.threadId === b.memberId)?.payload;
  assert.equal(attention()?.expectedRoomTaskId, b.id);
  const before = team.listThreadEvents(b.memberId);
  for (const expectedRoomTaskId of [a.id, null]) {
    assert.throws(() => team.sendThreadMessage(b.memberId, { content: '拿旧凭证再试', expectedRoomTaskId }), /任务已变化/);
    assert.throws(() => team.dispatchThread(b.memberId, { expectedRoomTaskId }), /任务已变化/);
  }
  assert.deepEqual(team.listThreadEvents(b.memberId), before);
  const input = { content: '凭证已补齐', expectedRoomTaskId: b.id, requestId: 'same-retry' };
  const sent = team.sendThreadMessage(b.memberId, input);
  await wait();
  assert.equal(roomBoard(id).tasks[1].status, 'done');
  assert.equal(team.sendThreadMessage(b.memberId, input).event.id, sent.event.id);
  assert.throws(() => team.sendThreadMessage(b.memberId, { content: '过期', expectedRoomTaskId: b.id }), /任务已变化/);
  assert.throws(() => team.dispatchThread(b.memberId, { expectedRoomTaskId: b.id }), /任务已变化/);
  team.sendThreadMessage(b.memberId, { content: '普通追问', expectedRoomTaskId: null });
  await wait();
  assert.equal(calls.length, 4);
  team.updateThread(b.memberId, { displayState: 'needs_you', internalSubstate: 'failed' });
  assert.equal(attention()?.expectedRoomTaskId, null);
});

test('successful re-verification releases the exact structured delivery and never reruns its producer', async t => {
  const { id, assign } = await room(t);
  const calls = [];
  team.setThreadExecutorForTest(async ({ task, thread, run, prompt }) => {
    calls.push(prompt);
    if (task.displayText === 'net') {
      executeTeamBridgeTool('team_publish_result', { key: 'net', summary: '已重新对账', data: { amount: 1194, detail: '内部说明' } },
        { taskId: thread.id, answerEventId: run.id });
      team.updateThread(thread.id, { verifyStatus: 'failed' });
    }
    return { status: 'completed', summary: '检查结束' };
  });
  const plan = assign([{ key: 'net' }, { key: 'check', dependsOnKeys: ['net'], inputKeys: ['net.amount'] }]);
  await wait();
  const [producer, consumer] = roomBoard(id).tasks;
  assert.deepEqual([producer.status, consumer.status], ['blocked', 'queued']);
  assert.equal(getBlackboardEntry(id, 'net'), null);
  assert.deepEqual(roomPlanResults(id, plan), []);
  // The check may run in a later desktop session.
  require('../../electron/main/core/studio-db.cjs').closeStudioDatabase();
  assert.equal((await team.verifyThreadAndResume(producer.memberId, { command: 'exit 0' })).ok, true);
  await wait();
  assert.deepEqual(roomBoard(id).tasks.map(c => c.status), ['done', 'done']);
  assert.equal(calls.length, 2);
  assert.equal(roomPlanResults(id, plan)[0].data.amount, 1194);
  assert.match(calls[1], /"amount":1194/);
  assert.doesNotMatch(calls[1], /内部说明/);
});
