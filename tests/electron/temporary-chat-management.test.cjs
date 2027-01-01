const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-temp-chat-mgmt-'));
process.env.PI_STUDIO_USER_DATA = tmpDir;
process.env.PI_STUDIO_DB = path.join(tmpDir, 'studio.sqlite');

const { DatabaseSync } = require('node:sqlite');
const { StudioDatabase, closeStudioDatabase, getStudioDatabase, SCHEMA_VERSION } = require('../../electron/main/core/studio-db.cjs');
const { setWindow } = require('../../electron/main/core/state.cjs');
const {
  renameTemporaryChat,
  setTemporaryChatArchived,
  setTemporaryChatPinned,
  deleteTemporaryChat,
  temporaryHistory,
} = require('../../electron/main/domains/temporary-chat/temporary-chat.cjs');

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('temporary chats support manual rename, archive/unarchive, and full delete with durable cleanup', async () => {
  const db = getStudioDatabase();
  db.createTemporaryChat({
    id: 'temp-1',
    durableId: 101,
    title: '初始提问标题',
    titleSource: 'auto-pending',
    modelRef: 'openai/gpt-4o',
    thinkingLevel: 'medium',
    hasImages: false,
  });
  db.createTemporaryChat({
    id: 'temp-2',
    durableId: 102,
    title: '第二段临时对话',
    titleSource: 'auto',
    modelRef: 'openai/gpt-4o',
    thinkingLevel: 'off',
    hasImages: false,
  });

  // Simulate pi_temporary_* durable tables to verify cleanup on delete.
  db.db.exec(`
    CREATE TABLE IF NOT EXISTS weave_temporary_conversations (id INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS weave_temporary_entries (id INTEGER PRIMARY KEY, conversation_id INTEGER);
    INSERT INTO weave_temporary_conversations (id) VALUES (101), (102);
    INSERT INTO weave_temporary_entries (id, conversation_id) VALUES (1, 101), (2, 102);
  `);

  // Rename marks titleSource as manual and rejects empty titles.
  assert.throws(() => renameTemporaryChat('temp-1', '   '), /会话标题不能为空/);
  const renamed = renameTemporaryChat('temp-1', '  API 限流方案讨论  ');
  assert.equal(renamed.title, 'API 限流方案讨论');
  assert.equal(renamed.titleSource, 'manual');

  // Archive hides from default list but keeps in includeArchived list.
  const archived = setTemporaryChatArchived('temp-1', true);
  assert.equal(archived.archived, true);
  assert.deepEqual(temporaryHistory().map((row) => row.id), ['temp-2']);
  const all = temporaryHistory({ includeArchived: true });
  assert.equal(all.length, 2);
  assert.equal(all.find((row) => row.id === 'temp-1')?.archived, true);

  // Unarchive restores to active list.
  const restored = setTemporaryChatArchived('temp-1', false);
  assert.equal(restored.archived, false);
  assert.equal(temporaryHistory().length, 2);

  // Delete removes from temporary_chats and cleans up pi_temporary_* rows for that durableId only.
  const result = await deleteTemporaryChat(1, 'temp-1');
  assert.deepEqual(result, { ok: true, deleted: true });
  assert.equal(db.getTemporaryChat('temp-1'), undefined);
  assert.deepEqual(temporaryHistory({ includeArchived: true }).map((row) => row.id), ['temp-2']);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS c FROM weave_temporary_conversations WHERE id = 101').get().c, 0);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS c FROM weave_temporary_entries WHERE conversation_id = 101').get().c, 0);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS c FROM weave_temporary_conversations WHERE id = 102').get().c, 1);
});

