'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');

// A provider session belongs to one Durable conversation, but can span many
// independent turns. Keep a reader, never its result, only for the live turn.
const readers = new WeakMap();
const privateDispatch = new AsyncLocalStorage();

async function bindRoleMemory(runtime, conversationId, requestId, read, signal) {
  if (!requestId || typeof read !== 'function' || signal?.aborted) return;
  const { harness, durable, context, storage } = runtime;
  let provider;
  try {
    provider = await harness.snapshot(durable.ProviderDoc, conversationId, context);
  } catch {
    // Optional context must never block dispatch or leak details into reports.
    return;
  }
  const sessionId = provider?.sessionId;
  if (!sessionId || signal?.aborted) return;
  let sessions = readers.get(harness);
  if (!sessions) {
    sessions = new Map();
    readers.set(harness, sessions);
  }
  // A second admission can still fail with ConversationBusy. It cannot take
  // ownership of an existing request while awaiting its own submission.
  if (sessions.has(sessionId)) return;
  const requests = new Set([requestId]);
  const current = () => !signal?.aborted && sessions.get(sessionId) === readCurrent;
  async function readCurrent() {
    const live = await harness.snapshot(durable.LiveDoc, conversationId, context);
    const latest = live?.run?.inputs?.at(-1);
    if (latest == null) return;
    const submission = await storage.submission(latest, context);
    if (submission?.conversationId !== conversationId || submission.status !== 'placed'
      || !requests.has(submission.requestId) || !current()) return;
    const reference = await read();
    if (current() && typeof reference === 'string') return reference.trim();
  }
  sessions.set(sessionId, readCurrent);
  return {
    includeSteer(id) { if (id) requests.add(id); },
    close() { if (sessions.get(sessionId) === readCurrent) sessions.delete(sessionId); },
  };
}

// Called only at generation dispatch, after input/reference parsing and the
// request trace observer. Copy the outgoing content instead of changing the
// Durable message shared by history, compaction, forks and future requests.
async function withRoleMemory(harness, input, options) {
  const read = readers.get(harness)?.get(options?.sessionId);
  if (!read || options.signal?.aborted) return input;
  try {
    const index = input.messages.findLastIndex(message => message.role === 'user');
    if (index === -1) return input;
    const reference = await read();
    if (!reference || options.signal?.aborted) return input;
    const messages = input.messages.slice();
    const user = messages[index];
    const content = typeof user.content === 'string' ? [{ type: 'text', text: user.content }] : user.content;
    messages[index] = { ...user, content: [{ type: 'text', text: reference + '\n\n' }, ...content] };
    return { ...input, messages };
  } catch {
    // Do not log a failing reader's error. It can contain private text.
    return input;
  }
}

// Provider errors can quote arbitrary input. Preserve Durable's retry and
// overflow decisions, without retaining the raw error in a receipt or metric.
function privateError(message, piAi) {
  if (message.stopReason === 'aborted') return '模型请求已取消';
  if (piAi.isContextOverflow(message)) return '已超过模型上下文上限 (model_context_window_exceeded)';
  const code = /^(?:HTTP\s+)?([45]\d\d)\b/.exec(message.errorMessage)?.[1];
  const status = code ? ' HTTP ' + code : '';
  if (piAi.isRetryableAssistantError(message)) return '模型服务暂时不可用' + status + ' (service unavailable)';
  if (code === '401' || code === '403') return '模型授权失败，请检查凭据和访问权限。' + status;
  if (code === '429' || /quota|billing|usage limit|out of budget/i.test(message.errorMessage)) {
    return '请检查模型可用额度。' + status + ' (quota exceeded)';
  }
  return '模型请求失败，已隐藏可能包含记忆的错误详情。' + status;
}

async function dispatchGeneration(harness, input, options, piAi, send) {
  const outgoing = await withRoleMemory(harness, input, options);
  if (outgoing === input) return send(input, options);
  // Let Durable re-check authorization on retries instead of letting a
  // provider re-send a payload containing an already revoked reference.
  return privateDispatch.run(true, async () => {
    try {
      const response = await send(outgoing, { ...options, maxRetries: 0, deferred: false });
      if (!response.errorMessage) return response;
      return { ...response, errorMessage: privateError(response, piAi) };
    } catch (error) {
      throw new Error(privateError({ stopReason: 'error', errorMessage: String(error?.message || error) }, piAi));
    }
  });
}

function isPrivateDispatch() {
  return privateDispatch.getStore() === true;
}

module.exports = { bindRoleMemory, dispatchGeneration, isPrivateDispatch };
