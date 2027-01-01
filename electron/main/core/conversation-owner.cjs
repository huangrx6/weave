const { AsyncLocalStorage } = require('node:async_hooks');
const { getStudioDatabase } = require('./studio-db.cjs');

// Temporary and project Durable stores can allocate the same numeric ID.
// An extension callback receives only that ID, so retain the invoking store
// across awaits without changing the plugin API or relying on the visible page.
const temporaryCall = new AsyncLocalStorage();

function withTemporaryTool(id, execute) {
  return temporaryCall.run({ id }, execute);
}

// A thread has one persisted resume target but several branches can be running.
// Keep the issuer of each live submission until that adapter invocation ends.
const executing = new Map();

function bindThreadExecution(sessionId, threadId, answerEventId, background) {
  const binding = { threadId, answerEventId, background };
  executing.set(sessionId, binding);
  return () => {
    if (executing.get(sessionId) === binding) executing.delete(sessionId);
  };
}

// A persisted resume target or a child's approval owner is not a grant to
// leave commands running. Require the exact live local adapter invocation.
function backgroundOwner(conversationId, cwd) {
  if (temporaryCall.getStore() || !cwd) return;
  const row = getStudioDatabase().getConversation(String(conversationId));
  if (!row || String(row.id) !== String(conversationId) || row.workspace !== cwd) return;
  const live = executing.get(row.publicId);
  if (live?.background?.cwd !== cwd || live.background.signal.aborted) return;
  return { threadId: live.threadId, roomId: live.background.roomId };
}

function threadBinding(id, row = getStudioDatabase().getConversation(String(id))) {
  const db = getStudioDatabase().db;
  const publicId = row?.publicId || String(id);
  const active = executing.get(publicId);
  const thread = active
    ? db.prepare('SELECT id, title, workspace FROM weave_team_threads WHERE id = ?').get(active.threadId)
    : db.prepare(`SELECT id, title, workspace FROM weave_team_threads
        WHERE durable_conversation_id <> '' AND durable_conversation_id IN (?, ?)`).get(String(id), publicId);
  if (thread) return { ...thread, answerEventId: active?.answerEventId };
}

// Presentation only. A nested agent can have a Durable parent without a Studio
// session. Follow exact owner links to the nearest registered conversation,
// without granting the child access to the parent's tools or permission rules.
function approvalThreadBinding(id) {
  const studio = getStudioDatabase();
  const row = studio.getConversation(String(id));
  const direct = threadBinding(id, row || null);
  if (direct || row || !/^[1-9]\d*$/.test(String(id)) || !studio.hasDurableConversations()) return direct;
  const parent = studio.db.prepare(`
    SELECT p.id, c.id AS studioId, c.public_id AS publicId
    FROM weave_durable_conversations child
    JOIN weave_durable_conversations p ON p.id = child.owner_conversation_id
    LEFT JOIN weave_conversations c ON c.id = CAST(p.id AS TEXT)
    WHERE child.id = ?
  `);
  let current = Number(id);
  const visited = new Set();
  while (Number.isSafeInteger(current) && current > 0 && !visited.has(current) && visited.size < 16) {
    visited.add(current);
    const next = parent.get(current);
    if (!next) return;
    if (next.studioId != null) return threadBinding(next.id, next);
    current = next.id;
  }
}

// Some tools request a second, application-specific approval from execute().
// Its store is carried by withTemporaryTool even when the payload only has an ID.
function approvalOwner(sessionId, temporaryConversationId) {
  if (temporaryConversationId != null || temporaryCall.getStore()) {
    const id = temporaryConversationId ?? sessionId;
    if (id != null && /^[1-9]\d*$/.test(String(id))) return conversationOwner(id, true);
    return;
  }
  if (!sessionId) return;
  const thread = approvalThreadBinding(sessionId);
  if (thread) return {
    key: 'thread:' + thread.id,
    title: thread.title,
    cwd: thread.workspace,
    ...(thread.answerEventId && { answerEventId: thread.answerEventId }),
  };
}

function conversationOwner(id, temporary = Boolean(temporaryCall.getStore())) {
  const db = getStudioDatabase();
  if (temporary) {
    const call = temporaryCall.getStore();
    if (call && String(call.id) !== String(id)) return;
    const row = db.db.prepare('SELECT id, title FROM weave_temporary_chats WHERE durable_id = ? AND archived = 0').get(id);
    if (row) return { key: 'temporary:' + row.id, title: row.title };
    return;
  }
  const row = db.getConversation(String(id));
  // Managed executions are hidden from the chat list. Resolve their owning
  // thread before interpreting archived as a standalone chat's lifecycle.
  const thread = threadBinding(id, row);
  if (thread) {
    const key = 'thread:' + thread.id;
    return { key, title: thread.title, cwd: thread.workspace, sessionId: key };
  }
  if (row && !row.archived) return { key: 'conversation:' + row.publicId, title: row.title, cwd: row.workspace, sessionId: row.publicId };
}

module.exports = { conversationOwner, withTemporaryTool, bindThreadExecution, threadBinding, approvalOwner, backgroundOwner };
