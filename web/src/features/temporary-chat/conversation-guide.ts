import type { ChatMessage } from '../../types/chat-types.ts';
import {
  guideExcerpt, guideQuestion, hasGuideTarget, publicGuideText, type GuideAnchor, type GuideField, type GuideRow, type GuideTarget,
} from '../conversation/outline/guide-model.ts';
import { extractTurnTodo, summarizeTurnTodo } from '../conversation/tasks/turn-todo.ts';
import { textBlocks } from '../conversation/transcript/message-content.ts';
import { groupTranscript, partitionAssistantAttempts } from '../conversation/transcript/turn-content.ts';
import { partitionRoomTraceSteps, type RoomTraceStep } from '../team/room-trace-text.ts';
import { unfinishedGroupTurn } from './group-recipients.ts';
import type { TemporaryState } from './temporary-chat-store.ts';

// A private answer may have several earlier attempts. Quote only its final
// visible answer. Groups instead have one answer per historical speaker.
export function visibleFields(row: GuideRow) {
  const answers = row.fields.filter(field => field.kind === 'answer');
  const fields = row.fields.filter(field => field.kind === 'question');
  return fields.concat(answers.some(field => field.speaker) ? answers : answers.slice(-1))
    .filter(field => field.text.trim());
}

type Input = Pick<TemporaryState, 'messages' | 'busy' | 'error' | 'run'>;
type Phase = 'idle' | 'busy' | 'approval' | 'failed' | 'stopped';
type Address = { row: GuideRow; attempt?: number; speakerIndex?: number };
type Snapshot = {
  row: GuideRow;
  prompt: ChatMessage;
  replies: ChatMessage[];
  todos: [string, ChatMessage | undefined][];
  attempts: string[];
  phase: Phase;
};

function questionText(message: ChatMessage) {
  const text = guideQuestion(textBlocks(message.content));
  if (text) return text;
  const files = (message.textFiles ?? message.attachments)?.map(file => file.name).join('、');
  const images = message.content.filter(block => block.type === 'image').length;
  return publicGuideText(files || (images ? images === 1 ? '图片' : images + ' 张图片' : '附件提问'));
}

function statusOf(latest: ChatMessage | undefined, phase: Phase, excerpt: string) {
  if (phase === 'approval') return '待授权';
  if (phase === 'busy') return latest ? '进行中' : '等待回复';
  if (latest?.stopReason === 'aborted' || /aborted/i.test(latest?.errorMessage ?? '')) return '已停止';
  if (latest?.stopReason === 'error' || latest?.errorMessage) return '失败';
  // The composer can also report unrelated errors (e.g. an invalid image).
  if (phase === 'failed' && (!latest || latest.streaming || latest.stopReason === 'toolUse')) return '失败';
  if (latest?.streaming) return '进行中';
  return excerpt || latest?.content.some(block => block.type === 'image') ? '已回答' : '无正文';
}

// Keep the same final-answer boundary as AssistantTurn. Some providers split
// a <think> marker across text blocks or leave one open across a tool call.
export function publicAnswer(messages: ChatMessage[], live: boolean) {
  const steps: RoomTraceStep[] = [];
  for (const message of messages) for (const block of message.content) {
    const id = String(steps.length);
    if (block.type === 'text') steps.push({ kind: 'text', id, text: block.text });
    if (block.type === 'toolCall') steps.push({ kind: 'tool', id, name: block.name || 'tool' });
    if (block.type === 'thinking' && (live || block.redacted || block.thinking.trim())) {
      steps.push({ kind: 'thinking', id, text: '…' });
    }
  }
  return publicGuideText(partitionRoomTraceSteps(steps, '', { settled: !live }).trailingText);
}

