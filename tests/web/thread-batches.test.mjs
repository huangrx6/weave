import test from 'node:test';
import assert from 'node:assert/strict';
import { threadBatchTimeline } from '../../web/src/features/team/thread-batches.ts';
import { projectThreadActivity } from '../../web/src/features/team/thread-receipts.ts';
import { endedReviewPlans } from '../../web/src/features/team/room-review.ts';

const event = (id, kind, payload = {}) => ({ id, threadId: 'room', kind, payload, resolved: true, content: id });
const plan = event('plan', 'plan_proposal', {
  roomPlan: true, answerEventId: 'leader', taskIds: ['a', 'b'], createdThreadIds: ['one', 'two'],
  nodes: [{ key: 'a', title: '验证' }, { key: 'b', title: '验证' }],
});
const tasks = ['a', 'b'].map((id, i) => ({
  id, key: id, title: '验证', planId: plan.id, memberId: plan.payload.createdThreadIds[i], status: 'done', answerId: 'answer-' + id,
}));
const receipt = (task, id = task.id) => event(id, 'child_receipt', {
  roomTaskId: task.id, childThreadId: task.memberId, childAnswerId: task.answerId, childTitle: task.title,
});
const leader = event('leader', 'agent_turn');
const review = { eventId: 'summary', state: 'pending', verdict: 'pass', items: [], planId: plan.id };
const summary = event('summary', 'agent_turn', { roomSummaryPlanId: plan.id, roomReview: review });
function project(events, board = { tasks, review }, recovery) {
  const activity = projectThreadActivity(events, new Map(), recovery, board);
  return threadBatchTimeline(events, activity, board, endedReviewPlans(events));
}

test('分工和乱序回报归入一张卡，保留经理回复、插话、原任务顺序和每条回报', () => {
  const aside = event('aside', 'user_message');
  const reply = event('reply', 'agent_turn');
  const events = [leader, plan, receipt(tasks[1]), aside, reply, receipt(tasks[0]), summary];
  const view = project(events);
  assert.deepEqual(view.entries, [leader, aside, reply, plan, summary]);
  assert.equal(view.plansByAnswer.size, 0);
  assert.deepEqual([...view.summaries], [summary.id]);
  const card = view.cards.get(plan.id);
  assert.deepEqual(card.progress.tasks.map(item => item.task), tasks);
  assert.deepEqual(card.reports.flatMap(group => group.reports.map(report => report.id)), ['b', 'a']);
  assert.deepEqual(card.reviews, [{ review, pending: true }]);
  assert.equal(card.progress.status, '待验收');
  assert.deepEqual(events.map(e => e.id), ['leader', 'plan', 'b', 'aside', 'reply', 'a', 'summary']);
});

test('待审批、不匹配和试做计划继续使用原审批入口，不劫持成员回报', () => {
  for (const proposal of [{ ...plan, resolved: false },
    ...[{ taskIds: ['a', 'a'] }, { createdThreadIds: ['two', 'one'] }, { cancelled: true },
      { parallelOptions: true }].map(patch => ({ ...plan, payload: { ...plan.payload, ...patch } }))]) {
    const report = receipt(tasks[0]);
    const view = project([leader, proposal, report, summary]);
    assert.equal(view.cards.size, 0);
    assert.deepEqual(view.plansByAnswer.get(leader.id), [proposal]);
    assert.deepEqual(view.entries, [leader, report, summary]);
    assert.equal(view.summaries.size, 0);
  }
});

test('缺少分支计划、成员不符或其他线程的事件不合并', () => {
  const missing = [receipt(tasks[0]), summary];
  assert.deepEqual(project(missing).entries, missing);
  const other = { ...receipt(tasks[1]), threadId: 'elsewhere' };
  const mismatch = { ...receipt(tasks[0]), payload: { roomTaskId: 'a', childThreadId: 'two' } };
  const events = [plan, other, mismatch, { ...summary, threadId: 'elsewhere' }];
  const view = project(events);
  assert.deepEqual(view.entries, events);
  assert.deepEqual(view.cards.get(plan.id).reports, []);
  assert.equal(view.summaries.size, 0);
});

test('重试不覆盖旧回报，验收历史不会产生第二个可执行入口', () => {
  const returned = event('rework', 'agent_turn', { roomSummaryPlanId: plan.id,
    roomReview: { ...review, state: 'returned', eventId: 'rework', feedback: '补充证据' } });
  const first = receipt({ ...tasks[0], answerId: 'original' }, 'history');
  const view = project([leader, plan, first, returned, receipt(tasks[0]), summary]);
  assert.deepEqual(view.entries, [leader, plan, summary]);
  assert.deepEqual([...view.returnedSummaries.values()], [returned]);
  const card = view.cards.get(plan.id);
  assert.equal(card.reports[0].superseded.has(first.id), true);
  assert.deepEqual(card.reviews.map(item => item.pending), [false, true]);
  assert.equal(card.reviews[0].review.feedback, '补充证据');
  const next = { ...tasks[0], id: 'new', planId: 'next' };
  const historical = project([plan, summary], { tasks: [...tasks, next], review });
  assert.equal(historical.cards.get(plan.id).reviews[0].pending, false);
  assert.equal(historical.cards.get(plan.id).number, 1);
});

test('退回后立即收起旧汇总，缺失计划、错误的验收标识或未封存的回复仍保留原位', () => {
  const returned = event('old', 'agent_turn', { roomSummaryPlanId: plan.id,
    roomReview: { ...review, eventId: 'old', state: 'returned' } });
  const running = project([plan, returned], { tasks: [{...tasks[0], status: 'running'}, tasks[1]] });
  assert.deepEqual(running.entries, [plan]);
  assert.equal(running.returnedSummaries.get('old'), returned);
  for (const events of [[returned], [plan, { ...returned, id: 'another' }], [plan, { ...returned, resolved: false }]]) {
    const view = project(events);
    assert.deepEqual(view.entries, events);
    assert.equal(view.returnedSummaries.size, 0);
  }
});

test('受阻批次保留重试定位，切换到新回报后不沿用过期错误', () => {
  const report = receipt(tasks[0]);
  Object.assign(report.payload, { failed: true, answerEventId: leader.id });
  const board = { tasks: [{ ...tasks[0], status: 'blocked' }, tasks[1]] };
  const error = { answerId: leader.id, lastEventId: report.id, message: '子线程「验证」执行受阻，请检查后继续。' };
  const events = [leader, plan, report];
  assert.equal(project(events, board, error).cards.get(plan.id).recoveryId, report.id);
  assert.equal(project([...events, receipt(tasks[1])], board, { ...error, lastEventId: 'b' }).cards.get(plan.id).recoveryId, undefined);
});
