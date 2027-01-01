import test from 'node:test';
import assert from 'node:assert/strict';
import { editInboxDraft, reconcileInbox } from '../../web/src/features/team/inbox-state.ts';

const permission = {
  id: 'grant', kind: 'permission_request', workspace: '/team', threadId: 'lead',
  createdAt: 7, content: '读取文档', payload: { toolName: 'read', path: 'one.md' },
};
const question = { ...permission, id: 'reply', kind: 'escalation', threadId: 'member', payload: {}, content: '如何调整？' };
const grant = { choice: { kind: 'permission', decision: 'allow_once', label: '仅本次允许' } };
const reply = { text: '新答复', choice: { kind: 'reply', label: '新答复' } };
const state = { snapshot: { needsYou: [permission, question] }, drafts: { grant, reply }, changed: false };

test('reordering and adding unrelated inbox items preserves the latest two drafts', () => {
  const snapshot = { needsYou: structuredClone([question, { ...question, id: 'new' }, permission]) };
  const next = reconcileInbox(state, snapshot);
  assert.equal(next.snapshot, snapshot);
  assert.deepEqual(next.drafts, { grant, reply });
  assert.equal(next.changed, false);
});

test('an edited request clears only the obsolete choice and keeps the warning through further background reads', () => {
  const snapshot = { needsYou: [{ ...permission, payload: { path: 'two.md' } }, question] };
  const next = reconcileInbox(state, snapshot);
  assert.deepEqual(next.drafts, { reply });
  assert.equal(next.changed, true);
  assert.equal(reconcileInbox(next, snapshot).changed, true);
  assert.deepEqual(state.drafts, { grant, reply });
});

test('a completed request does not raise stale warnings or transfer its selection to a repeated failure', () => {
  const updated = { ...permission, createdAt: 8 };
  for (const needsYou of [[question], [updated, question]]) {
    const next = reconcileInbox(state, { needsYou }, new Set(['grant']));
    assert.deepEqual(next.drafts, { reply });
    assert.equal(next.changed, false);
  }
});

test('an empty choice does not cause a warning when another client handles the item', () => {
  const next = reconcileInbox({ ...state, drafts: { grant: {}, reply: { text: '' } } }, { needsYou: [] });
  assert.deepEqual(next.drafts, {});
  assert.equal(next.changed, false);
});

test('a queued keystroke cannot reply to a replacement question but survives an unrelated refresh', () => {
  const before = { ...state, drafts: { grant } };
  const replaced = reconcileInbox(before, { needsYou: [permission, { ...question, content: '另一个问题' }] });
  const ignored = editInboxDraft(replaced, before.snapshot, question, reply);
  assert.deepEqual(ignored.drafts, { grant });
  assert.equal(ignored.changed, true);
  const reordered = reconcileInbox(before, { needsYou: structuredClone([question, permission]) });
  assert.deepEqual(editInboxDraft(reordered, before.snapshot, question, reply).drafts, { grant, reply });
});
