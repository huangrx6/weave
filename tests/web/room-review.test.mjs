import test from 'node:test';
import assert from 'node:assert/strict';
import { memberReviewLabel, roomReviewForTurn, reviewOptions, reviewReturn } from '../../web/src/features/team/room-review.ts';
import { projectThreadActivity } from '../../web/src/features/team/thread-receipts.ts';
import { summaryTasks } from '../../web/src/features/team/thread-summary.ts';
import { memberHandoffSummary } from '../../web/src/features/team/collaboration-stream.ts';
import {
  projectThreadTasks, roomHandoffBatch, roomSummaryTarget, taskCardActions,
} from '../../web/src/features/team/thread-task-board.ts';

const thread = { id: 'root', roomId: 'root' };
const review = {
  planId: 'plan', eventId: 'summary', state: 'pending', verdict: 'rework',
  items: [{ taskId: 'a', memberId: 'one', title: '调研', reason: '补交报告' }],
};
const turn = {
  id: 'summary', kind: 'agent_turn', threadId: 'root', resolved: true, content: '待补交',
  payload: { roomSummaryPlanId: 'plan', roomReview: review },
};
const task = {
  id: 'a', key: 'a', memberId: 'one', title: '调研', planId: 'plan', answerId: 'first',
  status: 'done', dependsOnKeys: [], summary: '第一版',
};
const board = {
  review, tasks: [task], members: [{ id: 'one', state: 'ready' }],
};
const receipt = {
  id: 'receipt', kind: 'child_receipt', threadId: 'root', resolved: true, content: '已回报',
  payload: { roomTaskId: 'a', childAnswerId: 'first', childThreadId: 'one' },
};
function reports(board, summary = turn) {
  const { activities } = projectThreadActivity([receipt, summary], new Map(), undefined, board);
  assert.equal(activities.size, 1);
  return activities.get(receipt.id);
}
const lane = roomBoard => projectThreadTasks({ thread, members: [], bots: {}, roomBoard }, [turn]);

test('只对当前批次、当前汇总的已结束回复开放操作，已过期的验收卡仅展示记录', () => {
  assert.deepEqual(roomReviewForTurn(turn, board), { review, pending: true });
  assert.equal(roomReviewForTurn({ ...turn, resolved: false }, board), undefined);
  assert.equal(roomReviewForTurn({ ...turn, payload: { ...turn.payload, streaming: true } }, board), undefined);
  assert.equal(roomReviewForTurn({ ...turn, id: 'other' }, board), undefined);
  for (const b of [undefined, { ...board, review: undefined },
    { ...board, review: { ...review, eventId: 'newer' } },
    { ...board, tasks: [task, { ...task, id: 'b', planId: 'newer' }] }]) {
    assert.deepEqual(roomReviewForTurn(turn, b), { review, pending: false });
  }
  for (const state of ['returned', 'ended', 'accepted']) {
    const recorded = { ...review, state };
    assert.deepEqual(roomReviewForTurn(turn, { ...board, review: recorded }), { review: recorded, pending: false });
  }
  assert.deepEqual(roomSummaryTarget(board, [turn]), { id: turn.id, label: '查看验收' });
});

test('退回按建议预选，可调整任务和要求，按实际依赖列出同批连带重做项', () => {
  const b = { ...board, tasks: [
    { ...task, id: 'old', key: 'old', planId: 'old' },
    { ...task, id: 'c', key: 'c', title: '终审', dependsOnKeys: ['b'] },
    { ...task, id: 'b', key: 'b', title: '复核', dependsOnKeys: ['a'] },
    { ...task, id: 'd', key: 'd', title: '设计' }, task,
  ] };
  const options = reviewOptions(review, b);
  assert.equal(options.direct, true);
  assert.deepEqual(options.initial, ['a']);
  const action = reviewReturn(options, options.initial, '');
  assert.deepEqual(action.dependents, ['终审', '复核']);
  assert.deepEqual(action.input, { action: 'return', taskIds: ['a'] });
  assert.equal(action.problem, '');
  assert.ok(reviewReturn(options, [], '').problem);
  assert.ok(reviewReturn(options, ['old'], '重新核对').problem);
  assert.ok(reviewReturn(options, ['d'], '   ').problem);
  assert.ok(reviewReturn(options, ['d'], '文'.repeat(2001)).problem);
  assert.deepEqual(reviewReturn(options, ['d'], '  重新核对  ').input, { action: 'return', taskIds: ['d'], feedback: '重新核对' });
  assert.equal(reviewOptions(review, { ...b, members: [] }).direct, false);
  assert.equal(reviewOptions(review, { ...board, tasks: [{ ...task, remoteText: {} }] }).direct, false);
  const unknown = reviewOptions({ ...review, verdict: 'unknown', items: [] }, b);
  assert.equal(unknown.direct, false);
  assert.ok(reviewReturn(unknown, ['a'], '').problem);
});

