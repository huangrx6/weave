const { AsyncLocalStorage } = require('node:async_hooks');
const { getStudioDatabase } = require('./studio-db.cjs');

// Temporary and project Durable stores can allocate the same numeric ID.
// An extension callback receives only that ID, so retain the invoking store
// across awaits without changing the plugin API or relying on the visible page.
const temporaryCall = new AsyncLocalStorage();

function withTemporaryTool(id, execute) {
  return temporaryCall.run({ id }, execute);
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
  if (row?.archived) return;
  const thread = db.db.prepare('SELECT id, title, workspace FROM weave_team_threads WHERE durable_conversation_id IN (?, ?)').get(String(id), row?.publicId || String(id));
  if (thread) {
    const key = 'thread:' + thread.id;
    return { key, title: thread.title, cwd: thread.workspace, sessionId: key };
  }
  if (row) return { key: 'conversation:' + row.publicId, title: row.title, cwd: row.workspace, sessionId: row.publicId };
}

module.exports = { conversationOwner, withTemporaryTool };
