'use strict';

const { getPermissionProfilesSnapshot } = require('../../core/app-settings.cjs');
const { isRoomPlanTool } = require('../tools/index.cjs');
const { requestedProfile, roleHarness } = require('./profiles.cjs');
const { createProtocol } = require('./protocol.cjs');
const { resolveRoleDefaults, isFileToolPreset, THINKING_LEVELS } = require('./subagent-config.cjs');

function isBuiltinFileTool(extension, tool) {
  return extension.name === (['ls', 'find', 'grep'].includes(tool.name) ? 'studio-filesystem-tools' : 'coding-tools');
}

// A team task may constrain the engine directly, with no saved role.
function fileAccessFilter(fileAccess, canProposeRoomPlan = false) {
  if (!isFileToolPreset(fileAccess)) return undefined;
  const tools = new Set(resolveRoleDefaults({}, {}, { allowedTools: fileAccess }).allowedTools);
  return entry => (canProposeRoomPlan && isRoomPlanTool(entry))
    || (tools.has(entry.tool.name) && isBuiltinFileTool(entry.extension, entry.tool));
}

// A primary conversation may run as a role without becoming a child. Keep
// its native delegation tools unless the selected tool policy excludes them.
function executionRole(id, cwd, fileAccess, canProposeRoomPlan = false, approvedMissingHarnessId) {
  if (!id) return null;
  const profile = requestedProfile(id);
  if (profile.permissionProfileId && !getPermissionProfilesSnapshot(cwd).profiles.some(p => p.id === profile.permissionProfileId)) {
    throw new Error(`「${profile.name}」的权限方案已不存在，请重新选择。`);
  }
  const ceiling = fileAccessFilter(fileAccess, canProposeRoomPlan);
  const access = profile.runtimeOverrides.allowedTools;
  const fileOnly = isFileToolPreset(access);
  const restricted = fileOnly || Array.isArray(access);
  const tools = new Set(resolveRoleDefaults({}, {}, profile.runtimeOverrides).allowedTools);
  return {
    profileId: profile.toolProfileId,
    mcpServers: fileOnly || ceiling ? [] : profile.mcpServers,
    permissionProfileId: profile.permissionProfileId,
    rolePrompt: { harness: roleHarness(profile, cwd, approvedMissingHarnessId), workspace: cwd, skills: profile.skills },
    filterTool(entry) {
      if (ceiling && !ceiling(entry)) return false;
      const { extension, tool } = entry;
      if (extension.name.startsWith('studio-mcp:')) {
        return !fileOnly && (profile.mcpServers === null || profile.mcpServers.includes(extension.name.slice('studio-mcp:'.length)));
      }
      if (!restricted) return true;
      if (!tools.has(tool.name)) return false;
      return !fileOnly || isBuiltinFileTool(extension, tool);
    },
  };
}

function executionThinking(requested, overrides = {}) {
  const thinking = requested && requested !== 'default' ? requested : overrides.defaultThinking;
  const limit = overrides.maxThinking;
  if (limit && (!thinking || THINKING_LEVELS.indexOf(thinking) > THINKING_LEVELS.indexOf(limit))) return limit;
  return thinking || 'default';
}

// Reuse the existing Durable role context at a request boundary. No parent
// link is created. Clearing the role must also clear a reused session.
async function setExecutionRole(conversation, runtime, role) {
  const { ChildContext } = createProtocol(runtime.durable);
  await conversation.commit(async tx => {
    const context = await tx.doc(ChildContext, Number(conversation.id));
    if (context.parentConversationId) throw new Error('子会话不支持切换 Bot');
    context.permissionProfileId = role?.permissionProfileId || '';
    context.rolePrompt = role?.rolePrompt || null;
  }, runtime.context);
}

module.exports = { executionRole, executionThinking, fileAccessFilter, setExecutionRole };
