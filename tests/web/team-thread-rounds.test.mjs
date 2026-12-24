import test from 'node:test';
import assert from 'node:assert/strict';
import { branchLineageForEvent, descendantsOf, projectRounds, replyTarget, summarizeThreadHeaderState } from '../../web/src/features/team/thread-rounds.ts';

test('branchLineageForEvent scopes chat events strictly to the clicked card branch without sibling turns', () => {
  const events = [
    { id: 'u1', kind: 'user_message', turnNo: 1, content: '你好啊', payload: {}, resolved: true },
    { id: 'a1', kind: 'agent_turn', turnNo: 1, content: '你好！', payload: { userEventId: 'u1' }, resolved: true },
    { id: 'u2', kind: 'user_message', turnNo: 2, content: '整体架构', payload: { parentAnswerEventId: 'a1' }, resolved: true },
    { id: 'a2', kind: 'agent_turn', turnNo: 2, content: '架构说明', payload: { userEventId: 'u2', parentAnswerEventId: 'a1' }, resolved: true },
    { id: 'u3', kind: 'user_message', turnNo: 3, content: '什么是 cos', payload: { parentAnswerEventId: 'a1' }, resolved: true },
    { id: 'a3', kind: 'agent_turn', turnNo: 3, content: '余弦定义', payload: { userEventId: 'u3', parentAnswerEventId: 'a1' }, resolved: true },
    { id: 'u4', kind: 'user_message', turnNo: 4, content: '什么是 sin', payload: { parentAnswerEventId: 'a1' }, resolved: true },
    { id: 'a4', kind: 'agent_turn', turnNo: 4, content: '正弦定义', payload: { userEventId: 'u4', parentAnswerEventId: 'a1' }, resolved: true },
  ];
  const transcript = projectRounds(events);
  assert.deepEqual(descendantsOf(transcript, 'a1').map(round => round.id), ['u2', 'u3', 'u4']);
  assert.deepEqual(replyTarget(transcript, 'a3', false).from, { roundId: 'u3', answerEventId: 'a3' });
  const lineage = branchLineageForEvent(transcript, 'a3');
  assert.ok(lineage);
  assert.equal(lineage.totalRounds, 4);
  assert.deepEqual(lineage.lineageRounds.map(r => r.id), ['u1', 'u3']);
  assert.deepEqual([...lineage.eventIds].sort(), ['a1', 'a3', 'u1', 'u3']);
});

test('summarizeThreadHeaderState distinguishes single-node status from multi-branch concurrent and abnormal aggregates', () => {
  const baseThread = { id: 't1', title: '测试', displayState: 'needs_you', internalSubstate: 'stopped', kind: 'standalone' };
  const singleStopped = summarizeThreadHeaderState({
    thread: baseThread,
    children: [],
    events: [
      { id: 'u1', kind: 'user_message', turnNo: 1, content: '问题 1', payload: {} },
      { id: 'a1', kind: 'agent_turn', turnNo: 1, content: '执行已手动停止', resolved: true, payload: { userEventId: 'u1', stopped: true } },
    ],
  });
  assert.equal(singleStopped.label, '已停止');
  assert.equal(singleStopped.tone, 'warning');
  assert.equal(singleStopped.clickable, false);

  const multiRunning = summarizeThreadHeaderState({
    thread: { ...baseThread, displayState: 'running', internalSubstate: 'working' },
    children: [],
    events: [
      { id: 'u1', kind: 'user_message', turnNo: 1, content: '根问题', payload: {} },
      { id: 'a1', kind: 'agent_turn', turnNo: 1, content: '已答复', resolved: true, payload: { userEventId: 'u1' } },
      { id: 'u2', kind: 'user_message', turnNo: 2, content: '分支 A', payload: { from: { roundId: 'u1', answerEventId: 'a1' } } },
      { id: 'a2', kind: 'agent_turn', turnNo: 2, content: '', resolved: false, payload: { userEventId: 'u2', streaming: true } },
      { id: 'u3', kind: 'user_message', turnNo: 3, content: '分支 B', payload: { from: { roundId: 'u1', answerEventId: 'a1' } } },
      { id: 'a3', kind: 'agent_turn', turnNo: 3, content: '', resolved: false, payload: { userEventId: 'u3', streaming: true } },
    ],
  });
  assert.equal(multiRunning.label, '2 路运行中');
  assert.equal(multiRunning.tone, 'running');
  assert.equal(multiRunning.clickable, true);
  assert.equal(multiRunning.focusRoundId, 'u3');

  const multiPartialStopped = summarizeThreadHeaderState({
    thread: { ...baseThread, displayState: 'needs_you', internalSubstate: 'stopped' },
    children: [],
    events: [
      { id: 'u1', kind: 'user_message', turnNo: 1, content: '根问题', payload: {} },
      { id: 'a1', kind: 'agent_turn', turnNo: 1, content: '已答复', resolved: true, payload: { userEventId: 'u1' } },
      { id: 'u2', kind: 'user_message', turnNo: 2, content: '分支 A', payload: { from: { roundId: 'u1', answerEventId: 'a1' } } },
      { id: 'a2', kind: 'agent_turn', turnNo: 2, content: '执行已手动停止', resolved: true, payload: { userEventId: 'u2', stopped: true } },
    ],
  });
  assert.equal(multiPartialStopped.label, '1 路已停止');
  assert.equal(multiPartialStopped.tone, 'warning');
  assert.equal(multiPartialStopped.clickable, true);
  assert.equal(multiPartialStopped.focusRoundId, 'u2');
});

test('parallel replies retain event identity, target only the selected run and keep unresolved decisions reachable', () => {
  const events = [
    { id: 'q1', kind: 'user_message', content: '', payload: {} },
    { id: 'r1', kind: 'agent_turn', content: '', payload: { userEventId: 'q1', streaming: true } },
    { id: 'q2', kind: 'user_message', content: '', payload: { parentAnswerEventId: null } },
    { id: 'r2', kind: 'agent_turn', content: '', payload: { userEventId: 'q2', streaming: true } },
    { id: 'extra', kind: 'user_message', content: '', payload: { steeredIntoAnswerEventId: 'r1' } },
    { id: 'approval', kind: 'permission_request', resolved: false, payload: { answerEventId: 'r1' } },
  ];
  const view = projectRounds(events);
  assert.equal(view.rounds.length, 2);
  assert.equal(view.rounds[0].events[2], events[4]);
  assert.equal(view.rounds[0].events[3], events[5]);
  assert.equal(replyTarget(view, '', true).needsSelection, true);
  assert.equal(replyTarget(view, 'r2', true).steer, 'r2');
  assert.equal(replyTarget(view, 'extra', true).steer, 'r1');
  assert.equal(replyTarget(view, 'r1', true).from, undefined);
  assert.deepEqual([...branchLineageForEvent(view, 'q2').eventIds], ['q2', 'r2', 'approval']);
  assert.equal(summarizeThreadHeaderState({ events, thread: { displayState: 'running' } }).focusEventId, 'approval');
});
