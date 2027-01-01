import type { ChatMessage } from '../../types/chat-types';
import { guideMarkdownText } from '../conversation/outline/guide-markdown.ts';
import { completedReply, contributionKey } from './group-recipients.ts';
import { quoteOf } from './group-quote.ts';

// Only build a preview while the menu is open. Never persist a guessed title
// or expose the raw decision, unfinished output or intermediate tool text.
export function roomWorkLabel({ title, reply, state, position }: ReturnType<typeof roomWork>[number]) {
  if (title !== '协作任务') return title;
  const answer = state === '已回复' && reply && quoteOf(reply);
  if (answer && !answer.truncated) {
    const prose = guideMarkdownText(answer.quote.text).replace(/\s+/gu, ' ').trim();
    const chars = Array.from(prose);
    if (chars.length) return '「' + chars.slice(0, 24).join('') + (chars.length > 24 ? '…' : '') + '」';
  }
  return '本轮第 ' + position + ' 条回复';
}

// A task is a Durable admission, not an @ or an inference from rendered text.
// The reply is evidence of a report, not proof that a deliverable was accepted.
export function roomWork(messages: ChatMessage[], busy: boolean) {
  let start = messages.length - 1;
  while (start >= 0 && messages[start].role !== 'user') start--;
  const question = messages[start];
  if (!question?.chatRequestId || !question.chatRecipients?.some(member => member.work)) return [];
  const replies = new Map<string, ChatMessage>();
  for (let i = start + 1; i < messages.length; i++) {
    const row = messages[i];
    if (row.role === 'assistant' && row.chatRequestId === question.chatRequestId && row.chatSpeaker) replies.set(contributionKey(row.chatSpeaker), row);
  }
  return question.chatRecipients.flatMap((member, index) => {
    if (!member.work) return [];
    const key = contributionKey(member);
    const reply = replies.get(key);
    const state = !reply || reply.streaming ? busy ? '进行中' : '未完成'
      : completedReply(reply) ? '已回复' : '未完成';
    return [{ key, member, title: member.work.title, from: member.work.from, position: index + 1, state, reply, requestId: question.chatRequestId! }];
  });
}
