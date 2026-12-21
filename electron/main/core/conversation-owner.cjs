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

function bindThreadExecution(sessionId, threadId, answerEventId) {
  const binding = { threadId, answerEventId };
  executing.set(sessionId, binding);
  return () => {
    if (executing.get(sessionId) === binding) executing.delete(sessionId);
  };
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

module.exports = { conversationOwner, withTemporaryTool, bindThreadExecution, threadBinding };
