import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canRememberQuestion, hasProjectMemory, memoryDraftScope, memoryReceipt, memorySkip, memorySuggestions,
  skipMemoryOnce, subscribeMemoryDraft,
} from '../../web/src/features/team/thread-memory.ts';

const manager = { id: 'workspace', roomId: 'workspace', kind: 'standalone', botPresetId: '', executionHostId: 'local' };
const member = { ...manager, id: 'member', botPresetId: 'developer', parentThreadId: manager.id, kind: 'worker' };
const message = { threadId: member.id, id: 'q', kind: 'user_message', content: '以后先跑检查', payload: {} };

test('project memory belongs to a local manager or explicit role, never to a CLI name or a scheduled worker', () => {
  assert.equal(hasProjectMemory(manager), true);
  assert.equal(hasProjectMemory(member), true);
  assert.equal(hasProjectMemory({ ...member, botPresetId: '', engineId: 'codex' }), false);
  assert.equal(hasProjectMemory({ ...manager, executionHostId: 'remote' }), false);
  assert.equal(hasProjectMemory({ ...manager, executionHostId: '' }), false);
  assert.equal(hasProjectMemory({ ...member, roomId: undefined }), false);
  assert.equal(hasProjectMemory({ ...member, roomId: undefined, kind: 'standalone' }), false);
  assert.equal(hasProjectMemory({ ...manager, roomId: undefined, botPresetId: 'developer' }), true);
});

test('remember action offers only an original user message from the displayed thread', () => {
  assert.equal(canRememberQuestion(member, message), true);
  assert.equal(canRememberQuestion(manager, message), false);
  for (const payload of [{ roomAssignment: {} }, { roomTaskId: 'task' }, { automation: {} }, { launchMode: 'autonomous' },
    { rework: true }, { steeredIntoAnswerEventId: 'r' }, { queuedAfterAnswerEventId: 'r' }]) {
    assert.equal(canRememberQuestion(member, { ...message, payload }), false);
  }
  for (const content of ['', ' ', ' [回复提问] 同意']) assert.equal(canRememberQuestion(member, { ...message, content }), false);
  for (const kind of ['agent_turn', 'system_notice', 'permission_request']) {
    assert.equal(canRememberQuestion(member, { ...message, kind }), false);
  }
});

test('one-message opt-out stays with a role across engine changes and only its own send may consume it', () => {
  const local = { ...member, workspace: 'app', engineId: 'pi-studio' };
  const key = memoryDraftScope(local);
  assert.ok(key);
  assert.equal(memoryDraftScope({ ...local, engineId: 'codex' }), key);
  assert.equal(memoryDraftScope({ ...local, executionHostId: 'ssh' }), undefined);
  assert.equal(memoryDraftScope({ ...local, botPresetId: '' }), undefined);
  let updates = 0;
  const off = subscribeMemoryDraft(() => updates++);
  try {
    skipMemoryOnce(key);
    const attempt = memorySkip(key);
    assert.ok(attempt);
    for (const patch of [{ workspace: 'docs' }, { id: 'new-room' }, { botPresetId: 'review' }]) {
      assert.equal(memorySkip(memoryDraftScope({ ...local, ...patch })), undefined);
    }
    assert.equal(memorySkip(memoryDraftScope(local)), attempt);
    attempt.clear();
    skipMemoryOnce(key);
    const next = memorySkip(key);
    attempt.clear();
    assert.equal(memorySkip(key), next);
    next.clear();
    assert.equal(memorySkip(key), undefined);
    assert.equal(updates, 4);
  } finally {
    off();
    memorySkip(key)?.clear();
  }
});

test('pending suggestions follow the exact input or grouped supplements, never a sibling turn', () => {
  const pending = [{ id: 'p', sourceEventId: 'first' }, { id: 'q', sourceEventId: 'second' }, { id: 's', sourceEventId: 'side' }];
  assert.deepEqual(memorySuggestions(pending, { userEventId: 'first', userEventIds: ['first', 'second'] }), ['p', 'q']);
  assert.deepEqual(memorySuggestions(pending, { userEventId: 'side' }), ['s']);
  assert.deepEqual(memorySuggestions(pending, {}), []);
  assert.deepEqual(memorySuggestions(undefined, { userEventId: 'second' }), []);
});

test('answer history opens only an exact ordered set of memory ids and revisions', () => {
  const payload = { memoryCount: 2, memoryIds: ['a', 'b'], memoryRevisions: [3, 1] };
  assert.deepEqual(memoryReceipt(payload), { count: 2, selection: { initialIds: ['a', 'b'], initialRevisions: [3, 1] } });
  assert.equal(memoryReceipt({ memoryCount: 0 }), undefined);
  assert.equal(memoryReceipt({}), undefined);
  for (const patch of [{ memoryRevisions: [1] }, { memoryIds: ['a', ''] }, { memoryRevisions: [1, '2'] }, { memoryIds: undefined }]) {
    assert.deepEqual(memoryReceipt({ ...payload, ...patch }), { count: 2 });
  }
});
