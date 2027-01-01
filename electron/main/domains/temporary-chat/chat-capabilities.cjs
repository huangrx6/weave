'use strict';

const { getTemporaryHarnessProfile, getHarnessProfileById, getPermissionProfilesStore } = require('../../core/app-settings.cjs');
const { mcpSnapshot } = require('../mcp/index.cjs');
const { composerCapabilityCatalog } = require('../../runtime/composer-capabilities.cjs');
const role = require('./chat-role.cjs');
const { chatSettings } = require('./chat-settings.cjs');
const { groupProfiles } = require('./chat-groups.cjs');

function harnessFor(bot, room = false) {
  if (!bot?.harnessProfileId) return getTemporaryHarnessProfile(room);
  const harness = getHarnessProfileById(bot.harnessProfileId);
  if (!harness) throw new Error('原聊天提示词方案已删除，请在 Bot 设置中重新选择。');
  return harness;
}

// Resolve from the live roster. Never take an arbitrary Bot or a claimed
// permission, MCP declaration or scope from the renderer.
function roomProfiles(saved, ids) {
  const available = groupProfiles(saved);
  const members = ids?.length ? ids.map(id => available.find(bot => bot.id === id)) : available;
  if (!members.length || members.some(member => !member)) throw new Error('请重新选择可用的房间成员。');
  return new Map(members.map(({ id }) => {
    const { model, thinkingLevel, harnessProfileId, skills, mcpServers, toolProfileId,
      permissionProfileId, runtimeOverrides, name } = role.profile(id);
    return [id, { id, name, model, thinkingLevel, harnessProfileId, skills, mcpServers,
      toolProfileId, permissionProfileId, runtimeOverrides }];
  }));
}

function accessFor(payload, saved, bot, profiles) {
  const settings = chatSettings(payload, saved);
  const room = Boolean(saved?.group);
  const single = room && !payload.discussion && payload.recipientIds?.length === 1;
  const actor = room ? single && profiles.get(payload.recipientIds[0]) : bot;
  const reason = room && (settings.roomReadOnly === false ? '房间未开启只读工具'
    : !actor ? single || !payload.recipientIds ? '承担任务的成员可逐次申请只读工具' : '指定多人回复时不可使用工具' : '');
  return {
    settings, actor: actor || undefined, room, reason: reason || '',
    toolsDisabled: Boolean(reason || settings.toolsDisabled || payload.noTools),
    skillsDisabled: Boolean(reason || settings.skillsDisabled),
    memoryEnabled: Boolean(!room && bot && bot.memoryEnabled !== false && !settings.memoryDisabled),
  };
}

// Older trusted plugins predate the opt-in readOnlyHint. Replay safety
// alone is insufficient: for example, imports can also be idempotent.
const knownReads = new Map([
  ['studio.task-board', ['task_board_list', 'task_board_get', 'task_board_summary']],
  ['studio.notes-library', ['notes_library_list', 'notes_library_search', 'notes_library_read', 'notes_library_projects']],
  ['studio.excalidraw', ['excalidraw_list', 'excalidraw_read']],
  ['studio.asset-library', ['asset_library_search', 'asset_library_rules']],
  ['studio.keep-awake', ['keep_awake_status']],
]);

function roomTool({ extension, tool }, methods) {
  if (extension.name === 'coding-tools') return tool.name === 'read';
  if (extension.name === 'studio-filesystem-tools') return ['ls', 'find', 'grep'].includes(tool.name);
  if (extension.name === 'tool-search') return tool.name === 'tool_search';
  const prefix = require('../extensions/index.cjs').runtimeExtensionName('');
  if (extension.name.startsWith(prefix)) {
    const reads = knownReads.get(extension.name.slice(prefix.length));
    return tool.replay === 'safe' && (tool.readOnlyHint === true ||
      (tool.readOnlyHint === undefined && !!reads?.includes(tool.name)));
  }
  // Hints are advisory, not a security boundary. Require a connected, enabled
  // method and a fresh confirmation with its arguments on every invocation.
  if (!extension.name.startsWith('studio-mcp:')) return false;
  return methods.some(method => method.readOnlyHint === true && method.name === tool.name
    && 'studio-mcp:' + method.server === extension.name && method.enabledOverride !== false && method.exposure !== 'hidden');
}

