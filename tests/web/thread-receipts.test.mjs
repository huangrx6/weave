import assert from 'node:assert/strict';
import test from 'node:test';
import { groupReplyPlans, groupThreadReceipts, projectThreadActivity, receiptFailed, receiptSummary, receiptTarget } from '../../web/src/features/team/thread-receipts.ts';
import { projectRounds } from '../../web/src/features/team/thread-rounds.ts';

function receipt(id, answerEventId = 'answer') {
  return { id, kind: 'child_receipt', threadId: 'parent', turnNo: 1, payload: { answerEventId } };
}

const reportFields = { childSeqNo: 4, childTitle: '核验「入口」：A+B', failed: false, addedLines: 8, removedLines: 3, changedFiles: 2 };
const prefix = '子线程 #4「核验「入口」：A+B」已完成（+8/-3，2 文件）：';

test('each report opens its immutable reply, even while the same task is retried or the same member moves on', () => {
  const people = new Map([['one', { name: '接口开发' }]]);
  const event = { ...receipt('report'), payload: { childThreadId: 'one', roomTaskId: 'api', childAnswerId: 'reply-1' } };
  for (const historical of [false, true]) {
    assert.deepEqual(receiptTarget(event, historical, people), { memberId: 'one', answerId: 'reply-1' });
  }
  const retry = { ...event, payload: { ...event.payload, childAnswerId: 'reply-2' } };
  assert.deepEqual(receiptTarget(retry, false, people), { memberId: 'one', answerId: 'reply-2' });
});

test('missing reply anchors use the current task or a legacy member, but never redirect old attempts or missing members', () => {
  const event = { ...receipt('report'), payload: { childThreadId: 'one', roomTaskId: 'api', childAnswerId: ' ' } };
  assert.deepEqual(receiptTarget(event, false), { memberId: 'one', taskId: 'api' });
  assert.deepEqual(receiptTarget({ ...event, payload: { childThreadId: 'one' } }, false), { memberId: 'one' });
  assert.equal(receiptTarget(event, true), undefined);
  assert.equal(receiptTarget(event, false, new Map()), undefined);
  for (const childThreadId of [event.threadId, ' ', undefined, 1]) {
    assert.equal(receiptTarget({ ...event, payload: { childThreadId, childAnswerId: 'reply' } }, false), undefined);
  }
});

test('display removes only one exact system prefix and preserves original Markdown and the event', () => {
  const text = '    code: result\n\n**结论**：' + prefix + '原样保留…';
  const event = Object.freeze({ ...receipt('done'), payload: Object.freeze(reportFields), content: prefix + text });
  assert.deepEqual(receiptSummary(event), { text, sequence: 4, changes: '2 个文件 · +8 −3' });
  assert.equal(event.content, prefix + text);
});

test('workspace reports leave the task name and state in the heading and preserve the answer verbatim', () => {
  const text = '    POST /orders\n\n**接口约定**';
  for (const failed of [true, false]) {
    const payload = { childTitle: '订单', roomTaskId: 'api', failed };
    const content = '订单' + (failed ? '受阻' : '已完成') + ' · ' + text;
    const event = { ...receipt('result'), payload, content };
    assert.deepEqual(receiptSummary(event), { text });
    for (const patch of [{ failed: !failed }, { roomTaskId: undefined }, { childTitle: '其他' }]) {
      assert.deepEqual(receiptSummary({ ...event, payload: { ...payload, ...patch } }), { text: content });
    }
  }
});

test('reports suppress zero statistics while keeping binary file changes and empty legacy reports', () => {
  const payload = { ...reportFields, addedLines: 0, removedLines: 0, changedFiles: 0 };
  const event = { ...receipt('read'), payload, content: '子线程 #4「核验「入口」：A+B」已完成（+0/-0，0 文件）：检查通过' };
  assert.deepEqual(receiptSummary(event), { text: '检查通过', sequence: 4 });
  assert.deepEqual(receiptSummary({ ...event, payload: { ...payload, changedFiles: 1 }, content: event.content.replace('0 文件', '1 文件') }),
    { text: '检查通过', sequence: 4, changes: '1 个文件' });
  assert.deepEqual(receiptSummary({ ...event, payload: { changedFiles: 2 }, content: '' }), { text: '', changes: '变更 2 个文件' });
});

