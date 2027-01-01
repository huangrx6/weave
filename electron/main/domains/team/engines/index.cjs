'use strict';

const catalog = require('./catalog.cjs');
const { resolveRoleCapabilities } = require('../agent-resolver.cjs');
const discovery = require('./discovery.cjs');
const capabilityOverlay = require('./capability-overlay.cjs');
const teamMcpBridge = require('./team-mcp-bridge.cjs');
const {
  executePiStudioAdapter,
  updateActivePiStudioPermissionMode,
} = require('./adapters/pi-studio-adapter.cjs');
const { executeStreamCliAdapter } = require('./adapters/stream-cli-adapter.cjs');
const { executePtyAdapter } = require('./adapters/pty-adapter.cjs');
const { createUsageReporter } = require('./engine-usage.cjs');

/**
 * Unified Team Agent Engine router.
 *
 * - Routes `pi-studio` to the native Pi Durable adapter.
 * - For external official CLIs:
 *   1. Validates execution location (`local` vs configured SSH `remote_hosts`).
 *   2. Prepares Worktree-scoped Skill symlinks + `.git/info/exclude` + per-run
 *      temporary MCP config + loopback `pi-studio-team` MCP bridge.
 *   3. Dispatches to the engine's primary protocol (`stream-json` or `pty`).
 *   4. Guarantees 100% cleanup of overlays and temporary tokens in `finally`.
 */

const { executeRemoteHostTask } = require('./adapters/remote-adapter.cjs');

function applyEngineSettingsToBot(bot, enginePref) {
  if (!bot || !enginePref || typeof enginePref !== 'object') return resolveRoleCapabilities(bot);
  const botCustom = bot.customEngine && typeof bot.customEngine === 'object' ? bot.customEngine : {};
  const prefArgs = catalog.splitCliArgs(enginePref.extraArgs);
  const botArgs = Array.isArray(botCustom.args) ? botCustom.args : [];
  const mergedArgs = [...prefArgs, ...botArgs];
  const mergedBinary = (typeof botCustom.binaryPath === 'string' && botCustom.binaryPath.trim())
    ? botCustom.binaryPath.trim()
    : (typeof enginePref.binaryOverride === 'string' ? enginePref.binaryOverride.trim() : '');

  return resolveRoleCapabilities({
    ...bot,
    engineModel: bot.engineModel || enginePref.defaultModel || '',
    engineReasoning: bot.engineReasoning && bot.engineReasoning !== 'default'
      ? bot.engineReasoning
      : (enginePref.defaultReasoning || 'default'),
    enginePermissionMode: bot.enginePermissionMode && bot.enginePermissionMode !== 'cli_default'
      ? bot.enginePermissionMode
      : (enginePref.defaultPermissionMode || 'cli_default'),
    harnessProfileId: (typeof bot.harnessProfileId === 'string' && bot.harnessProfileId.trim())
      ? bot.harnessProfileId.trim()
      : (typeof bot.harnessId === 'string' && bot.harnessId.trim())
        ? bot.harnessId.trim()
        : (typeof enginePref.harnessProfileId === 'string' ? enginePref.harnessProfileId.trim() : ''),
    customEngine: {
      ...botCustom,
      ...(mergedBinary ? { binaryPath: mergedBinary } : {}),
      ...(mergedArgs.length ? { args: mergedArgs } : {}),
    },
  });
}

function readEnginePreferenceSafe(engineId) {
  try {
    const { getTeamSettings } = require('../team-store.cjs');
    return getTeamSettings().engines?.[engineId] || null;
  } catch {
    return null;
  }
}

/**
 * Strictly opt-in Harness addendum injection for external CLI engines.
 * Only appends when the engine (or bot) explicitly selects a Harness profile,
 * the profile exists, its `addendum` section is enabled, and `customInstructions`
 * is non-empty. Never injects by default.
 */
function resolveExternalEngineHarnessBlock(harnessProfileId) {
  const id = typeof harnessProfileId === 'string' ? harnessProfileId.trim() : '';
  if (!id) return '';
  try {
    const { getHarnessProfileById } = require('../../../core/app-settings.cjs');
    const profile = getHarnessProfileById(id);
    if (!profile || profile.sections?.addendum === false) return '';
    const instructions = String(profile.customInstructions || '').trim();
    if (!instructions) return '';
    const title = String(profile.name || profile.id || 'Harness').trim();
    return `【附加指令（Harness · ${title}）】\n${instructions}`;
  } catch {
    return '';
  }
}

