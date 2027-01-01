import test from 'node:test';
import assert from 'node:assert/strict';
import { answerStatus, branchLineageForEvent, collaborationMemberState, descendantsOf, projectRounds, replyTarget, summarizeThreadHeaderState } from '../../web/src/features/team/thread-rounds.ts';

test('only a settled answer with visible final text can fold its progress', () => {
  const turn = {kind: 'agent_turn', content: '进展文字', payload: {}, resolved: true};
  assert.equal(answerStatus({...turn, resolved:false}, '答复'), 'running');
  assert.equal(answerStatus({...turn, payload:{streaming:true}}, '答复'), 'running');
  assert.equal(answerStatus(turn, '  '), 'empty');
  assert.equal(answerStatus(turn, '答复'), 'answered');
  for (const payload of [{error:true}, {cancelled:true}, {hasAnswer:false}, {stopped:true}, {interrupted:true}]) {
    assert.notEqual(answerStatus({...turn, payload}, '已有文字'), 'answered');
  }
});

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

test('经理等待合回时停止显示运行中，并与任务看板使用相同状态', () => {
  const thread = { roomId: 'r', displayState: 'needs_you', internalSubstate: 'orchestrating' };
  assert.deepEqual(summarizeThreadHeaderState({ thread, events: [], children: [] }),
    { label: '待合回', tone: 'warning', dotState: 'needs_you', clickable: false });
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

test('成员已取消的旧任务保留中断记录，不再计入待处理回合', () => {
  const thread = { id: 'worker', roomId: 'room', parentThreadId: 'room', displayState: 'ready', internalSubstate: 'answered' };
  const previous = { id: 'old', threadId: thread.id, kind: 'agent_turn', content: '停止', resolved: true,
    payload: { roomTaskId: 'task', stopped: true } };
  const current = { ...previous, id: 'new', payload: { error: true } };
  const roomBoard = { tasks: [{ id: 'task', memberId: thread.id, status: 'cancelled' }] };
  const header = (events, board) => summarizeThreadHeaderState({ thread, children: [], events, roomBoard: board });
  assert.equal(header([previous], roomBoard).tone, 'ready');
  assert.equal(header([{ ...previous, payload: { ...previous.payload, cancelled: true } }]).tone, 'ready');
  assert.equal(header([previous, current], roomBoard).label, '1 路执行失败');
  assert.equal(header([previous, current], roomBoard).focusEventId, 'new');
  assert.equal(projectRounds([previous]).byId.get(previous.id).status, 'stopped');
});

test('a merged group supersedes historical failed rounds, including accepted text workers', () => {
  for (const internalSubstate of ['merged', 'accepted']) {
    const header = summarizeThreadHeaderState({
      thread: { displayState: 'settled', internalSubstate, groupReview: true, groupMerged: true },
      children: [],
      events: [{ id: 'prior', kind: 'agent_turn', content: '中断', resolved: true, payload: { interrupted: true } }],
    });
    assert.deepEqual(header, { label: '已整组合入', tone: 'settled', dotState: 'settled', clickable: false });
  }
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

test('the plan header tracks the group after the lead has replied', () => {
  const thread = { displayState: 'ready', kind: 'orchestrator', groupReview: true };
  const member = { displayState: 'ready', internalSubstate: 'in_review' };
  const label = (...children) => summarizeThreadHeaderState({ thread, children, events: [] }).label;
  assert.equal(label(), '已回复');
  assert.equal(label(member, { displayState: 'pending' }), '协作中');
  assert.equal(label(member, { ...member, verifyStatus: 'running' }), '协作中');
  assert.equal(label(member, { ...member, verifyStatus: 'failed' }), '1 项待处理');
  assert.equal(label({ displayState: 'needs_you' }, { displayState: 'settled', internalSubstate: 'discarded' }), '2 项待处理');
  assert.equal(label(member, { ...member, reviewVerdict: 'changes_requested' }), '1 项待处理');
  assert.equal(label(member, member), '待整组验收');
  assert.equal(label({ displayState: 'settled', internalSubstate: 'accepted' }), '已收下结果');
  thread.groupReview = false;
  assert.equal(label(member), '已回复');
});

test('ordinary replies are quiet while a review needs attention', () => {
  const detail = { thread: { displayState: 'ready', kind: 'standalone' }, events: [], children: [] };
  const answered = summarizeThreadHeaderState(detail);
  assert.equal(answered.label, '已回复');
  assert.equal(answered.tone, 'ready');
  assert.equal(summarizeThreadHeaderState(detail, { hasDiffChanges: true }).tone, 'warning');
});

test('workspace headers reflect empty conversations and distinguish an idle lead from an answered member', () => {
  const thread = { id: 'lead', roomId: 'lead', kind: 'orchestrator', displayState: 'ready', internalSubstate: 'draft' };
  const member = { ...thread, id: 'dev', parentThreadId: 'lead', kind: 'worker', internalSubstate: 'waiting_task' };
  const header = (thread, options) => summarizeThreadHeaderState({ thread, children: [member], events: [] }, options);
  assert.equal(header(thread).label, '未开始');
  assert.equal(header(member).label, '待命');
  assert.equal(collaborationMemberState(thread), 'idle');
  assert.equal(collaborationMemberState(member), 'idle');
  assert.equal(collaborationMemberState({ ...member, displayState: 'pending' }), 'waiting');
  const answered = { ...thread, internalSubstate: 'answered' };
  assert.equal(header(answered).label, '空闲');
  assert.equal(header(answered, { hasDiffChanges: true }).label, '待审阅');
  const reply = { ...member, internalSubstate: 'answered' };
  assert.equal(header(reply).label, '已回复');
  assert.equal(collaborationMemberState(reply), 'done');
});

test('成员提问单独成轮，只有明确回复它的回答才能归入这张卡', () => {
  const peer = { id: 'p', kind: 'system_notice', content: '[来自线程 #2「界面设计师」的窄问答] 进度如何？',
    payload: { kind: 'peer_question', fromThreadId: 'design' } };
  const events = [
    { id: 'u', kind: 'user_message', content: '上次的问题', payload: {} }, peer,
    { id: 'other', kind: 'agent_turn', content: '无关输出', payload: {}, resolved: true },
    { id: 'reply', kind: 'agent_turn', content: '已完成', payload: { userEventId: 'p' }, resolved: true },
  ];
  const { byId } = projectRounds(events);
  assert.equal(byId.get('p').prompt, '进度如何？');
  assert.deepEqual(byId.get('p').events.map(e => e.id), ['p', 'reply']);
  assert.equal(projectRounds([peer]).byId.get('p').status, 'submitted');
});
