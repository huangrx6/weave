import type { TeamThread, TeamThreadDetail } from '../../types/team';
import { readableComposerReferences } from '../conversation/composer/references.ts';
import { answerParts, statusNames } from './round-index.ts';
import { answerStatus } from './thread-rounds.ts';
import { peerInput, roomAssignmentInput, userSender } from './thread-input.ts';
import type { TeamParticipants } from './member-identity';

// History is a reader. In particular, don't replay the live transcript's
// confirmations, role memory controls, tool output or local file links.
export function removedMemberMessages(member: TeamThread, detail: TeamThreadDetail | null, people: TeamParticipants) {
  const thread = detail?.thread;
  if (!detail || !thread || !member.roomId || thread.id !== member.id || thread.roomId !== member.roomId ||
    thread.parentThreadId !== member.roomId || thread.workspace !== member.workspace ||
    thread.internalSubstate !== 'removed' || thread.displayState !== 'settled') {
    throw new Error('该成员的历史对话不可用。');
  }
  const name = people.get(member.id)?.name || member.title;
  const messages: { id: string; author: string; time: number; text: string; answer: boolean }[] = [];
  for (const event of detail.events) {
    if (event.threadId !== member.id) continue;
    const base = { id: event.id, time: event.createdAt };
    if (event.kind === 'agent_turn') {
      const text = answerParts(event).trailingText;
      messages.push({ ...base, author: name, text: text || statusNames[answerStatus(event, text)], answer: true });
      continue;
    }
    const input = roomAssignmentInput(thread, event, people) ?? peerInput(event, people);
    if (!input && event.kind !== 'user_message') continue;
    const text = readableComposerReferences(input?.text ?? event.content);
    messages.push({ ...base, author: (input?.sender ?? userSender(event)).name, text: text || '附件消息', answer: false });
  }
  return messages;
}
