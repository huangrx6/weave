'use strict';

const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { chats, broadcastTemporaryEvent } = require('./chat-sessions.cjs');
const { MAX_MEMBERS } = require('./room-address.cjs');

function identities() {
  return new Map(require('../team/index.cjs').groupChatIdentities().map(bot => [bot.id, bot]));
}

function snapshot({ id, name, avatarId }) {
  return { id, name, avatarId };
}

// The public roster is an ordered list of display identities, never a source
// of instructions or authority. Resolve mutable role bindings at read/send.
function hydrateChatGroups(rows) {
  if (!rows.some(row => row.group)) return rows;
  const library = identities();
  for (const row of rows) {
    const { group } = row;
    if (!group) continue;
    group.members = group.members.map(member => {
      const bot = library.get(member.id);
      if (!bot) return { ...member, unavailable: '该 Bot 已删除' };
      return { ...snapshot(bot), ...(bot.unavailable && { unavailable: bot.unavailable }) };
    });
    // Like the roster, an automatic title reflects the current identities.
    // Reading a group must not bump its revision or change the historical speakers.
    if (row.titleSource === 'group' && group.members.length) row.title = groupTitle(group.members);
  }
  return rows;
}

function groupProfiles(saved) {
  if (!saved?.group) throw new Error('请先选择房间');
  const library = identities();
  return saved.group.members.map(member => library.get(member.id)).filter(bot => bot && !bot.unavailable);
}

function checkedMembers(memberIds) {
  if (!Array.isArray(memberIds) || memberIds.length < 2 || memberIds.length > MAX_MEMBERS) {
    throw new Error('请选择 2 至 ' + MAX_MEMBERS + ' 位 Bot');
  }
  const ids = [...memberIds];
  if (ids.some(id => typeof id !== 'string' || !id || id !== id.trim()) || new Set(ids).size !== ids.length) {
    throw new Error('成员标识无效或重复，请重新选择');
  }
  const library = identities();
  return ids.map(id => {
    const bot = library.get(id);
    if (!bot || bot.unavailable) throw new Error(bot?.unavailable || '有成员已删除，请重新选择');
    return snapshot(bot);
  });
}

function groupTitle(members) {
  const title = members.map(bot => bot.name).join('、');
  return title.length <= 120 ? title : title.slice(0, 119).toWellFormed() + '…';
}

function notify(saved) {
  const { durableId, hasImages, ...summary } = saved;
  broadcastTemporaryEvent({ type: 'group', id: summary.id, group: summary.group });
  return summary;
}

async function chatGroupCreate(payload) {
  const { title = '', memberIds } = payload || {};
  if (typeof title !== 'string' || title.length > 120 || !title.isWellFormed() || title.includes('\0')) {
    throw new Error('房间名称最多 120 个字符');
  }
  const name = title.replace(/\s+/gu, ' ').trim();
  const ids = checkedMembers(memberIds).map(member => member.id);
  const { chatSettings, resolveModel } = require('./chat-settings.cjs');
  const settings = chatSettings(payload);
  settings.roomReadOnly ??= true;
  const choice = settings.modelMode === 'fixed' && payload.modelRef
    ? (await resolveModel(payload)).selection : undefined;
  const id = randomUUID();
  const studio = getStudioDatabase();
  const durableId = await require('./temporary-chat.cjs').createEmptyGroupConversation();
  let saved;
  try {
    saved = studio.transaction(() => {
      // A role may have been removed or rebound while Durable was opening.
      const members = checkedMembers(ids);
      studio.createTemporaryChat({
        id, durableId, title: name || groupTitle(members), titleSource: name ? 'manual' : 'group',
        modelRef: choice?.modelRef || '', thinkingLevel: choice?.thinkingLevel || 'off',
        settings, hasImages: false, group: { revision: 1, members },
      });
      return studio.getTemporaryChat(id);
    });
  } catch (error) {
    studio.discardUnindexedTemporaryChat(durableId);
    throw error;
  }
  return notify(saved);
}

function chatGroupUpdate(payload) {
  const { id, memberIds, revision } = payload || {};
  if (typeof id !== 'string' || !id) throw new Error('房间标识无效');
  const studio = getStudioDatabase();
  return notify(studio.transaction(() => {
    const saved = studio.getTemporaryChat(id);
    if (!saved?.group) throw new Error('未找到这个房间');
    if (saved.archived) throw new Error('请先恢复这个已归档的房间');
    const entry = chats.get(id);
    if (entry?.pending || entry?.closing) throw new Error('请先停止或等待本轮回复结束后再调整成员');
    if (saved.group.revision !== revision) throw new Error('房间成员已变更，请重新打开后再保存');
    const members = checkedMembers(memberIds);
    return studio.replaceChatGroup(id, { revision: revision + 1, members }, groupTitle(members));
  }));
}

// Called inside role deletion. Keep the last known identity even if a user
// elected to delete every private chat. Never erase a shared conversation.
function detachGroupMember(studio, botId) {
  const groups = studio.chatGroupsWithMember(botId);
  if (!groups.length) return;
  const bot = require('../team/index.cjs').getTeamBot(botId);
  for (const { id, group } of groups) {
    if (chats.get(id)?.pending) throw new Error('此 Bot 所在的房间正在回复，请先停止或等待回复结束');
    const members = group.members.map(member => member.id === botId && bot ? snapshot(bot) : member);
    studio.replaceChatGroup(id, { revision: group.revision + 1, members });
  }
  // A stale role revision can still roll back the entire transaction.
  queueMicrotask(() => {
    if (!studio.isOpen()) return;
    const changed = groups.map(({ id }) => studio.getTemporaryChat(id)).filter(row => row?.group);
    for (const saved of hydrateChatGroups(changed)) {
      if (saved.group.members.some(member => member.id === botId && member.unavailable)) notify(saved);
    }
  });
}

module.exports = { chatGroupCreate, chatGroupUpdate, hydrateChatGroups, groupProfiles, detachGroupMember };