function summarize(id: string, number: number, prompt: ChatMessage, replies: ChatMessage[], phase: Phase,
  results: Map<string, ChatMessage>, ids: WeakMap<ChatMessage, string>) {
  const live = phase === 'busy' || phase === 'approval';
  const question = questionText(prompt);
  const fields: GuideField[] = [{ kind: 'question', eventId: id, text: question }];
  if (prompt.chatRecipients) {
    const answers = replies.map(reply => publicAnswer([reply], !!reply.streaming));
    // Keep one field per reply for quote navigation, including empty turns.
    // Only visible prose contributes a speaker; recipients can go unanswered.
    replies.forEach((reply, index) => {
      const field: GuideField = { kind: 'answer', eventId: ids.get(reply)!, text: answers[index] };
      if (reply.chatSpeaker && field.text.trim()) {
        field.speaker = { id: reply.chatSpeaker.id, name: publicGuideText(reply.chatSpeaker.name) };
      }
      fields.push(field);
    });
    const excerpt = guideExcerpt(answers.filter(Boolean).join(' · '));
    const latest = replies.at(-1);
    let status = statusOf(latest, phase, excerpt);
    // A stop between speakers can leave no assistant record at all. Reuse
    // the retry list so a draft or a duplicate speaker cannot finish a round.
    const pending = !live && unfinishedGroupTurn([prompt, ...replies])?.pending;
    if ((prompt.chatDiscussion || prompt.chatHandoffs) && (prompt.chatDiscussionStopped || phase === 'stopped')) status = '已停止';
    if (pending) {
      if (phase === 'stopped' || latest?.stopReason === 'aborted') status = '已停止';
      else if (latest?.stopReason === 'error' || latest?.stopReason === 'length' || latest?.stopReason === 'toolUse') status = '失败';
      else if (status !== '失败' && status !== '已停止') {
        status = pending.length < prompt.chatRecipients.length ? '部分回复' : '未回复';
      }
    }
    const row: GuideRow = {
      id, number, question, excerpt, fields, status, timestamp: prompt.timestamp && Math.abs(prompt.timestamp),
    };
    return { row, attempts: [] as string[], todos: [] as Snapshot['todos'] };
  }
  const { activeMessages } = partitionAssistantAttempts(replies);
  const active = new Set(activeMessages);
  const latest = activeMessages.at(-1);
  const attempts: string[] = [];
  for (const message of replies) {
    if (active.has(message)) continue;
    const eventId = ids.get(message)!;
    // Only attempts containing a draft have a .assistant-superseded-text node.
    if (!textBlocks(message.content).trim()) continue;
    const text = publicAnswer([message], true);
    attempts.push(text ? eventId : '');
    if (text) fields.push({ kind: 'answer', eventId, text });
  }
  const answer = publicAnswer(activeMessages, live || !!latest?.streaming);
  if (latest) fields.push({ kind: 'answer', eventId: ids.get(latest)!, text: answer });
  const excerpt = guideExcerpt(answer);
  const todo = extractTurnTodo(activeMessages, results, live);
  if (todo && latest) {
    for (const task of summarizeTurnTodo(todo).tasks) {
      fields.push({ kind: 'task', eventId: ids.get(latest)!, text: publicGuideText(task.subject) });
    }
  }
  const row: GuideRow = {
    id, number, question, excerpt, fields, status: statusOf(latest, phase, excerpt),
    timestamp: prompt.timestamp && Math.abs(prompt.timestamp),
  };
  const todos: Snapshot['todos'] = [];
  for (const message of activeMessages) for (const block of message.content) {
    if (block.type === 'toolCall' && block.name === 'todo') todos.push([block.id, results.get(block.id)]);
  }
  return { row, attempts, todos };
}

function messageStamp(message: ChatMessage) {
  if (message.role === 'user' && message.chatRequestId) return 'user:request:' + message.chatRequestId;
  if (message.chatSpeaker && message.chatRequestId) return JSON.stringify([message.chatRequestId, message.chatSpeaker.id, message.chatSpeaker.replyIndex]);
  if (message.sourceIndex != null) return [message.role, 'entry', message.sourceIndex, message.sourceOffset ?? 0].join(':');
  return message.timestamp != null ? message.role + ':' + message.timestamp : '';
}

/** One projector per temporary chat. The store replaces streaming objects by
 * role and timestamp and acknowledges one negative timestamp per send. Neither
 * the text nor the current DOM index is a durable identity. */