async function executeWithEngineAdapter({
  readRoleMemory,
  takeCliReference,
  task,
  thread,
  bot,
  run,
  worktreeInfo,
  prompt,
  mentions,
  userImages,
  signal = new AbortController().signal,
  onTeamChange,
  onCodexUsage,
  onTranscriptUpdate,
  onSteerReady,
}) {
  signal.throwIfAborted();
  const spec = catalog.getEngineSpec(bot?.engineId);
  const configuredBot = spec.id === 'pi-studio'
    ? bot
    : applyEngineSettingsToBot(bot, readEnginePreferenceSafe(spec.id));

  const effectiveBot = task?.fileAccess === 'read-only' && spec.id !== 'pi-studio'
    ? { ...configuredBot, enginePermissionMode: 'cli_default' }
    : configuredBot;

  // A read-only turn must use an explicit CLI permission mode, even when
  // the role otherwise starts an interactive terminal.
  const localCli = spec.id === 'claude-code' || spec.id === 'codex';
  const remote = effectiveBot?.executionHostId && effectiveBot.executionHostId !== 'local';
  const custom = remote ? bot.customEngine : effectiveBot?.customEngine;
  catalog.validateCliOptions(spec, custom, {
    room: Boolean(thread?.roomId || worktreeInfo?.roomId || worktreeInfo?.shared),
    readOnly: task?.fileAccess === 'read-only',
  });
  if (task?.manualLead && (remote || (!localCli && spec.id !== 'pi-studio') || task.fileAccess !== 'read-only')) {
    throw new Error('计划分工时，项目经理必须使用本地 Weave、Claude Code 或 Codex 的只读模式。');
  }
  if (task.managedCli) {
    if (!catalog.managedCli(bot)) throw new Error('此引擎无法使用 Weave 托管工具。');
    if (userImages?.length) throw new Error('托管 CLI 仅支持文本，请移除图片或选择支持图片的 Weave 模型。');
    const cliBinding = await require('./room-cli.cjs').projectCliBinding(effectiveBot);
    signal.throwIfAborted();
    const readReference = () => {
      const reference = takeCliReference?.(spec.id);
      reference?.sent();
      return reference?.text;
    };
    return executePiStudioAdapter({ task, bot: effectiveBot, run, worktreeInfo, prompt, mentions,
      signal, onTranscriptUpdate, onSteerReady, cliBinding, readRoleMemory: readReference });
  }
  const structuredRead = task?.fileAccess === 'read-only' && spec.id !== 'pi-studio';
  if (structuredRead && (remote || !localCli)) {
    throw new Error(spec.name + ' 无法保证本轮只读，请选择本地 Weave、Claude Code 或 Codex。');
  }
  const harnessBlock = remote || spec.id === 'pi-studio'
    ? ''
    : resolveExternalEngineHarnessBlock(effectiveBot?.harnessProfileId);
  const promptWithHarness = [prompt, harnessBlock].filter(Boolean).join('\n\n');
  const reportUsage = createUsageReporter({ task, thread, bot: effectiveBot, spec, run, onCodexUsage });

  if (remote) {
    // Local CLI overrides can include local paths and private arguments.
    return executeRemoteHostTask({ task, bot: { ...effectiveBot, customEngine: bot.customEngine }, prompt: promptWithHarness, signal, userImages, reportUsage });
  }

  if (spec.id === 'pi-studio') {
    return executePiStudioAdapter({ task, bot: effectiveBot, run, worktreeInfo, prompt, mentions, userImages, signal, onTranscriptUpdate, onSteerReady, readRoleMemory });
  }

  const overlay = await capabilityOverlay.prepareCapabilityOverlay({
    task, answerEventId: run?.id,
    bot: effectiveBot,
    executionCwd: worktreeInfo.cwd,
    isolated: Boolean(worktreeInfo.isolated),
    shared: Boolean(worktreeInfo.roomId || worktreeInfo.shared),
    onTeamChange,
  });

  const effectivePrompt = overlay.skillPromptBlock
    ? `${promptWithHarness}\n${overlay.skillPromptBlock}`
    : promptWithHarness;

  try {
    // A conversation turn has pipes for stdin/stdout, never an interactive
    // TTY. The separate thread terminal owns TUI startup and reconnection.
    if (spec.protocol === 'pty') {
      return await executePtyAdapter({
        task,
        bot: effectiveBot,
        worktreeInfo,
        prompt: effectivePrompt,
        overlay,
        signal,
        onTranscriptUpdate,
      });
    }
    // A one-task grant is applied after role defaults, never persisted on
    // the role. Free-form CLI flags must not override the approved sandbox.
    const workspaceEdits = task?.allowWorkspaceEdits === true && spec.id === 'codex'
      && task.fileAccess !== 'read-only' && task.resetSession && thread?.kind === 'worker'
      && worktreeInfo.isolated && thread.parentThreadId && worktreeInfo.roomId === thread.parentThreadId;
    return await executeStreamCliAdapter({
      task,
      takeCliReference,
      reportUsage,
      bot: workspaceEdits
        ? { ...effectiveBot, enginePermissionMode: 'workspace_auto', customEngine: { ...effectiveBot.customEngine, args: [] } }
        : effectiveBot,
      worktreeInfo,
      prompt: effectivePrompt,
      overlay,
      signal,
      onTranscriptUpdate,
    });
  } finally {
    overlay.cleanup();
  }
}

module.exports = {
  ...catalog,
  roomCliSource: require('./room-cli.cjs').roomCliSource,
  ...discovery,
  ...capabilityOverlay,
  ...teamMcpBridge,
  applyEngineSettingsToBot,
  resolveExternalEngineHarnessBlock,
  executePiStudioAdapter,
  executePtyAdapter,
  executeStreamCliAdapter,
  executeWithEngineAdapter,
  updateActivePiStudioPermissionMode,
};
