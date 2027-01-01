'use strict';

const { createHash } = require('node:crypto');

// Only the structured meter from one invocation crosses the usage boundary.
// A CLI process can cover many underlying model requests.
const counters = ['input', 'output', 'cacheRead', 'cacheWrite'];
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const amount = value => Number.isFinite(value) && value >= 0 ? value : undefined;

function modelId(value) {
  return typeof value === 'string' && /^[^\s\x00-\x1f\x7f]{1,240}$/.test(value) ? value : '';
}

function normalizeUsage(usage, { costUsd, model } = {}) {
  const data = usage || {};
  if (data.cumulative === true || ['session', 'thread', 'cumulative'].includes(data.scope)) return undefined;
  let input = count(data.inputTokens ?? data.input_tokens ?? data.input);
  const output = count(data.outputTokens ?? data.output_tokens ?? data.output);
  const cacheRead = count(data.cachedReadTokens ?? data.cacheReadTokens ?? data.cached_input_tokens
    ?? data.cache_read_input_tokens ?? data.cacheRead ?? data.cache?.read ?? data.cached);
  const cacheWrite = count(data.cachedWriteTokens ?? data.cacheWriteTokens ?? data.cache_creation_input_tokens
    ?? data.cacheWrite ?? data.cache?.write);
  let total = count(data.totalTokens ?? data.total_tokens ?? data.total);
  const cost = amount(costUsd ?? data.costUsd ?? data.cost_usd);
  // Codex reports cache hits inside input_tokens. Other engines can report
  // disjoint counters. Prefer the actual total when it disambiguates the two.
  const cached = (cacheRead ?? 0) + (cacheWrite ?? 0);
  if (input !== undefined && cached) {
    if (data.cached_input_tokens !== undefined && output !== undefined) total ??= count(input + output);
    if (output !== undefined && total === input + output) input = count(input - cached);
    else if (data.cached_input_tokens !== undefined && output === undefined) input = count(input - (cacheRead ?? 0));
  }
  const parts = { input, output, cacheRead, cacheWrite };
  const sum = count(counters.reduce((n, key) => n + (parts[key] ?? 0), 0));
  const totalTokens = total ?? (input !== undefined && output !== undefined ? sum : undefined);
  const result = {};
  if (totalTokens !== undefined) result.totalTokens = totalTokens;
  if (sum !== undefined && (totalTokens === undefined || sum <= totalTokens)) {
    for (const key of counters) if (parts[key] !== undefined) result[key] = parts[key];
  }
  if (cost !== undefined) result.costUsd = cost;
  if (!Object.keys(result).length) return undefined;
  if (modelId(model)) result.modelId = model;
  return result;
}

function sessionKey(id) {
  return typeof id === 'string' && id && id.length <= 256
    ? createHash('sha256').update(id).digest('hex') : '';
}

// Both cache counters are included in input. Reasoning is a subset of
// output, never another summand. Check the snapshot as well as its delta.
function coherentCodexUsage(data) {
  return count(data.input_tokens + data.output_tokens) !== undefined
    && (data.cached_input_tokens ?? 0) + (data.cache_write_input_tokens ?? 0) <= data.input_tokens
    && (data.reasoning_output_tokens ?? 0) <= data.output_tokens;
}