test('current and legacy failures retain the complete reason even without line statistics', () => {
  const text = '执行受阻：权限不足\n查看 `a:b`';
  for (const failure of [{ failed: true }, { status: 'failed' }]) {
    const payload = { childSeqNo: 4, childTitle: '核验', ...failure };
    const event = { ...receipt('error'), payload, content: '子线程 #4「核验」执行受阻：' + text };
    assert.deepEqual(receiptSummary(event), { text, sequence: 4 });
  }
});

test('unrecognized, inconsistent or empty summaries never lose original text', () => {
  const event = { ...receipt('other'), payload: reportFields, content: prefix + '核验完成' };
  for (const patch of [{ childSeqNo: 5 }, { childTitle: '核验' }, { failed: true }, { changedFiles: 0 },
    { addedLines: '8' }, { removedLines: undefined }]) {
    assert.deepEqual(receiptSummary({ ...event, payload: { ...reportFields, ...patch } }), { text: event.content });
  }
  for (const text of ['正文：' + event.content, '旧回报：已完成', prefix, prefix + '  ', event.content.replace('：核验完成', ':核验完成')]) {
    assert.deepEqual(receiptSummary({ ...event, content: text }), { text });
  }
  assert.deepEqual(receiptSummary({ ...event, kind: 'agent_turn' }), { text: event.content });
});

test('contiguous reports stay in delivery order and retain the original success and failure payloads', () => {
  const first = receipt('first');
  const second = { ...receipt('second'), turnNo: 2 };
  second.payload.failed = true;
  const events = [
    { id: 'answer', kind: 'agent_turn', turnNo: 0, payload: {}, content: '计划' }, first, second,
  ];
  const groups = groupThreadReceipts(events, projectRounds(events).byId);
  assert.deepEqual([...groups], [['first', [first, second]]]);
  assert.equal(groups.get('first')[1], second);
  assert.equal(receiptFailed(first), false);
  assert.equal(receiptFailed(second), true);
  assert.equal(receiptFailed({ payload: { status: 'failed' } }), true);
});

