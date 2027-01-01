'use strict';

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { chats, forgetOwner } = require('./chat-sessions.cjs');

function chatBotInUse(botId) {
  return [...chats.values()].some(entry => entry.compactBotIds?.includes(botId) || entry.turn?.botId === botId || entry.turn?.groupBotIds?.includes(botId) || entry.turn?.group?.peers?.some(member => member.id === botId));
}

function chatBotCounts(botId) {
  const db = getStudioDatabase().db;
  return {
    chats: db.prepare('SELECT count(*) AS n FROM weave_temporary_chats WHERE bot_id=?').get(botId).n,
    memories: db.prepare("SELECT count(*) AS n FROM weave_chat_memories WHERE bot_id=? AND status='active'").get(botId).n,
  };
}

function detachChatBot(botId, { deleteChats = false } = {}) {
  if (typeof botId !== 'string' || !botId) throw new Error('Bot 标识无效');
  if (chatBotInUse(botId)) throw new Error('这个 Bot 正在回复，请先停止或等待回复结束');
  const studio = getStudioDatabase();
  const db = studio.db;
  const remove = () => {
    require('./chat-groups.cjs').detachGroupMember(studio, botId);
    const rows = db.prepare('SELECT id, durable_id AS durableId FROM weave_temporary_chats WHERE bot_id=?').all(botId);
    db.prepare('DELETE FROM weave_chat_memory_settings WHERE bot_id=?').run(botId);
    db.prepare(`DELETE FROM weave_chat_memory_receipts WHERE chat_id IN
      (SELECT id FROM weave_temporary_chats WHERE bot_id=?)`).run(botId);
    if (deleteChats === true) {
      for (const { id } of rows) studio.deleteTemporaryChat(id);
    } else {
      db.prepare('UPDATE weave_temporary_chats SET bot_missing=1 WHERE bot_id=?').run(botId);
    }
    // The parent role deletion can still roll back (for example a stale
    // editor revision). Release handles only after its transaction commits.
    if (rows.length) queueMicrotask(() => {
      if (!db.isOpen) return;
      for (const { id, durableId } of rows) {
        const saved = studio.getTemporaryChat(id);
        if (saved && !saved.botMissing) continue;
        const entry = chats.get(id);
        if (entry) void require('./temporary-chat.cjs').closeTemporary(entry.owner, id);
        if (!saved) forgetOwner(id, durableId);
      }
    });
  };
  return db.isTransaction ? remove() : studio.transaction(remove);
}

// Temporary chats have a separate Durable store. Never resolve their numeric
// IDs in the project runtime, even when both stores have the same local ID.
function chatMetricsSnapshot(chatId) {
  const entry = chats.get(chatId);
  if (!entry?.conversation) return;
  const live = entry.runtime.metrics.liveSessionSnapshot(String(entry.conversation.id));
  if (live) return { ...live, running: Boolean(entry.pending || entry.compression) };
}

module.exports = { chatBotCounts, chatBotInUse, detachChatBot, chatMetricsSnapshot };