// codex exec --json (including 0.173) emits the thread total once at
// turn.completed, even after exec resume. It provides no per-response IDs.
// Compare only consecutive reports from the same session, never item counts.
function createCodexUsage({ engineSessionId, resetSession, codexUsageBaseline } = {}) {
  const resume = !resetSession && engineSessionId;
  const previous = codexUsageBaseline;
  let key, snapshot, usage;
  function observe(frame) {
    if (frame.type === 'thread.started') {
      key = sessionKey(frame.thread_id);
      snapshot = usage = undefined;
    }
    if (frame.type !== 'turn.completed' && frame.type !== 'turn.failed') return;
    snapshot = usage = undefined;
    const raw = frame.usage;
    if (!raw) return;
    const fields = ['input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'reasoning_output_tokens'];
    const current = {};
    for (const field of fields) {
      if (raw[field] === undefined) continue;
      if (count(raw[field]) === undefined) return;
      current[field] = raw[field];
    }
    if (!coherentCodexUsage(current)) return;
    const cumulative = raw.cumulative === true || ['thread', 'session', 'cumulative'].includes(raw.scope);
    const perTurn = !cumulative && (raw.scope === 'turn' || raw.cumulative === false);
    if (key && !perTurn) snapshot = { key, ...current };
    if (cumulative && !resume) return;
    if (resume && !perTurn) {
      if (!key || key !== sessionKey(resume) || previous?.key !== key || !coherentCodexUsage(previous)) return;
      for (const field of fields) {
        if (current[field] === undefined && previous[field] === undefined) continue;
        if (current[field] === undefined || count(previous[field]) === undefined || current[field] < previous[field]) return;
        current[field] -= previous[field];
      }
      if (!coherentCodexUsage(current)) return;
    }
    const { input_tokens: input, output_tokens: output, reasoning_output_tokens: reasoning } = current;
    usage = normalizeUsage({ ...current, cacheWrite: current.cache_write_input_tokens, total_tokens: input + output },
      { model: frame.model || frame.modelId });
    if (reasoning !== undefined) usage.reasoningOutputTokens = reasoning;
  }
  return { observe, read: () => usage, snapshot: () => snapshot };
}

function createCliUsage(engineId, task) {
  if (engineId === 'codex') return createCodexUsage(task);
  // Final turn reports supersede (rather than add to) message/step usage.
  // Partial updates may repeat counters, including during resumed sessions.
  let terminal;
  let model;
  const steps = new Map();
  let overflow = false;
  function rememberStep(id, usage) {
    if (overflow) return;
    // Bound memory even if a third-party binary keeps streaming steps. A
    // final total can still be used, but never report a truncated sum.
    if (steps.size >= 4096) {
      overflow = true;
      steps.clear();
      return;
    }
    // Include unmetered steps so a partial cost cannot look like a full one.
    const key = typeof id === 'string' && id && id.length <= 256 ? id : steps.size;
    steps.set(key, usage ?? {});
  }
  function observe(frame) {
    if (frame.type === 'system' && frame.subtype === 'init') model = modelId(frame.model);
    if (frame.event === 'init') model = modelId(frame.init?.model);
    if (frame.type === 'turn.completed' || frame.type === 'turn.failed' || frame.type === 'result' || frame.event === 'result') {
      const result = frame.event === 'result' ? frame.result : frame;
      if (!result || typeof result !== 'object') return;
      const usage = result.usage || result.stats;
      const next = normalizeUsage(usage, {
        costUsd: result.total_cost_usd ?? result.cost_usd,
        model: result.model || result.modelId || model,
      });
      if (next) terminal = next;
    } else if (frame.type === 'step_finish' && frame.part) {
      // OpenCode emits one billable step per step_finish.
      const part = frame.part;
      const usage = normalizeUsage(part.tokens, { costUsd: part.cost, model: part.modelID });
      rememberStep(part.id, usage);
    } else if (frame.type === 'message_end' && frame.message?.role === 'assistant') {
      const message = frame.message;
      const usage = normalizeUsage(message.usage, { costUsd: message.usage?.cost?.total, model: message.model });
      rememberStep(message.id || message.responseId, usage);
    }
  }
  function read() {
    if (terminal) return terminal;
    if (!steps.size) return undefined;
    const parts = [...steps.values()];
    const usage = {};
    for (const key of [...counters, 'totalTokens', 'costUsd']) {
      if (parts.some(part => part[key] === undefined)) continue;
      const total = parts.reduce((n, part) => n + part[key], 0);
      if ((key === 'costUsd' ? amount(total) : count(total)) !== undefined) usage[key] = total;
    }
    if (!Object.keys(usage).length) return undefined;
    if (parts[0].modelId && parts.every(part => part.modelId === parts[0].modelId)) usage.modelId = parts[0].modelId;
    return usage;
  }
  return { observe, read };
}

function createUsageReporter({ task, thread, run, bot, spec, onCodexUsage }, record = input => (
  require('../../usage/index.cjs').recordExternalEngineUsage(input)
)) {
  const at = Date.now();
  const threadId = thread?.id || task?.id;
  let sent = false;
  return (usage, status, protocol, snapshot) => {
    if (sent || !run?.id || !threadId || spec.id === 'pi-studio') return;
    try {
      if (spec.id === 'codex') onCodexUsage?.({
        protocol, scope: usage ? 'turn' : 'unavailable',
        reasoningOutputTokens: usage?.reasoningOutputTokens, snapshot,
      });
      if (!usage) return;
      sent = true;
      // For ad hoc roles bot.name falls back to the thread title, which can
      // contain prompt text. Only persist names from a configured role.
      const agent = bot.roleId ?? bot.id ?? '';
      record({
        requestId: `external:${threadId}:${run.id}`,
        workspace: thread?.workspace || task?.workspace,
        threadId, engine: spec.id, engineName: spec.name, protocol,
        modelId: modelId(usage.modelId) || modelId(bot.engineModel),
        agent, agentName: agent ? bot.name : '',
        at, finishedAt: Date.now(), status,
        totalTokens: usage.totalTokens, input: usage.input, output: usage.output,
        cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, costUsd: usage.costUsd,
      });
    } catch {
      // A metrics write must not turn a completed CLI operation into a retry.
    }
  };
}

module.exports = { createCliUsage, createUsageReporter };