test('只有工具协议的旧回报不算完成，不能作为产物、通过验收或跳过退回', () => {
  const malformed = { ...task, invalidToolOutput: true, summary: '<tool_calls:example>' };
  const b = { ...board, tasks: [malformed] };
  assert.equal(memberReviewLabel('one', thread.id, b), '受阻 · 未提交有效结果');
  assert.equal(memberReviewLabel(thread.id, thread.id, b), '待验收');
  assert.equal(memberReviewLabel('another', thread.id, b), undefined);
  assert.equal(summaryTasks({ roomBoard: b, thread, children: [] }).done, 0);
  assert.equal(memberHandoffSummary(malformed, malformed.answerId, ''), undefined);
  const options = reviewOptions(review, b);
  assert.equal(options.canAccept, false);
  assert.ok(reviewReturn(options, [], '补交').problem);
  assert.deepEqual(roomHandoffBatch(b.tasks).done, []);
  const projection = lane(b);
  assert.equal(projection.currentCount('done'), 0);
  assert.equal(projection.currentCount('review'), 1);
  assert.match(projection.progress, /待验收/);
  const card = projection.lanes.review[0];
  assert.doesNotMatch(card.note, /tool_calls/);
  assert.equal(taskCardActions(card, { canPlace: true }).canPlace, false);
  assert.equal(reports(b).completed, 0);
  assert.equal(reports(b).results.get(receipt.id), '待验收');
  const ended = { ...b, review: { ...review, state: 'ended' } };
  assert.equal(reports(ended).results.get(receipt.id), '未通过');
  assert.equal(lane(ended).lanes.done[0].marker, '未通过');
  assert.doesNotMatch(lane(ended).progress, /完成/);
});

test('因无效工具输出退回的旧失败在成员重新排队后不再作为当前阻塞展示', () => {
  const bad = { ...receipt, payload: { ...receipt.payload, failed: true, invalidToolOutput: true } };
  const retry = { ...board, review: undefined, tasks: [{ ...task, answerId: null, status: 'assigned' }] };
  const activity = projectThreadActivity([bad, turn], new Map(), undefined, retry).activities.get('receipt');
  assert.equal(activity.failed, 0);
  assert.equal(activity.completed, 0);
  assert.ok(activity.superseded.has('receipt'));
});

test('重做期间旧回报只保留在历史，验收通过后只计入最新结果', () => {
  const next = { ...board, review: { ...review, state: 'accepted' } };
  for (const replacement of [{ ...task, status: 'queued', answerId: null }, { ...task, answerId: 'replacement' }]) {
    const previous = reports({ ...next, tasks: [replacement] });
    assert.equal(previous.completed, 0);
    assert.ok(previous.superseded.has('receipt'));
  }
  assert.equal(reports(next).completed, 1);
  assert.equal(lane(next).currentCount('done'), 1);
});

test('开始新批次后，已明确结束的旧批次保持未通过，不显示为成功回报', () => {
  const event = { ...turn, payload: { ...turn.payload, roomReview: { ...review, state: 'ended' } } };
  const next = { ...board, review: undefined, tasks: [task, { ...task, id: 'b', planId: 'second' }] };
  const previous = reports(next, event);
  assert.equal(previous.completed, 0);
  assert.equal(previous.results.get(receipt.id), '未通过');
  const projection = projectThreadTasks({ thread, members: [], bots: {}, roomBoard: next }, [event]);
  assert.equal(projection.lanes.done.find(row => row.taskId === task.id).marker, '未通过');
});
