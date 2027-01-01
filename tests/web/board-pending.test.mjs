import assert from 'node:assert/strict';
import test from 'node:test';
import { decisionSummary, memberDecisions, pendingRoster, pendingTool } from '../../web/src/features/team/board-pending.ts';

const root = { id: 'room', roomId: 'room', workspace: '/project' };
const member = { ...root, id: 'designer', parentThreadId: 'room' };

test('only live direct participants of a workspace can have approval controls on its board', () => {
  const candidates = [member, { ...member, workspace: '/other' }, { ...member, roomId: 'other' },
    { ...member, parentThreadId: 'other' }, { ...member, displayState: 'settled' }];
  assert.deepEqual(pendingRoster(root, candidates), [root, member]);
  assert.deepEqual(pendingRoster(member, candidates), []);
  assert.deepEqual(pendingRoster({ ...root, displayState: 'settled' }, candidates), []);
  assert.deepEqual(pendingRoster({ ...root, roomId: undefined }, candidates), []);
});

test('tool decisions keep the current inbox request identity and require exact conversation ownership', () => {
  const owner = { key: 'thread:designer', cwd: '/project' };
  const request = { id: 'q', owner, cwd: '/checkout', renderKey: 1 };
  const unrelated = [{ ...request, owner: undefined }, { ...request, owner: { key: owner.key } },
    { ...request, owner: { ...owner, cwd: '/other' } }, { ...request, owner: { ...owner, key: 'thread:designer2' } }];
  assert.equal(pendingTool(member, unrelated), undefined);
  assert.equal(pendingTool(member, [...unrelated, request]), request);
  const updated = { ...request, renderKey: 2 };
  assert.equal(pendingTool(member, [updated]), updated);
  assert.equal(pendingTool(member, []), undefined);
});

test('business decisions expose a safe summary and exact event target only', () => {
  const item = { id: 'plan-1', threadId: member.id, workspace: root.workspace, kind: 'plan_proposal',
    content: 'private text', payload: { nodes: [{ title: 'private' }, {}], command: 'private' } };
  const items = [{ ...item, workspace: '/other' }, { ...item, threadId: root.id },
    { ...item, kind: 'failed' }, { ...item, kind: 'interrupted' }, item];
  assert.deepEqual(memberDecisions(root.workspace, new Set([member.id]), items),
    [{ id: item.id, threadId: member.id, label: '计划待审 · 2 项任务' }]);
  assert.deepEqual(decisionSummary({ ...item, resolved: true }), []);
  for (const kind of ['escalation', 'permission_request']) {
    assert.deepEqual(Object.keys(decisionSummary({ ...item, kind })[0]), ['id', 'threadId', 'label']);
  }
});
