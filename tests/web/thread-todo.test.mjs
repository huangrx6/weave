import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleRoomTraceSteps } from '../../web/src/features/team/room-trace-text.ts';
import { summarizeTurnTodo, turnTaskStatus, turnTodoHeadline } from '../../web/src/features/conversation/tasks/turn-todo.ts';
import {
  dedupeSupersededHistoryPlans,
  extractStreamingTurnTodo,
  hasVisibleTodoTasks,
  summarizeThreadTodoBadge,
  synthesizeHistoryFromEvents,
  todoDetailsFromPayload,
} from '../../web/src/features/team/thread-todo.ts';

test('a task disclosure replaces successful task tool rows without losing errors or unrelated work', () => {
  const tools = [
    { id: 'a', name: 'todo', status: 'completed' },
    { id: 'b', name: 'read', status: 'completed' },
    { id: 'c', name: 'todo', status: 'failed', output: '写入失败' },
    { id: 'd', name: ' TODO ', status: 'running' },
  ];
  for (const steps of [undefined, tools.map(tool => ({ ...tool, kind: 'tool' }))]) {
    const visible = visibleRoomTraceSteps(steps, '', tools, true, false, true);
    assert.deepEqual(visible.map(step => step.id), ['b', 'c']);
    assert.equal(visible.at(-1).output, '写入失败');
    assert.equal(visibleRoomTraceSteps(steps, '', tools, true, false).length, tools.length);
  }
});

test('task summaries describe the current phase without leaking stale progress into past answers', () => {
  const removed = [
    { id: 1, subject: '已归档', status: 'in_progress', archivedAt: 10 },
    { id: 2, subject: '已删除', status: 'deleted' },
  ];
  assert.equal(hasVisibleTodoTasks(removed), false);
  assert.equal(hasVisibleTodoTasks([{ ...removed[0], archivedAt: undefined, closedAt: 15 }]), true);
  assert.equal(todoDetailsFromPayload([removed[1]]), undefined);
  assert.equal(todoDetailsFromPayload(removed), undefined);
  const tasks = [
    ...removed,
    { id: 3, subject: '改版', status: 'completed' },
    { id: 4, subject: '验收', status: 'in_progress', activeForm: '正在验收' },
    { id: 5, subject: '归档', status: 'pending', blockedBy: [4] },
    { id: 6, subject: '关闭', status: 'pending', closedAt: 7 },
  ];
  const summary = summarizeTurnTodo(todoDetailsFromPayload(tasks));
  assert.deepEqual([summary.done, summary.total], [1, 3]);
  assert.deepEqual(summary.tasks.map(task => turnTaskStatus(task, summary, true)), ['completed', 'active', 'blocked', 'unfinished']);
  assert.deepEqual(summary.tasks.map(task => turnTaskStatus(task, summary, false)), ['completed', 'unfinished', 'unfinished', 'unfinished']);
  assert.equal(turnTodoHeadline(summary, true), '正在验收');
  assert.equal(turnTodoHeadline(summary, false), '还有 2 项任务未完成');
  tasks[3].status = 'pending';
  assert.equal(turnTodoHeadline(summarizeTurnTodo({ tasks }), true), '待开始 · 验收');
  tasks[3].status = tasks[4].status = 'completed';
  assert.equal(turnTodoHeadline(summarizeTurnTodo({ tasks }), false), '任务已完成');
  assert.equal(turnTodoHeadline(summarizeTurnTodo({ tasks: tasks.slice(-1) }), false), '任务已结束');
});

test('todoDetailsFromPayload normalizes studio-todo subject/title and statuses', () => {
  assert.equal(todoDetailsFromPayload(undefined), undefined);
  assert.equal(todoDetailsFromPayload([]), undefined);

  const details = todoDetailsFromPayload([
    { id: 1, title: '盘点代码', status: 'completed' },
    { id: 2, subject: '修复接口', activeForm: '正在修复接口', status: 'in_progress', blockedBy: [1] },
    { title: '补齐测试', status: 'pending' },
  ]);
  assert.ok(details);
  assert.equal(details.tasks.length, 3);
  assert.equal(details.tasks[0].subject, '盘点代码');
  assert.equal(details.tasks[0].status, 'completed');
  assert.equal(details.tasks[1].subject, '修复接口');
  assert.equal(details.tasks[1].activeForm, '正在修复接口');
  assert.equal(details.tasks[1].status, 'in_progress');
  assert.deepEqual(details.tasks[1].blockedBy, [1]);
  assert.equal(details.tasks[2].id, 3);
  assert.equal(details.nextId, 4);
});