export function createTemporaryGuide(scopeKey: string) {
  let sequence = 0;
  const ids = new WeakMap<ChatMessage, string>();
  let previous = new Map<string, Snapshot>();
  let stamps = new Map<string, string>();
  let pending: { run: number; id: string } | undefined;
  let addresses = new Map<string, Address>();

  const anchor: GuideAnchor = (feed, eventId) => {
    const address = addresses.get(eventId);
    if (!address) return null;
    const { row, attempt } = address;
    const prompt = feed.querySelector<HTMLElement>(`[data-temp-outline-id="${row.id}"]`);
    if (!prompt) return null;
    if (eventId === row.id) return prompt;
    let reply = prompt.nextElementSibling;
    for (let i = 0; i < (address.speakerIndex ?? 0) && reply?.matches('.assistant-turn'); i++) reply = reply.nextElementSibling;
    if (!reply?.matches('.assistant-turn')) return null;
    if (attempt !== undefined) return reply.querySelectorAll<HTMLElement>('.assistant-superseded-text')[attempt] ?? null;
    return reply.querySelector<HTMLElement>('.assistant-turn-main');
  };

  function locate(feed: HTMLElement, target: GuideTarget) {
    const address = addresses.get(target.eventId);
    if (target.scopeKey !== scopeKey || !address || !hasGuideTarget([address.row], target)) return null;
    const node = anchor(feed, target.eventId);
    if (!node || target.field !== 'answer' || !target.range || address.attempt !== undefined) return node;
    // The same phrase can occur in an older, collapsed draft. Keep a live
    // answer hit inside the public response that owns the selected event.
    const needle = target.range.text.toLowerCase();
    const replies = [...node.querySelectorAll<HTMLElement>('.assistant-response:not(.is-narration)')];
    return replies.find(reply => reply.textContent?.toLowerCase().includes(needle)) ?? replies[0] ?? node;
  }

  return ({ messages, busy, error, run }: Input, waitingForApproval = false) => {
    const { turns, results } = groupTranscript(messages);
    const current = new Map<string, Snapshot>();
    const nextStamps = new Map<string, string>();
    const tail = turns.at(-1);
    const last = tail?.kind === 'user' ? tail : turns.at(-2);
    const lastUser = last?.kind === 'user' ? last.message : undefined;
    // Ambiguous or absent timestamps can only be matched by object identity.
    const unique = new Map<string, ChatMessage | null>();
    for (const message of messages) {
      if (message.role === 'toolResult') continue;
      const stamp = messageStamp(message);
      if (stamp) unique.set(stamp, unique.has(stamp) ? null : message);
      if (message === lastUser && pending && pending.run === run && !ids.has(message)) ids.set(message, pending.id);
      if (!ids.has(message)) ids.set(message, 'message-' + ++sequence);
    }
    for (const [stamp, message] of unique) {
      if (!message) continue;
      const id = stamps.get(stamp) ?? ids.get(message)!;
      ids.set(message, id);
      nextStamps.set(stamp, id);
    }
    pending = lastUser && (lastUser.timestamp ?? 0) < 0 ? { run, id: ids.get(lastUser)! } : undefined;
    stamps = nextStamps;
    addresses = new Map();
    const rows: GuideRow[] = [];
    for (const [index, turn] of turns.entries()) {
      if (turn.kind !== 'user') continue;
      const prompt = turn.message;
      const id = ids.get(prompt)!;
      const next = turns[index + 1];
      const replies = next?.kind === 'assistant' ? next.messages : [];
      const phase: Phase = prompt !== lastUser ? 'idle' : waitingForApproval ? 'approval' : busy ? 'busy'
        : prompt.chatRecipients && /^(?:本轮)?已停止(?:。|$)/u.test(error) ? 'stopped' : error ? 'failed' : 'idle';
      const cached = previous.get(id);
      const number = rows.length + 1;
      const summary = cached && cached.prompt === prompt && cached.phase === phase &&
        cached.replies.length === replies.length && replies.every((reply, i) => reply === cached.replies[i]) &&
        cached.todos.every(([key, result]) => results.get(key) === result)
        ? cached : summarize(id, number, prompt, replies, phase, results, ids);
      const { attempts, todos } = summary;
      const row = summary.row.number === number ? summary.row : { ...summary.row, number };
      current.set(id, { row, prompt, replies, phase, attempts, todos });
      rows.push(row);
      for (const field of row.fields) addresses.set(field.eventId, { row });
      if (prompt.chatRecipients) replies.forEach((reply, speakerIndex) => {
        addresses.set(ids.get(reply)!, { row, speakerIndex });
      });
      attempts.forEach((eventId, attempt) => { if (eventId) addresses.set(eventId, { row, attempt }); });
    }
    previous = current;
    // The outline stays one row per user question. A group reply gets its own
    // author, reasoning disclosure and answer actions for each member.
    const visibleTurns = turns.flatMap<(typeof turns)[number]>(turn =>
      turn.kind === 'assistant' && turn.messages[0]?.chatSpeaker
        ? turn.messages.map(message => ({ kind: 'assistant' as const, messages: [message] })) : [turn]);
    return { rows, anchor, locate, turns: visibleTurns, results };
  };
}
