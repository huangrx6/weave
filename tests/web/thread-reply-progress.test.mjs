import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveThreadReplies, projectTaskProgress, threadActivityLabel, threadToolCalls } from '../../web/src/features/team/thread-reply-progress.ts';

const reply = (id, fields = {}) => ({ id, threadId: 'project', kind: 'agent_turn',
  resolved: false, payload: { streaming: true }, ...fields });

test('composer keeps concurrent visible turns, excluding only the one awaiting a decision', () => {
  const first = reply('one'), second = reply('two');
  const events = [first, reply('member', { threadId: 'other' }), reply('ask', { kind: 'user_message' }), second];
  assert.deepEqual(liveThreadReplies(events, 'project', () => false), [first, second]);
  assert.deepEqual(liveThreadReplies(events, 'project', ev => ev.id === first.id), [second]);
  assert.deepEqual(liveThreadReplies(events.slice(0, 1), 'project', () => true), []);
});

test('terminal events cannot leave a stale progress timer even with a late streaming flag', () => {
  const events = [reply('done', { resolved: true }), reply('idle', { payload: {} }),
    ...['error', 'stopped', 'interrupted'].map(key => reply(key, { payload: { streaming: true, [key]: true } }))];
  assert.deepEqual(liveThreadReplies(events, 'project', () => false), []);
});

test('project and member labels use the same tool status as the transcript', () => {
  const calls = ['done', 'completed', 'error', 'failed', 'running'].map(status => ({ name: 'read', status }));
  assert.deepEqual(threadToolCalls([null, {}, ...calls]).map(call => call.status),
    ['completed', 'completed', 'failed', 'failed', 'running']);
  assert.deepEqual(threadToolCalls(undefined), []);
});

test('project collaboration reports the active handoff in this batch only', () => {
  const member = { id: 'b', name: '研发' };
  const a = { id: '1', key: 'first', planId: 'p', memberId: 'a', status: 'done' };
  const b = { id: '2', key: 'second', planId: 'p', memberId: 'b', status: 'running',
    dependsOnKeys: ['first'], collaborationMode: 'discuss' };
  const board = { members: [member, { id: 'a', name: '产品' }], tasks: [a, b] };
  assert.equal(projectTaskProgress([b], board), '研发 · 正在回应 产品');
  assert.equal(projectTaskProgress([b], { ...board, tasks: [{ ...a, planId: 'old' }, b] }), '研发 · 正在参与讨论');
  assert.equal(projectTaskProgress([{ ...b, status: 'blocked' }], board), '研发 · 任务受阻');
  assert.equal(projectTaskProgress([{ ...b, status: 'assigned' }], board), '1 项待执行');
  assert.equal(projectTaskProgress([{ ...a, collaborationMode: 'review', status: 'running' }, b], board), '产品、研发 · 2 项执行中');
  const mixed = { ...board, tasks: [a, { ...a, id:'other', planId:'another' }, b] };
  assert.equal(projectTaskProgress([b], mixed), '研发 · 正在回应 产品');
  assert.equal(projectTaskProgress([{ ...b, dependsOnKeys:[] }], mixed), '研发 · 正在参与讨论');
  const blocked = { ...b, status:'blocked' };
  assert.equal(projectTaskProgress([blocked, { ...blocked, id:'other' }], board), '研发 · 任务受阻');
  const summary = reply('s', { payload: { roomSummaryPlanId: 'p' } });
  assert.equal(threadActivityLabel(summary, '正在思考'), '正在汇总结论');
  assert.equal(threadActivityLabel(summary, '正在读取文件'), '正在读取文件');
  assert.equal(threadActivityLabel(reply('b', { payload: b }), '正在回复'), '正在参与讨论');
  assert.equal(threadActivityLabel(reply('normal'), '正在回复'), '正在回复');
});

test('project progress names both participants without assigning one action to unrelated tasks', () => {
  const board = { members: [{ id: 'a', name: 'DevCheck' }, { id: 'b', name: 'SpecCheck' }] };
  const a = { memberId: 'a', status: 'running', collaborationMode: 'review' };
  const b = { ...a, memberId: 'b' };
  assert.equal(projectTaskProgress([a, b], board), 'DevCheck、SpecCheck · 正在独立核对');
  assert.equal(projectTaskProgress([a, { ...b, status: 'blocked' }], board), 'SpecCheck · 任务受阻，另有 1 项执行中');
  assert.equal(projectTaskProgress([{ memberId: 'a', status: 'running' }, { ...b, status: 'assigned' }], board),
    'DevCheck · 正在执行，1 项待执行');
  assert.equal(projectTaskProgress([a, b], { members: [{ id: 'a', name: '开发'.repeat(20) }] }),
    '开发开发开发开发开发开发… 等 2 人 · 正在独立核对');
  assert.equal(projectTaskProgress([], board), '');
});
