'use strict';

require('./helpers/isolated-studio-data.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { saveTeamBot, getTeamBot, listTeamBots } = require('../../electron/main/domains/team/team-store.cjs');
const { createThread } = require('../../electron/main/domains/team/team-thread-store.cjs');
const { createIdleRoom } = require('../../electron/main/domains/team/team-room-board.cjs');
const { delegationProfile, listDelegatableProfiles } = require('../../electron/main/domains/subagents/profiles.cjs');
const { executionRole } = require('../../electron/main/domains/subagents/execution-role.cjs');
const { saveToolProfile, deleteToolProfile } = require('../../electron/main/domains/tools/tool-profiles.cjs');
const { savePermissionProfile, deletePermissionProfile, saveHarnessProfile, deleteHarnessProfile, getHarnessProfile } =
  require('../../electron/main/core/app-settings.cjs');
const { saveChatBot, deleteChatBot, pinChatBot, chatBots, personalChatBot, chatBotUsage } =
  require('../../electron/main/domains/team/chat-bots.cjs');

test.after(closeStudioDatabase);
function project(t) {
  const cwd = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'chat-'));
  getStudioDatabase().upsertWorkspace({ cwd, name: '同名项目' });
  t.after(() => getStudioDatabase().removeWorkspace(cwd));
  return cwd;
}

test('one identity works in private chat, delegation and multiple projects without grants', t => {
  const a = project(t), b = project(t);
  const id = saveChatBot({ name: '周报助手', description: '每周帮我总结', model: 'personal/model', skills: ['私有技能'], mcpServers: [] });
  const find = cwd => chatBots(cwd).find(row => row.id === id);
  assert.equal(find().pinned, true);
  assert.equal(listDelegatableProfiles().some(bot => bot.id === id), true);
  assert.equal(delegationProfile(id).id, id);
  assert.equal(getTeamBot(id, b).id, id);
  assert.throws(() => saveChatBot({ ...find(), toolProfileId: 'missing' }), /工具方案已不存在.*设置 → Bot → 聊天/);
  const old = find();
  const bot = saveTeamBot({ id, revision: old.revision, name: '新版周报助手' });
  assert.throws(() => saveChatBot(old), /更新/);
  assert.equal(bot.model, '');
  assert.equal(bot.skills, null);
  assert.equal(bot.mcpServers, null);
  assert.equal(getTeamBot(id, a).skills, null);
  assert.deepEqual(personalChatBot(id).skills, ['私有技能']);
  assert.equal(personalChatBot(id).model, 'personal/model');
  assert.equal(listTeamBots(b).some(bot => bot.id === id), true);
  assert.equal(listTeamBots(a).some(bot => bot.id === id), true);
  createIdleRoom(a, '日常', { engineId: 'pi-studio' }, [id], 'workspace');
  assert.equal(chatBotUsage(id).rooms.length, 1);
  assert.throws(() => deleteChatBot(id, find().revision, true), /移除/);
  assert.ok(getTeamBot(id, a));
});

test('a quick edit cannot replace project settings or import its private defaults', () => {
  const projectBot = saveTeamBot({ name: '老角色', description: '示例', model: 'project/model', memory: '手写偏好',
    engineId: 'pi-studio', roleKind: 'researcher', skills: ['x'], mcpServers: [] });
  const { id } = projectBot;
  assert.equal(personalChatBot(id).memory, '');
  assert.equal(personalChatBot(id).model, '');
  saveChatBot({ ...chatBots().find(bot => bot.id === id), name: '改名', model: 'chat/model',
    usePreferences: true, engineId: 'codex', skills: null, mcpServers: null });
  const current = getTeamBot(id);
  assert.deepEqual({ ...current, name: projectBot.name, revision: projectBot.revision }, projectBot);
  assert.equal(personalChatBot(id).memory, '手写偏好');
  assert.equal(personalChatBot(id).model, 'chat/model');
  const external = saveTeamBot({ name: '专属', engineId: 'codex', skills: ['project'], memory: 'private' });
  const chat = personalChatBot(external.id);
  assert.equal(chat.engineId, undefined);
  assert.equal(chat.executionHostId, undefined);
  assert.equal(chat.skills, null);
  assert.equal(chat.memory, '');
});