test('unrelated messages, different answers, branches and unassigned turns break up report groups', () => {
  const events = [
    receipt('a'), { kind: 'system_notice' }, receipt('b'), receipt('c', 'other'),
    receipt('d', 'other'), { ...receipt('e', 'other'), turnNo: 2 },
  ];
  const rounds = new Map([['b', { id: 'one' }], ['c', { id: 'one' }], ['d', { id: 'two' }], ['e', { id: 'three' }]]);
  assert.deepEqual([...groupThreadReceipts(events, rounds).keys()], ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual([...groupThreadReceipts(events.slice(-2), new Map()).keys()], ['d', 'e']);
});

const question = { id: 'question', threadId: 'parent', kind: 'user_message', content: '请梳理架构', turnNo: 1, payload: {} };
const answer = {
  id: 'answer', threadId: 'parent', kind: 'agent_turn', resolved: true,
  content: '开始分工', turnNo: 3, payload: { userEventId: 'question', parentAnswerEventId: null },
};
const stopped = {
  ...answer, id: 'stopped', turnNo: 2, content: '已停止执行',
  payload: { userEventId: 'question', stopped: true, hasAnswer: false, steps: [] },
};
const plan = {
  ...answer, kind: 'plan_proposal', id: 'plan',
  payload: { answerEventId: 'answer', createdThreadIds: ['one', 'two'] },
};
const done = { ...receipt('success'), payload: { answerEventId: 'answer', childThreadId: 'one' } };
const blocked = { ...receipt('blocked'), payload: {
  answerEventId: 'answer', childThreadId: 'two', childTitle: '核验', failed: true,
} };
const recovery = { answerId: 'answer', lastEventId: 'blocked', message: '子线程「核验」执行受阻，请检查后继续。' };
function project(events, error = recovery, roomBoard) {
  return projectThreadActivity(events, projectRounds(events).byId, error, roomBoard);
}

test('a proposal stays with its own reply through streaming, approval and interleaved turns', () => {
  const sibling = { ...answer, id: 'sibling' };
  const pending = { ...plan, id: 'new', resolved: false, payload: { roomPlan: true, answerEventId: answer.id } };
  for (const turn of [answer, { ...answer, resolved: false, payload: { streaming: true } }]) {
    const events = [question, turn, sibling, plan, pending];
    const view = groupReplyPlans(events, project(events));
    assert.deepEqual(view.entries, [question, turn, sibling]);
    assert.deepEqual([...view.plansByAnswer], [[answer.id, [plan, pending]]]);
  }
});

test('manual plans, missing answers and decisions outside the current branch stay accessible', () => {
  const manual = { ...plan, id: 'manual', payload: { manualAssignment: true, roomPlan: true } };
  const other = { ...plan, id: 'other', threadId: 'other-thread' };
  for (const events of [[question, plan], [answer, manual, other], [answer, { ...plan, payload: {} }]]) {
    const view = groupReplyPlans(events, project(events));
    assert.deepEqual(view.entries, events);
    assert.equal(view.plansByAnswer.size, 0);
  }
});

test('a manager summary never moves the planning reply or its member receipts, including during streaming', () => {
  const batch = { ...plan, payload: { ...plan.payload, roomPlan: true, taskIds: ['task'] } };
  const item = { ...done, payload: { ...done.payload, roomTaskId: 'task' } };
  const summary = { ...answer, id: 'summary', payload: { roomSummaryPlanId: 'plan', trigger: 'room_summary' } };
  for (const end of [summary, { ...summary, resolved: false, content: '', payload: { ...summary.payload, streaming: true } },
    { ...summary, payload: { ...summary.payload, stopped: true } }, { ...summary, threadId: 'other' }]) {
    const events = [question, answer, batch, item, end];
    const view = project(events);
    const { entries, plansByAnswer } = groupReplyPlans(events, view);
    assert.deepEqual(entries, [question, answer, item, end]);
    assert.deepEqual([...plansByAnswer], [[answer.id, [batch]]]);
    assert.deepEqual([...view.activities.keys()], [item.id]);
    assert.deepEqual(view.activities.get(item.id).reports, [item]);
  }
});

test('manual dispatch, member receipt and summary remain three distinct events', () => {
  const batch = { ...plan, payload: { roomPlan: true, manualAssignment: true, taskIds: ['task'] } };
  const item = { ...done, payload: { roomTaskId: 'task', childThreadId: 'one' } };
  const summary = { ...answer, id: 'summary', payload: { roomSummaryPlanId: 'plan' } };
  const events = [batch, item, summary];
  const view = project(events);
  assert.deepEqual(groupReplyPlans(events, view).entries, events);
  assert.deepEqual([...view.activities.keys()], [item.id]);
});

test('a retried question keeps empty stops in its author history and one actionable progress row', () => {
  const events = [question, stopped, { ...stopped, id: 'again' }, answer, plan, done, blocked];
  const view = project(events);
  assert.deepEqual([...view.hidden], ['stopped', 'again']);
  assert.deepEqual(view.attempts.get('answer').map(e => e.id), ['stopped', 'again']);
  assert.deepEqual(view.activities.get(done.id), {
    reports: [done, blocked], completed: 1, failed: 1, retrying: 0, subject: '核验', reporter: 'two', superseded: new Set(),
  });
  assert.equal(view.retryAt, done.id);

});

test('stops with output or a different question remain standalone and recoverable', () => {
  for (const extra of [{ error: true }, { hasAnswer: true }, { streaming: true }, { thinking: '进行中' },
    { steps: [{ kind: 'text' }] }, { toolCalls: [{}] }, { finalContent: '部分回复' }, { diffStats: { changedFiles: 1 } },
    { todos: [{}] }, { parentAnswerEventId: 'branch' }, { userEventId: 'other' }, { userEventId: undefined }]) {
    const earlier = { ...stopped, payload: { ...stopped.payload, ...extra } };
    assert.equal(project([question, earlier, answer]).hidden.size, 0);
  }
  assert.equal(project([question, stopped]).hidden.size, 0);
  assert.equal(project([question, { ...stopped, content: '上次操作留下的正文' }, answer]).hidden.size, 0);
});

test('never attach an independent diagnostic or mismatched plan to a receipt group', () => {
  for (const extra of [{ message: '网络连接失败' }, { lastEventId: 'notice' }, { answerId: 'other' }]) {
    assert.equal(project([question, answer, plan, done, blocked], { ...recovery, ...extra }).retryAt, undefined);
  }
  for (const extra of [{ interrupted: true }, { supersededByEventId: 'other' }, { answerEventId: 'other' }, { createdThreadIds: ['one'] }]) {
    const other = { ...plan, payload: { ...plan.payload, ...extra } };
    assert.equal(project([question, answer, other, done, blocked]).hidden.size, 0);
  }
  assert.equal(project([question, answer, { ...plan, resolved: false }, done, blocked]).hidden.size, 0);
});

test('member retries retain both receipts but only the latest status contributes to the count', () => {
  const fixed = { ...blocked, id: 'fixed', payload: { ...blocked.payload, failed: false } };
  const view = project([question, answer, plan, done, blocked, fixed], { ...recovery, lastEventId: 'fixed' });
  assert.deepEqual(view.activities.get(done.id), {
    reports: [done, blocked, fixed], completed: 2, failed: 0, retrying: 0, subject: '核验 等 2 项', superseded: new Set(['blocked']),
  });
  assert.equal(view.retryAt, undefined);
});

test('a member can deliver two tasks and retry just one in the same workspace plan', () => {
  const a = { ...done, payload: { ...done.payload, roomTaskId: 'a' } };
  const b = { ...blocked, payload: { ...blocked.payload, childThreadId: done.payload.childThreadId, roomTaskId: 'b' } };
  const retry = { ...b, id: 'retry', payload: { ...b.payload, failed: false } };
  const group = project([question, answer, a, b, retry]).activities.get(a.id);
  assert.equal(group.completed, 2);
  assert.equal(group.failed, 0);
  assert.deepEqual(group.superseded, new Set([b.id]));
});

test('a retry updates the counts before delivery without changing the original failure or its link', () => {
  const report = { ...blocked, payload: { ...blocked.payload, roomTaskId: 'a', childAnswerId: 'original' } };
  const task = { id: 'a', memberId: 'two', answerId: 'original', status: 'running' };
  const events = [question, answer, plan, report];
  for (const status of ['assigned', 'running']) {
    const view = project(events, recovery, { tasks: [{ ...task, status }] });
    const group = view.activities.get(report.id);
    assert.equal(group.retrying, 1);
    assert.equal(group.failed, 0);
    assert.equal(group.completed, 0);
    assert.equal(group.subject, '核验');
    assert.equal(view.retryAt, undefined);
    assert.ok(group.superseded.has(report.id));
    assert.equal(receiptFailed(group.reports[0]), true);
    assert.deepEqual(receiptTarget(group.reports[0], true), { memberId: 'two', answerId: 'original' });
  }
  for (const patch of [{ id: 'b' }, { memberId: 'one' }, { answerId: null }, { status: 'blocked' }]) {
    const group = project(events, recovery, { tasks: [{ ...task, ...patch }] }).activities.get(report.id);
    assert.equal(group.failed, 1);
    assert.equal(group.retrying, 0);
    assert.equal(group.superseded.size, 0);
  }
});

test('cancelling a blocked assignment retires its alert but keeps its original reply in history', () => {
  const report = { ...blocked, payload: { ...blocked.payload, roomTaskId: 'a', childAnswerId: 'original' } };
  const task = { id: 'a', memberId: 'two', answerId: 'original', status: 'cancelled' };
  const cancelled = { ...plan, payload: { ...plan.payload, roomPlan: true, taskIds: ['a'], cancelled: true } };
  const events = [question, answer, cancelled, report];
  const view = project(events, recovery, { tasks: [task] });
  const group = view.activities.get(report.id);
  assert.equal(group.failed + group.completed + group.retrying, 0);
  assert.equal(group.subject, '核验');
  assert.equal(view.retryAt, undefined);
  assert.ok(!view.hidden.has(cancelled.id));
  assert.ok(group.superseded.has(report.id));
  assert.ok(receiptFailed(group.reports[0]));
  assert.deepEqual(receiptTarget(group.reports[0], true), { memberId: 'two', answerId: 'original' });
  for (const patch of [{ id: 'other' }, { memberId: 'other' }]) {
    const group = project(events, recovery, { tasks: [{ ...task, ...patch }] }).activities.get(report.id);
    assert.equal(group.failed, 1);
    assert.equal(group.superseded.size, 0);
  }
});

test('cancelling remaining work preserves completed receipts and never redirects an unanchored failure', () => {
  const first = { ...done, payload: { ...done.payload, roomTaskId: 'a' } };
  const last = { ...blocked, payload: { ...blocked.payload, roomTaskId: 'b' } };
  const tasks = [{ id: 'a', memberId: 'one', status: 'done' }, { id: 'b', memberId: 'two', status: 'cancelled' }];
  const view = project([question, answer, first, last], recovery, { tasks });
  const group = view.activities.get(first.id);
  assert.equal(group.completed, 1);
  assert.equal(group.failed + group.retrying, 0);
  assert.deepEqual(group.superseded, new Set([last.id]));
  assert.equal(receiptTarget(group.reports[1], true), undefined);
  assert.equal(view.retryAt, undefined);
});

test('a new retry result supersedes the old failure even across separate report groups', () => {
  const first = { ...blocked, payload: { ...blocked.payload, roomTaskId: 'a', childAnswerId: 'original' } };
  for (const failed of [true, false]) {
    const next = { ...first, id: 'next', payload: { ...first.payload, childAnswerId: 'retry', failed } };
    const events = [question, answer, plan, first, { ...question, id: 'later' }, next];
    const tasks = [{ id: 'a', memberId: 'two', answerId: 'retry', status: failed ? 'blocked' : 'done' }];
    const { activities } = project(events, recovery, { tasks });
    const old = activities.get(first.id);
    assert.equal(old.failed + old.completed + old.retrying, 0);
    assert.deepEqual(old.superseded, new Set([first.id]));
    const current = activities.get(next.id);
    assert.equal(current.failed, Number(failed));
    assert.equal(current.completed, Number(!failed));
    assert.equal(current.superseded.size, 0);
  }
});

test('receipt summaries identify a single current blocker and keep anonymous reports separate', () => {
  const anonymous = { ...blocked, id: 'two', payload: { ...blocked.payload, childThreadId: undefined } };
  const both = project([question, answer, anonymous, blocked]).activities.get(anonymous.id);
  assert.equal(both.failed, 2);
  assert.equal(both.subject, '核验 等 2 项');
  assert.equal(both.superseded.size, 0);
  const retry = { ...blocked, id: 'retry', payload: { ...blocked.payload, childTitle: '复核' } };
  const view = project([question, answer, blocked, retry]).activities.get(blocked.id);
  assert.equal(view.subject, '复核');
  assert.deepEqual([...view.superseded], ['blocked']);
});

test('a receipt after unrelated chat identifies its dispatch, not the latest assignment to that member', () => {
  const tasks = [
    { id: 'first', memberId: 'one', planId: plan.id, title: '整理验收用例', status: 'done' },
    { id: 'second', memberId: 'one', planId: 'other', title: '检查配色', status: 'done' },
  ];
  const aside = { ...question, id: 'aside', turnNo: 4, content: '彩虹有什么颜色？' };
  const reply = { ...answer, id: 'aside-reply', payload: { userEventId: aside.id } };
  const report = { ...done, payload: { ...done.payload, roomTaskId: 'first', childTitle: '整理验收用例' } };
  const projectReport = payload => project([question, answer, plan, aside, reply, { ...report, payload }], undefined, { tasks });
  const view = projectReport(report.payload);
  const group = view.activities.get(report.id);
  assert.equal(group.subject, '整理验收用例');
  assert.equal(group.batch, 1);
  assert.equal(group.reporter, 'one');
  assert.deepEqual(view.batches.get(plan.id), { number: 1, title: '整理验收用例' });
  assert.equal(view.hidden.size, 0);
  const caption = changes => projectReport({ ...report.payload, ...changes }).activities.get(report.id).subject;
  assert.equal(caption({ childTitle: '当时的标题' }), '当时的标题');
  assert.equal(caption({ childTitle: ' ' }), group.subject);
  assert.equal(caption({ roomTaskId: undefined }), '整理验收用例');
  assert.equal(caption({ childTitle: undefined, childThreadId: 'two' }), '');
});

test('a manual receipt group cannot mix different dispatches when neither has an answer id', () => {
  const tasks = ['分析', '验证', '修复'].map((title, index) => ({
    title, id: title, memberId: 'one', planId: index === 2 ? 'next' : 'first', status: 'done',
  }));
  const events = tasks.map(task => ({ ...receipt(task.id), payload: { roomTaskId: task.id, childThreadId: 'one' } }));
  const { activities, batches } = project(events, undefined, { tasks });
  assert.equal(activities.size, 2);
  assert.equal(activities.get('分析').subject, '分析、验证');
  assert.equal(activities.get('分析').batch, 1);
  assert.equal(activities.get('修复').subject, '修复');
  assert.equal(activities.get('修复').batch, 2);
  assert.equal(batches.get('first').title, '分析、验证');
});

test('an unrelated conversation stays in place and only an adjacent matching summary can omit the title', () => {
  const tasks = [{ id: 'a', planId: plan.id, memberId: 'one', title: '整理用例', status: 'done' }];
  const other = { ...question, id: 'rainbow', turnNo: 4 };
  const unrelated = { ...answer, id: 'colors', turnNo: 5, payload: { userEventId: other.id } };
  const report = { ...done, payload: { ...done.payload, roomTaskId: 'a' } };
  const summary = { ...answer, id: 'summary', payload: { roomSummaryPlanId: plan.id } };
  const preceding = [question, answer, plan, other, unrelated, report];
  const events = [...preceding, summary];
  const view = project(events, undefined, { tasks });
  assert.deepEqual(groupReplyPlans(events, view).entries.map(e => e.id), ['question', 'answer', 'rainbow', 'colors', report.id, 'summary']);
  assert.equal(view.activities.get(report.id).subject, '整理用例');
  assert.deepEqual([...view.summariesAfterReports], [summary.id]);
  assert.deepEqual(view.activities.get(report.id).reports, [report]);
  for (const tail of [[{ ...summary, payload: { roomSummaryPlanId: 'different' } }], [{ ...other, id: 'aside' }, summary]]) {
    const split = project([...preceding, ...tail], undefined, { tasks });
    assert.ok(split.activities.has(report.id));
    assert.equal(split.summariesAfterReports.size, 0);
  }
});
