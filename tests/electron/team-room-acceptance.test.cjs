'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/team-thread-runtime.cjs');
const team = require('../../electron/main/domains/team/index.cjs');
const board = require('../../electron/main/domains/team/team-room-board.cjs');
const { getBlackboardEntry, updateThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');

const wait = team.waitForTeamExecutionsForTest;
const review = value => ['复核正文', '```pi-review', JSON.stringify(value), '```'].join('\n');
const pass = review({ verdict: 'pass', items: [] });
const rejected = review({ verdict: 'rework', items: [{ key: 'report', reason: '补上源码路径' }] });

async function room(t, answers, dependencies = false, worker) {
  const { cwd, db, cleanup } = fixture();
  t.after(async () => {
    await team.shutdownTeamOrchestrator();
    team.setThreadExecutorForTest(null);
    await cleanup();
  });
  const engineId = 'codex';
  const lead = team.saveTeamBot({ name: '经理', engineId, roleKind: 'lead' });
  const bot = team.saveTeamBot({ name: '分析员', engineId });
  const { id } = await team.createAndStartThread(cwd, {
    title: '报告验收', botPresetId: lead.id, memberBotIds: [bot.id], isolation: 'workspace',
  });
  const prompts = [], reviews = [];
  team.setThreadExecutorForTest(async ({ thread, prompt }) => {
    if (thread.id === id) {
      reviews.push(prompt);
      return { status: 'completed', summary: answers.shift() };
    }
    prompts.push(prompt);
    if (worker) return worker();
    return { status: 'completed', summary: '第' + prompts.length + '份交付' };
  });
  const nodes = [{ key: 'report', title: '研究实现', botPresetId: bot.id, writePaths: [] }];
  if (dependencies) nodes.push({ ...nodes[0], key: 'digest', title: '整理摘要', dependsOnKeys: ['report'] },
    { ...nodes[0], key: 'other', title: '独立交付' });
  const plan = team.proposeThreadPlan(id, { summary: '研究计划', nodes });
  team.approveThreadPlan(id, plan.id);
  await wait();
  return { id, prompts, reviews, plan, db: db.db };
}

test('manager verifies line count without mistaking a handoff for the private member answer', async t => {
  const summary = '反例：商品金额100元，运费0元，漏减10元';
  const { reviews } = await room(t, [pass], false, () => ({
    status: 'completed',
    summary: ['仅成员可见的正文', '```pi-result', JSON.stringify({ key: 'report', summary, data: {} }), '```'].join('\n'),
  }));
  assert.match(reviews[0], /成员正文共 1 行，不能用交接摘要推断正文措辞/);
  assert.ok(reviews[0].includes(summary));
  assert.doesNotMatch(reviews[0], /仅成员可见的正文/);
});

test('ordinary rejection waits for a decision, reruns only affected tasks and requires a fresh acceptance', async t => {
  const { id, prompts, reviews } = await room(t, [rejected, pass], true);
  const { tasks, review } = board.roomBoard(id);
  assert.equal(prompts.length, 3);
  assert.match(prompts[0], /给用户的正文和给经理的交接包分开/);
  assert.match(prompts[0], /用户指定了行数、字段或格式/);
  assert.doesNotMatch(prompts[0], /一般控制在 2000 字/);
  assert.match(reviews[0], /不声称用户已验收/);
  assert.match(reviews[0], /成员正文共 1 行，与交接摘要逐字一致/);
  assert.doesNotMatch(prompts.join(''), /成员正文共/);
  assert.match(reviews[0], /本批交付结果[\s\S]*先判断当前实现[\s\S]*验收建议只写进末尾的 pi-review/);
  assert.equal(review.verdict, 'rework');
  assert.equal(review.state, 'pending');
  assert.equal(review.items[0].taskId, tasks[0].id);
  assert.equal(team.listThreadEvents(id).at(-1).content, '复核正文');
  assert.throws(() => team.decideRoomReview(id, review.eventId, { action: 'return', taskIds: ['bogus'] }));
  assert.equal(board.roomBoard(id).review.state, 'pending');
  team.decideRoomReview(id, review.eventId, { action: 'return' });
  assert.throws(() => team.decideRoomReview(id, review.eventId, { action: 'return' }));
  assert.equal(getBlackboardEntry(id, 'report'), null);
  await wait();
  const latest = board.roomBoard(id);
  assert.equal(prompts.length, 5);
  assert.match(prompts[3], /补上源码路径/);
  assert.match(prompts[3], /第1份交付/);
  assert.doesNotMatch(prompts[3], /第[23]份交付/);
  assert.match(prompts[4], /第4份交付/);
  assert.doesNotMatch(prompts[4], /第[123]份交付/);
  assert.match(reviews[1], /补上源码路径/);
  assert.equal(latest.tasks[2].answerId, tasks[2].answerId);
  assert.notEqual(latest.tasks[0].answerId, tasks[0].answerId);
  assert.equal(latest.review.verdict, 'pass');
  assert.throws(() => team.decideRoomReview(id, review.eventId, { action: 'end' }));
  team.decideRoomReview(id, latest.review.eventId, { action: 'accept' });
  assert.equal(board.roomBoard(id).review.state, 'accepted');
});

test('successive returns retain the latest feedback per task across upstream reruns', async t => {
  const { id, prompts, reviews } = await room(t, [pass, pass, pass, pass, pass], true);
  async function revise(index, feedback) {
    const { review, tasks } = board.roomBoard(id);
    team.decideRoomReview(id, review.eventId, { action: 'return', taskIds: [tasks[index].id], feedback });
    await wait();
  }
  await revise(1, '摘要保留日期');
  await revise(2, '附上出处');
  assert.match(reviews.at(-1), /摘要保留日期/);
  assert.doesNotMatch(prompts.at(-1), /摘要保留日期/);
  await revise(0, '改用六月数据');
  await revise(0, '改用七月数据');
  assert.match(prompts.at(-2), /第6份交付/);
  assert.doesNotMatch(prompts.at(-2), /第[1457]份交付/);
  assert.match(prompts.at(-1), /摘要保留日期/);
  assert.equal(prompts.at(-1).match(/上游结果已更新/g)?.length, 1);
  assert.doesNotMatch(prompts.at(-1), /附上出处/);
  assert.match(reviews.at(-1), /改用七月数据/);
  assert.match(reviews.at(-1), /附上出处/);
  assert.doesNotMatch(reviews.at(-1), /改用六月数据/);
});

test('unknown keys do not silently dispatch, the user can supply their own feedback or end', async t => {
  const { id, prompts } = await room(t, [rejected.replace('report', 'bogus'), '结果需用户确认']);
  const { review, tasks } = board.roomBoard(id);
  assert.equal(review.verdict, 'unknown');
  assert.throws(() => team.decideRoomReview(id, review.eventId, { action: 'return', taskIds: [tasks[0].id] }));
  team.decideRoomReview(id, review.eventId, { action: 'return', taskIds: [tasks[0].id], feedback: '补交依据' });
  await wait();
  assert.match(prompts[1], /补交依据/);
  team.decideRoomReview(id, board.roomBoard(id).review.eventId, { action: 'end' });
  assert.equal(board.roomBoard(id).review.state, 'ended');
  assert.equal(prompts.length, 2);
});

test('historical tool-only handoffs are withheld from context, cannot pass and can be returned once', async t => {
  const { id, db, plan, prompts } = await room(t, ['报告缺失', pass]);
  const { review } = board.roomBoard(id);
  updateThreadEvent(review.eventId, { payload: { roomReview: null } });
  updateThreadEvent(plan.id, { payload: { reviewEventId: null } });
  const bad = '<tool_calls:6124c78e><tool_call:6124c78e>read<arg_key:6124c78e>path';
  db.prepare("UPDATE weave_team_room_tasks SET result_json=json_set(result_json,'$.summary',?) WHERE plan_event_id=?").run(bad, plan.id);
  const current = board.roomBoard(id);
  assert.equal(current.tasks[0].invalidToolOutput, true);
  assert.doesNotMatch(current.tasks[0].summary, /tool_calls/);
  assert.deepEqual(board.roomPlanResults(id, plan.id), []);
  assert.equal(current.review.verdict, 'rework');
  assert.throws(() => team.decideRoomReview(id, review.eventId, { action: 'accept' }), /缺少有效交付/);
  team.decideRoomReview(id, review.eventId, { action: 'return' });
  await wait();
  assert.match(prompts[1], /完整正文/);
  assert.equal(board.roomBoard(id).review.verdict, 'pass');
});

test('progress and tool activity do not satisfy a member assignment without an actual final answer', async t => {
  const { id, reviews } = await room(t, [pass], false, () => ({
    status: 'completed',
    transcript: [{ role: 'assistant', content: [
      { type: 'text', text: '准备查看源码' }, { type: 'toolCall', name: 'read', id: 'read1', arguments: {} },
    ] }],
  }));
  assert.equal(board.roomBoard(id).tasks[0].status, 'blocked');
  assert.equal(board.roomBoard(id).review, undefined);
  assert.equal(reviews.length, 0);
  assert.equal(getBlackboardEntry(id, 'report'), null);
});

test('an invalid nested receipt is not an answer and a later re-dispatch can recover', async t => {
  const fake = '<tool_calls:6124c78e><tool_call:6124c78e>read</tool_call:6124c78e></tool_calls:6124c78e>';
  const { id, reviews } = await room(t, [pass], false, () => ({
    status: 'completed', summary: ['```pi-result', JSON.stringify({ key: 'report', summary: fake }), '```'].join('\n'),
  }));
  const task = board.roomBoard(id).tasks[0];
  assert.equal(task.status, 'blocked');
  assert.equal(reviews.length, 0);
  assert.equal(getBlackboardEntry(id, 'report'), null);
  const answer = team.listThreadEvents(task.memberId).find(e => e.id === task.answerId);
  assert.equal(answer.payload.invalidToolOutput, true);
  assert.equal(answer.payload.hasAnswer, false);
  assert.doesNotMatch(answer.content, /tool_calls/);
  team.setThreadExecutorForTest(async ({ thread }) => ({ status: 'completed', summary: thread.id === id ? pass : '核实完成' }));
  team.dispatchThread(task.memberId);
  await wait();
  assert.equal(board.roomBoard(id).review?.verdict, 'pass');
});