test('private chat defaults are validated, revisioned and independent of project defaults and manual preferences', () => {
  const projectBot = saveTeamBot({ name: '两种场景', description: '测试', harnessId: 'studio-coding', memory: '手写偏好' });
  const { id } = projectBot;
  const row = () => chatBots().find(item => item.id === id);
  const first = row();
  assert.equal(first.harnessProfileId, '');
  assert.equal(first.thinkingLevel, '');
  assert.equal(first.memoryEnabled, true);
  saveChatBot({ ...first, model: 'demo/model', thinkingLevel: 'high', harnessProfileId: 'studio-temporary',
    memoryEnabled: false, usePreferences: true });
  const bot = personalChatBot(id);
  assert.equal(bot.thinkingLevel, 'high');
  assert.equal(bot.harnessProfileId, 'studio-temporary');
  assert.equal(bot.memoryEnabled, false);
  assert.equal(bot.memory, '手写偏好');
  assert.equal(getTeamBot(id).harnessId, 'studio-coding');
  assert.equal(getTeamBot(id).runtimeOverrides.defaultThinking, undefined);
  assert.throws(() => saveChatBot(first), /更新/);
  assert.throws(() => saveChatBot({ ...row(), harnessProfileId: 'missing-chat' }), /提示词方案/);
  assert.throws(() => saveChatBot({ ...row(), memoryEnabled: 'false' }), /记忆/);
  assert.throws(() => saveChatBot({ ...row(), thinkingLevel: 'disabled' }), /思考强度/);
  assert.equal(row().revision, bot.revision);
  saveChatBot({ id, revision: bot.revision, name: bot.name, description: bot.description, thinkingLevel: 'default' });
  assert.equal(row().thinkingLevel, '');
  assert.equal(row().model, bot.model);
  assert.equal(row().memoryEnabled, false);
  assert.equal(row().harnessProfileId, bot.harnessProfileId);
  assert.equal(personalChatBot(id).memory, '手写偏好');
});

test('project admission strips all private bindings even in a managed worktree', t => {
  const a = project(t), b = project(t);
  const tree = path.join(a, 'worktree');
  getStudioDatabase().insertManagedWorktree({ id: 'personal-tree', name: 'tree', parentConversationId: 'parent',
    workspace: a, repositoryRoot: a, path: tree, baseCommit: 'HEAD' });
  const binding = 'chat-only-test';
  saveToolProfile({ id: binding, name: '私聊工具', enabled: [] });
  savePermissionProfile({ id: binding, name: '私聊权限', policy: { preset: 'full' } });
  saveHarnessProfile({ mode: 'create', profile: { id: binding, name: '私聊提示词' } });
  const id = saveChatBot({ name: '隔离检查', description: '仅共享身份', skills: ['私聊技能'], mcpServers: [],
    toolProfileId: binding, permissionProfileId: binding, harnessProfileId: binding });
  const row = () => chatBots().find(item => item.id === id);
  for (const remove of [deleteToolProfile, deletePermissionProfile, deleteHarnessProfile]) {
    assert.throws(() => remove({ id: binding }), /隔离检查.*设置 → Bot → 聊天/);
  }
  for (const cwd of [a, b, tree]) {
    const role = executionRole(id, cwd);
    assert.equal(role.profileId, '');
    assert.equal(role.permissionProfileId, '');
    assert.equal(role.rolePrompt.skills, null);
    assert.equal(role.rolePrompt.harness.id, getHarnessProfile(cwd).id);
    assert.equal(role.filterTool({ extension: { name: 'studio-mcp:project' }, tool: { name: 'project' } }), true);
    assert.equal(executionRole(id, cwd, 'read-only').filterTool({ extension: { name: 'coding-tools' }, tool: { name: 'write' } }), false);
  }
  saveChatBot({ ...row(), toolProfileId: '', permissionProfileId: '', harnessProfileId: '' });
  for (const remove of [deleteToolProfile, deletePermissionProfile, deleteHarnessProfile]) remove({ id: binding });
});

