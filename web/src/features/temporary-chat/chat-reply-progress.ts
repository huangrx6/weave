import type { ChatGroup, ChatGroupMember, ChatMessage, ChatQuote, ContentBlock } from '../../types/chat-types';
import { activeTodoLabel, extractTurnTodo, liveToolPhrase } from '../conversation/tasks/turn-todo.ts';
import { partitionAssistantAttempts } from '../conversation/transcript/turn-content.ts';
import { completedReply, contributionKey, memberLabel } from './group-recipients.ts';
import { addressedReply, canQuote } from './group-quote.ts';
import type { TemporaryState } from './temporary-chat-store';

export type ReplyProgressInput = Pick<TemporaryState, 'messages' | 'group' | 'speaking' | 'choosing' | 'considering' | 'reviewing' | 'waitingIds'> & {
  stopping: boolean;
  replies?: ChatMessage[];
  results: ReadonlyMap<string, ChatMessage>;
  name?: string;
};

export type RoomProgressInfo = {
  group: ChatGroup;
  members: ChatGroupMember[];
  deciding: ChatGroupMember[];
  reviewing?: boolean;
  waiting: ChatGroupMember[];
  speaking: TemporaryState['speaking'];
  stage: (member: ChatGroupMember) => string;
  source: (member: ChatGroupMember) => ChatQuote | undefined;
};

// All chat bubbles share a short label. Reasoning text stays behind its disclosure.
function replyActivity(messages: ChatMessage[], results: ReadonlyMap<string, ChatMessage>) {
  const { activeMessages } = partitionAssistantAttempts(messages);
  let tail: ContentBlock | undefined;
  for (let i = activeMessages.length - 1; i >= 0; i--) {
    const blocks = activeMessages[i].content;
    for (let j = blocks.length - 1; j >= 0; j--) {
      const block = blocks[j];
      if (block.type === 'text' && !block.text.trim()) continue;
      tail ??= block;
      if (block.type === 'toolCall' && block.name !== 'todo' && !results.has(block.id)) return liveToolPhrase(block);
    }
  }
  const task = activeTodoLabel(extractTurnTodo(activeMessages, results, true));
  if (task) return task;
  if (!tail || tail.type === 'thinking') return '正在思考';
  return tail.type === 'text' ? '正在回复' : '正在处理';
}

export function chatReplyProgress(input: ReplyProgressInput, expanded: boolean): {
  label: string;
  subject?: string;
  room?: RoomProgressInfo;
} {
  const { replies, results, stopping, speaking, choosing, messages, group } = input;
  const activity = stopping ? '正在停止回复' : replyActivity(replies ?? [], results);
  if (!group) return { label: activity, subject: stopping || replies ? undefined : input.name };

  // Only show members admitted to the current request, never all eligible speakers.
  let question = messages.length - 1;
  while (question >= 0 && messages[question].role !== 'user') question--;
  const prompt = messages[question];
  const members = prompt?.chatRecipients ?? [];
  const answers = new Map<string, ChatMessage>();
  for (let i = question + 1; prompt && i < messages.length; i++) {
    const row = messages[i];
    if (row.role === 'assistant' && row.chatSpeaker && row.chatRequestId === prompt.chatRequestId) {
      answers.set(contributionKey(row.chatSpeaker), row);
    }
  }
  const active = speaking?.speaker;
  function roster(ids: string[] = []) {
    if (stopping) return [];
    return [...new Set(ids)].flatMap(id => {
      const member = group?.members.find(row => row.id === id && !row.unavailable);
      return member && id !== active?.id ? [member] : [];
    });
  }
  const deciding = active ? [] : roster(input.considering);
  const waiting = roster(input.waitingIds).filter(row => !deciding.includes(row));
  const source = (member: ChatGroupMember): ChatQuote | undefined => {
    const row = answers.get(contributionKey(member));
    if (!row?.chatRequestId || !row.chatSpeaker || !canQuote(row) ||
      !row.content?.some(block => block.type === 'text' && block.text.trim())) return;
    // Navigate to a contribution, without quoting its text into the draft.
    return { requestId: row.chatRequestId, speakerId: row.chatSpeaker.id, speakerName: row.chatSpeaker.name,
      replyIndex: row.chatSpeaker.replyIndex, text: '' };
  };
  const stage = (member: ChatGroupMember) => {
    const answer = answers.get(contributionKey(member));
    if (answer && !answer.streaming && answer.stopReason !== 'toolUse') {
      if (answer.stopReason === 'aborted') return '已停止';
      return completedReply(answer) ? '已回复' : '未完成';
    }
    if (!active || contributionKey(member) !== contributionKey(active)) return stopping ? '已取消' : '等待发言';
    if (stopping) return '正在停止';
    if (active.summary && (activity === '正在思考' || activity === '正在回复')) return '正在汇总结论';
    // The speaker may be answering an earlier post, even across intervening replies.
    const source = answer?.chatSpeaker?.replyToIndex;
    if (!expanded && activity === '正在回复' && source !== undefined && answer && addressedReply(prompt, answer)) {
      return '正在回应 ' + memberLabel(members[source], members);
    }
    return activity;
  };
  const label = stopping ? activity
    : active ? (expanded ? '本轮发言' : stage(active))
    : deciding.length ? (input.reviewing ? '正在独立核对' : '正在考虑接话')
    : choosing && choosing > 1 ? '正在查看是否需要补充'
    : prompt?.chatDiscussion ? '正在选择发言人' : '正在准备回复';
  return {
    label,
    subject: active && !expanded && !stopping ? memberLabel(active, group.members)
      : deciding.length > 2 ? memberLabel(deciding[0], group.members) + ' 等 ' + deciding.length + ' 位成员'
      : deciding.length ? deciding.map(bot => memberLabel(bot, group.members)).join('、') : undefined,
    room: { members, stage, source, speaking, group, deciding, waiting, reviewing: input.reviewing },
  };
}
