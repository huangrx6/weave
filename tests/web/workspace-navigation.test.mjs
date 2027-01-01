import assert from 'node:assert/strict';
import test from 'node:test';
import {
  continueReading, emptyReading, invalidateReading, lastWorkspaceMember, pushReading, restoreWorkspaceLocation,
  saveWorkspaceLocation, validMember,
} from '../../web/src/features/team/workspace-navigation.ts';

const root = { id: 'a', roomId: 'a', workspace: '/same', kind: 'orchestrator' };
const member = { ...root, id: 'b', parentThreadId: 'a', title: '开发者' };
const duplicate = { ...member, id: 'c' };
const saved = { version: 1, rootId: 'a', memberId: 'c', view: 'member' };
const fallback = { ...saved, memberId: 'a' };

test('workspace navigation restores only the recorded member id under the same workspace root', () => {
  const restore = (overrides, roster = [member, duplicate]) =>
    restoreWorkspaceLocation(root, roster, JSON.stringify({ ...saved, ...overrides }));
  assert.deepEqual(restore({}), saved);
  assert.deepEqual(restore({}, [member]), fallback);
  for (const invalid of [{ version: 2 }, { rootId: 'd' }, { memberId: [] }, { view: 'compare' }]) {
    assert.deepEqual(restore(invalid), fallback);
  }
  for (const invalid of [{ roomId: 'd' }, { workspace: '/other' }, { parentThreadId: 'd' }]) {
    assert.deepEqual(restore({}, [{ ...duplicate, ...invalid }]), fallback);
  }
  assert.deepEqual(restoreWorkspaceLocation(root, [member], '{'), fallback);
  assert.equal(validMember(root, duplicate), true);
  assert.deepEqual(restore({ view: 'tasks', text: 'hidden', eventId: 'old' }), { ...saved, view: 'tasks' });
});

test('task board and chat switcher retain the last member independently per space and tolerate storage failures', t => {
  const records = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const storage = { getItem: key => records.get(key), setItem: (key, value) => records.set(key, value) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  const roster = [root, member, duplicate];
  saveWorkspaceLocation('a', 'c', true);
  saveWorkspaceLocation('different', 'b', false);
  assert.equal(lastWorkspaceMember('a', roster), 'c');
  assert.equal(lastWorkspaceMember('a', [root, member]), 'a');
  assert.deepEqual(JSON.parse([...records.values()][0]), { ...saved, view: 'tasks' });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw Error('disabled'); } });
  assert.equal(lastWorkspaceMember('a', roster), 'a');
  assert.doesNotThrow(() => saveWorkspaceLocation('a', 'b', true));
});

test('reading > comparison > source retains identity and drops only invalid layers and their descendants', () => {
  const origin = { rootId: 'a', tab: 'chat', memberId: 'b', eventId: 'turn-17', blockId: 'third', offset: 38 };
  const ref = { roomId: 'a', sourceId: 'one', versionId: '1' };
  const second = { ...ref, sourceId: 'two' };
  const reader = pushReading(emptyReading, { sequence: 1, origin,
    target: { view: 'source', ref } });
  const compare = pushReading(reader, { sequence: 2, origin, target: { view: 'compare', refs: [ref, second] } });
  const source = pushReading(compare, { sequence: 3, origin, target: { view: 'source', ref: second } });
  assert.equal(source.depth, 3);
  assert.deepEqual(invalidateReading(source, 3), compare);
  assert.deepEqual(invalidateReading(source, 2), reader);
  assert.deepEqual(invalidateReading(source, 1), emptyReading);
  assert.equal(invalidateReading(source, 9), source);
  assert.equal(pushReading(reader, { sequence: 5, origin, target: {
    view: 'compare', refs: [ref, { ...second, roomId: 'different' }],
  } }), reader);
  const replaced = pushReading({ ...source, depth: 1 }, { sequence: 6, origin, target: { view: 'source', ref } });
  assert.deepEqual(replaced.entries.map(item => item.sequence), [1, 6]);
  assert.equal(replaced.entries[0].origin.blockId, 'third');
});

test('resume replaces the active version without losing the question it branched from', () => {
  const ref = { roomId: 'a', sourceId: 'answer:q', versionId: 'v1' };
  const origin = { rootId: 'a', tab: 'board', focusId: 'expand' };
  const entry = { sequence: 1, target: { view: 'source', ref }, origin };
  const current = pushReading(pushReading(emptyReading, entry), { ...entry, sequence: 2 });
  const next = { ...ref, versionId: 'v2' };
  const result = continueReading(current, 2, 3, next);
  assert.equal(result.depth, 2);
  assert.deepEqual(result.entries[1], { sequence: 3, origin, target: { view: 'source', ref: next } });
  assert.equal(result.entries[0], entry);
  assert.equal(continueReading(current, 2, 4, { ...next, roomId: 'other' }), current);
  assert.equal(continueReading(result, 2, 4, next), result);
});
