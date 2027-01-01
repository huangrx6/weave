'use strict';

const { getHarnessProfileById } = require('../../core/app-settings.cjs');
const { THINKING_LEVELS } = require('../../core/settings/thinking-levels.cjs');
const { resourceList, roleBindingIssue, roleResources } = require('../subagents/index.cjs');
const { listTeamBots, getTeamBot, saveTeamBot, deleteTeamBot } = require('./team-store.cjs');
const { chatSettings, setChatSettings } = require('./chat-bot-scope.cjs');
const { listRoleSpaces } = require('./team-role-spaces.cjs');

// Project execution hosts, CLI bindings, memory and permissions never enter chat.
function identity({ id, name, avatarId, description, instructions, personality }) {
  return { id, name, avatarId, description, instructions, personality };
}

function resources({ skills = null, mcpServers = null, permissionProfileId = '', toolProfileId = '' } = {}) {
  return { skills, mcpServers, permissionProfileId, toolProfileId };
}

function unavailable(bot, prefs) {
  const issue = roleBindingIssue({ name: bot.name, ...resources(prefs?.resources) });
  if (issue) return issue.message;
  if (prefs?.harnessProfileId && !getHarnessProfileById(prefs.harnessProfileId)) {
    return '聊天提示词方案已不存在，请在「设置 → Bot → 聊天」中重新选择。';
  }
  return '';
}

function chatDefaults(prefs = {}) {
  return {
    model: prefs.model || '',
    thinkingLevel: prefs.thinkingLevel || '',
    harnessProfileId: prefs.harnessProfileId || '',
    memoryEnabled: prefs.memoryEnabled !== false,
    usePreferences: prefs.usePreferences === true,
  };
}

function findBot(id, revision) {
  const bot = getTeamBot(id);
  if (!bot) throw new Error('Bot 已删除，请重新选择。');
  if (revision !== undefined && bot.revision !== revision) throw new Error('资料已更新，请重新打开后再保存。');
  return bot;
}

function personalChatBot(id) {
  const bot = findBot(id);
  const pref = chatSettings()[bot.id];
  const issue = unavailable(bot, pref);
  if (issue) throw new Error(issue);
  const defaults = chatDefaults(pref);
  return { ...identity(bot), revision: bot.revision, ...defaults, ...resources(pref?.resources),
    runtimeOverrides: { allowedTools: pref?.resources?.allowedTools },
    memory: defaults.usePreferences ? bot.memory : '' };
}

function groupChatIdentities() {
  const prefs = chatSettings();
  return listTeamBots().map(bot => {
    const issue = unavailable(bot, prefs[bot.id]);
    return { ...identity(bot), ...(issue && { unavailable: issue }) };
  });
}

function chatBots() {
  const prefs = chatSettings();
  return listTeamBots().map(bot => {
    const pref = prefs[bot.id];
    return { ...identity(bot), revision: bot.revision, ...resources(pref?.resources), ...chatDefaults(pref),
      pinned: Boolean(pref?.pinned), hasPreferences: Boolean(bot.memory), unavailable: unavailable(bot, pref) };
  });
}

function chatBotUsage(id) {
  const bot = findBot(id);
  const spaces = listRoleSpaces(bot.id);
  return { ...require('../temporary-chat/index.cjs').chatBotCounts(bot.id),
    rooms: spaces.map(({ project, title, projectKey }) => ({ project, title, projectKey })) };
}

function pinChatBot(id, pinned) {
  const bot = findBot(id);
  if (typeof pinned !== 'boolean') throw new Error('固定状态无效。');
  setChatSettings(bot.id, { pinned });
}

function saveChatDefaults(bot, input, creating) {
  const stored = chatSettings()[bot.id];
  const previous = chatDefaults(stored);
  const { model = previous.model, thinkingLevel = previous.thinkingLevel,
    harnessProfileId = previous.harnessProfileId, memoryEnabled = previous.memoryEnabled,
    usePreferences = previous.usePreferences } = input;
  if (typeof model !== 'string' || model.length > 256 || (model && !/^[^\s/]+\/.+$/u.test(model))) {
    throw new Error('请选择可用的聊天模型。');
  }
  if (thinkingLevel !== '' && thinkingLevel !== 'default' && !THINKING_LEVELS.includes(thinkingLevel)) {
    throw new Error('请选择有效的思考强度。');
  }
  if (typeof harnessProfileId !== 'string' || harnessProfileId.trim() !== harnessProfileId ||
      (harnessProfileId && !getHarnessProfileById(harnessProfileId))) {
    throw new Error('聊天提示词方案已不存在，请重新选择。');
  }
  if (typeof memoryEnabled !== 'boolean' || typeof usePreferences !== 'boolean') {
    throw new Error('请检查聊天记忆与偏好开关。');
  }
  const next = { ...resources(), ...stored?.resources };
  for (const key of ['skills', 'mcpServers']) {
    if (input[key] !== undefined) next[key] = resourceList(input[key], key === 'skills' ? '技能' : 'MCP 服务');
  }
  for (const key of ['toolProfileId', 'permissionProfileId']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'string' || input[key].length > 128) throw new Error('聊天方案无效。');
    next[key] = input[key].trim();
  }
  const issue = unavailable(bot, { resources: next, harnessProfileId });
  if (issue) throw new Error(issue);
  setChatSettings(bot.id, { model, harnessProfileId, thinkingLevel: thinkingLevel === 'default' ? '' : thinkingLevel,
    memoryEnabled, usePreferences: Boolean(bot.memory && usePreferences), resources: next,
    ...(creating && { pinned: true }) });
}

function saveChatBot(input) {
  const { id, revision, name, description, avatarId, instructions, personality } = input;
  if (id) findBot(id, revision);
  return saveTeamBot({ id, revision, name, description, avatarId, instructions, personality, chat: input }).id;
}

function deleteChatBot(id, revision, deleteChats) {
  const bot = findBot(id, revision);
  if (revision !== bot.revision) throw new Error('请重新打开 Bot 后再删除。');
  return deleteTeamBot(id, revision, { deleteChats: deleteChats === true });
}

module.exports = { chatBots, personalChatBot, groupChatIdentities, chatBotUsage, pinChatBot, saveChatDefaults, saveChatBot,
  deleteChatBot, chatBotResources: () => roleResources('', { chat: true }) };