test('synthesizeHistoryFromEvents builds newest-first plans from agent_turn todos', () => {
  const events = [
    { id: 'u1', threadId: 't1', kind: 'user_message', content: '实现身份与权限重构', payload: {}, resolved: true, createdAt: 1000 },
    {
      id: 'a1',
      threadId: 't1',
      kind: 'agent_turn',
      content: '完成',
      payload: {
        userEventId: 'u1',
        todos: [{ id: 1, title: '重构模型', status: 'completed' }],
      },
      resolved: true,
      createdAt: 2000,
    },
    { id: 'u2', threadId: 't1', kind: 'user_message', content: '补充单测并验证', payload: {}, resolved: true, createdAt: 3000 },
    {
      id: 'a2',
      threadId: 't1',
      kind: 'agent_turn',
      content: '',
      payload: {
        userEventId: 'u2',
        streaming: true,
        todos: [
          { id: 2, title: '编写单测', status: 'in_progress' },
          { id: 3, title: '跑通构建', status: 'pending' },
        ],
      },
      resolved: false,
      createdAt: 4000,
    },
  ];
  const history = synthesizeHistoryFromEvents(events);
  assert.equal(history.length, 2);
  assert.equal(history[0].title, '补充单测并验证');
  assert.equal(history[0].lifecycle, 'open');
  assert.equal(history[1].title, '实现身份与权限重构');
  assert.equal(history[1].lifecycle, 'ended');
});

test('summarizeThreadTodoBadge shows remaining count while active and history count when idle', () => {
  const active = todoDetailsFromPayload([
    { id: 1, title: '第一步', status: 'completed' },
    { id: 2, title: '第二步', status: 'in_progress' },
    { id: 3, title: '第三步', status: 'pending' },
  ]);
  const badgeActive = summarizeThreadTodoBadge(active, [{ ...active, planId: 1, scope: 'turn', title: '计划', lifecycle: 'open' }]);
  assert.equal(badgeActive.badgeText, '2');
  assert.equal(badgeActive.hasInProgress, true);
  assert.match(badgeActive.title, /1\/3/);

  const badgeHistoryOnly = summarizeThreadTodoBadge(null, [
    { ...active, planId: 2, scope: 'turn', title: '历史', lifecycle: 'ended' },
    { ...active, planId: 1, scope: 'turn', title: '更早', lifecycle: 'ended' },
  ]);
  assert.equal(badgeHistoryOnly.badgeText, '2');
  assert.equal(badgeHistoryOnly.hasInProgress, false);
  assert.match(badgeHistoryOnly.title, /2 份历史记录/);
});

test('dedupeSupersededHistoryPlans hides older ended 0/N duplicate plans while preserving completed or distinct plans', () => {
  const completedPlan = {
    ...todoDetailsFromPayload([
      { id: 10, title: '修复 P1-1', status: 'completed' },
      { id: 11, title: '修复 P1-2', status: 'completed' },
    ]),
    planId: 2,
    scope: 'turn',
    title: '修复 P1-1',
    lifecycle: 'ended',
  };
  const abortedDuplicate = {
    ...todoDetailsFromPayload([
      { id: 1, title: '修复 P1-1', status: 'in_progress' },
      { id: 2, title: '修复 P1-2', status: 'pending' },
    ]),
    planId: 1,
    scope: 'turn',
    title: '修复 P1-1',
    lifecycle: 'ended',
  };
  const distinctAborted = {
    ...todoDetailsFromPayload([
      { id: 3, title: '阅读知识库', status: 'pending' },
    ]),
    planId: 0,
    scope: 'turn',
    title: '阅读知识库',
    lifecycle: 'ended',
  };

  const deduped = dedupeSupersededHistoryPlans([completedPlan, abortedDuplicate, distinctAborted]);
  assert.deepEqual(deduped.map((p) => p.planId), [2, 0]);
});

test('extractStreamingTurnTodo never bleeds a previous finished turn checklist into a new streaming turn', () => {
  const prevDoneTurn = {
    id: 'a1',
    threadId: 't1',
    kind: 'agent_turn',
    content: '已完成',
    payload: {
      todos: [
        { id: 1, title: '上一轮任务 1', status: 'completed' },
        { id: 2, title: '上一轮任务 2', status: 'completed' },
      ],
    },
    resolved: true,
    createdAt: 1000,
  };
  const newThinkingTurn = {
    id: 'a2',
    threadId: 't1',
    kind: 'agent_turn',
    content: '',
    payload: {
      streaming: true,
      thinking: 'Let me analyze the third round review...',
    },
    resolved: false,
    createdAt: 2000,
  };

  assert.equal(extractStreamingTurnTodo([prevDoneTurn, newThinkingTurn]), null);

  const newTurnWithOwnTodo = {
    ...newThinkingTurn,
    payload: {
      ...newThinkingTurn.payload,
      todos: [{ id: 3, title: '本轮新任务', status: 'in_progress' }],
    },
  };
  const active = extractStreamingTurnTodo([prevDoneTurn, newTurnWithOwnTodo]);
  assert.ok(active);
  assert.equal(active.tasks.length, 1);
  assert.equal(active.tasks[0].subject, '本轮新任务');
});
