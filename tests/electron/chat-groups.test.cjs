'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { getStudioDatabase, closeStudioDatabase, StudioDatabase, SCHEMA_VERSION } =
  require('../../electron/main/core/studio-db.cjs');
const { chatGroupCreate, chatGroupUpdate, groupProfiles } =
  require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
const { chats } = require('../../electron/main/domains/temporary-chat/chat-sessions.cjs');
let service, bots, team;

// Empty model catalog and real SQLite/Durable. No provider is needed to create,
// reopen, change or delete an empty group, even on a new installation.
test.before(async () => {
  const durable = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
  const models = (await import('@earendil-works/pi-ai')).createModels();
  const runtime = { durable, context: BACKGROUND_CONTEXT, registry: durable.createRegistry() };
  const load = Module._load;
  Module._load = function (request, parent, main) {
    if (parent?.filename.includes('domains/temporary-chat/')) {
      if (request === '../../runtime/durable-runtime.cjs') return { getDurableRuntime: async () => runtime };
      if (request === '../models/index.cjs') return {
        getStudioModelsRuntime: async () => ({ models }), getStudioModelsRuntimeSync: () => ({ models }),
      };
    }
    return load.call(this, request, parent, main);
  };
  try { service = require('../../electron/main/domains/temporary-chat/temporary-chat.cjs'); }
  finally { Module._load = load; }
  bots = require('../../electron/main/domains/team/chat-bots.cjs');
  team = require('../../electron/main/domains/team/index.cjs');
});

test.after(async () => {
  await service.shutdownTemporaryChats();
  closeStudioDatabase();
});

const create = name => bots.saveChatBot({ name, description: '职责 ' + name });
const ids = row => row.group.members.map(member => member.id);

