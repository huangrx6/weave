import { resolveRosterAvatars } from '../subagents/porcelain-avatars.ts';
import type { ChatGroup, ChatGroupMember, TemporaryChatSummary } from '../../types/chat-types';

export const groupLimit = 6;

// Assign colliding automatic avatars by identity, independently of speaking order.
export function groupAvatars(members: Pick<ChatGroupMember, 'id' | 'name' | 'avatarId'>[]) {
  const sorted = members.slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const faces = resolveRosterAvatars(sorted);
  return new Map(sorted.map((member, index) => [member.id, faces[index]]));
}

export function toggleGroupMember(ids: string[], id: string) {
  if (ids.includes(id)) return ids.filter(item => item !== id);
  return ids.length < groupLimit ? [...ids, id] : ids;
}

export function moveGroupMember(ids: string[], id: string, to: number) {
  const from = ids.indexOf(id);
  if (from < 0 || from === to || !Number.isInteger(to) || to < 0 || to >= ids.length) return ids;
  const next = ids.slice();
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

export function sameGroup(a?: ChatGroup, b?: ChatGroup) {
  if (!a || !b) return a === b;
  return a.revision === b.revision && a.members.length === b.members.length &&
    a.members.every((member, i) => {
      const next = b.members[i];
      return member.id === next.id && member.name === next.name && member.avatarId === next.avatarId
        && member.unavailable === next.unavailable;
    });
}

export function groupLabel(group: ChatGroup) {
  return '房间 · ' + group.members.map(member => member.name + (member.unavailable ? '（不可用）' : '')).join('、');
}

export function relatedChats(history: TemporaryChatSummary[], botId?: string, group?: ChatGroup) {
  if (!group) return history.filter(item => !item.group && item.botId === botId);
  return history.filter(item => {
    const members = item.group?.members;
    return members?.length === group.members.length &&
      group.members.every(({ id }) => members.some(member => member.id === id));
  });
}
