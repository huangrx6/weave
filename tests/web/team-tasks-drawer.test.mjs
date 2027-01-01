import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractStreamingTurnTodo, memberTodoConversationId, synthesizeHistoryFromEvents,
} from '../../web/src/features/team/thread-todo.ts';

const member = { id: 'dev', engineId: 'pi-studio', title: '团队派发的任务' };
const turn = { kind: 'agent_turn', threadId: member.id, payload: { engineSessionId: 'session' } };

test('成员清单优先读取本人的 Durable 会话，只接受本人回答中的会话标识', () => {
  assert.equal(memberTodoConversationId({ ...member, durableConversationId: 'owned' }, turn), 'owned');
  assert.equal(memberTodoConversationId(member, turn), 'session');
  assert.equal(memberTodoConversationId(member, { ...turn, threadId: 'other' }), undefined);
  assert.equal(memberTodoConversationId(member, { ...turn, kind: 'user_message' }), undefined);
  assert.equal(memberTodoConversationId(member), undefined);
});

test('团队派发、回执与已回复状态都不会生成个人执行步骤或历史', () => {
  const events = [
    { ...turn, kind: 'user_message', content: member.title, payload: { kind: 'room_assignment' } },
    { ...turn, kind: 'child_receipt', content: '待验收', payload: { childTitle: member.title } },
    { ...turn, payload: { streaming: true, finalContent: '已回复' } },
  ];
  assert.equal(extractStreamingTurnTodo(events), null);
  assert.deepEqual(synthesizeHistoryFromEvents(events), []);
});

test('外部引擎的会话标识不用于 Durable 查询，当前步骤与历史来自执行事件', () => {
  assert.equal(memberTodoConversationId({ ...member, engineId: 'codex' }, turn), undefined);
  const event = { ...turn, payload: { streaming: true, todos: [{ subject: '检查入口', status: 'in_progress' }] } };
  assert.equal(extractStreamingTurnTodo([event]).tasks[0].subject, '检查入口');
  const ended = { ...event, payload: { ...event.payload, streaming: false } };
  assert.equal(extractStreamingTurnTodo([ended]), null);
  assert.equal(synthesizeHistoryFromEvents([ended])[0].tasks[0].subject, '检查入口');
});
