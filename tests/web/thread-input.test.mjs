import assert from 'node:assert/strict';
import test from 'node:test';
import { assignmentInput, peerInput, roomAssignmentInput, userSender } from '../../web/src/features/team/thread-input.ts';

const worker = { description: '检查菜单', acceptanceCriteria: '菜单与标题一致' };
const question = { kind: 'system_notice', content: '[来自线程 #3「本轮的任务名称」的窄问答] 请核对入口。',
  payload: { kind: 'peer_question', fromThreadId: 'review' } };
const reviewer = { name: '接口审查员', engineId: 'codex' };
const names = new Map([['review', reviewer], ['lead', { name: '项目经理', engineId: 'pi-studio' }]]);

test('one input for a delegated task and its acceptance criteria, before any replies', () => {
  assert.equal(assignmentInput({}), undefined);
  assert.equal(assignmentInput(worker).text, '检查菜单\n\n验收要求\n菜单与标题一致');
  assert.equal(assignmentInput({ ...worker, description: '检查菜单，菜单与标题一致' }).text, '检查菜单，菜单与标题一致');
  assert.equal(assignmentInput({ acceptanceCriteria: '只读' }).text, '验收要求\n只读');
});

test('an actual first prompt keeps its event id, but a later human question stays separate', () => {
  const first = { kind: 'user_message', id: 'real', content: worker.description };
  assert.equal(assignmentInput(worker, first).messageId, 'real');
  assert.equal(assignmentInput(worker, { ...first, content: '第二个需求' }).messageId, undefined);
  assert.equal(assignmentInput(worker, { ...first, kind: 'agent_turn' }).messageId, undefined);
});

const member = { ...worker, id: 'review', kind: 'worker', roomId: 'lead', parentThreadId: 'lead' };
const dispatch = { kind: 'user_message', threadId: member.id, id: 'first', content: '检查菜单\n\n核对标题',
  payload: { roomTaskId: 'one', parentAnswerEventId: null, roomAssignment: { acceptanceCriteria: '只读' } } };

test('each room dispatch shows its own criteria and leader without an extra initial prompt', () => {
  const second = { ...dispatch, id: 'second', content: '检查跳转',
    payload: { roomTaskId: 'two', roomAssignment: { acceptanceCriteria: '验证链接' } } };
  assert.equal(assignmentInput(member, dispatch), undefined);
  assert.equal(assignmentInput(member), undefined);
  assert.deepEqual(roomAssignmentInput(member, dispatch, names),
    { sender: names.get('lead'), text: dispatch.content + '\n\n验收要求\n只读', requirements: { task: dispatch.content, criteria: '只读' } });
  assert.deepEqual(roomAssignmentInput(member, second, new Map()),
    { sender: { name: '项目经理' }, text: '检查跳转\n\n验收要求\n验证链接', requirements: { task: '检查跳转', criteria: '验证链接' } });
  assert.equal(dispatch.content, '检查菜单\n\n核对标题');
});

test('missing or already stated acceptance criteria do not repeat the current task', () => {
  for (const acceptanceCriteria of ['', '核对标题']) {
    const event = { ...dispatch, payload: { ...dispatch.payload, roomAssignment: { acceptanceCriteria } } };
    assert.equal(roomAssignmentInput(member, event, names).text, dispatch.content);
  }
});

test('room follow-ups, decision replies and pasted engine instructions cannot impersonate the leader', () => {
  const human = { ...dispatch, payload: { roomTaskId: 'one', parentAnswerEventId: null } };
  for (const event of [
    human,
    { ...human, content: '[Weave 智能体线程 #5 · 检查菜单]\n[子线程零污染交付规范]' },
    { ...human, content: '[回复提问] 检查菜单' },
    { ...dispatch, payload: { ...dispatch.payload, roomAssignment: {} } },
    { ...dispatch, payload: { roomAssignment: { acceptanceCriteria: '只读' } } },
    { ...dispatch, kind: 'system_notice' },
    { ...dispatch, threadId: 'other' },
  ]) assert.equal(roomAssignmentInput(member, event, names), undefined);
  assert.equal(userSender(human).name, '你');
  assert.equal(roomAssignmentInput({ ...member, roomId: undefined }, dispatch, names), undefined);
  assert.equal(roomAssignmentInput({ ...member, kind: 'orchestrator' }, dispatch, names), undefined);
});

test('a peer input uses the sending member, never the task title in the stored prefix', () => {
  assert.deepEqual(peerInput(question, names), { sender: reviewer, text: '请核对入口。' });
  assert.equal(peerInput({ ...question, payload: { ...question.payload, fromThreadId: 'lead' } }, names).sender.name, '项目经理');
  assert.equal(peerInput(question, new Map()).sender.name, '成员 #3');
  assert.equal(peerInput({ ...question, content: '原文' }, names).text, '原文');
});

test('human and scheduled inputs have their own identities independently of the receiving engine', () => {
  assert.deepEqual(userSender({ payload: {} }), { name: '你', kind: 'user' });
  assert.deepEqual(userSender({ payload: { automation: true } }), { name: '自动任务', kind: 'automation' });
});

test('ordinary notices, messages and quoted turns cannot impersonate a peer', () => {
  assert.equal(peerInput({ ...question, kind: 'user_message' }, names), undefined);
  assert.equal(peerInput({ ...question, payload: { quoted: { fromThreadId: 'review' } } }, names), undefined);
  assert.equal(peerInput({ ...question, payload: { kind: 'peer_question' } }, names), undefined);
});
