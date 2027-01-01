import type { ChatGroup, ChatGroupMember, ChatMessage, ComposerMentionOption } from '../../types/chat-types';
import { composerMenuAt, type ComposerMenuState } from '../conversation/composer/composer-menu.ts';

export function availableMembers(group: ChatGroup) {
  return group.members.filter(member => !member.unavailable);
}

// Without an address these are candidates, not a list of required replies.
// An explicit empty selection always blocks sending.
export function recipients(group: ChatGroup, ids?: string[]) {
  const available = availableMembers(group);
  if (!ids) return available;
  const chosen: ChatGroupMember[] = [];
  for (const id of ids) {
    const member = available.find(item => item.id === id);
    if (!member || chosen.includes(member)) return [];
    chosen.push(member);
  }
  return chosen;
}

export function toggleRecipient(ids: string[] | undefined, id: string) {
  if (!ids?.includes(id)) return [...(ids ?? []), id];
  // Clearing the last chip must not silently expand a retry to everyone.
  return ids.filter(item => item !== id);
}

// Keep the shortcut last so Enter on a bare @ selects one person. A real
// member called 所有人 (including one who became unavailable) owns the name.
const everyone = { id: '', name: '所有人' };
function mentionCandidates(group: ChatGroup): ChatGroupMember[] {
  return !availableMembers(group).length || group.members.some(member => member.name === everyone.name)
    ? group.members : [...group.members, everyone];
}

export function mentionIds(group: ChatGroup, id: string) {
  return id === everyone.id ? availableMembers(group).map(member => member.id) : [id];
}

// Chinese input methods can produce an ideographic space. Normalise it
// only for name comparisons, preserving message text and caret offsets.
const nameKey = (value: string) => value.replaceAll('\u3000', ' ');

export function groupMentionAt(value: string, caret: number, group?: ChatGroup): ComposerMenuState | null {
  const match = composerMenuAt(value.replaceAll('＠', '@'), caret, null, { kinds: ['file'] });
  if (match) return { ...match, kind: 'agent' };
  // Keep the candidate menu open while completing a multi-word name.
  const before = nameKey(value.slice(0, caret).trimStart());
  if (group && /^[@＠]/u.test(before) && group.members.some(member =>
    nameKey(memberLabel(member, group.members)).startsWith(before.slice(1)))) {
    return { kind: 'agent', start: caret - before.length, end: caret, query: before.slice(1) };
  }
  return null;
}

// A resolved leading mention is already a chip. Anything still in the
// editor at that position needs a choice, including a pasted duplicate
// name or a deleted member. Never silently switch the turn to "everyone".
export function leadingMention(value: string) {
  return value.trimStart().match(/^[@＠][^\s，,：:、]*(?:[ \t\u3000]+·[ \t\u3000]+[^\s，,：:、]+)*/u)?.[0];
}

export function unresolvedMention(draft: string, literalMention?: string) {
  const token = leadingMention(draft);
  return token === literalMention ? undefined : token;
}

// A typed or pasted address can include spaces. Only consume complete, unambiguous
// names at the beginning of the draft, never a quote or an email in the body.
export function leadingRecipients(group: ChatGroup, value: string, caret: number) {
  let rest = value.trimStart();
  if (!/^[@＠]/u.test(rest)) return;
  // Include duplicate bare names as ambiguous matches so they cannot fall
  // back to another member whose name happens to be a shorter prefix.
  const labels = mentionCandidates(group).flatMap(member => {
    const label = nameKey(memberLabel(member, group.members));
    const name = nameKey(member.name);
    return label === name ? [{ member, label }] : [{ member, label }, { member, label: name }];
  });
  const ids = new Set<string>();
  while (/^[@＠]/u.test(rest)) {
    // At "@周报助手 " and "@周报助手 2" it is still too early to choose "周报助手".
    const body = nameKey(rest.slice(1));
    if (labels.some(({ label }) => label.startsWith(body))) break;
    const matches = labels
      .filter(({ label }) => body.startsWith(label) && /^[\s，,：:、]/u.test(body.slice(label.length)))
      .sort((a, b) => b.label.length - a.label.length);
    const [match, other] = matches;
    if (!match || match.member.unavailable || match.label === other?.label) break;
    // A suffix may distinguish another member who has since left the group.
    if (/^[ \t]+·(?:[ \t]|$)/u.test(body.slice(match.label.length))) break;
    const next = rest.slice(match.label.length + 1).replace(/^[\s，,：:、]+/u, '');
    if (value.length - next.length > caret) break;
    for (const id of mentionIds(group, match.member.id)) ids.add(id);
    rest = next;
  }
  if (ids.size) return { ids: [...ids], text: rest, caret: caret - value.length + rest.length };
}

export function contributionKey(member: ChatGroupMember) {
  return JSON.stringify([member.id, member.replyIndex]);
}

// Historical messages may omit stopReason. An explicit interruption or a
// tool step never completes a contribution, even if some text was shown.
export function completedReply(message: ChatMessage) {
  return message.role === 'assistant' && !message.streaming && !message.errorMessage &&
    (message.stopReason === undefined || message.stopReason === 'stop');
}

export function unfinishedGroupTurn(messages: ChatMessage[]) {
  let start = messages.length - 1;
  while (start >= 0 && messages[start].role !== 'user') start--;
  const question = messages[start];
  if (!question?.chatRecipients?.length) return;
  const answered = new Set<string>();
  for (let i = start + 1; i < messages.length; i++) {
    const message = messages[i];
    if (message.chatRequestId !== question.chatRequestId || !message.chatSpeaker || message.role !== 'assistant') continue;
    const key = contributionKey(message.chatSpeaker);
    if (completedReply(message)) answered.add(key);
    else answered.delete(key);
  }
  const pending = question.chatRecipients.filter(member => !answered.has(contributionKey(member)));
  return pending.length ? { question, pending } : undefined;
}

export function memberLabel(member: ChatGroupMember, members: ChatGroupMember[]) {
  return members.some(row => row.id !== member.id && row.name === member.name)
    ? member.name + ' · ' + member.id.slice(-6) : member.name;
}

export function groupMentions(group: ChatGroup, query: string, ids?: string[]): ComposerMentionOption[] {
  const needle = nameKey(query).trim().toLocaleLowerCase();
  return mentionCandidates(group)
    .filter(member => !member.unavailable && nameKey(memberLabel(member, group.members)).toLocaleLowerCase().includes(needle))
    .map(member => ({
      type: 'agent', id: member.id, name: memberLabel(member, group.members), avatarId: member.avatarId ?? '',
      description: member === everyone ? '请所有可用成员回复'
        : ids?.includes(member.id) ? '已点名' : ids?.length ? '也请这位成员回复' : '请这位成员先回复',
    }));
}