test('migrating an existing v44 database adds temporary_chats columns before indexing archived', () => {
  const legacyPath = path.join(tmpDir, 'legacy-v44.sqlite');
  const raw = new DatabaseSync(legacyPath);
  raw.exec(`
    CREATE TABLE weave_temporary_chats (
      id TEXT PRIMARY KEY,
      durable_id INTEGER NOT NULL UNIQUE,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      model_ref TEXT NOT NULL,
      thinking_level TEXT NOT NULL,
      has_images INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO weave_temporary_chats (id, durable_id, title, created_at, updated_at, model_ref, thinking_level, has_images)
    VALUES ('legacy-1', 7, '旧版临时对话', 1000, 2000, 'openai/gpt-4o', 'off', 0);
    PRAGMA user_version = 44;
  `);
  raw.close();

  const migrated = new StudioDatabase(legacyPath);
  try {
    const row = migrated.getTemporaryChat('legacy-1');
    assert.ok(row);
    assert.equal(row.title, '旧版临时对话');
    assert.equal(row.titleSource, 'auto');
    assert.equal(row.archived, false);
    assert.deepEqual(row.mountedPlugins, []);
    const updated = migrated.updateTemporaryChat('legacy-1', { mountedPlugins: ['studio.ppt-studio', 'studio.ppt-studio'] });
    assert.deepEqual(updated.mountedPlugins, ['studio.ppt-studio']);
    assert.deepEqual(migrated.getTemporaryChat('legacy-1').mountedPlugins, ['studio.ppt-studio']);
    const idx = migrated.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'temporary_chats_archived_updated_idx'",
    ).get();
    assert.equal(idx?.name, 'temporary_chats_archived_updated_idx');
  } finally {
    migrated.close();
  }
});

test('pinning broadcasts a summary change without affecting recency and survives archive until explicitly removed', async t => {
  const db = getStudioDatabase();
  const events = [];
  setWindow({ isDestroyed: () => false, webContents: { send: (...args) => events.push(args) } });
  t.after(() => setWindow(undefined));
  const base = { title: '周报', modelRef: 'test/model', thinkingLevel: 'off', hasImages: false };
  const id = 'pin-older';
  db.createTemporaryChat({ ...base, id, durableId: 104 });
  db.createTemporaryChat({ ...base, id: 'pin-newer', durableId: 105 });
  db.updateTemporaryChat(id, { updatedAt: 100 });
  db.updateTemporaryChat('pin-newer', { updatedAt: 200 });
  const recency = () => temporaryHistory().map(row => [row.id, row.updatedAt]);
  const original = recency();
  assert.throws(() => setTemporaryChatPinned('', true), /聊天 ID/);
  assert.throws(() => setTemporaryChatPinned(id, 'false'), /置顶状态/);
  assert.throws(() => setTemporaryChatPinned('missing', true), /未找到/);
  assert.deepEqual(events, []);

  const pinned = setTemporaryChatPinned(id, true);
  assert.ok(pinned.pinnedAt > 0);
  assert.equal('durableId' in pinned, false);
  assert.deepEqual(events.at(-1), ['pi:temporary-event', { id, type: 'pin', pinnedAt: pinned.pinnedAt }]);
  const newer = setTemporaryChatPinned('pin-newer', true);
  assert.ok(newer.pinnedAt > pinned.pinnedAt);
  assert.equal(setTemporaryChatPinned(id, true).pinnedAt, pinned.pinnedAt);
  assert.deepEqual(recency(), original);
  assert.equal(renameTemporaryChat(id, '每周总结').pinnedAt, pinned.pinnedAt);
  setTemporaryChatArchived(id, true);
  assert.equal(temporaryHistory().some(row => row.id === id), false);
  assert.equal(setTemporaryChatArchived(id, false).pinnedAt, pinned.pinnedAt);
  setTemporaryChatArchived(id, true);
  assert.equal('pinnedAt' in setTemporaryChatPinned(id, false), false);
  assert.deepEqual(events.at(-1), ['pi:temporary-event', { id, type: 'pin' }]);
  const count = events.length;
  assert.throws(() => setTemporaryChatPinned(id, true), /先恢复/);
  assert.equal(events.length, count);
  assert.equal('pinnedAt' in setTemporaryChatArchived(id, false), false);
  assert.deepEqual(recency(), original);
  await deleteTemporaryChat(1, 'pin-newer');
  db.createTemporaryChat({ ...base, id: 'pin-newer', durableId: 106 });
  assert.equal('pinnedAt' in db.getTemporaryChat('pin-newer'), false);
});