test('v69 upgrade keeps ordinary and private chat identity, order, archive and memory intact', () => {
  const filename = path.join(process.env.PI_STUDIO_USER_DATA, 'chat-group-upgrade.sqlite');
  const prior = new StudioDatabase(filename);
  prior.db.exec("ALTER TABLE weave_temporary_chats DROP COLUMN group_json; PRAGMA user_version=69;");
  prior.db.exec("INSERT INTO weave_temporary_chats(id,durable_id,title,archived,created_at,updated_at,model_ref,thinking_level,bot_id,bot_name) VALUES " +
    "('plain', 11, '旧记录', 0, 1, 1, 'first/model', 'off', NULL, NULL), " +
    "('one', 12, '私聊', 1, 2, 2, 'second/model', 'high', 'old-role', '旧助手');" +
    "INSERT INTO weave_chat_memory_settings(bot_id,paused,revision) VALUES ('old-role',1,5);");
  prior.close();
  const current = new StudioDatabase(filename);
  try {
    assert.equal(current.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
    assert.deepEqual(current.listTemporaryChats({ includeArchived: true }).map(row => row.id), ['plain', 'one']);
    for (const id of ['plain', 'one']) assert.equal('group' in current.getTemporaryChat(id), false);
    assert.equal(current.getTemporaryChat('plain').botId, undefined);
    assert.equal(current.getTemporaryChat('one').durableId, 12);
    assert.equal(current.getTemporaryChat('one').botId, 'old-role');
    assert.equal(current.getTemporaryChat('one').archived, true);
    assert.equal(current.getTemporaryChat('one').modelRef, 'second/model');
    assert.equal(current.db.prepare("SELECT revision FROM weave_chat_memory_settings WHERE bot_id='old-role'").get().revision, 5);
  } finally { current.close(); }
});

test('an explicitly created group survives restart without a model or a project and can be deleted independently', async () => {
  const memberIds = ['一位作者', '一位编辑'].map(create);
  const saved = await chatGroupCreate({ memberIds });
  assert.equal(saved.title, '一位作者、一位编辑');
  assert.equal(saved.botId, undefined);
  assert.equal(saved.durableId, undefined);
  assert.equal(saved.group.revision, 1);
  assert.deepEqual(ids(saved), memberIds);
  await service.shutdownTemporaryChats();
  closeStudioDatabase();
  const studio = getStudioDatabase();
  const detail = await service.temporaryRead(saved.id);
  assert.deepEqual(detail.messages, []);
  assert.deepEqual(detail.group, saved.group);
  assert.deepEqual(studio.listWorkspaces(), []);
  const durableId = studio.getTemporaryChat(saved.id).durableId;
  const exists = () => studio.db.prepare('SELECT 1 FROM weave_temporary_conversations WHERE id=?').get(durableId);
  assert.ok(exists());
  studio.discardUnindexedTemporaryChat(durableId);
  assert.ok(exists());
  await service.deleteTemporaryChat(1, saved.id);
  assert.equal(exists(), undefined);
  assert.equal(await service.temporaryRead(saved.id), null);
  assert.equal(bots.personalChatBot(memberIds[0]).name, '一位作者');
});

test('only 2–6 distinct Bot identities are accepted and prompts exclude every private setting', async () => {
  const first = create('成员甲');
  const project = team.saveTeamBot({ name: '角色乙', model: 'secret/model', skills: ['仅私聊'], memory: '秘密偏好' });
  bots.saveChatBot({ ...bots.chatBots().find(item => item.id === project.id), usePreferences: true });
  assert.equal(bots.personalChatBot(project.id).memory, '秘密偏好');
  const external = team.saveTeamBot({ name: '外部丙', engineId: 'codex' });
  for (const memberIds of [undefined, [first], [first, first], [first, 'missing'], [first, null],
    Array(7).fill(first)]) {
    await assert.rejects(chatGroupCreate({ memberIds }));
  }
  const memberIds = [first, project.id, external.id, ...['四','五','六'].map(create)];
  await assert.rejects(chatGroupCreate({ memberIds, title: '长'.repeat(121) }), /120/);
  const saved = await chatGroupCreate({ memberIds, title: ' 今天\n讨论 ' });
  assert.equal(saved.title, '今天 讨论');
  assert.equal(ids(saved).length, 6);
  assert.equal(saved.group.members[0].description, undefined);
  const profiles = groupProfiles(saved);
  assert.equal(profiles[0].description, '职责 成员甲');
  assert.deepEqual(Object.keys(profiles[1]).sort(), ['avatarId', 'description', 'id', 'instructions', 'name', 'personality']);
  assert.doesNotMatch(JSON.stringify([saved, profiles]), /秘密偏好|secret|仅私聊/);
  team.saveTeamBot({ id: project.id, name: '角色乙', engineId: 'codex' });
  const changed = service.temporaryHistory().find(row => row.id === saved.id);
  assert.deepEqual(groupProfiles(changed), profiles, 'project engine changes do not affect room identities');
  assert.doesNotMatch(JSON.stringify(groupProfiles(changed)), /codex|秘密偏好|secret|仅私聊/);
});

test('roster editing respects order, custom titles, active requests, archive and stale revisions', async () => {
  const [a, b, c] = ['校对', '作者', '读者'].map(create);
  const { id } = await chatGroupCreate({ memberIds: [a, b] });
  const input = { id, revision: 1, memberIds: [b, c, a] };
  assert.throws(() => chatGroupUpdate({ ...input, memberIds: [a] }), /2 至 6 位 Bot/);
  assert.throws(() => chatGroupUpdate({ ...input, id: 'unknown' }), /未找到/);
  chats.set(id, { pending: Promise.resolve(), turn: { groupBotIds: [b] } });
  let pinned;
  try {
    pinned = service.setTemporaryChatPinned(id, true);
    assert.ok(pinned.pinnedAt > 0);
    assert.deepEqual(ids(pinned), [a, b]);
    assert.throws(() => chatGroupUpdate(input), /回复/);
    assert.throws(() => bots.deleteChatBot(b, 1, true), /正在回复/);
    assert.throws(() => bots.deleteChatBot(a, 1, true), /正在回复/);
  } finally { chats.delete(id); }
  service.setTemporaryChatArchived(id, true);
  assert.throws(() => chatGroupUpdate(input), /归档/);
  service.setTemporaryChatArchived(id, false);
  const updated = chatGroupUpdate(input);
  assert.equal(updated.pinnedAt, pinned.pinnedAt);
  assert.equal((await service.temporaryRead(id)).pinnedAt, pinned.pinnedAt);
  assert.equal(updated.group.revision, 2);
  assert.equal(updated.title, '作者、读者、校对');
  assert.deepEqual(ids(updated), [b, c, a]);
  assert.throws(() => chatGroupUpdate(input), /已变更/);
  service.renameTemporaryChat(id, '编辑周会');
  assert.equal(chatGroupUpdate({ id, revision: 2, memberIds: [a, b] }).title, '编辑周会');
});

test('deleting a Bot retains the last identity and shared history, and rolls back on a version conflict', async () => {
  const [a, b, c] = ['分享者','讨论者','替补'].map(create);
  const { id } = await chatGroupCreate({ memberIds: [a, b] });
  const active = () => service.temporaryHistory().find(row => row.id === id);
  bots.saveChatBot({ ...bots.personalChatBot(a), name: '更新后的名称' });
  assert.equal(active().group.members[0].name, '更新后的名称');
  assert.equal(active().title, '更新后的名称、讨论者');
  assert.equal((await service.temporaryRead(id)).title, active().title);
  service.renameTemporaryChat(id, '我的标题');
  bots.saveChatBot({ ...bots.personalChatBot(b), name: '改名后的讨论者' });
  assert.equal(active().title, '我的标题');
  assert.equal((await service.temporaryRead(id)).title, '我的标题');
  assert.throws(() => team.deleteTeamBot(a, 1), /更新/);
  assert.equal(active().group.revision, 1);
  bots.deleteChatBot(a, 2, true);
  const deleted = await service.temporaryRead(id);
  assert.equal(deleted.group.members[0].name, '更新后的名称');
  assert.match(deleted.group.members[0].unavailable, /已删除/);
  assert.equal(deleted.group.revision, 2);
  assert.deepEqual(groupProfiles(deleted).map(bot => bot.id), [b]);
  assert.equal(deleted.botMissing, undefined);
  assert.deepEqual(ids(chatGroupUpdate({ id, memberIds: [b, c], revision: 2 })), [b, c]);
});

test('failed mapping creation cannot leave a new Durable conversation or remove other chats', async () => {
  const studio = getStudioDatabase();
  const counts = () => [studio.listTemporaryChats().length,
    studio.db.prepare('SELECT count(*) AS n FROM weave_temporary_conversations').get().n];
  const memberIds = ['原稿','修订'].map(create);
  await chatGroupCreate({ memberIds });
  const initial = counts();
  studio.db.exec("CREATE TRIGGER reject_group BEFORE INSERT ON weave_temporary_chats BEGIN SELECT RAISE(ABORT,'reject_group'); END");
  try {
    await assert.rejects(chatGroupCreate({ memberIds }), /reject_group/);
    assert.deepEqual(counts(), initial);
  } finally { studio.db.exec('DROP TRIGGER reject_group'); }
});

test('malformed rosters stay groups, do not affect ordinary history, and can be repaired explicitly', async () => {
  const studio = getStudioDatabase();
  const memberIds = ['整理','润色'].map(create);
  const { id } = await chatGroupCreate({ memberIds });
  studio.createTemporaryChat({ id: 'ordinary', durableId: 500010, title: '普通', modelRef: '', thinkingLevel: 'off', hasImages: false });
  assert.throws(() => chatGroupUpdate({ id: 'ordinary', memberIds, revision: 0 }), /未找到/);
  for (const malformed of ['{', '{"revision":2,"members":["not a role"]}']) {
    studio.db.prepare('UPDATE weave_temporary_chats SET group_json=? WHERE id=?').run(malformed, id);
    const history = service.temporaryHistory();
    assert.equal(history.find(row => row.id === 'ordinary').group, undefined);
    assert.deepEqual(history.find(row => row.id === id).group, { revision: 0, members: [] });
    assert.deepEqual(studio.chatGroupsWithMember(memberIds[0]), []);
  }
  assert.deepEqual(ids(chatGroupUpdate({ id, memberIds, revision: 0 })), memberIds);
});
