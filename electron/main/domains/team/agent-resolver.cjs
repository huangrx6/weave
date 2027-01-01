'use strict';

const { isValidEngineId } = require('./engines/catalog.cjs');

const NATIVE_CLI_SETTINGS = Object.freeze({
  enginePermissionMode: 'cli_default', capabilityMode: 'cli_native', enableTeamMcp: false,
});

// Keep dormant Weave settings on the editable profile, never on the CLI
// invocation. Task-level read-only enforcement is separate from these flags.
function resolveRoleCapabilities(bot) {
  if (!bot?.roleId || bot.engineId === 'pi-studio') return bot;
  return {
    ...bot, ...NATIVE_CLI_SETTINGS,
    model: '', skills: [], mcpServers: [], harnessId: '', harnessProfileId: '',
    toolProfileId: '', permissionProfileId: '', runtimeOverrides: {},
  };
}

// Binding columns never override a role's identity or capabilities. The
// plain model is the Weave model even when a CLI is selected for execution.
function composeUnifiedAgent(role, binding, defaults = {}) {
  if (!role) return null;
  const engineId = binding?.engineId || 'pi-studio';
  const model = role.model === 'parent' ? '' : role.model;
  return {
    ...role,
    roleId: role.id,
    title: binding?.title || '',
    roleKind: binding?.roleKind || 'worker',
    defaultIsolation: binding?.defaultIsolation || defaults.defaultIsolation || 'worktree',
    autoAcceptTasks: binding?.autoAcceptTasks !== false,
    engineId,
    engineModel: engineId === 'pi-studio' ? model : (binding?.engineModel || ''),
    engineReasoning: binding?.engineReasoning || 'default',
    enginePermissionMode: binding?.enginePermissionMode || 'cli_default',
    engineLaunchMode: binding?.engineLaunchMode || 'chat',
    executionHostId: binding?.executionHostId || 'local',
    capabilityMode: binding?.capabilityMode || 'cli_native',
    enableTeamMcp: binding?.enableTeamMcp !== false,
    ...(engineId !== 'pi-studio' && NATIVE_CLI_SETTINGS),
    customEngine: binding?.customEngine || {},
    hasExecutionBinding: Boolean(binding),
    createdAt: binding?.createdAt ?? 0,
    updatedAt: binding?.updatedAt ?? 0,
  };
}

// Absence of a task-level choice means inherit. Do not take a CLI model or
// remote host from a binding for a different engine.
function resolveThreadExecution(input, preset, defaults = {}) {
  const engineId = input.engineId || preset?.engineId || 'pi-studio';
  if (!isValidEngineId(engineId)) throw new Error('无效的执行引擎，请为该 Bot 重新绑定引擎。');
  if (engineId !== 'pi-studio' && defaults.engines?.[engineId]?.enabled === false) {
    throw new Error('该执行引擎已停用，请在设置中启用或选择其他引擎。');
  }
  const bound = preset?.engineId === engineId ? preset : null;
  return {
    engineId,
    model: input.model ?? bound?.engineModel
      ?? (engineId === 'pi-studio' && preset?.model && preset.model !== 'parent' ? preset.model : ''),
    reasoning: input.reasoning || bound?.engineReasoning || 'default',
    permissionMode: preset && engineId !== 'pi-studio'
      ? 'cli_default' : input.permissionMode || bound?.enginePermissionMode || 'cli_default',
    executionHostId: input.executionHostId || bound?.executionHostId || 'local',
    isolation: input.isolation || preset?.defaultIsolation || defaults.defaultIsolation || 'worktree',
  };
}

module.exports = { composeUnifiedAgent, resolveRoleCapabilities, resolveThreadExecution };