test('unpin and delete are separate, stale deletion is atomic', () => {
  const id = saveChatBot({ name: '口语', description: '练习英语' });
  pinChatBot(id, false);
  assert.equal(chatBots().find(bot => bot.id === id).pinned, false);
  const bot = personalChatBot(id);
  saveChatBot({ ...bot, name: '英语陪练' });
  assert.throws(() => deleteChatBot(id, bot.revision, true), /更新/);
  assert.equal(personalChatBot(id).name, '英语陪练');
  deleteChatBot(id, personalChatBot(id).revision, false);
  assert.throws(() => personalChatBot(id), /已删除/);
});

test('v73 preserves old ids, revision, chat choices and explicit limits, even if run twice', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { unifyBots } = require('../../electron/main/core/db/unify-bots.cjs');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE weave_settings(key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)');
    const insert = db.prepare('INSERT INTO weave_settings VALUES(?,?,0)');
    const user = { id: 'one', revision: 9, name: 'A', chatOnly: true, skills: ['private'], mcpServers: [],
      permissionProfileId: 'chat-policy', toolProfileId: 'chat-tools' };
    const projectRole = { id: 'two', revision: 12, model: 'a/b', memory: 'project', harnessId: 'private-prompt',
      skills: [], permissionProfileId: 'limit', runtimeOverrides: { allowedTools: ['read'] } };
    const saved = { pinned: true, memoryEnabled: false, model: 'chat/m', projects: ['old'] };
    insert.run('studio.subagentProfiles.v1', JSON.stringify([user, projectRole]));
    insert.run('studio.chatBots.v1', JSON.stringify({ one: saved }));
    unifyBots(db);
    unifyBots(db);
    const read = key => JSON.parse(db.prepare('SELECT value FROM weave_settings WHERE key=?').get(key).value);
    const [a, b] = read('studio.subagentProfiles.v1');
    const { one, two } = read('studio.chatBots.v1');
    assert.deepEqual(b, projectRole);
    assert.deepEqual([a.id, a.revision, a.name, a.skills, a.permissionProfileId, a.toolProfileId, a.chatOnly],
      ['one', 9, 'A', null, '', '', undefined]);
    assert.deepEqual(one, { ...saved, resources: { skills: ['private'], mcpServers: [], permissionProfileId: 'chat-policy', toolProfileId: 'chat-tools' } });
    assert.deepEqual(two, { resources: { skills: [], mcpServers: null, permissionProfileId: 'limit', toolProfileId: '', allowedTools: ['read'] } });
  } finally { db.close(); }
});

test('combined editor commits once, rejects stale writes, and rooms only receive public identity', () => {
  const { groupChatIdentities } = require('../../electron/main/domains/team/chat-bots.cjs');
  const bot = saveTeamBot({ name: '跨场景', skills: ['project'], memory: 'manual', model: 'project/x',
    chat: { skills: ['chat'], model: 'chat/a', usePreferences: true, memoryEnabled: false } });
  const { id, revision } = bot;
  assert.equal(personalChatBot(id).revision, revision);
  assert.deepEqual(personalChatBot(id).skills, ['chat']);
  assert.equal(personalChatBot(id).memory, 'manual');
  assert.deepEqual(groupChatIdentities().find(row => row.id === id), {
    id, name: bot.name, avatarId: bot.avatarId, description: bot.description, instructions: '', personality: '',
  });
  assert.throws(() => saveTeamBot({ id, revision, name: '回滚', chat: { skills: 1 } }), /技能/);
  assert.deepEqual(getTeamBot(id), bot);
  const updated = saveTeamBot({ id, revision, skills: [], chat: { model: 'chat/b' } });
  assert.equal(updated.revision, revision + 1);
  assert.equal(updated.model, 'project/x');
  assert.deepEqual(personalChatBot(id).skills, ['chat']);
  assert.equal(personalChatBot(id).model, 'chat/b');
  assert.equal(personalChatBot(id).memoryEnabled, false);
  assert.throws(() => saveTeamBot({ id, revision, chat: { skills: [] } }), /更新/);
});
