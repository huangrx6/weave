'use strict';

const { spawn } = require('node:child_process');
const { conversationConnection } = require('../connection.cjs');
const readline = require('node:readline');
const { probeModels } = require('../model-options.cjs');
const { cliSessionId } = require('../catalog.cjs');
const { cliMemoryInput } = require('../cli-memory-input.cjs');
const { cliEnvironment, resolveEngineBinary } = require('../discovery.cjs');
const { createCliUsage } = require('../engine-usage.cjs');
const { redactString } = require('../../../logs/index.cjs');
const { createStreamUpdates } = require('../../team-stream-updates.cjs');
const {
  DETACHED_SPAWN,
  appendThought,
  completedEditPatch,
  taskSnapshot,
  transcriptTimeline,
  createTailBuffer,
  killProcessTree,
  truncateToolArguments,
} = require('./process-utils.cjs');

const MAX_TEXT_CHARS = 196_608;
const MAX_THINKING_CHARS = 65_536;
const MAX_STDERR_CHARS = 32_768;
const MAX_RAW_LINES = 200;
const MAX_TOOL_CALLS = 80;
const USER_EVENTS = new Set(['user', 'user_message', 'user_input']);
const STREAM_EMIT_INTERVAL_MS = 120;
const AGY_DEFAULT_FALLBACK_MODEL = 'gemini-4-carbon-medium';
const AGY_MODEL_CACHE_TTL_MS = 10 * 60_000;

let cachedAgyDefaultModel = '';
let cachedAgyDefaultModelAt = 0;

// Keep only the public action. Collaboration frames may also carry prompts,
// responses from other agents and private thread IDs.
function codexAction(item) {
  switch (item.type) {
    case 'command_execution':
      return { name: item.type, args: item.command ? { command: item.command } : {} };
    case 'mcp_tool_call':
      return { name: item.tool || item.type, args: {} };
    case 'file_change': {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const first = changes[0]?.path;
      const file = typeof first === 'string' ? first.split(/[\\/]/).pop() : '';
      const message = changes.length > 1 ? `${file ? file + ' 等 ' : ''}${changes.length} 个文件` : file;
      return { name: item.type, args: message ? { message } : {} };
    }
    case 'web_search':
      return { name: item.type, args: typeof item.query === 'string' && item.query ? { query: redactString(item.query).slice(0, 140) } : {} };
    case 'collab_tool_call': {
      const labels = { spawn_agent: '启动子智能体', send_input: '发送消息', wait: '等待结果', close_agent: '结束子智能体' };
      return { name: item.type, args: Object.hasOwn(labels, item.tool) ? { message: labels[item.tool] } : {} };
    }
  }
}

function stripShellCommandWrapper(command) {
  const raw = String(command || '').trim();
  if (!raw) return '';
  const match = raw.match(/^(?:\/(?:usr\/)?bin\/(?:zsh|bash|sh)|zsh|bash|sh)\s+-(?:l?c)\s+([\s\S]+)$/);
  if (!match) return raw;
  let inner = match[1].trim();
  if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
    inner = inner.slice(1, -1);
  }
  return inner.trim() || raw;
}

function formatCliErrorSummary(rawMessage) {
  let text = String(rawMessage || '').trim();
  if (!text) return '无错误输出';
  const agyIdx = text.indexOf('AGY_ERROR:');
  if (agyIdx !== -1) {
    const jsonPart = text.slice(agyIdx + 'AGY_ERROR:'.length).trim();
    try {
      const parsed = JSON.parse(jsonPart);
      if (parsed && typeof parsed.short_error === 'string' && parsed.short_error.trim()) {
        return redactString(parsed.short_error.trim()).slice(-500);
      }
    } catch {
      // Fall through to trimmed prefix.
    }
    const prefix = text.slice(0, agyIdx).trim();
    if (prefix) text = prefix;
  }
  return redactString(text.replace(/^error:\s*/i, '')).slice(-500);
}

async function resolveDefaultAgyModel(binaryPath, env) {
  try {
    const { getTeamSettings } = require('../../team-store.cjs');
    const configured = getTeamSettings()?.engines?.['antigravity-cli']?.defaultModel;
    if (typeof configured === 'string' && configured.trim()) {
      return configured.trim();
    }
  } catch {
    // Ignore when running in isolated unit tests without DB.
  }
  if (cachedAgyDefaultModel && Date.now() - cachedAgyDefaultModelAt < AGY_MODEL_CACHE_TTL_MS) {
    return cachedAgyDefaultModel;
  }
  if (binaryPath && process.env.NODE_ENV !== 'test') {
    try {
      const models = await probeModels('antigravity-cli', binaryPath, env);
      const modelIds = models.map(model => model.id);
      const preferred = modelIds.find((id) => /gemini-.*carbon-medium|gemini-.*neon-medium|claude-sonnet/i.test(id))
        || modelIds[0]
        || '';
      if (preferred) {
        cachedAgyDefaultModel = preferred;
        cachedAgyDefaultModelAt = Date.now();
        return preferred;
      }
    } catch {
      // Fall back to known default below.
    }
  }
  return AGY_DEFAULT_FALLBACK_MODEL;
}