async function selectionFor(access, mountedPluginIds = []) {
  const { actor, room, toolsDisabled, settings, reason } = access;
  if (reason) return { profile: { id: 'group' }, extensions: [], toolEntries: [], tools: [] };
  const selection = await role.selectionFor(actor, room || toolsDisabled ? [] : mountedPluginIds, room);
  if (!room && !toolsDisabled && !settings.mcpDisabled) return selection;
  const snapshot = room && !toolsDisabled && !settings.mcpDisabled ? mcpSnapshot() : undefined;
  const connected = new Set(snapshot?.servers?.filter(server => server.connected).map(server => server.name));
  const methods = snapshot?.tools.filter(method => connected.has(method.server)) || [];
  let entries = toolsDisabled ? [] : selection.toolEntries.filter(entry => {
    if (settings.mcpDisabled && entry.extension.name.startsWith('studio-mcp')) return false;
    return !room || roomTool(entry, methods);
  });
  if (!entries.some(entry => entry.tool.deferred)) entries = entries.filter(entry => entry.extension.name !== 'tool-search');
  const enabled = new Set(entries.map(entry => entry.extension.name));
  const extensions = selection.extensions.filter(ext => room || toolsDisabled
    ? enabled.has(ext.name) : !ext.name.startsWith('studio-mcp'));
  return { ...selection, extensions, toolEntries: entries, tools: entries.map(entry => entry.tool) };
}

function capabilityCatalog(access, selection, preview = false) {
  if (access.reason) return [];
  const { actor, room, toolsDisabled, skillsDisabled } = access;
  const rows = composerCapabilityCatalog('', selection, {
    skills: skillsDisabled ? [] : role.allowedSkills(actor), temporary: true, includeIcons: preview,
    // A skill chip can refer to an enabled plugin without mounting its tools.
    // Rebuild the same catalog at send time. Only explicit plugin mounts
    // participate in the separate runtime tool selection.
    includeMountablePlugins: !room && !toolsDisabled && !actor?.toolProfileId && !actor?.runtimeOverrides?.allowedTools,
  });
  return rows;
}

function preview(access, selection, db) {
  const { actor, room, settings } = access;
  const tools = [], mcp = [];
  for (const { tool, extension } of selection.toolEntries) {
    if (tool.callers && !tool.callers.includes('model')) continue;
    (extension.name.startsWith('studio-mcp:') ? mcp : tools).push(tool.name);
  }
  const policies = getPermissionProfilesStore();
  const policy = policies.profiles[room ? policies.roomProfileId : policies.temporaryProfileId];
  const ceiling = actor?.permissionProfileId && policies.profiles[actor.permissionProfileId];
  const permission = [policy?.name, ceiling && ceiling.id !== policy?.id && ceiling.name,
    (room || settings.alwaysAsk) && '逐次确认'].filter(Boolean).join(' · ');
  const paused = access.memoryEnabled && db.db.prepare('SELECT paused FROM weave_chat_memory_settings WHERE bot_id=?').get(actor.id)?.paused;
  return {
    capabilities: capabilityCatalog(access, selection, true).map(row => row.option),
    tools, mcp, permission, toolProfile: selection.profile.name || '',
    memoryEnabled: access.memoryEnabled && !paused,
    harness: room && !actor ? '跟随各成员' : harnessFor(actor, room).name,
    reason: access.reason || (access.toolsDisabled ? '已停用工具' : ''),
  };
}

module.exports = { harnessFor, roomProfiles, accessFor, selectionFor, capabilityCatalog, preview, roomTool };
