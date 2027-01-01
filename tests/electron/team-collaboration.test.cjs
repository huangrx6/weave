'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/team-thread-runtime.cjs');
const team = require('../../electron/main/domains/team/index.cjs');
const { roomBoard } = require('../../electron/main/domains/team/team-room-board.cjs');
const { request, approvedIntent, mismatch, summaryDelivery } = require('../../electron/main/domains/team/team-collaboration.cjs');
const { jointDelivery } = require('../../electron/main/runtime/collaboration.cjs');

const review = '你们一起核对，已约两场又取消一场，限两场，取消不占名额。只给我一句结论。';
const discuss = '你们先讨论预约条件，最后用一句话总结。';

test('only linked user amendments can revise the final format, never the approved participants', () => {
  const intent = jointDelivery(discuss);
  const change = { kind: 'user_message', content: '改成三点', payload: { replyToEscalationId: 'q' } };
  const amended = summaryDelivery(intent, [change]);
  assert.deepEqual(amended, { mode: 'discuss', format: 'single' });
  for (const other of [{ ...change, kind: 'escalation' }, { ...change, payload: {} },
    { ...change, content: '示例「改成三点」' }, { ...change, content: '不用表格' },
    { ...change, payload: { ...change.payload, quoted: {} } }]) {
    assert.deepEqual(summaryDelivery(intent, [other]), intent);
  }
  assert.deepEqual(summaryDelivery(amended, [{ ...change, content: '改成一句话总结' }]), intent);
  assert.deepEqual(summaryDelivery(undefined, [{ ...change, content: '改用一句话总结' }]), { format: 'sentence' });
  assert.deepEqual(intent, { mode: 'discuss', format: 'sentence' });
});

test('a manager-only sentence constrains the summary without overriding explicit assignments', () => {
  const intent = content => request({ includeInput: true, question: { content, payload: {} }, payload: {} });
  const prefix = '请提交两人分工计划。甲给出两个反例，乙列出三条边界用例。';
  for (const end of ['两人完成后由项目经理汇总一句上线结论。只用对话文字，禁止读写文件、执行命令、联网或调用外部工具。',
    '最后由经理用一句话总结。', '完成后，项目经理只给我一句结论。',
    '两人都交付后，项目经理用一句话判断旧实现能否上线。全程只看题面，不读写文件、不联网、不执行命令或调用外部工具。',
    '由项目经理用一句话说明风险。仅根据对话文字，不联网。']) {
    assert.deepEqual(intent(prefix + end), { format: 'sentence' }, end);
  }
  for (const end of ['每人一句话。', '示例「项目经理汇总一句结论」。', '项目经理汇总一句结论，然后再写报告。',
    '项目经理不要只写一句话。', '每位经理用一句话总结。', '经理用一句话判断能否上线并说明详细理由。',
    '项目经理用一句话判断能否上线。只看题面，再附三条依据。']) assert.equal(intent(prefix + end), undefined, end);
});

test('only the current project request can select a collective delivery', () => {
  const turn = { includeInput: true, question: { content: review, payload: {} }, payload: {} };
  assert.deepEqual(request(turn), jointDelivery(review));
  for (const patch of [{ payload: { branch: true } }, { includeInput: false }, { questions: [{}, {}] }]) {
    assert.equal(request({ ...turn, ...patch }), undefined);
  }
  for (const payload of [{ quoted: {} }, { from: {} }, { contextAnswerIds: [] }, { automation: true }, { roomChat: true }]) {
    assert.equal(request({ ...turn, question: { content: review, payload } }), undefined);
  }
  assert.equal(jointDelivery('大家先讨论再修改代码，最后给我结论。'), undefined);
  assert.equal(jointDelivery('大家讨论一下，最后用一句话总结。').mode, 'discuss');
  assert.equal(jointDelivery('你们核对一下，最后只要一个结论。').mode, 'review');
  const a = { key: 'a', botPresetId: 'a', dependsOnKeys: [], inputKeys: [], writePaths: [] };
  const b = { ...a, key: 'b', botPresetId: 'b' };
  assert.match(mismatch('review', [a, a]), /不同/);
  assert.match(mismatch('discuss', [a,b]), /前一项/);
  const second = { ...b, key: 'a.b', dependsOnKeys: ['a'] };
  const last = { ...a, key: 'c', botPresetId: 'c', dependsOnKeys: ['a','a.b'], inputKeys: ['a.count'] };
  assert.match(mismatch('discuss', [a, second, last]), /inputKeys/);
  assert.equal(mismatch('discuss', [a, second, { ...last, inputKeys: ['a.b.count'] }]), undefined);
  assert.deepEqual(approvedIntent(jointDelivery(discuss), [a, second, last]), { format: 'sentence' });
  assert.match(mismatch('review', [a, { ...b, dependsOnKeys: ['a'] }]), /共享/);
  for (const nodes of [[a], [a,{ ...b, inputKeys: ['a'] }], [a,{ ...b, writePaths: ['file'] }], [a,{ ...b, remoteText: {} }]]) {
    assert.deepEqual(approvedIntent(jointDelivery(review), nodes), { format: 'sentence' });
  }
});