/**
 * Headless JSON-stream adapter for official coding agent CLIs:
 * - Claude Code (`claude -p --output-format stream-json --verbose`)
 * - Codex CLI (`codex exec --json`)
 * - OpenCode (`opencode run --format json`)
 * - Gemini CLI (`gemini -p ... -o stream-json`)
 * - Qwen Code (`qwen -p ... --output-format stream-json`)
 * - Cursor Agent (`cursor-agent -p ... --output-format stream-json`)
 * - Antigravity / Kimi / CodeBuddy / Copilot / Droid / Pi CLI
 */

function buildStreamCliInvocation(spec, { bot, prompt, sessionId = '', overlay, isolated = true, readOnly = false, piped = false }) {
  if (readOnly && spec.id !== 'claude-code' && spec.id !== 'codex') {
    throw new Error('该 CLI 不支持受限只读执行。');
  }
  const model = String(bot?.engineModel || '').trim();
  const reasoning = String(bot?.engineReasoning || 'default').trim();
  const perm = readOnly ? 'cli_default' : String(bot?.enginePermissionMode || 'cli_default').trim();
  const extraOverlayArgs = Array.isArray(overlay?.extraArgs) ? overlay.extraArgs : [];
  // A role's free-form arguments can override --sandbox/--permission-mode.
  // Keep binary and environment configuration, but no extra flags on a read-only request.
  const customArgs = !readOnly && Array.isArray(bot?.customEngine?.args) ? bot.customEngine.args : [];

  switch (spec.id) {
    case 'claude-code': {
      const args = ['-p', ...(piped ? [] : [prompt]), '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
      if (model) args.push('--model', model);
      if (reasoning !== 'default' && spec.reasoningLevels?.includes(reasoning)) args.push('--effort', reasoning);
      if (sessionId) args.push('--resume', sessionId);
      if (readOnly) args.push('--permission-mode', 'plan');
      else if (perm === 'workspace_auto') args.push('--permission-mode', 'acceptEdits');
      else if (perm === 'full_auto') args.push('--dangerously-skip-permissions');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'codex': {
      const resuming = Boolean(sessionId);
      const args = resuming ? ['exec', 'resume', '--json'] : ['exec', '--json'];
      if (!isolated) args.push('--skip-git-repo-check');
      if (model) args.push('--model', model);
      if (reasoning && reasoning !== 'default' && reasoning !== 'off') {
        args.push('-c', `model_reasoning_effort=${JSON.stringify(reasoning)}`);
      }
      if (readOnly) {
        if (resuming) args.push('-c', 'sandbox_mode="read-only"');
        else args.push('--sandbox', 'read-only');
      } else if (perm === 'workspace_auto') {
        if (resuming) args.push('-c', 'sandbox_mode="workspace-write"');
        else args.push('--sandbox', 'workspace-write');
      } else if (perm === 'full_auto') {
        args.push('--dangerously-bypass-approvals-and-sandbox');
      }
      args.push(...extraOverlayArgs, ...customArgs, '--');
      if (resuming) args.push(sessionId);
      args.push(piped ? '-' : prompt);
      return { args };
    }
    case 'opencode': {
      const args = ['run', '--format', 'json'];
      if (reasoning !== 'off') args.push('--thinking');
      if (model) args.push('--model', model);
      if (sessionId) args.push('--session', sessionId);
      if (reasoning && reasoning !== 'default') {
        args.push('--variant', reasoning === 'off' ? 'none' : reasoning);
      }
      if (perm === 'full_auto') args.push('--auto');
      args.push(...extraOverlayArgs, ...customArgs);
      if (!piped) args.push('--', prompt);
      return { args };
    }
    case 'gemini-cli': {
      const args = [...(piped ? [] : ['-p', prompt]), '-o', 'stream-json'];
      if (model) args.push('-m', model);
      if (sessionId) args.push('--resume', sessionId);
      if (perm === 'full_auto') args.push('--yolo');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'qwen-code': {
      const args = [...(piped ? [] : ['-p', prompt]), '--output-format', 'stream-json'];
      if (model) args.push('-m', model);
      if (sessionId) args.push('--resume', sessionId);
      if (perm === 'full_auto') args.push('--yolo');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'cursor-agent': {
      const args = ['-p', prompt, '--output-format', 'stream-json'];
      if (model) args.push('--model', model);
      if (sessionId) args.push('--resume', sessionId);
      if (perm === 'full_auto') args.push('--force');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'kimi-cli': {
      const args = ['--print', '-p', prompt];
      if (model) args.push('--model', model);
      if (perm === 'full_auto') args.push('--yolo');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'codebuddy-cli': {
      const args = ['-p', prompt, '--output-format', 'stream-json'];
      if (model) args.push('--model', model);
      if (perm === 'full_auto') args.push('--dangerously-skip-permissions');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'antigravity-cli': {
      const effectiveModel = model || AGY_DEFAULT_FALLBACK_MODEL;
      const args = [...(piped ? ['--input-format', 'stream-json'] : ['-p', prompt]),
        '--output-format', 'stream-json', '--model', effectiveModel];
      if (sessionId) args.push(piped ? '--conversation' : '--resume', sessionId);
      if (reasoning && reasoning !== 'default' && reasoning !== 'off') {
        args.push('--effort', reasoning);
      }
      if (perm === 'full_auto') args.push('--dangerously-skip-permissions');
      else if (perm === 'workspace_auto') args.push('--mode', 'accept-edits');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'copilot-cli': {
      const args = piped ? [] : ['-p', prompt];
      if (model) args.push('--model', model);
      if (reasoning !== 'default' && spec.reasoningLevels?.includes(reasoning)) args.push('--effort', reasoning);
      if (perm === 'full_auto') args.push('--allow-all-tools');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'factory-droid': {
      const args = ['exec', prompt];
      if (model) args.push('--model', model);
      if (reasoning !== 'default' && spec.reasoningLevels?.includes(reasoning)) args.push('--reasoning-effort', reasoning);
      if (perm === 'full_auto') args.push('--auto', 'high');
      else if (perm === 'workspace_auto') args.push('--auto', 'medium');
      args.push(...extraOverlayArgs, ...customArgs);
      return { args };
    }
    case 'pi-cli': {
      const args = ['-p', '--mode', 'json', '--no-session'];
      if (model) args.push('--model', model);
      if (reasoning && reasoning !== 'default') args.push('--thinking', reasoning);
      args.push(...extraOverlayArgs, ...customArgs, '--', prompt);
      return { args };
    }
    default: {
      const args = customArgs.length
        ? customArgs.map((arg) => arg.replace(/\{\{prompt\}\}/g, () => prompt))
        : ['-p', prompt];
      if (!customArgs.some((arg) => arg.includes('{{prompt}}')) && customArgs.length > 0) {
        args.push(prompt);
      }
      return { args };
    }
  }
}

function createStreamAccumulator(prompt, engineId = '', task) {
  const startedAt = Date.now();
  // An empty display text is deliberate. Never replace it with execution instructions.
  const userText = (typeof task?.displayText === 'string' ? task.displayText : String(prompt || '')).slice(0, 8_000);
  const claude = engineId === 'claude-code';
  const textBuf = createTailBuffer(MAX_TEXT_CHARS, '\n');
  const thinkingBuf = createTailBuffer(MAX_THINKING_CHARS, '\n');
  const liveTextBuf = createTailBuffer(MAX_TEXT_CHARS, '');
  const liveThinkingBuf = createTailBuffer(MAX_THINKING_CHARS, '');
  const meter = createCliUsage(engineId, task);
  const state = {
    sessionId: '',
    toolCalls: [],
    errors: [],
    rawLines: [],
    get tokens() { return meter.read()?.totalTokens ?? 0; },
    get costUsd() { return meter.read()?.costUsd ?? 0; },
    finalResultText: '',
    claudeCompleted: false,
    terminalError: false,
  };

  const pendingMessages = new Map();
  const itemReasoningMap = new Map();
  const MAX_TIMELINE_ITEMS = 400;
  const MAX_TEXT_SEGMENT_CHARS = 16_000;
  const timeline = [];
  const timelineToolById = new Map();
  let thoughtSeq = 0;
  let compactionSeq = 0;
  let compacting;
  let plan;
  let textSeq = 0;

  function pushTimelineEntry(entry) {
    if (timeline.length >= MAX_TIMELINE_ITEMS) {
      const removed = timeline.shift();
      if (removed?.type === 'toolCall' && removed.id) timelineToolById.delete(removed.id);
      if (removed?.type === 'text' && pendingMessages.get(removed.itemId) === removed) pendingMessages.delete(removed.itemId);
    }
    timeline.push(entry);
  }

  // Codex sends snapshots of individual messages. Only replace a snapshot of
  // the same item, keeping the final reply separate from progress and tools.
  function pushCodexMessage(itemId, text, completed, phase) {
    let entry = pendingMessages.get(itemId);
    if (!entry && text) {
      entry = { type: 'text', id: `cli-text-${++textSeq}`, itemId };
      pushTimelineEntry(entry);
    }
    if (entry) {
      entry.text = text.slice(-MAX_TEXT_SEGMENT_CHARS);
      entry.completed = completed;
      if (phase) entry.phase = phase;
    }
    if (completed) {
      pendingMessages.delete(itemId);
      textBuf.push(text);
    } else if (entry) {
      pendingMessages.set(itemId, entry);
    }
    liveTextBuf.clear();
    if (pendingMessages.size) liveTextBuf.push(Array.from(pendingMessages.values(), item => item.text).join('\n'));
  }

  function pushAssistantText(text, { live = false, separate = false } = {}) {
    const raw = String(text || '');
    if (!raw) return;
    if (live) {
      liveTextBuf.push(raw);
    } else {
      textBuf.push(raw);
    }
    const tail = timeline[timeline.length - 1];
    if (!separate && tail && tail.type === 'text') {
      if (!live && tail.live) {
        tail.text = raw.slice(-MAX_TEXT_SEGMENT_CHARS);
      } else {
        const sep = live ? '' : (tail.text && !tail.text.endsWith('\n') ? '\n' : '');
        const next = `${tail.text}${sep}${raw}`;
        tail.text = next.length > MAX_TEXT_SEGMENT_CHARS ? next.slice(-MAX_TEXT_SEGMENT_CHARS) : next;
      }
      tail.live = live;
      return;
    }
    textSeq += 1;
    pushTimelineEntry({
      type: 'text',
      id: `cli-text-${textSeq}`,
      text: raw.slice(-MAX_TEXT_SEGMENT_CHARS),
      live,
    });
  }

  function clearLiveTimelineEntries() {
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      if (timeline[i].live) timeline.splice(i, 1);
    }
  }

  function pushThinkingText(text, { live = false, replaceLive = false } = {}) {
    const raw = String(text || '');
    if (!raw) return;
    if (live) {
      if (replaceLive) liveThinkingBuf.clear();
      liveThinkingBuf.push(raw);
    } else {
      thinkingBuf.push(raw);
    }
    appendThought(timeline, pushTimelineEntry, `cli-think-${++thoughtSeq}`, raw, {
      live, replace: replaceLive, separate: !live,
    });
  }

  function pushToolCall(id, name, args, status = 'completed', output = '', patch = '') {
    const resultText = typeof output === 'string' ? output.slice(-2000) : '';
    const cleanId = id ? String(id) : '';
    const normalizedArgs = args && typeof args === 'object' && typeof args.command === 'string'
      ? { ...args, command: stripShellCommandWrapper(args.command) }
      : args;
    const truncated = truncateToolArguments(normalizedArgs);
    if (cleanId) {
      const existing = state.toolCalls.find((tc) => tc.id === cleanId);
      if (existing) {
        if (name) existing.name = String(name).slice(0, 120);
        if (truncated && Object.keys(truncated).length > 0) existing.arguments = truncated;
        if (status) existing.status = status;
        if (resultText) existing.output = resultText;
        if (patch) existing.patch = patch;
        return existing;
      }
    }
    if (state.toolCalls.length >= MAX_TOOL_CALLS) {
      state.toolCalls.shift();
    }
    const item = {
      id: cleanId || `tool-${state.toolCalls.length + 1}`,
      name: String(name || 'tool').slice(0, 120),
      arguments: truncated,
      status,
      ...(resultText ? { output: resultText } : {}),
      ...(patch ? { patch } : {}),
    };
    state.toolCalls.push(item);
    const tail = timeline[timeline.length - 1];
    if (tail && !tail.claudeDelta && (tail.type === 'thinking' || tail.type === 'text')) tail.live = false;
    timelineToolById.set(item.id, item);
    pushTimelineEntry({ type: 'toolCall', id: item.id, ref: item });
    return item;
  }

  // Streamed tools already occupy their chronological position. Reconcile
  // each stretch of prose on its own side of the tool, even for identical
  // text on both sides. A tool-only update does not retract earlier prose.
  function commitClaudeBlocks(content) {
    let start = 0;
    for (let i = 0; i <= content.length; i++) {
      const tool = content[i];
      const existing = tool?.type === 'tool_use' && timelineToolById.get(tool.id);
      if (i < content.length && !existing) continue;
      if (i > start) {
        const anchor = existing ? timeline.findIndex(item => item.ref === existing) : -1;
        const suffix = anchor < 0 ? [] : timeline.splice(anchor);
        const blocks = content.slice(start, i);
        const types = new Set(blocks.map(block => block?.type));
        for (let j = timeline.length - 1; j >= 0 && timeline[j].type !== 'toolCall'; j--) {
          const item = timeline[j];
          if (item.live && types.has(item.type)) timeline.splice(j, 1);
        }
        for (const block of blocks) {
          if (block?.type === 'text' && typeof block.text === 'string') {
            pushAssistantText(block.text, { separate: true });
          } else if (block?.type === 'thinking' && !block.redacted && typeof block.thinking === 'string') {
            pushThinkingText(block.thinking);
          } else if (block?.type === 'tool_use') {
            pushToolCall(block.id, block.name, block.input, 'running');
          }
        }
        suffix.forEach(pushTimelineEntry);
      }
      if (existing) pushToolCall(tool.id, tool.name, tool.input, existing.status);
      start = i + 1;
    }
  }

  function ingestLine(line) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return;

    let obj = null;
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        obj = JSON.parse(trimmed);
      } catch {
        obj = null;
      }
    }
    if (obj) {
      const sid = obj.session_id || obj.sessionID || obj.thread_id || obj.conversation_id
        || obj.part?.sessionID || obj.session?.id || obj.step_update?.conversation_id;
      if (!state.sessionId && !obj.parent_tool_use_id && typeof sid === 'string' && sid.trim()) {
        state.sessionId = sid.trim();
      }
      meter.observe(obj);

      // A user echo may include a one-use memory reference. Keep it out of
      // both assistant output and diagnostics, including partial updates.
      if (obj.role === 'user' || obj.message?.role === 'user' || obj.part?.role === 'user'
          || USER_EVENTS.has(obj.type) || USER_EVENTS.has(obj.event) || USER_EVENTS.has(obj.item?.type)
          || USER_EVENTS.has(String(obj.step_update?.step_type || '').trim())) {
        // Claude also wraps tool results in user messages.
        if (obj.type === 'user' && Array.isArray(obj.message?.content)) {
          for (const block of obj.message.content) {
            if (block?.type !== 'tool_result' || !block.tool_use_id) continue;
            const output = typeof block.content === 'string' ? block.content
              : Array.isArray(block.content) ? block.content.filter((part) => part?.type === 'text').at(-1)?.text : '';
            pushToolCall(block.tool_use_id, '', {}, block.is_error ? 'failed' : 'completed', output);
          }
        }
        return;
      }
    }
    if (state.rawLines.length >= MAX_RAW_LINES) state.rawLines.shift();
    state.rawLines.push(trimmed.slice(0, 1_000));
    if (!obj) {
      textBuf.push(trimmed);
      return;
    }

    // Structured error events (Codex `error` / `turn.failed`, OpenCode `error`, etc.).
    if (obj.type === 'error' || obj.type === 'turn.failed') {
      if (obj.type === 'turn.failed' || (obj.type === 'error' && obj.error?.name && obj.error?.data)) state.terminalError = true;
      const errMsg = typeof obj.message === 'string'
        ? obj.message
        : [obj.error?.message, obj.error?.data?.message, obj.error?.name].find((value) => typeof value === 'string') || '';
      if (errMsg.trim()) {
        if (state.errors.length >= 16) state.errors.shift();
        state.errors.push(errMsg.trim().slice(0, 400));
      }
      return;
    }

    // Pi CLI (`pi --mode json`) session & assistant message events.
    if (obj.type === 'session' && typeof obj.id === 'string' && obj.id.trim()) {
      state.sessionId = obj.id.trim();
      return;
    }
    if (obj.type === 'message_update' && obj.assistantMessageEvent && typeof obj.assistantMessageEvent === 'object') {
      const ev = obj.assistantMessageEvent;
      if (ev.type === 'text_delta' && typeof ev.delta === 'string') {
        pushAssistantText(ev.delta, { live: true });
      } else if (ev.type === 'thinking_delta' && typeof ev.delta === 'string') {
        pushThinkingText(ev.delta, { live: true });
      }
      return;
    }
    if (obj.type === 'message_end' && obj.message?.role === 'assistant' && Array.isArray(obj.message.content)) {
      liveTextBuf.clear();
      liveThinkingBuf.clear();
      clearLiveTimelineEntries();
      for (const block of obj.message.content) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          pushAssistantText(block.text);
        } else if (block?.type === 'thinking' && !block.redacted && typeof block.thinking === 'string' && block.thinking.trim()) {
          pushThinkingText(block.thinking);
        } else if (block?.type === 'toolCall') {
          pushToolCall(block.id, block.name, block.arguments);
        }
      }
      return;
    }

    // OpenCode JSON events: { type: 'text' | 'reasoning' | 'tool_use' | 'step_finish', part: { ... } }
    if (obj.type === 'text' && typeof obj.part?.text === 'string') {
      pushAssistantText(obj.part.text);
      return;
    }
    if (obj.type === 'reasoning' && typeof obj.part?.text === 'string') {
      pushThinkingText(obj.part.text);
      return;
    }
    if (obj.type === 'tool_use' && obj.part) {
      const { part } = obj;
      const id = part.callID || part.id;
      const name = part.tool || part.name;
      const input = part.state?.input || part.input;
      const status = ['failed', 'error'].includes(part.state?.status) ? 'failed'
        : ['pending', 'running', 'in_progress'].includes(part.state?.status) ? 'running' : 'completed';
      const metadata = part.state?.metadata;
      if (status === 'completed' && name === 'todowrite') {
        plan = taskSnapshot(metadata?.todos ?? input?.todos, id) ?? plan;
      }
      pushToolCall(id, name === 'todowrite' ? 'todo' : name, input, status, part.state?.output || part.state?.error,
        status === 'completed' ? completedEditPatch(name, metadata) : '');
      return;
    }

    // Claude can announce the boundary without a prior status. A null
    // status on its own does not prove a summary was written.
    if (claude && obj.type === 'system' && obj.subtype === 'status') {
      if (obj.status === 'compacting' && !compacting) {
        compacting = { type: 'compaction', id: 'compaction:' + compactionSeq++, status: 'running', manual: false };
        pushTimelineEntry(compacting);
      }
      return;
    }
    if (claude && obj.type === 'system' && obj.subtype === 'compact_boundary') {
      const block = compacting || { type: 'compaction', id: 'compaction:' + compactionSeq++ };
      block.status = 'completed';
      block.manual = obj.compact_metadata?.trigger === 'manual';
      if (!compacting) pushTimelineEntry(block);
      compacting = undefined;
      return;
    }

    // Claude sends both deltas and an authoritative assistant block.
    if (obj.type === 'stream_event') {
      const event = obj.event;
      if (event?.type === 'message_start') {
        for (const item of timeline) if (item.claudeDelta) item.live = false;
      } else if (event?.type === 'content_block_delta') {
        if (event.delta?.type === 'text_delta' && event.delta.text) {
          const tail = timeline.at(-1);
          pushAssistantText(event.delta.text, { live: true, separate: !tail?.live || tail.index !== event.index });
          Object.assign(timeline.at(-1), { claudeDelta: true, index: event.index });
        } else if (event.delta?.type === 'thinking_delta' && event.delta.thinking) {
          pushThinkingText(event.delta.thinking, { live: true });
          timeline.at(-1).claudeDelta = true;
        }
      } else if (event?.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
        const block = event.content_block;
        pushToolCall(block.id, block.name, block.input, 'running');
      }
      return;
    }
    if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
      liveTextBuf.clear();
      liveThinkingBuf.clear();
      commitClaudeBlocks(obj.message.content);
      return;
    }
    if (obj.type === 'result' && (obj.is_error === true || (claude && /^error(?:_|$)/.test(obj.subtype)))) {
      state.terminalError = true;
      if (state.errors.length >= 16) state.errors.shift();
      state.errors.push(formatCliErrorSummary(obj.result || obj.errors?.at?.(-1) || (claude && obj.subtype) || '引擎报告执行失败'));
      return;
    }
    if (claude && obj.type === 'result') {
      // A successful tool-only turn can legitimately have no result text.
      state.claudeCompleted = obj.subtype === 'success'
        || (!obj.subtype && (obj.is_error === false || typeof obj.result === 'string'));
    }
    if (obj.type === 'result' && typeof obj.result === 'string' && obj.result.trim()) {
      state.finalResultText = obj.result.trim().slice(0, MAX_TEXT_CHARS);
      return;
    }

    // Antigravity CLI (`agy -p ... --output-format stream-json`) NDJSON events.
    if (typeof obj.event === 'string') {
      if (obj.event === 'init') {
        const convId = obj.conversation_id || obj.init?.conversation_id;
        if (!state.sessionId && typeof convId === 'string' && convId.trim()) state.sessionId = convId.trim();
        return;
      }
      if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
        const su = obj.step_update;
        if (typeof su.text_delta === 'string' && su.text_delta) {
          pushAssistantText(su.text_delta, { live: true });
        }
        if (typeof su.thinking_delta === 'string' && su.thinking_delta) {
          pushThinkingText(su.thinking_delta, { live: true });
        } else if (typeof su.thought_delta === 'string' && su.thought_delta) {
          pushThinkingText(su.thought_delta, { live: true });
        }
        const stepType = String(su.step_type || '').trim();
        if (
          stepType
          && stepType !== 'agent_response'
          && stepType !== 'planner_response'
        ) {
          const stepId = `agy-step-${su.step_index ?? state.toolCalls.length + 1}`;
          const stepStatus = su.state === 'DONE' ? 'completed' : su.state === 'ERROR' ? 'failed' : 'running';
          const summaryArg = su.command || su.path || su.query || su.summary || su.tool_name || '';
          pushToolCall(
            stepId,
            su.tool_name || stepType,
            summaryArg ? { command: String(summaryArg) } : {},
            stepStatus,
          );
        }
        return;
      }
      if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
        const res = obj.result;
        if (!state.sessionId && typeof res.conversation_id === 'string' && res.conversation_id.trim()) {
          state.sessionId = res.conversation_id.trim();
        }
        if (typeof res.response === 'string' && res.response.trim()) {
          state.finalResultText = res.response.trim().slice(0, MAX_TEXT_CHARS);
          liveTextBuf.clear();
        }
        if (res.status === 'ERROR' || res.error) {
          state.terminalError = true;
          const errText = formatCliErrorSummary(typeof res.error === 'string' ? res.error : res.error?.message || res.message);
          if (errText) state.errors.push(errText);
        }
        return;
      }
    }

    // Codex exec --json events: item.started / item.updated / item.completed
    if (obj.item && typeof obj.item === 'object') {
      const itemId = String(obj.item.id || '');
      const isCompleted = obj.type === 'item.completed';
      const isStarted = obj.type === 'item.started';
      if (obj.item.type === 'agent_message' && typeof obj.item.text === 'string') {
        pushCodexMessage(itemId, obj.item.text, isCompleted, obj.item.phase);
        return;
      }
      if (obj.item.type === 'reasoning' && typeof obj.item.text === 'string') {
        if (isCompleted) {
          if (itemId) itemReasoningMap.delete(itemId);
          liveThinkingBuf.clear();
          const tail = timeline[timeline.length - 1];
          if (tail && tail.type === 'thinking' && tail.live) {
            appendThought(timeline, pushTimelineEntry, tail.id, obj.item.text, { replace: true });
            thinkingBuf.push(obj.item.text);
          } else {
            pushThinkingText(obj.item.text);
          }
        } else if (itemId) {
          itemReasoningMap.set(itemId, obj.item.text);
          pushThinkingText([...itemReasoningMap.values()].join('\n'), { live: true, replaceLive: true });
        } else {
          pushThinkingText(obj.item.text, { live: true, replaceLive: true });
        }
        return;
      }
      const action = codexAction(obj.item);
      if (action) {
        const failed = obj.item.status === 'failed' || obj.item.status === 'declined'
          || (Number.isInteger(obj.item.exit_code) && obj.item.exit_code !== 0);
        const status = failed ? 'failed' : isCompleted ? 'completed' : 'running';
        const call = pushToolCall(
          itemId || `codex-${state.toolCalls.length + 1}`,
          action.name,
          action.args,
          status,
          obj.item.type === 'command_execution' && typeof obj.item.aggregated_output === 'string' ? obj.item.aggregated_output : '',
        );
        // Only measure paired item events. This is elapsed tool time observed
        // locally, not model generation time or an estimate of HTTP latency.
        if (isStarted) call.observedAt ??= Date.now();
        if (isCompleted) {
          if (call.observedAt != null) call.durationMs ??= Math.max(0, Date.now() - call.observedAt);
          if (Number.isSafeInteger(obj.item.exit_code)) call.exitCode = obj.item.exit_code;
        }
        return;
      }
    }

    // Generic text delta / message content fallback (Gemini CLI, Pi CLI, etc.).
    if (typeof obj.content === 'string') {
      textBuf.push(obj.content);
    } else if (typeof obj.delta === 'string') {
      textBuf.push(obj.delta);
    } else if (typeof obj.text === 'string') {
      textBuf.push(obj.text);
    }
  }

  function buildTranscript() {
    const assistantBlocks = [];
    let hasTimelineText = false;
    if (timeline.length > 0) {
      for (const entry of transcriptTimeline(timeline)) {
        if (entry.type === 'compaction') {
          assistantBlocks.push({ ...entry });
        } else if (entry.type === 'thinking') {
          const clean = String(entry.thinking || '').trim();
          if (clean) assistantBlocks.push({ type: 'thinking', id: entry.id, thinking: clean });
        } else if (entry.type === 'toolCall' && entry.ref) {
          const tc = entry.ref;
          assistantBlocks.push({
            type: 'toolCall',
            id: tc.id,
            name: tc.name,
            arguments: tc.arguments,
            status: tc.status || 'completed',
            ...(tc.durationMs != null ? { durationMs: tc.durationMs } : {}),
            ...(tc.exitCode != null ? { exitCode: tc.exitCode } : {}),
            ...(tc.patch ? { patch: tc.patch } : {}),
            ...(tc.output ? { output: tc.output } : {}),
          });
        } else if (entry.type === 'text') {
          const clean = String(entry.text || '').trim();
          if (clean) {
            hasTimelineText = true;
            assistantBlocks.push({ type: 'text', id: entry.id, text: clean });
          }
        }
      }
      if (!hasTimelineText) {
        const mergedText = textBuf.toString(liveTextBuf.toString()).trim();
        const rawBody = state.finalResultText || mergedText || '';
        const body = rawBody.length > 16_000 ? rawBody.slice(-16_000) : rawBody;
        if (body) assistantBlocks.push({ type: 'text', text: body });
      }
    } else {
      const thinking = thinkingBuf.toString(liveThinkingBuf.toString()).trim();
      if (thinking) assistantBlocks.push({ type: 'thinking', thinking });
      for (const tc of state.toolCalls.slice(-50)) {
        assistantBlocks.push({
          type: 'toolCall',
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
          status: tc.status || 'completed',
          ...(tc.durationMs != null ? { durationMs: tc.durationMs } : {}),
          ...(tc.exitCode != null ? { exitCode: tc.exitCode } : {}),
          ...(tc.patch ? { patch: tc.patch } : {}),
          ...(tc.output ? { output: tc.output } : {}),
        });
      }
      const mergedText = textBuf.toString(liveTextBuf.toString()).trim();
      const rawBody = state.finalResultText || mergedText || '';
      const body = rawBody.length > 16_000 ? rawBody.slice(-16_000) : rawBody;
      if (body) assistantBlocks.push({ type: 'text', text: body });
    }

    // Claude normally repeats the last assistant text in result, but some
    // turns deliver the final answer (including plan JSON) only there.
    // Reconcile the rendered copy, never mutate the timeline during a read.
    if (claude && hasTimelineText && state.finalResultText && !state.terminalError) {
      const final = state.finalResultText.slice(-MAX_TEXT_SEGMENT_CHARS);
      const lastText = assistantBlocks.findLast(block => block.type === 'text');
      if (lastText.text !== final) {
        if (lastText === assistantBlocks.at(-1) && final.startsWith(lastText.text)) {
          lastText.text = final;
        } else if (!lastText.text.endsWith('\n' + final)) {
          assistantBlocks.push({ type: 'text', id: 'cli-result', text: final });
        } else if (lastText === assistantBlocks.at(-1)) {
          // Adjacent messages may have been coalesced. Keep the final JSON
          // separate so a caller can parse it without guessing from prose.
          lastText.text = lastText.text.slice(0, -final.length).trimEnd();
          assistantBlocks.push({ type: 'text', id: 'cli-result', text: final });
        }
      }
    }

    const messages = [
      {
        role: 'user',
        content: [{ type: 'text', text: userText }],
        timestamp: startedAt,
      },
    ];
    if (assistantBlocks.length) {
      // Codex may send progress immediately followed by an independent reply.
      // Keep one ordered transcript. Never split snapshots or multiline bodies.
      const message = { role: 'assistant', content: assistantBlocks, timestamp: Date.now() };
      const last = timeline.at(-1);
      if (engineId === 'codex' && last?.type === 'text' && last.completed && last.id === assistantBlocks.at(-1).id) {
        const previous = timeline.at(-2);
        const adjacent = previous?.type === 'text' && previous.completed && (!last.itemId || previous.itemId !== last.itemId);
        if (last.phase === 'commentary') message.progressOnly = true;
        else if (last.phase === 'final_answer' || (!last.phase && adjacent)) message.finalMessageId = last.id;
      }
      messages.push(message);
    }
    if (plan) messages.push(plan);
    return messages;
  }

  function summary() {
    const mergedText = textBuf.toString(liveTextBuf.toString()).trim();
    const text = (state.finalResultText || mergedText).trim();
    // The thread supplies its own completion notice when no reply was produced.
    return text.slice(0, 600);
  }

  return { state, ingestLine, buildTranscript, summary, readUsage: meter.read, usageSnapshot: meter.snapshot };
}

