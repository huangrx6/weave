import type { ChatMessage, ChatQuote } from '../../types/chat-types';
import { guideFieldText, guideQuestion, guideTarget, type GuideRow } from '../conversation/outline/guide-model.ts';
import { guideMarkdownText } from '../conversation/outline/guide-markdown.ts';
import { textBlocks } from '../conversation/transcript/message-content.ts';
import { completedReply, contributionKey } from './group-recipients.ts';
import { publicAnswer } from './conversation-guide.ts';

const limit = 2000;

export function canQuote(message: ChatMessage) {
  if (!message.chatRequestId || (message.timestamp ?? 0) < 0) return false;
  if (message.role === 'user') return !!message.chatRecipients?.length;
  return !!message.chatSpeaker && completedReply(message);
}

// Recover a continuous source slice when a selection crosses Markdown emphasis.
// Never join arbitrary fragments or guess the text hidden behind a link.
function selectedSource(source: string, selected: string, markdown: boolean) {
  if (source.includes(selected)) return selected;
  const needle = selected.replace(/\s+/gu, ' ');
  const offsets: number[] = [];
  const visible = source.replace(markdown ? /\s+|\*+|_+|~{2}|\x60+|[^]/gu : /\s+|[^]/gu, (part, offset) => {
    if (markdown && /^(?:\*+|_+|~{2}|\x60+)$/u.test(part)) return '';
    const word = /^\s/u.test(part) ? ' ' : part;
    for (let i = 0; i < word.length; i++) offsets.push(offset + i);
    return word;
  });
  const start = visible.indexOf(needle);
  return start < 0 ? '' : source.slice(offsets[start], offsets[start + needle.length - 1] + 1);
}

export function quoteOf(message: ChatMessage, selection?: string) {
  if (!canQuote(message)) return;
  const raw = textBlocks(message.content);
  const speaker = message.chatSpeaker;
  const body = speaker ? publicAnswer([message], false) : guideQuestion(raw);
  const selected = selection?.trim();
  const source = selected ? selectedSource(body, selected, !!speaker) : body.trim();
  if (!source || !raw.includes(source)) return;
  // Bound by code points, without splitting emoji or allocating a large array for a long answer.
  let end = 0;
  for (let count = 0; count < limit && end < source.length; count++) {
    end += source.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  const quote: ChatQuote = { requestId: message.chatRequestId!, text: source.slice(0, end).trimEnd(),
    ...(speaker && { speakerId: speaker.id, speakerName: speaker.name, ...(speaker.replyIndex && { replyIndex: speaker.replyIndex }) }) };
  return { quote, truncated: end < source.length };
}

// Locate the actual answer within the original turn. A later roster or a
// repeated display name cannot identify which member wrote the quoted text.
export function quoteTarget(scopeKey: string, quote: ChatQuote, messages: ChatMessage[], rows: GuideRow[]) {
  let question = -1;
  let answer = 0;
  for (const message of messages) {
    if (message.role === 'user') { question++; answer = 0; }
    else if (message.role === 'assistant') answer++;
    else continue;
    if (message.chatRequestId !== quote.requestId || message.chatSpeaker?.id !== quote.speakerId ||
      message.chatSpeaker?.replyIndex !== quote.replyIndex) continue;
    // Tool steps and interrupted attempts can share the final speaker's identity.
    if (quote.speakerId && !completedReply(message)) continue;
    const row = rows[question];
    const field = row?.fields[answer];
    if (!field || field.kind !== (quote.speakerId ? 'answer' : 'question')) return;
    // The stored quote retains its exact original source for the model. The
    // highlight lives in rendered text, including for pre-existing quotes.
    const visible = guideFieldText(field);
    const text = quote.speakerId && !visible.includes(quote.text) ? guideMarkdownText(quote.text) : quote.text;
    const start = text ? visible.indexOf(text) : -1;
    return guideTarget(scopeKey, { row, field, range: start < 0 ? undefined
      : { start, end: start + text.length, text } });
  }
}

// Resolve only explicit, earlier addresses against this question's frozen
// recipients. Never infer a link by re-parsing mentions or matching names.
export function addressedReply(question: ChatMessage | undefined, answer: ChatMessage) {
  const speaker = answer.chatSpeaker;
  const source = speaker?.replyToIndex;
  const roster = question?.chatRecipients;
  if (!speaker || source == null || !Number.isInteger(source) || source < 0 || !roster ||
      !question?.chatRequestId || question.chatRequestId !== answer.chatRequestId) return;
  const author = roster[source];
  if (!author || author.id === speaker.id ||
      roster.findIndex(row => contributionKey(row) === contributionKey(speaker)) <= source) return;
  return { requestId: question.chatRequestId, speakerId: author.id, speakerName: author.name,
    replyIndex: author.replyIndex, text: '' };
}
