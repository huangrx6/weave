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

test('提案回复、分工和乱序回报归入一张卡，保留插话、当前汇总、原任务顺序和每条回报', () => {
  const aside = event('aside', 'user_message');
  const reply = event('reply', 'agent_turn');
  const events = [leader, plan, receipt(tasks[1]), aside, reply, receipt(tasks[0]), summary];
  const view = project(events);
  assert.deepEqual(view.entries, [aside, reply, plan, summary]);
  assert.equal(view.plansByAnswer.size, 0);
  assert.deepEqual([...view.summaries], [summary.id]);
  const card = view.cards.get(plan.id);
  assert.equal(card.proposalReply, leader);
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
  assert.deepEqual(view.entries, [plan, summary]);
  assert.deepEqual([...view.returnedSummaries.values()], [returned]);
  const card = view.cards.get(plan.id);
  assert.equal(card.proposalReply, leader);
  assert.equal(card.reports[0].superseded.has(first.id), true);
  assert.deepEqual(card.reviews.map(item => item.pending), [false, true]);
  assert.equal(card.reviews[0].review.feedback, '补充证据');
  const next = { ...tasks[0], id: 'new', planId: 'next' };
  const historical = project([plan, summary], { tasks: [...tasks, next], review });
  assert.equal(historical.cards.get(plan.id).reviews[0].pending, false);
  assert.equal(historical.cards.get(plan.id).number, 1);
});

test('只收起同线程的已完成提案回复，手动分配、未完成回复和汇总保持原位', () => {
  for (const answer of [
    { ...leader, threadId: 'other' }, { ...leader, resolved: false }, { ...leader, content: '' },
    ...[{ streaming: true }, { hasAnswer: false }, { error: true }, { stopped: true }, { interrupted: true },
      { roomSummaryPlanId: 'earlier' }, { trigger: 'room_summary' }].map(payload => ({ ...leader, payload })),
  ]) {
    const view = project([answer, plan]);
    assert.equal(view.cards.get(plan.id).proposalReply, undefined);
    assert.deepEqual(view.entries, [answer, plan]);
  }
  for (const patch of [{ manualAssignment: true }, { answerEventId: undefined }, { answerEventId: 'other' }]) {
    const manual = { ...plan, payload: { ...plan.payload, ...patch } };
    assert.deepEqual(project([leader, manual]).entries, [leader, manual]);
  }
  assert.deepEqual(project([plan, leader]).entries, [plan, leader]);
});

test('同轮待决操作和多份提案不随答复折叠，其他轮次的操作保持独立', () => {
  const answer = { ...leader, turnNo: 3 };
  for (const kind of ['permission_request', 'escalation', 'plan_proposal']) {
    const request = { ...event('decision', kind, { answerEventId: answer.id }), resolved: false };
    const view = project([answer, plan, request]);
    assert.equal(view.cards.get(plan.id).proposalReply, undefined);
    assert.equal(view.entries[0], answer);
    if (kind === 'plan_proposal') assert.deepEqual(view.plansByAnswer.get(answer.id), [request]);
    else assert.deepEqual(view.entries, [answer, plan, request]);
    const sameTurn = { ...request, payload: {}, turnNo: 3 };
    assert.deepEqual(project([answer, sameTurn, plan]).entries, [answer, sameTurn, plan]);
    const separate = { ...sameTurn, turnNo: 4 };
    assert.deepEqual(project([answer, plan, separate]).entries, [plan, separate]);
  }
  const prior = event('old-plan', 'plan_proposal', { answerEventId: answer.id, supersededByEventId: plan.id });
  const view = project([answer, prior, plan]);
  assert.deepEqual(view.entries, [answer, plan]);
  assert.deepEqual(view.plansByAnswer.get(answer.id), [prior]);
});

const accepted = { ...summary, payload: { ...summary.payload, roomReview: { ...review, state: 'accepted' } } };
const merge = event('merge', 'system_notice', {
  deliveryMode: 'merge', targetBranch: 'main', changedFiles: 2, roomMergePlanId: plan.id, roomMergeReviewEventId: accepted.id,
});

