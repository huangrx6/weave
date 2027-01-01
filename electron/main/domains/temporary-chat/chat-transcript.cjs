'use strict';

const { serializeMessage } = require('../../core/serialize.cjs');
const groupTurn = require('./group-turn.cjs');

// Reconstruct the visible question while respecting hidden
// speaker handoffs and answer replacement after a provider retries.
function entryMessages(record, cursor) {
  groupTurn.observe(cursor, record);
  if (!['pi.user', 'studio.user', 'pi.assistant', 'pi.tool-result'].includes(record.kind)) return [];
  const displayText = record.data && typeof record.data === 'object' && typeof record.data.displayText === 'string'
    ? record.data.displayText
    : null;
  return (record.model || [])
    .map((raw) => {
      const message = serializeMessage(raw);
      if (!message) return null;
      if (message.role === 'user' && displayText !== null) {
        // Attachment-like text in a user file must not create file links.
        delete message.attachments;
        const images = Array.isArray(message.content)
          ? message.content.filter((block) => block?.type === 'image')
          : [];
        return {
          ...message,
          ...(record.data.requestId && { chatRequestId: record.data.requestId }),
          ...(record.data.chatRecipients && { chatRecipients: cursor.discussion || record.data.chatRecipients }),
          ...(record.data.chatDiscussion && { chatDiscussion: true }),
          ...(record.data.chatHandoffs && { chatHandoffs: true }),
          ...(record.data.chatQuote && { chatQuote: record.data.chatQuote }),
          ...(record.data.textFiles && { textFiles: record.data.textFiles }),
          content: [
            ...(displayText ? [{ type: 'text', text: displayText }] : []),
            ...images,
          ],
        };
      }
      return groupTurn.project(cursor, message);
    })
    .filter(Boolean);
}

function appendMessage(messages, message) {
  const tail = messages.at(-1);
  if (message.chatSpeaker && tail?.chatSpeaker?.id === message.chatSpeaker.id
    && tail.chatRequestId === message.chatRequestId && tail.chatSpeaker.replyIndex === message.chatSpeaker.replyIndex) messages.pop();
  messages.push(message);
}

// Use only complete public exchanges for short follow-ups such as "再改短一点".
// In particular, do not read model inputs containing expanded attachments.
async function recentGroupHistory({ conversation, runtime }) {
  const page = await conversation.entries({ order: 'descending' }, 24, undefined, runtime.context);
  const cursor = {};
  const rounds = [];
  for (const record of page.items.slice().reverse()) {
    if (record.kind === 'studio.user') rounds.push([]);
    if (!rounds.length) continue;
    for (const message of entryMessages(record, cursor)) appendMessage(rounds.at(-1), message);
  }
  return recentExchanges(rounds);
}

// Keep the actual user constraint next to the last successful contribution.
// A busy round must not push both user messages out of the four-row window.
function recentExchanges(rounds) {
  const recent = [];
  for (const round of rounds.slice().reverse()) {
    const question = round.find(row => row.role === 'user');
    const answer = round.findLast(row => row.chatSpeaker && row.role === 'assistant' && !row.errorMessage
      && !['error', 'aborted', 'length', 'toolUse'].includes(row.stopReason));
    if (!question || !answer) continue;
    recent.unshift(...[question, answer].map(message => ({
      role: message.role, name: message.chatSpeaker?.name || '用户',
      // Match the previous speaker locally across renames and duplicate
      // display names. The selector receives only the public name and text.
      ...(message.chatSpeaker?.id && { speakerId: message.chatSpeaker.id }),
      text: message.content.filter(block => block.type === 'text').map(block => block.text).join(''),
    })));
    if (recent.length === 4) break;
  }
  return recent.filter(item => item.text);
}

module.exports = { entryMessages, appendMessage, recentGroupHistory, recentExchanges };