for (const content of [review, discuss]) test('project approval, scoped handoffs and one manager conclusion for ' + content, async t => {
  const { cwd, cleanup } = fixture();
  const wait = team.waitForTeamExecutionsForTest;
  t.after(async () => {
    await wait();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  const { mode } = jointDelivery(content);
  const { id } = await team.createAndStartThread(cwd, { title: '预约规则', engineId: 'codex' });
  const nodes = ['规则', '边界'].map((name, index) => ({
    key: 'check' + index, title: name, botPresetId: team.saveTeamBot({ name, engineId: 'codex' }).id,
    writePaths: [], dependsOnKeys: index && mode === 'discuss' ? ['check0'] : [],
  }));
  const calls = [];
  let corrected = false;
  team.setThreadExecutorForTest(async ({ thread, task, prompt, run }) => {
    calls.push({ thread, task, prompt });
    if (thread.id === id && calls.length === 1) {
      assert.throws(() => team.proposeThreadPlan(id, { nodes: nodes.slice(0, 1) }, run.id), /不同/);
      return { status: 'completed', summary: ['```pi-dag', JSON.stringify({ nodes, summary: '分工' }), '```'].join('\n') };
    }
    if (thread.id !== id && mode === 'review') {
      const first = thread.botPresetId === nodes[0].botPresetId;
      const result = { key: nodes[first ? 0 : 1].key, summary: first ? '取消后空一场' : corrected ? '边界允许再约一次' : '边界不允许再约',
        data: { checkAnswer: first || corrected ? 'count=1' : 'count=0' } };
      return { status: 'completed', summary: ['```pi-result', JSON.stringify(result), '```'].join('\n') };
    }
    const summary = thread.id !== id ? (thread.botPresetId === nodes[0].botPresetId ? '取消后空一场' : '边界允许再约一次')
      : task.roomSummary ? '可以再约一次。\n```pi-review\n{"verdict":"pass","items":[]}\n```' : '你好';
    return { status: 'completed', summary };
  });
  team.sendThreadMessage(id, { content });
  await wait();
  const plan = team.listThreadEvents(id).find(ev => ev.kind === 'plan_proposal');
  assert.ok(plan, team.getThread(id).lastError);
  assert.deepEqual(plan.payload.delivery, jointDelivery(content));
  assert.match(calls[0].prompt, /用户明确要求多人协作/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].task.fileAccess, 'read-only');
  assert.deepEqual(roomBoard(id).tasks, []);
  team.approveThreadPlan(id, plan.id, { autoAdvance: true });
  await wait();
  const board = roomBoard(id);
  assert.equal(calls.length, 4, JSON.stringify(board.tasks));
  assert.equal(board.review?.verdict, 'pass');
  assert.ok(board.tasks.every(row => row.collaborationMode === mode && row.status === 'done'));
  const workers = nodes.map(n => calls.find(c => c.thread.botPresetId === n.botPresetId));
  assert.ok(workers.every(c => c.task.fileAccess === 'read-only'));
  if (mode === 'review') {
    for (const worker of workers) {
      assert.match(worker.prompt, /独立核对。只按获批/);
      assert.doesNotMatch(worker.prompt, /取消后空一场|边界不允许再约/);
    }
  } else {
    assert.match(workers[1].prompt, /先回应上游观点/);
    assert.match(workers[1].prompt, /取消后空一场/);
  }
  const conclusion = calls.at(-1);
  assert.equal(conclusion.task.roomSummary, true);
  for (const pattern of [/取消后空一场/, /边界[不]?允许再约/, /只交付一句/, /pi-review/]) assert.match(conclusion.prompt, pattern);
  const events = team.listThreadEvents(id);
  assert.equal(events.filter(e => e.payload.roomSummaryPlanId === plan.id).length, 1);
  const reports = events.filter(e => e.kind === 'child_receipt');
  assert.equal(reports.length, 2);
  assert.ok(reports.every(e => e.payload.collaborationMode === mode));
  assert.ok(events.indexOf(reports.at(-1)) < events.findIndex(e => e.payload.roomSummaryPlanId === plan.id));
  if (mode === 'review') {
    assert.match(conclusion.prompt, /独立核对出现分歧/);
    assert.equal(board.review.disagreement, true);
    corrected = true;
    team.decideRoomReview(id, board.review.eventId, { action: 'return', taskIds: [board.tasks[1].id], feedback: '复核取消规则' });
    await wait();
    assert.equal(calls.at(-1).task.roomSummary, true);
    assert.doesNotMatch(calls.at(-1).prompt, /独立核对出现分歧|边界不允许再约/);
    assert.equal(roomBoard(id).review.disagreement, undefined);
  } else assert.equal(board.review.disagreement, undefined);
  team.sendThreadMessage(id, { content: '你好' });
  await wait();
  assert.doesNotMatch(calls.at(-1).prompt, /用户明确要求多人协作|本轮只交付一句/);

  // An edited approval owns the final shape even if the original prompt
  // requested independent reviewers. No stale mode on the new assignment.
  team.setThreadExecutorForTest(async ({ task, prompt }) => {
    calls.push({ task, prompt });
    return { status: 'completed', summary: task.canProposeRoomPlan
      ? ['```pi-dag', JSON.stringify({ nodes, summary: '另一次分工' }), '```'].join('\n') : '成员结果' };
  });
  team.sendThreadMessage(id, { content });
  await wait();
  const draft = team.listThreadEvents(id).findLast(ev => ev.kind === 'plan_proposal');
  assert.notEqual(draft.id, plan.id);
  team.approveThreadPlan(id, draft.id, { autoAdvance: false, nodesOverride: [nodes[0]] });
  await wait();
  assert.equal(roomBoard(id).tasks.at(-1).collaborationMode, undefined);
  assert.equal(team.getThreadEvent(draft.id).payload.delivery.mode, undefined);
  assert.doesNotMatch(calls.at(-1).prompt, /独立核对。只按获批|留给下一位核实/);
});
