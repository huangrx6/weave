import assert from 'node:assert/strict';
import test from 'node:test';
import {
  groupAvatars, groupLabel, moveGroupMember, relatedChats, sameGroup, toggleGroupMember,
} from '../../web/src/features/temporary-chat/chat-group-members.ts';

const group = { revision: 5, members: [
  { id: 'writer', name: '写作助手', avatarId: 'bird' },
  { id: 'reader', name: '编辑' },
] };

test('group selection records reply order, enforces capacity and allows replacing a full roster', () => {
  const first = ['a', 'b', 'z', 'x', 'y', 'c'];
  assert.equal(toggleGroupMember(first, 'd'), first);
  const removed = toggleGroupMember(first, 'b');
  assert.deepEqual(removed, ['a', 'z', 'x', 'y', 'c']);
  assert.deepEqual(toggleGroupMember(removed, 'b'), ['a', 'z', 'x', 'y', 'c', 'b']);
  assert.deepEqual(toggleGroupMember(removed, 'd'), ['a', 'z', 'x', 'y', 'c', 'd']);
});

test('reordering same-name members never exchanges their automatic avatars or overrides a chosen one', () => {
  const members = [{ id: 'a', name: '编辑' }, { id: 'b', name: '编辑' }, ...group.members];
  const faces = groupAvatars(members);
  assert.notEqual(faces.get('a'), faces.get('b'));
  assert.equal(faces.get('writer'), 'bird');
  assert.deepEqual(groupAvatars(members.toReversed()), faces);
  assert.equal(members[0].id, 'a');
});

test('moving a group member keeps the others in order and never mutates the original roster', () => {
  const original = Object.freeze(['a', 'b', 'c', 'd']);
  const forward = moveGroupMember(original, 'a', 2);
  assert.deepEqual(forward, ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveGroupMember(forward, 'a', 0), original);
  assert.deepEqual(moveGroupMember(original, 'b', 3), ['a', 'c', 'd', 'b']);
  for (const index of [0, -1, 4, NaN]) assert.equal(moveGroupMember(original, 'a', index), original);
  assert.equal(moveGroupMember(original, 'missing', 2), original);
});

test('saved groups must never be selected as ordinary chats or private Bot history', () => {
  const history = [
    { id: 'saved-group', group },
    { id: 'ordinary' },
    { id: 'personal', botId: 'writer' },
    { id: 'archive', archived: true, group },
  ];
  assert.deepEqual(relatedChats(history), [history[1]]);
  assert.deepEqual(relatedChats(history, 'writer'), [history[2]]);
  assert.match(groupLabel(group), /写作助手、编辑/);
});

test('related groups match the whole roster by Bot identity, preserving order and archived records', () => {
  const [writer, reader] = group.members;
  const other = { ...reader, id: 'different-reader' };
  const history = [
    { id: 'ordinary' },
    { id: 'personal', botId: writer.id },
    { id: 'reordered', group: { revision: 2, members: [reader, { ...writer, name: '周报助手' }] } },
    { id: 'same-names', group: { members: [writer, other] } },
    { id: 'extra', group: { members: [writer, reader, other] } },
    { id: 'partial', group: { members: [reader] } },
    { id: 'duplicate', group: { members: [writer, writer] } },
    { id: 'archive', archived: true, group: { members: [{ ...writer, unavailable: '已停用' }, reader] } },
    { id: 'active', group },
  ];
  const related = relatedChats(history, undefined, group);
  assert.deepEqual(related.map(item => item.id), ['reordered', 'archive', 'active']);
  assert.equal(related[1].archived, true);
  assert.equal(related[0].group.members[0].id, 'reader');
});

test('membership projection detects a live profile change without resetting identical rosters', () => {
  assert.ok(sameGroup(group, structuredClone(group)));
  assert.ok(sameGroup(undefined, undefined));
  assert.equal(sameGroup(group, undefined), false);
  assert.equal(sameGroup(group, { ...group, revision: 6 }), false);
  for (const patch of [{ name: '新名字' }, { id: 'another' }, { avatarId: 'star' }, { unavailable: '已删除' }]) {
    const newer = structuredClone(group);
    Object.assign(newer.members[0], patch);
    assert.equal(sameGroup(group, newer), false);
    if (patch.unavailable) assert.match(groupLabel(newer), /写作助手（不可用）/);
  }
  assert.equal(sameGroup(group, { ...group, members: group.members.slice().reverse() }), false);
});