test('真实合入按批次和已通过的验收事件归位，历史回执不挪到最新卡片，保留独立修改', () => {
  const second = event('second', 'plan_proposal', { ...plan.payload, answerEventId: 'other', taskIds: ['c', 'd'] });
  const later = event('later', 'agent_turn', { roomSummaryPlanId: second.id,
    roomReview: { ...review, state: 'accepted', eventId: 'later', planId: second.id } });
  const board = { tasks: [...tasks, ...tasks.map((task, i) => ({ ...task, id: second.payload.taskIds[i], planId: second.id }))],
    review: later.payload.roomReview };
  const independent = event('standalone', 'system_notice', { deliveryMode: 'merge', targetBranch: 'main', changedFiles: 2 });
  const another = event('another', 'system_notice', { ...merge.payload, roomMergePlanId: second.id, roomMergeReviewEventId: later.id });
  const aside = event('aside', 'user_message');
  const events = [leader, plan, accepted, aside, second, later, independent, merge, another];
  const view = project(events, board);
  assert.equal(view.cards.get(plan.id).merge, merge);
  assert.equal(view.cards.get(second.id).merge, another);
  assert.deepEqual(view.entries, [plan, accepted, aside, second, later, independent]);
  assert.deepEqual(project([plan, accepted, merge], { tasks }).entries, [plan, accepted]);
});

test('回执标识缺失、跨线程、重复、验收不通过或顺序错误时保留独立通知', () => {
  const standalone = events => {
    const view = project(events, { tasks });
    assert.equal(view.cards.get(plan.id).merge, undefined);
    assert.deepEqual(view.entries, events);
  };
  for (const patch of [
    { roomMergePlanId: undefined }, { roomMergeReviewEventId: undefined }, { roomMergePlanId: 'other' },
    { roomMergeReviewEventId: 'other' }, { deliveryMode: 'apply' }, { deliveryMode: 'pr' },
    { targetBranch: ' ' }, { changedFiles: 0 }, { changedFiles: '2' },
  ]) standalone([plan, accepted, { ...merge, payload: { ...merge.payload, ...patch } }]);
  standalone([plan, accepted, { ...merge, threadId: 'other' }]);
  standalone([plan, accepted, { ...merge, resolved: false }]);
  standalone([plan, accepted, merge, { ...merge, id: 'duplicate' }]);
  standalone([plan, merge]);
  standalone([plan, merge, accepted]);
  standalone([plan, summary, merge]);
  standalone([plan, { ...accepted, resolved: false }, merge]);
  standalone([plan, { ...accepted, payload: { ...accepted.payload, error: true } }, merge]);
  standalone([{ ...plan, payload: { ...plan.payload, reviewEventId: 'stale' } }, accepted, merge]);
  const current = [plan, accepted, merge];
  assert.deepEqual(project(current).entries, current, '当前看板仍在待验收，不以旧快照替代');
  for (const patch of [{ status: 'blocked' }, { invalidToolOutput: true }, { awaitingMerge: true }]) {
    const board = { tasks: [{ ...tasks[0], ...patch }, tasks[1]] };
    assert.deepEqual(project(current, board).entries, current);
  }
});

test('一次退回重做后只收对应最终验收的合入，旧回执不会覆盖最新回执', () => {
  const previous = event('old', 'agent_turn', { roomSummaryPlanId: plan.id,
    roomReview: { ...review, state: 'returned', eventId: 'old' } });
  const mismatch = event('earlier', 'system_notice', { ...merge.payload, roomMergeReviewEventId: previous.id });
  const view = project([plan, previous, accepted, mismatch, merge], { tasks });
  assert.deepEqual(view.entries, [plan, accepted, mismatch]);
  assert.equal(view.cards.get(plan.id).merge, merge);
  assert.equal(view.returnedSummaries.get(previous.id), previous);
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
