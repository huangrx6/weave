'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { managedDataSubdirectory, studioDataDirectory, STUDIO_MANAGED_DATA_DIR } = require('../../core/studio-paths.cjs');
const { liveFromView } = require('../../runtime/view.cjs');
const usage = require('../usage/index.cjs');
const { identifier } = require('./errors.cjs');

// A submit wakes *every* unfinished task in its Harness. One Durable namespace per
// request keeps a later submit from replaying an interrupted, possibly billed call.
const REQUESTS = [STUDIO_MANAGED_DATA_DIR, 'board-requests'];
const catalogIds = new WeakMap();
const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const keyOf = ({ roomId, boardId, requestId }) =>
  digest([identifier(roomId, 'scope'), identifier(boardId, 'scope'), identifier(requestId)]);

function configuration(service, runtime, ref) {
  const model = service.enabledRuntimeModel(runtime.models, ref);
  if (!model || ref !== `${model.provider}/${model.id}` || !model.input?.includes('text')) return null;
  const { effectiveThinkingLevel, supportsImages } = service.modelInfoFor(model, '', undefined, ref, runtime);
  // A rebuilt catalog (including a credential change) invalidates outstanding
  // previews without putting credentials or provider addresses into the projection.
  if (!catalogIds.has(runtime)) catalogIds.set(runtime, randomUUID());
  const configurationId = digest([catalogIds.get(runtime), ref, model.baseUrl, model.api, model.contextWindow,
    model.maxTokens, model.input, model.inputLimits, effectiveThinkingLevel]);
  return {
    model: ref, configurationId, contextWindow: model.contextWindow,
    maxOutputTokens: model.maxTokens, supportsImages, effectiveThinkingLevel,
  };
}

function contentOf({ prompt, attachments = [] }, config) {
  if (typeof prompt !== 'string' || !prompt.trim() || !Array.isArray(attachments) ||
      attachments.length > 8 || (attachments.length && !config.supportsImages)) return null;
  const content = [{ type: 'text', text: prompt }];
  let encodedSize = 0;
  for (const item of attachments) {
    const { data, mimeType } = item || {};
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mimeType) || typeof data !== 'string' ||
        data.length > 14_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
    encodedSize += data.length;
    if (encodedSize > 40_000_000) return null;
    content.push({ type: 'image', data, mimeType });
  }
  return content;
}

// Durable conversation/task numbers are local to this directory. Never
// attribute them to a project or temporary conversation with the same ID.
// The ledger survives revocation, so retain no path, prompt, response ID,
// provider error, or arbitrary fields added to telemetry in future versions.
function usageRecord(request, model, config, key) {
  const id = 'board:' + key;
  const { at, finishedAt, durationMs, ttftMs, tps, input, output, cacheRead, cacheWrite, cost } = request;
  return {
    requestId: id, conversationId: id, sourceKind: 'other',
    providerId: model.provider, modelId: model.id, api: model.api, reasoning: config.effectiveThinkingLevel,
    status: request.status === 'done' ? 'done' : 'failed',
    stopReason: ['stop', 'length', 'toolUse', 'aborted', 'error'].includes(request.stopReason) ? request.stopReason : '',
    at, finishedAt, durationMs, ttftMs, tps, input, output, cacheRead, cacheWrite, cost,
  };
}

