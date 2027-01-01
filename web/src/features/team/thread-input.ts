import type { TeamParticipants } from './member-identity';
import type { TeamThread, TeamThreadEvent } from '../../types/team';

function assignmentText(task: string, criteria: string) {
  if (!criteria || task.endsWith(criteria)) return { text: task };
  const text = [task, '验收要求\n' + criteria].filter(Boolean).join('\n\n');
  return { text, requirements: task ? { task, criteria } : undefined };
}

// Planned workers receive the assignment as metadata. Some other entry
// points also persisted it as a real message with images and references.
export function assignmentInput(thread: TeamThread, first?: TeamThreadEvent) {
  // A room member is reused. Its live criteria never describe the whole chat.
  if (thread.roomId) return;
  const task = thread.description?.trim() || '';
  const criteria = thread.acceptanceCriteria?.trim() || '';
  if (!task && !criteria) return;
  const input = assignmentText(task, criteria);
  const matches = first?.kind === 'user_message' && (first.content.trim() === input.text ||
    (!!task && first.content.trim() === task));
  return { ...input, messageId: matches ? first.id : undefined };
}

export type ThreadSender = {
  name: string;
  engineId?: string;
  avatarId?: string;
  kind?: 'user' | 'automation';
};

// A follow-up or a reply to a decision can carry the same roomTaskId. Only
// the dispatch owns the acceptance criteria, even when a member has many jobs.
export function roomAssignmentInput(thread: TeamThread, event: TeamThreadEvent, people: TeamParticipants) {
  if (!thread.roomId || thread.kind !== 'worker' || thread.parentThreadId !== thread.roomId
    || event.kind !== 'user_message' || event.threadId !== thread.id) return;
  const { roomTaskId, roomAssignment } = event.payload;
  if (typeof roomTaskId !== 'string' || !roomTaskId || !roomAssignment || typeof roomAssignment !== 'object'
    || !('acceptanceCriteria' in roomAssignment) || typeof roomAssignment.acceptanceCriteria !== 'string') return;
  return {
    // Approved remote text already contains its criteria and handoff note.
    ...assignmentText(event.content, thread.executionHostId && thread.executionHostId !== 'local'
      ? '' : roomAssignment.acceptanceCriteria.trim()),
    sender: people.get(thread.parentThreadId) ?? { name: '项目经理' },
  };
}

export function userSender(event: TeamThreadEvent): ThreadSender {
  return event.payload.automation ? { name: '自动任务', kind: 'automation' } : { name: '你', kind: 'user' };
}

// Only the peer tool's event identifies another sender. A quoted round or
// a string looking like a peer header inside a user message is still human.
export function peerInput(event: TeamThreadEvent, people: TeamParticipants) {
  const { kind, fromThreadId } = event.payload;
  if (event.kind !== 'system_notice' || kind !== 'peer_question' ||
    typeof fromThreadId !== 'string' || !fromThreadId) return;
  const header = event.content.match(/^\[来自线程 #(\d+)「.+?」的窄问答\]\s*/u);
  const sender = people.get(fromThreadId) || { name: header ? '成员 #' + header[1] : '团队成员' };
  return { sender, text: header ? event.content.slice(header[0].length) : event.content };
}
