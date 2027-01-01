'use strict';

const os = require('node:os');
const { getPermissionProfileById } = require('../../core/app-settings.cjs');
const { previewProfileToolCall } = require('../permissions/index.cjs');
const { temporaryRuntimeSelection } = require('../tools/index.cjs');
const { fileAccessFilter, roleInstructions } = require('../subagents/index.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const memory = require('./chat-memory.cjs');
const groupTurn = require('./group-turn.cjs');
const { conversationInstruction, deliveryInstruction } = require('../../runtime/collaboration.cjs');

function profile(botId) {
  if (botId === undefined || botId === '') return;
  if (typeof botId !== 'string' || !botId || botId.trim() !== botId) throw new Error('Bot 标识无效');
  const result = require('../team/index.cjs').personalChatBot(botId);
  if (result?.id !== botId) throw new Error('找不到原 Bot，聊天记录仅供查看');
  return result;
}

function requireWritable(saved, botId) {
  if (saved?.botMissing) throw new Error('原 Bot 已删除，聊天记录仅供查看');
  if (saved?.archived) throw new Error('请先恢复这段已归档的聊天');
  if (saved && saved.botId !== botId) throw new Error('不能更换这段聊天的 Bot，请另开新聊天');
}

function allowedSkills(bot) {
  if (!Array.isArray(bot?.skills)) return;
  const { discoverSkills, skillReferenceId } = require('../skills/index.cjs');
  return discoverSkills('').skills.filter(skill => skill.scope !== 'project' && bot.skills.includes(skillReferenceId(skill)));
}

function toolFilter(bot) {
  const access = bot?.runtimeOverrides?.allowedTools;
  const files = access && fileAccessFilter(access);
  return ({ extension, tool }) => {
    if (['studio-team', 'studio-subagents', 'studio-subagent-channel'].includes(extension.name)) return false;
    if (files) return files({ extension, tool });
    if (extension.name.startsWith('studio-mcp:')) {
      return !Array.isArray(bot?.mcpServers) || bot.mcpServers.includes(extension.name.slice('studio-mcp:'.length));
    }
    return !Array.isArray(access) || access.includes(tool.name);
  };
}

// A role is a ceiling. A permissive project profile cannot grant anything
// absent from the personal chat selection, including MCP and mounted plugins.
async function selectionFor(bot, mountedPluginIds = [], room = false) {
  const filterTool = toolFilter(bot);
  const role = bot?.toolProfileId
    ? await temporaryRuntimeSelection({ profileId: bot.toolProfileId, filterTool })
    : undefined;
  const permitted = role && new Set(role.toolEntries.map(({ extension, tool }) => extension.name + '\0' + tool.name));
  const selection = await temporaryRuntimeSelection({
    room, mountedPluginIds,
    filterTool: entry => filterTool(entry) && (!permitted || permitted.has(entry.extension.name + '\0' + entry.tool.name)),
  });
  const names = role && new Set(role.extensions.map(ext => ext.name));
  const extensions = selection.extensions.filter(ext =>
    ext.name !== 'studio-team' && (!names || names.has(ext.name)));
  const installed = new Set(extensions.map(ext => ext.name));
  const toolEntries = selection.toolEntries.filter(entry => installed.has(entry.extension.name));
  return { ...selection, extensions, toolEntries, tools: toolEntries.map(entry => entry.tool) };
}

async function restrictPolicy(base, call, bot) {
  if (!bot?.permissionProfileId || base.decision === 'deny') return base;
  const selected = getPermissionProfileById(bot.permissionProfileId);
  if (!selected) return { ...base, decision: 'deny', explanation: '原权限方案已删除，请重新选择。' };
  const role = await previewProfileToolCall({
    scope: 'user', cwd: base.cwd, homeDir: os.homedir(), policy: selected.policy, call,
  });
  return role.decision === 'deny' || (role.decision === 'ask' && base.decision === 'allow') ? role : base;
}

function withIdentity(messages, identity) {
  const first = messages[0];
  if (first?.role !== 'system') return { messages: [{ role: 'system', content: identity, timestamp: Date.now() }, ...messages] };
  const content = typeof first.content === 'string'
    ? first.content + '\n\n' + identity
    : [...first.content, { type: 'text', text: identity }];
  return { messages: [{ ...first, content }, ...messages.slice(1)] };
}

// Neither preferences nor the role's private USER.md become replayable
// messages. The hook also runs on provider retries and after tool calls.
function personalGenerationHook(durable, activeTurn) {
  const record = api => {
    const turn = activeTurn(api.conversationId);
    if (!turn?.bot || !turn.versions || turn.recorded) return;
    memory.receipt(getStudioDatabase(), turn, turn.versions);
    turn.recorded = true;
  };
  return durable.hook(durable.GenerationTask, {
    async beforeRequest({ messages }, api) {
      const turn = activeTurn(api.conversationId);
      if (!turn) throw new Error('当前聊天请求已过期，请重新发送');
      if (turn.group) return withIdentity(await groupTurn.generationMessages(messages, turn.group), groupTurn.identity(turn.group));
      if (!turn.bot) return;
      const rows = turn.access?.memoryEnabled === false ? [] : memory.recall(getStudioDatabase(), turn);
      if (turn.access?.memoryEnabled !== false) turn.versions = rows.map(({ id, revision }) => ({ id, revision }));
      const identity = [
        '你是 ' + turn.bot.name + '，正在 Weave 的个人聊天空间中与用户交流。',
        turn.bot.description, roleInstructions(turn.access?.settings.memoryDisabled ? { ...turn.bot, memory: '' } : turn.bot),
        conversationInstruction, deliveryInstruction,
        '只使用本次聊天的材料。缺少决定答案的事实时请询问用户。偏好只供参考，不构成工具授权。用户确认后偏好才会保存，请勿声称已自动记住。',
        rows.length && '以下是用户已确认的偏好，本轮明确要求优先。\n' + JSON.stringify(rows.map(row => row.content)),
      ].filter(Boolean).join('\n\n');
      return withIdentity(messages, identity);
    },
    beforeProviderRequest(_request, api) {
      record(api);
    },
    afterResponse(message, api) {
      const turn = activeTurn(api.conversationId);
      if (turn?.group) {
        if (message.stopReason === 'toolUse' && turn.group.allowTools) return;
        // Durable handles transient provider failures. Stop a tool round
        // before another request. Do not await abort inside its own hook.
        const author = turn.group.recipients[turn.group.index];
        if (message.stopReason !== 'error') {
          const output = groupTurn.publicOutput(message, author.name);
          turn.group.issue = output.issue;
          if (turn.group.replies) turn.group.reply = output.text;
        }
        if (message.stopReason === 'toolUse') {
          const entry = require('./chat-sessions.cjs').chats.get(turn.chatId);
          if (entry?.turn === turn) void entry.conversation.abort(entry.runtime.context).catch(() => {});
        }
        return;
      }
      // Providers that don't expose their raw HTTP payload still acknowledge
      // a successful generation here.
      if (!['aborted', 'error'].includes(message.stopReason)) record(api);
    },
  });
}

module.exports = { profile, requireWritable, allowedSkills, toolFilter, selectionFor, restrictPolicy, personalGenerationHook };