async function executeStreamCliAdapter({
  takeCliReference,
  task,
  reportUsage,
  bot,
  worktreeInfo,
  prompt,
  overlay,
  signal,
  onTranscriptUpdate,
}) {
  const { spec, probe, env } = await resolveEngineBinary(bot.engineId, bot.customEngine);
  if (!probe.available || !probe.binaryPath) {
    throw new Error(`未检测到官方 CLI「${spec.name}」，请先在本机安装（${spec.installHint}）或配置自定义可执行路径`);
  }

  const effectiveBot = spec.id === 'antigravity-cli' && !String(bot?.engineModel || '').trim()
    ? { ...bot, engineModel: await resolveDefaultAgyModel(probe.binaryPath, env) }
    : bot;

  const sessionId = cliSessionId(spec, task.resetSession ? '' : task.engineSessionId);
  signal?.throwIfAborted();
  const reference = takeCliReference?.(spec.id);
  const stdin = reference && cliMemoryInput(spec.id, prompt, reference.text);
  const invocation = buildStreamCliInvocation(spec, {
    bot: effectiveBot,
    readOnly: task.fileAccess === 'read-only',
    prompt: stdin ? '' : prompt,
    piped: Boolean(stdin),
    sessionId,
    overlay,
    isolated: Boolean(worktreeInfo?.isolated),
  });

  const childEnv = {
    ...env,
    ...(worktreeInfo?.port ? { PI_WORKTREE_PORT: String(worktreeInfo.port) } : {}),
    ...(bot.customEngine?.env || {}),
    ...(overlay?.extraEnv || {}),
  };

  const connection = await conversationConnection(spec, bot, childEnv, probe);
  const acc = createStreamAccumulator(prompt, spec.id, task);
  const stderrBuf = createTailBuffer(MAX_STDERR_CHARS, '');

  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(probe.binaryPath, invocation.args, {
      cwd: worktreeInfo.cwd,
      env: cliEnvironment(probe, connection.env),
      stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      detached: DETACHED_SPAWN,
      windowsHide: true,
    });

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    let settled = false;
    let killTimer = null;
    const updates = createStreamUpdates(STREAM_EMIT_INTERVAL_MS, () => onTranscriptUpdate?.(acc.buildTranscript()));
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      updates.flush();
      if (killTimer) clearTimeout(killTimer);
      try {
        rl.close();
      } catch {
        // ignore
      }
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(value);
    };

    const onAbort = () => {
      killProcessTree(child, 'SIGTERM');
      killTimer = setTimeout(() => {
        killProcessTree(child, 'SIGKILL');
      }, 3_000);
      killTimer.unref?.();
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    let inputFailed = false;
    if (stdin) {
      const failInput = () => {
        if (settled || inputFailed || signal?.aborted) return;
        inputFailed = true;
        onAbort();
      };
      child.stdin.on('error', failInput);
      child.stdin.end(stdin, error => {
        if (error) failInput();
        else if (!settled && !inputFailed) reference.sent();
      });
    }

    rl.on('line', (line) => {
      acc.ingestLine(connection.redactor?.redact(line) ?? line);
      if (onTranscriptUpdate) updates.schedule();
    });

    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderrBuf.push(connection.redactor?.push(chunk) ?? chunk);
    }).on('end', () => {
      if (connection.redactor) stderrBuf.push(connection.redactor.push('', true));
    });

    child.on('error', (err) => {
      finish(reject, new Error(`启动 ${spec.name} 失败：${err.message}`));
    });

    child.on('close', (code) => {
      const transcript = acc.buildTranscript();
      const incomplete = spec.id === 'claude-code' && !acc.state.claudeCompleted;
      const failed = inputFailed || code !== 0 || acc.state.terminalError || incomplete;
      const usage = acc.readUsage();
      if (usage || acc.usageSnapshot) reportUsage?.(usage && { ...usage, modelId: usage.modelId || effectiveBot.engineModel },
        signal?.aborted ? 'stopped' : failed ? 'failed' : 'done', 'stream-json', acc.usageSnapshot?.());
      if (signal?.aborted) {
        finish(resolve, {
          conversationId: '',
          engineSessionId: !stdin && spec.supportsResume ? acc.state.sessionId || sessionId : '',
          status: 'stopped',
          summary: '任务已手动停止',
          tokens: acc.state.tokens,
          costUsd: acc.state.costUsd,
          transcript,
        });
        return;
      }
      if (inputFailed) {
        finish(reject, new Error('未能将本次输入交给 CLI，请检查当前版本是否支持标准输入。'));
        return;
      }
      if (code !== 0 || acc.state.terminalError) {
        if (stdin) {
          finish(reject, new Error(spec.name + ' 执行失败，已隐藏可能包含本次记忆的错误详情。'));
          return;
        }
        const structuredError = acc.state.errors.at(-1) || '';
        const stderrText = structuredError || stderrBuf.toString().trim()
          || acc.state.rawLines.filter((line) => !line.startsWith('{') && !line.startsWith('[')).slice(-5).join('\n');
        finish(reject, new Error(`${spec.name} 执行失败${code ? `（退出码 ${code}）` : ''}：${formatCliErrorSummary(stderrText)}`));
        return;
      }
      if (incomplete) {
        finish(reject, new Error('Claude Code 未返回完整的执行结果，请检查本轮输出后重试。'));
        return;
      }
      finish(resolve, {
        conversationId: '',
        engineSessionId: !stdin && spec.supportsResume ? acc.state.sessionId || sessionId : '',
        status: 'completed',
        summary: acc.summary(),
        tokens: acc.state.tokens,
        costUsd: acc.state.costUsd,
        transcript,
      });
    });
  });
}

module.exports = {
  buildStreamCliInvocation,
  createStreamAccumulator,
  executeStreamCliAdapter,
};