test('upgrading v70 preserves chat models, pinning, Bot chats and group snapshots through v72', () => {
  const filename = path.join(tmpDir, 'upgrade-70.sqlite');
  const prior = new StudioDatabase(filename);
  const base = { title: '每周讨论', modelRef: 'test/model', thinkingLevel: 'off', hasImages: true };
  prior.createTemporaryChat({ ...base, id: 'plain', durableId: 1, mountedPlugins: ['notes'] });
  prior.createTemporaryChat({ ...base, id: 'private', durableId: 2, botId: 'author', botName: '作者' });
  prior.createTemporaryChat({ ...base, id: 'group', durableId: 3,
    group: { revision: 7, members: [{ id: 'author', name: '作者' }, { id: 'reader', name: '读者' }] } });
  prior.updateTemporaryChat('group', { archived: true });
  const rows = studio => studio.listTemporaryChats({ includeArchived: true }).map(row => studio.getTemporaryChat(row.id));
  const expected = rows(prior);
  prior.db.exec(`
    ALTER TABLE weave_temporary_chats DROP COLUMN pinned_at;
    ALTER TABLE weave_temporary_chats DROP COLUMN chat_settings_json;
    ALTER TABLE weave_request_events DROP COLUMN chat_receipt_json;
    PRAGMA user_version = 70;
  `);
  prior.close();
  const upgraded = new StudioDatabase(filename);
  try {
    assert.equal(upgraded.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    assert.deepEqual(rows(upgraded), expected);
    assert.ok(rows(upgraded).every(row => row.settings.modelMode === 'fixed'));
    assert.ok(upgraded.db.prepare("SELECT 1 FROM pragma_table_info('weave_request_events') WHERE name='chat_receipt_json'").get());
    const pinned = upgraded.setTemporaryChatPinned('private', true);
    assert.ok(pinned.pinnedAt > 0);
    assert.equal(pinned.botId, 'author');
    upgraded.touchTemporaryChat('private', 'test/next', 'medium', false);
    assert.equal(upgraded.getTemporaryChat('private').pinnedAt, pinned.pinnedAt);
  } finally { upgraded.close(); }
});

test('v68 migration keeps ordinary chat IDs, model, files, plugin selection, layout and archive without retroactive learning', () => {
  const filename = path.join(tmpDir, 'upgrade-68.sqlite');
  const prior = new StudioDatabase(filename);
  prior.db.exec(`
    DROP TABLE weave_chat_memory_receipts;
    DROP TABLE weave_chat_memories;
    DROP TABLE weave_chat_memory_settings;
    DROP INDEX personal_chat_bot_idx;
    ALTER TABLE weave_temporary_chats DROP COLUMN bot_id;
    ALTER TABLE weave_temporary_chats DROP COLUMN bot_name;
    ALTER TABLE weave_temporary_chats DROP COLUMN bot_missing;
    INSERT INTO weave_temporary_chats(id,durable_id,title,title_source,archived,created_at,updated_at,
      model_ref,thinking_level,has_images,mounted_plugins_json)
      VALUES ('ordinary-68',333,'以后请用中文回复','manual',1,100,200,'provider/saved','medium',1,'["notes"]');
    INSERT INTO weave_session_layouts VALUES ('temporary:ordinary-68','inspector','{"mode":"expanded"}');
    PRAGMA user_version = 68;
  `);
  prior.close();
  const after = new StudioDatabase(filename);
  try {
    assert.deepEqual(after.getTemporaryChat('ordinary-68'), {
      id: 'ordinary-68', durableId: 333, title: '以后请用中文回复', titleSource: 'manual',
      archived: true, createdAt: 100, updatedAt: 200, modelRef: 'provider/saved', thinkingLevel: 'medium',
      hasImages: 1, mountedPlugins: ['notes'], settings: { modelMode: 'fixed' },
    });
    assert.equal(after.listTemporaryChats().length, 0);
    assert.equal(after.listTemporaryChats({ includeArchived: true })[0].botId, undefined);
    assert.equal(after.db.prepare("SELECT layout FROM weave_session_layouts WHERE owner='temporary:ordinary-68'").get().layout,
      '{"mode":"expanded"}');
    for (const table of ['weave_chat_memory_settings', 'weave_chat_memories', 'weave_chat_memory_receipts']) {
      assert.equal(after.db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
    }
  } finally { after.close(); }
});
