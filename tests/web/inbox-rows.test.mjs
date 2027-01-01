import assert from 'node:assert/strict';
import test from 'node:test';
import { filterInbox, inboxRows } from '../../web/src/features/team/inbox-rows.ts';

const snapshot = {
  needsYou: ['permission_request', 'escalation', 'failed', 'relay_cap', 'interrupted', 'plan_proposal'].map((kind, index) => ({
    id: String(index), threadId: 'thread-' + index, threadTitle: '整理项目', workspace: '/demo/Weave', botName: index ? '设计师' : '开发',
    threadSeqNo: 11 + index, kind, content: 'private-error', payload: { command: 'private-shell' },
  })),
  readyForReview: [{ threadId: '1', title: '整理项目', botName: '审查员', seqNo: 17, workspace: 'C:\\demo\\组件库' }],
};
const prompts = [
  { id: '1', owner: { key: 'temporary:1', cwd: '/demo/private-cwd', title: '整理项目' }, message: 'private-argument' },
  { id: '2', owner: { key: 'thread:2', title: '更新项目', cwd: '/demo/Weave' }, tool: 'private-tool' },
  { id: '3', title: '全局权限' },
];

test('inbox groups retain feed order, separate request, prompt and review IDs and omit unowned dialogs', () => {
  const rows = inboxRows(snapshot, prompts);
  assert.equal(new Set(rows.map(row => row.id)).size, 9);
  assert.equal(filterInbox(rows, 'all', ''), rows);
  assert.deepEqual(filterInbox(rows, 'respond', '').map(row => row.id), ['confirmation:1','confirmation:2','request:0','request:1']);
  assert.deepEqual(filterInbox(rows, 'resume', '').map(row => row.kind), ['failed','relay_cap','interrupted']);
  assert.deepEqual(filterInbox(rows, 'review', '').map(row => row.kind), ['plan_proposal','review']);
  assert.equal(inboxRows(null, prompts).length, 2);
  assert.deepEqual(inboxRows(null), []);
});

test('search combines member, project and full-width sequence without indexing private content', () => {
  const rows = inboxRows(snapshot, prompts);
  assert.deepEqual(filterInbox(rows, 'all', '  设计师　＃１２  wEaVe ').map(row => row.id), ['request:1']);
  assert.deepEqual(filterInbox(rows, 'review', '组件库 审查员').map(row => row.id), ['review:1']);
  assert.deepEqual(filterInbox(rows, 'respond', '聊天空间').map(row => row.id), ['confirmation:1']);
  assert.deepEqual(filterInbox(rows, 'respond', '临时对话').map(row => row.id), ['confirmation:1']);
  assert.deepEqual(filterInbox(rows, 'resume', '开发'), []);
  assert.deepEqual(filterInbox(rows, 'all', 'private'), []);
  assert.deepEqual(filterInbox(rows, 'all', '全局权限'), []);
});