function publicText(message) {
  if (message?.role !== 'assistant' || !Array.isArray(message.content)) return '';
  return message.content.filter(part => part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('');
}

async function resultOf(storage, submission, context, partial = '') {
  if (submission?.status === 'done') {
    const entry = (await storage.entry(submission.conversationId, submission.answer, context))?.entry;
    const message = entry?.model?.find(item => item.role === 'assistant');
    if (!message) return { state: 'unknown', text: partial };
    return { state: message.stopReason === 'stop' ? 'complete' : 'failed', text: publicText(message) };
  }
  if (submission?.status === 'unanswered') {
    // Durable commits aborted partials as assistant entries. Ignore tool calls,
    // provider exceptions, thinking and user entries, including after a restart.
    const { items } = await storage.scanEntries({ conversationId: submission.conversationId, order: 'descending' }, 2, undefined, context);
    const message = items.find(item => item.kind === 'pi.assistant')?.model?.find(item => item.role === 'assistant');
    return { state: submission.reason === 'aborted' ? 'stopped' : 'failed', text: publicText(message) || partial };
  }
  if (submission) {
    const scope = { kind: 'conversation', conversationId: submission.conversationId };
    const record = await storage.findDocument({ kind: 'pi.live', scope }, 'current', context);
    const live = record && (await storage.document(record.id, 'current', context))?.value;
    const text = publicText(live?.generation?.message);
    if (text.length > partial.length) partial = text;
  }
  return { state: 'unknown', text: partial };
}

async function readOnlyResult(directory, requestId, partial) {
  if (!directory) return { state: 'unknown', text: '' };
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const { openNodeJsonlStorage } = await import('@earendil-works/pi-durable/storage/jsonl/node');
  // Never open a scheduler, repair a tail, or call wait() during recovery.
  const storage = await openNodeJsonlStorage(directory, context, { readOnly: true });
  try {
    const { items } = await storage.scanConversations({}, 2, undefined, context);
    const record = items.length === 1 && await storage.submissionByRequest(items[0].id, requestId, context);
    return await resultOf(storage, record, context, partial);
  } finally {
    await storage.close(context);
  }
}

function createBoardDurableExecutor({
  models = require('../models/index.cjs'),
  recordUsage = request => usage.handleCompletedModelRequest(request),
  root = studioDataDirectory(),
} = {}) {
  const active = new Map();
  const removing = new Map();

  async function resolveModel({ model }) {
    try {
      const runtime = await models.getStudioModelsRuntime();
      const enabled = models.enabledRuntimeModel(runtime.models, model);
      if (!enabled) return null;
      const available = await runtime.models.getAvailable(enabled.provider);
      if (!available.some(item => item.provider === enabled.provider && item.id === enabled.id)) return null;
      return configuration(models, runtime, model);
    } catch {
      return null;
    }
  }

  async function inspect(input, emit) {
    const key = keyOf(input);
    const seq = input.seq || 0;
    const partial = input.text || '';
    function observed({ state = 'unknown', text = '' } = {}) {
      const unchanged = seq > 0 && state === input.state && text === partial;
      return { seq: unchanged ? seq : seq + 1, state, text };
    }
    if (removing.has(key)) return observed();
    const job = active.get(key);
    if (job) {
      if (emit) job.emit = emit;
      return job.snapshot;
    }
    try {
      const directory = managedDataSubdirectory(root, [...REQUESTS, key]);
      const result = await readOnlyResult(directory, input.requestId, partial);
      // Revocation may have raced the async storage read, even completing
      // before it returned its detached copy of the text.
      if (removing.has(key) || !managedDataSubdirectory(root, [...REQUESTS, key])) return observed();
      return observed(result);
    } catch {
      return observed({ text: removing.has(key) ? '' : partial });
    }
  }

  function publish(job, state, text = job.snapshot.text) {
    job.snapshot = { seq: job.snapshot.seq + 1, state, text: job.purging ? '' : text };
    try {
      // A disconnected subscriber must not abort execution.
      if (!job.purging) Promise.resolve(job.emit?.(job.snapshot)).catch(() => {});
    } catch { /* inspect() can repair a missed event */ }
    return job.snapshot;
  }

  async function execute(job, input, directory) {
    let harness, storage, watch, metrics, context;
    let submitting = false;
    try {
      const [durable, chord, { openNodeJsonlStorage }, config] = await Promise.all([
        import('@earendil-works/pi-durable'),
        import('@earendil-works/chord/context'),
        import('@earendil-works/pi-durable/storage/jsonl/node'),
        resolveModel(input),
      ]);
      context = chord.BACKGROUND_CONTEXT;
      if (job.cancelled) return publish(job, 'stopped');
      if (!config || config.configurationId !== input.configurationId) return publish(job, 'failed');
      const content = contentOf(input, config);
      if (!content || typeof input.system !== 'string') return publish(job, 'failed');

      storage = await openNodeJsonlStorage(directory, context, { fsync: true });
      const runtime = models.getStudioModelsRuntimeSync();
      const current = () => runtime && runtime === models.getStudioModelsRuntimeSync() &&
        configuration(models, runtime, input.model)?.configurationId === config.configurationId;
      if (!current()) return publish(job, 'failed');
      const enabled = models.enabledRuntimeModel(runtime.models, config.model);
      metrics = usage.createMetricsRuntime({
        enabled: usage.getActiveMetricsRuntime()?.enabled !== false,
        onRequestCompleted: request => recordUsage(usageRecord(request, enabled, config, job.key)),
      });
      harness = await durable.Harness.open(storage, {
        models: () => {
          // The catalog may change again between admission and actual dispatch.
          if (!current()) throw new Error('画板模型配置已变化');
          return runtime.models;
        },
        registry: durable.createRegistry(),
        telemetry: metrics.telemetry,
        settings: {
          compaction: { enabled: false }, retry: { enabled: false, maxRetries: 0 },
          stream: { maxRetries: 0, deferred: false }, progress: { partialIntervalMs: 48 },
        },
      }, context);
      const conversation = await harness.createConversation({
        ownership: { kind: 'ownerless' },
        agent: {
          model: { provider: enabled.provider, modelId: enabled.id }, thinkingLevel: config.effectiveThinkingLevel,
          instructions: input.system, maxTurns: 1, tools: [], modelTools: [], extensions: [],
        },
      }, context);
      watch = await conversation.watch(context);
      watch.start(async call => {
        if (call.kind !== 'value' || job.cancelled || job.snapshot.state !== 'running') return;
        const text = publicText(liveFromView(call.value).generation?.message);
        if (text && text !== job.snapshot.text) publish(job, 'running', text);
      });
      if (job.cancelled) return publish(job, 'stopped');
      if (!current()) return publish(job, 'failed');
      submitting = true;
      const submission = await conversation.submit({ type: 'input', requestId: input.requestId, content }, context);
      job.abort = () => conversation.abort(context);
      if (job.cancelled) await job.abort();
      else publish(job, 'running');
      const settled = await submission.wait(context);
      const result = await resultOf(storage, settled, context, job.snapshot.text);
      return publish(job, result.state, result.text);
    } catch {
      return publish(job, submitting ? 'unknown' : 'failed');
    } finally {
      job.abort = undefined;
      await watch?.stop().catch(() => {});
      await harness?.close(context).catch(() => {});
      await storage?.close(context).catch(() => {});
      metrics?.close();
    }
  }

  function start(input, emit) {
    const key = keyOf(input);
    if (removing.has(key)) return inspect(input);
    if (active.has(key)) return active.get(key).done;
    const parent = managedDataSubdirectory(root, REQUESTS, { create: true });
    const directory = path.join(parent, key);
    try {
      // Claim the namespace once, even if a previous process died before submit.
      fs.mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if (error.code === 'EEXIST') return inspect(input);
      throw error;
    }
    const job = { key, emit, snapshot: { seq: 0, state: 'queued', text: '' } };
    active.set(key, job);
    job.done = execute(job, input, directory)
      .then(result => job.purging ? { ...result, text: '' } : result)
      .finally(() => active.delete(key));
    publish(job, 'queued');
    return job.done;
  }

  async function stopJob(job) {
    if (['queued', 'running'].includes(job.snapshot.state)) {
      job.cancelled = true;
      publish(job, 'stopping');
    }
    if (job.snapshot.state === 'stopping') await job.abort?.();
    return job.snapshot;
  }

  async function stop(input) {
    const key = keyOf(input);
    const job = active.get(key);
    return job && !removing.has(key) ? stopJob(job) : inspect(input);
  }

  async function removeStorage(key) {
    const job = active.get(key);
    if (job) {
      job.purging = true;
      job.emit = undefined;
      // If a transport ignores cancellation, leave the outbox pending. Never
      // unlink files while Durable can still append a final commit.
      let timer;
      try {
        await Promise.race([
          Promise.all([stopJob(job), job.done]),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('等待画板请求停止超时')), 15_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    const directory = managedDataSubdirectory(root, [...REQUESTS, key]);
    if (directory) await fs.promises.rm(directory, { recursive: true, force: true });
    return true;
  }

  function purge(input) {
    const key = keyOf(input);
    if (removing.get(key)) return removing.get(key);
    // Keep the gate closed on failure. The owner's durable outbox authorizes
    // another cleanup attempt, including after a process restart.
    const task = removeStorage(key).then(() => {
      removing.delete(key);
      return true;
    }, error => {
      removing.set(key, null);
      throw error;
    });
    removing.set(key, task);
    return task;
  }

  async function close() {
    await Promise.allSettled([...active.values()].map(async job => {
      await stopJob(job);
      await job.done;
    }));
  }
  return { resolveModel, start, inspect, stop, purge, close };
}

module.exports = { createBoardDurableExecutor };
