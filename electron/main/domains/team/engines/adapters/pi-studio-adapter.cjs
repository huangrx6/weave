'use strict';

const { getStudioDatabase } = require('../../../../core/studio-db.cjs');
const { bindThreadExecution } = require('../../../../core/conversation-owner.cjs');
const { compactionStatus } = require('../../../../runtime/compaction-status.cjs');
const { bindRoleMemory } = require('../../../../runtime/role-memory.cjs');
const { createStreamUpdates } = require('../../team-stream-updates.cjs');
const { executionThinking, subagentTraceReports } = require('../../../subagents/index.cjs');
const { updateThread } = require('../../team-thread-store.cjs');

/** Map<botId, Set<{ sessionId: string, cwd: string }>> for live mid-turn permission updates. */
const activeBotSessions = new Map();

function applyPiStudioBotPermissionMode(sessionId, cwd, permissionMode) {
  if (!sessionId) return;
  const { resetPolicy, writeMode } = require('../../../permissions/index.cjs');
  const scope = { scope: 'session', cwd, sessionId };
  if (permissionMode === 'workspace_auto') writeMode('smart', scope);
  else if (permissionMode === 'full_auto') writeMode('full', scope);
  else resetPolicy(scope);
}

function updateActivePiStudioPermissionMode(botId, nextMode) {
  if (!botId) return 0;
  const entries = activeBotSessions.get(botId);
  if (!entries || entries.size === 0) return 0;
  let updated = 0;
  for (const entry of entries) {
    applyPiStudioBotPermissionMode(entry.sessionId, entry.cwd, nextMode);
    updated += 1;
  }
  return updated;
}

function submissionFailure(detail, fallback) {
  const message = typeof detail === 'string' ? detail : detail?.message;
  if (typeof message !== 'string' || !message.trim()) return fallback;
  const { redactString } = require('../../../logs/index.cjs');
  const { getCachedSecretValues } = require('../../../secrets/index.cjs');
  return redactString(message.trim(), { secretValues: getCachedSecretValues() }).slice(0, 600);
}

const MAX_TRACE_PATCH_CHARS = 16_000;

function extractToolResultPatch(result) {
  const details = result?.details;
  if (!details || typeof details !== 'object') return '';
  const raw = typeof details.patch === 'string' && details.patch.trim()
    ? details.patch
    : (typeof details.diff === 'string' && details.diff.trim() ? details.diff : '');
  if (!raw) return '';
  if (raw.length <= MAX_TRACE_PATCH_CHARS) return raw;
  const cut = raw.lastIndexOf('\n', MAX_TRACE_PATCH_CHARS);
  return `${raw.slice(0, cut > 256 ? cut : MAX_TRACE_PATCH_CHARS)}\n...`;
}

function normalizeAssistantBlocks(content) {
  if (typeof content === 'string') {
    return content.trim() ? [{ type: 'text', text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'thinking' && !block.redacted && typeof block.thinking === 'string' && block.thinking.trim()) {
      blocks.push({ type: 'thinking', thinking: block.thinking });
    } else if (block.type === 'toolCall' && typeof block.name === 'string') {
      blocks.push({
        type: 'toolCall',
        id: String(block.id || `tool-${blocks.length + 1}`),
        name: block.name,
        arguments: block.arguments || {},
      });
    } else if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      blocks.push({ type: 'text', text: block.text });
    }
  }
  return blocks;
}

// A compaction belongs at its start, between the two model calls it separated.
// Keep Durable ids private and mutate only this answer's own presentation block.
function createCompactionTrace(runtime, conversationId, append, changed) {
  const tasks = new Map();
  let closed = false;
  function start({ taskId, trigger, reason }) {
    if (closed || !Number.isSafeInteger(taskId) || tasks.has(taskId)) return;
    const block = {
      type: 'compaction', id: 'compaction:' + tasks.size,
      status: 'running', manual: (trigger ?? reason) === 'manual',
    };
    tasks.set(taskId, block);
    append(block);
    changed();
  }
  async function complete({ taskId, error }) {
    const block = tasks.get(taskId);
    // The watcher may have joined while a previous round was compacting.
    if (closed || !block || block.status !== 'running') return;
    // A background compaction may have submitted a write which is not yet
    // visible in context. Observe its receipt without holding up the watch.
    const status = error != null ? 'failed' : await compactionStatus(runtime, conversationId, taskId, 120_000);
    if (closed) return;
    block.status = status;
    changed();
  }
  async function finish() {
    closed = true;
    // The watch can lag behind the receipt, and a summary write that was
    // queued earlier may now have been admitted at the final run boundary.
    for (const [taskId, block] of tasks) {
      if (block.status !== 'running' && block.status !== 'pending') continue;
      block.status = await compactionStatus(runtime, conversationId, taskId);
      changed();
    }
  }
  return { start, complete, finish };
}

/**
 * Native Weave (Pi Durable) engine adapter.
 * Reuses Studio's Durable Harness, live event watch streaming, conversation persistence, and provider cleanup.
 */
async function executePiStudioAdapter({ task, bot, run, worktreeInfo, prompt, mentions, userImages, signal, onTranscriptUpdate, onSteerReady, readRoleMemory, cliBinding }) {
  const displayText = typeof task.displayText === 'string' ? task.displayText : prompt;
  const {
    configureConversation,
    createConversation,
    forkManagedAnswer,
    stopConversationWatch,
    submitConversation,
    subscribeConversation,
  } = require('../../../../runtime/conversations.cjs');
  const { modelInfo } = require('../../../models/index.cjs');
  const { getDurableRuntime } = require('../../../../runtime/durable-runtime.cjs');
  const { releaseProviderSession } = require('../../../../runtime/provider-session.cjs');
  const { endBrowserSession } = require('../../../browser/index.cjs');

  const runtime = await getDurableRuntime();
  const { context, harness, storage } = runtime;
  const { withAbortSignal } = await import('@earendil-works/chord/context');
  const waiting = withAbortSignal(signal, context);
  const studio = getStudioDatabase();

  const modelRef = cliBinding?.selection.modelRef || String(bot.engineModel || bot.model || '').trim();
  const requestedReasoning = executionThinking(bot.engineReasoning, bot.runtimeOverrides);
  const isEphemeral = Boolean(task.ephemeral || run?.ephemeral);
  let sessionPublicId = task.resetSession && !task.branchSource
    ? `team-task-${task.id}-ctx-${run?.id || Date.now()}`
    : (task.conversationId || (isEphemeral ? `team-chat-${task.id}` : `team-task-${task.id}`));
  if (cliBinding && !task.conversationId) sessionPublicId = `team-task-${task.id}-cli-${run.id}`;
  let row = studio.getConversation(sessionPublicId);
  const source = task.branchSource;
  if (source && (source.fork || source.sessionId !== sessionPublicId || row?.workspace !== worktreeInfo.cwd)) {
    sessionPublicId = `team-task-${task.id}-branch-${run.id}`;
    row = await forkManagedAnswer(source.sessionId, source.finalSteerRequestId || source.answerEventId, {
      publicId: sessionPublicId, cwd: worktreeInfo.cwd, signal,
    });
    signal.throwIfAborted();
  }
  // Empty managed worktrees are reclaimed between turns. A Durable session
  // remains bound to its original cwd, so resume from the thread history instead.
  if (row && row.workspace !== worktreeInfo.cwd && !isEphemeral) {
    const suffix = require('node:crypto').createHash('sha256').update(worktreeInfo.cwd).digest('hex').slice(0, 16);
    sessionPublicId = 'team-task-' + task.id + '-' + suffix;
    row = studio.getConversation(sessionPublicId);
  }
  const createdNew = !row;
  if (!row) {
    signal.throwIfAborted();
    await createConversation(
      {
        cwd: worktreeInfo.cwd,
        title: isEphemeral ? `[协作] ${task.title}` : `[团队 #${task.seqNo}] ${task.title}`,
        ...(modelRef ? { modelRef } : {}),
      },
      { managedSessionId: sessionPublicId, cliBinding },
    );
    row = studio.getConversation(sessionPublicId);
  }
  if (!row) throw new Error('无法创建团队任务执行会话');

  if (!cliBinding) applyPiStudioBotPermissionMode(sessionPublicId, worktreeInfo.cwd, bot.enginePermissionMode || 'cli_default');

  // Apply the chosen model and thinking policy together. A failed change
  // must not silently reuse the previous role's settings.
  if (!cliBinding && (!createdNew || requestedReasoning !== 'default')) {
    const targetModelRef = modelRef || (await modelInfo(worktreeInfo.cwd)).modelRef;
    await configureConversation({ id: sessionPublicId, modelRef: targetModelRef, thinkingLevel: requestedReasoning });
  }

  if (!isEphemeral && task.conversationId !== sessionPublicId) {
    updateThread(task.id, { durableConversationId: sessionPublicId, engineSessionId: cliBinding ? '' : sessionPublicId });
  }

  const conversation = await harness.conversation(Number(row.id), context);
  if (!conversation) throw new Error('团队任务 Durable 会话不存在');

  const watchOwner = `team-adapter:${run?.id || task.id}:${Date.now()}`;
  let watching = false;
  let latestLiveBlocks = [];
  let latestTodoResult = null;
  const committedBlocks = [];
  const committedTurns = [];
  const toolProgress = new Map();
  const admissions = [];
  let pendingSteers = 0;
  let finalSteerRequestId;
  const updates = createStreamUpdates(50, () => {
    const committedToolIds = new Set(
      committedBlocks.filter((block) => block.type === 'toolCall').map((block) => block.id),
    );
    const liveTail = [];
    for (const block of latestLiveBlocks) {
      if (block.type === 'toolCall') {
        if (!committedToolIds.has(block.id)) {
          liveTail.push(toolProgress.get(block.id) || { ...block, status: 'running' });
        }
      } else {
        liveTail.push(block);
      }
    }
    // The in-flight request can't contain a newly queued constraint. Keep
    // reporting its tool activity but don't present its reply as the new answer.
    const blocks = [...committedBlocks, ...liveTail];
    const content = pendingSteers ? blocks.filter(b => b.type !== 'text') : blocks;
    onTranscriptUpdate?.([
      { role: 'user', content: [{ type: 'text', text: displayText }] },
      { role: 'assistant', content },
      ...(latestTodoResult ? [latestTodoResult] : []),
    ]);
  });

  const committedAssistantKeys = new Set();
  const commitAssistantMessage = (message) => {
    const blocks = normalizeAssistantBlocks(message?.content);
    if (!blocks.length) return;
    const dedupeKey = Number.isFinite(message?.timestamp)
      ? `${message.timestamp}:${blocks.length}:${blocks[0].type}:${blocks[0].id || blocks[0].thinking?.slice(0, 24) || blocks[0].text?.slice(0, 24) || ''}`
      : '';
    if (dedupeKey && committedAssistantKeys.has(dedupeKey)) return;
    if (dedupeKey) committedAssistantKeys.add(dedupeKey);
    const turnBlocks = [];
    for (const block of blocks) {
      if (block.type === 'toolCall') {
        const tracked = toolProgress.get(block.id) || { ...block, status: 'running' };
        tracked.arguments = block.arguments;
        toolProgress.set(block.id, tracked);
        if (!committedBlocks.includes(tracked)) committedBlocks.push(tracked);
        turnBlocks.push(tracked);
      } else {
        committedBlocks.push(block);
        turnBlocks.push(block);
      }
    }
    if (turnBlocks.length > 0) committedTurns.push(turnBlocks);
    latestLiveBlocks = [];
    updates.schedule();
  };

  const previous = await storage.submissionByRequest(conversation.id, run.id, context);
  const compactions = createCompactionTrace(runtime, conversation.id, block => {
    committedBlocks.push(block);
    committedTurns.push([block]);
  }, () => updates.schedule());
  let accepting = previous?.status === 'placed';
  if (typeof onTranscriptUpdate === 'function' && typeof subscribeConversation === 'function') {
    try {
      await subscribeConversation(sessionPublicId, watchOwner, (event) => {
        if (!event || signal?.aborted) return;
        if (event.type === 'snapshot' && accepting && event.payload?.run?.inputs?.includes(previous?.id)) {
          for (const status of event.payload.compactions || []) compactions.start(status);
          return;
        }
        if (event.type === 'compaction.started' && accepting) return compactions.start(event.payload);
        if (event.type === 'compaction.completed') {
          void compactions.complete(event.payload);
          return;
        }
        if (event.type === 'assistant.completed') {
          if (event.payload?.message?.role === 'assistant') {
            commitAssistantMessage(event.payload.message);
          }
          return;
        }
        if (event.type === 'transcript.appended') {
          for (const result of event.payload?.messages || []) {
            if (result.role === 'user' && pendingSteers) {
              pendingSteers--;
              latestLiveBlocks = [];
              const history = committedBlocks.filter(b => b.type !== 'text');
              committedBlocks.splice(0, committedBlocks.length, ...history);
              updates.schedule();
              continue;
            }
            if (result.role === 'assistant') {
              commitAssistantMessage(result);
              continue;
            }
            if (result.role !== 'toolResult') continue;
            if (result.toolName === 'todo' && result.details && Array.isArray(result.details.tasks)) {
              latestTodoResult = {
                role: 'toolResult',
                toolCallId: result.toolCallId || '',
                toolName: 'todo',
                details: result.details,
              };
            }
            const tool = toolProgress.get(result.toolCallId);
            if (tool) {
              const text = normalizeAssistantBlocks(result.content).filter((block) => block.type === 'text').at(-1)?.text;
              tool.status = result.isError ? 'failed' : 'completed';
              if (text) tool.output = text.slice(-2000);
              const subagents = subagentTraceReports(result);
              if (subagents) tool.subagents = subagents;
              const patch = extractToolResultPatch(result);
              if (patch) tool.patch = patch;
            }
            updates.schedule();
          }
          return;
        }
        const msg = event.type === 'assistant.updated'
          ? event.payload?.message
          : event.payload?.message?.role === 'assistant'
            ? event.payload.message
            : null;
        if (!msg || msg.role !== 'assistant') return;
        const blocks = normalizeAssistantBlocks(msg.content);
        if (!blocks.length) return;
        latestLiveBlocks = blocks;
        for (const block of blocks) {
          if (block.type === 'toolCall' && !toolProgress.has(block.id)) {
            toolProgress.set(block.id, { ...block, status: 'running' });
            if (toolProgress.size > 400) toolProgress.delete(toolProgress.keys().next().value);
          } else if (block.type === 'toolCall') {
            toolProgress.get(block.id).arguments = block.arguments;
          }
        }
        updates.schedule();
      });
      watching = true;
    } catch (watchErr) {
      watching = false;
      try {
        require('../../../logs/index.cjs').getAppLogger().warn('team', 'team.pi_studio_watch_failed', 'Failed to subscribe to live Weave conversation stream', {
          meta: { sessionPublicId, error: String(watchErr?.message || watchErr || '') },
        });
      } catch { /* best effort */ }
    }
  }

  const botSessionEntry = !cliBinding && bot?.id ? { sessionId: sessionPublicId, cwd: worktreeInfo.cwd } : null;
  if (botSessionEntry) {
    let set = activeBotSessions.get(bot.id);
    if (!set) {
      set = new Set();
      activeBotSessions.set(bot.id, set);
    }
    set.add(botSessionEntry);
  }

  const unbind = isEphemeral ? undefined : bindThreadExecution(sessionPublicId, task.id, run.id,
    task.allowBackground === true && task.fileAccess !== 'read-only'
      ? { cwd: worktreeInfo.cwd, roomId: task.roomId, signal }
      : undefined);
  // A steer reconfigures the same Durable conversation. Use the exact same
  // authority as the original turn, never flags from the incoming message.
  const execution = {
    signal, cliBinding, executionRoleId: bot.roleId || '', fileAccess: task.fileAccess,
    canProposeRoomPlan: !isEphemeral && task.canProposeRoomPlan === true,
    readOnlyRoomTask: !isEphemeral && task.readOnlyRoomTask === true,
    roomSummary: !isEphemeral && task.roomSummary === true,
    ...(!isEphemeral && task.approvedMissingHarnessId && { approvedMissingHarnessId: task.approvedMissingHarnessId }),
  };
  let memory, cliSession;
  try {
    if (cliBinding) {
      const provider = await harness.snapshot(runtime.durable.ProviderDoc, conversation.id, context);
      if (!provider?.sessionId || runtime.cliSessions.has(provider.sessionId)) throw new Error('CLI 会话正在使用或不可用。');
      cliBinding.assertCurrent();
      cliSession = provider.sessionId;
      runtime.cliSessions.set(cliSession, cliBinding);
      await conversation.configure({
        model: { provider: cliBinding.model.provider, modelId: cliBinding.model.id },
        thinkingLevel: cliBinding.selection.effectiveThinkingLevel, compaction: { enabled: false },
      }, context);
    }
    if (!previous || !['done', 'unanswered'].includes(previous.status)) signal.throwIfAborted();
    accepting = !previous || previous.status === 'placed' || previous.status === 'queued';
    if (accepting && !isEphemeral && readRoleMemory) {
      memory = await bindRoleMemory(runtime, conversation.id, run.id, readRoleMemory, signal);
    }

    const submissionId = previous?.id ?? Number((await submitConversation({
      id: sessionPublicId,
      text: prompt,
      ...(Array.isArray(mentions) && mentions.length ? { mentions } : {}),
      ...(Array.isArray(userImages) && userImages.length ? { images: userImages } : {}),
      requestId: run.id,
      whenBusy: 'reject',
    }, {
      ...execution,
      teamDisplayText: task.displayText,
    })).submissionId);

    let settled = previous;
    if (!settled || !['done', 'unanswered'].includes(settled.status)) {
      const submission = await harness.submission(submissionId, context);
      if (!submission) throw new Error('找不到本次任务的 Durable 执行记录');
      if (!isEphemeral) onSteerReady?.(({ text, displayText: steerText, requestId, images, mentions, skipProjectMemory }) => {
        pendingSteers++;
        // The live reader only serves explicitly admitted submission IDs.
        if (!skipProjectMemory) memory?.includeSteer(requestId);
        const admission = submitConversation({
          id: sessionPublicId, text, requestId, images, mentions, whenBusy: 'steer',
        }, {
          ...execution,
          requireRunning: true, teamDisplayText: steerText,
        });
        admissions.push(admission.catch(() => {
          pendingSteers = Math.max(0, pendingSteers - 1);
          return null;
        }));
        return admission;
      });
      try {
        settled = await submission.wait(waiting);
        // An input admitted after a tool-free generation can have a distinct
        // receipt. Follow every admitted steer, including arrivals during wait.
        for (const admission of admissions) {
          const accepted = await admission;
          if (!accepted) continue;
          const steer = await harness.submission(Number(accepted.submissionId), context);
          if (!steer) throw new Error('找不到本轮补充的执行记录');
          settled = await steer.wait(waiting);
          finalSteerRequestId = accepted.requestId;
        }
      } finally {
        onSteerReady?.(null);
      }
    }

    if (settled.status !== 'done') {
      if (settled.reason === 'aborted') {
        return { status: 'stopped', summary: '任务已手动停止', conversationId: sessionPublicId, engineSessionId: cliBinding ? '' : sessionPublicId };
      }
      throw new Error(submissionFailure(settled.detail, `执行未完成（${settled.reason}）`));
    }

    if (!signal.aborted) await conversation.waitForIdle(waiting);
    const receipt = await storage.entry(conversation.id, settled.answer, context);
    const modelEntries = Array.isArray(receipt?.entry?.model) ? receipt.entry.model : [];
    const assistantMessages = modelEntries.filter((message) => message?.role === 'assistant');
    for (const entry of modelEntries) {
      if (entry?.role !== 'toolResult') continue;
      if (entry.toolName === 'todo' && entry.details && Array.isArray(entry.details.tasks)) {
        latestTodoResult = {
          role: 'toolResult',
          toolCallId: entry.toolCallId || '',
          toolName: 'todo',
          details: entry.details,
        };
      }
      if (entry.toolCallId) {
        const text = normalizeAssistantBlocks(entry.content).filter((block) => block.type === 'text').at(-1)?.text;
        const patch = extractToolResultPatch(entry);
        const subagents = subagentTraceReports(entry);
        const existing = toolProgress.get(entry.toolCallId);
        if (existing) {
          existing.status = entry.isError ? 'failed' : 'completed';
          if (text && !existing.output) existing.output = text.slice(-2000);
          if (subagents) existing.subagents = subagents;
          if (patch && !existing.patch) existing.patch = patch;
        } else {
          toolProgress.set(entry.toolCallId, {
            status: entry.isError ? 'failed' : 'completed',
            ...(text ? { output: text.slice(-2000) } : {}),
            ...(subagents ? { subagents } : {}),
            ...(patch ? { patch } : {}),
          });
        }
      }
    }
    const answer = assistantMessages.at(-1);
    if (answer?.stopReason === 'error') {
      throw new Error(submissionFailure(answer.errorMessage, '模型请求失败'));
    }
    if (answer?.stopReason === 'aborted') {
      return { status: 'stopped', summary: '任务已手动停止', conversationId: sessionPublicId, engineSessionId: cliBinding ? '' : sessionPublicId };
    }

    // Collect full thinking, toolCall, and text blocks across all assistant turns in this submission.
    const messages = assistantMessages.map(msg => normalizeAssistantBlocks(msg.content));
    // Durable can settle a truncated generation or toolUse without a call
    // as done. Require a complete final reply for both the worker's handoff
    // and the manager's review, never for a proposal waiting for approval.
    const review = !isEphemeral && task.roomSummary === true;
    if (review || (execution.readOnlyRoomTask && execution.fileAccess === 'read-only')) {
      if (answer?.stopReason === 'length') {
        if (review) throw new Error('项目经理的复核回复已截断，请重试汇总。成员无需重新执行。');
        throw new Error('只读查证的回复达到输出上限，结论已截断，请缩小任务范围后重试。');
      }
      const last = messages.at(-1);
      if (answer?.stopReason !== 'stop' || modelEntries.at(-1) !== answer ||
          last.some(block => block.type === 'toolCall') ||
          !last.some(block => block.type === 'text' && block.text.trim())) {
        if (review) throw new Error('项目经理未返回完整的复核结论，请重试汇总。成员无需重新执行。');
        throw new Error('只读查证未返回最终结论，请重试该任务。');
      }
    }
    const combinedBlocks = messages.flat();
    const finalBlocks = assembleFinalTranscriptBlocks({
      // Only the latest receipt answers the amended question. The full
      // transcript remains in Durable and earlier tool evidence stays visible.
      committedTurns: finalSteerRequestId
        ? committedTurns.map(turn => turn.filter(b => b.type === 'toolCall' || b.type === 'compaction')).filter(turn => turn.length)
        : committedTurns,
      combinedBlocks,
      latestLiveBlocks,
      toolProgress,
    });
    const text = finalBlocks
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n\n')
      .trim();

    // The stored receipt ends with the final assistant message. Preserve that
    // boundary even when the previous progress update was also plain text.
    const answerLength = messages.at(-1)?.length || 0;
    const boundary = finalBlocks.length - answerLength;
    const assistantTurns = answerLength && boundary > 0
      ? [finalBlocks.slice(0, boundary), finalBlocks.slice(boundary)]
      : [finalBlocks];
    const usage = answer?.usage || {};
    const tokens = Number(usage.totalTokens || (Number(usage.input || 0) + Number(usage.output || 0)) || 0);
    const costUsd = Number(usage.cost?.total || 0);

    return {
      status: 'completed',
      summary: text || '任务已完成',
      ...(finalSteerRequestId ? { finalSteerRequestId } : {}),
      // The chosen default can change before a historical answer is redrawn.
      modelRef: answer?.provider && answer?.model ? answer.provider + '/' + answer.model : modelRef,
      tokens,
      costUsd,
      conversationId: sessionPublicId,
      engineSessionId: cliBinding ? '' : sessionPublicId,
      transcript: [
        { role: 'user', content: [{ type: 'text', text: displayText }] },
        ...assistantTurns.map(content => ({ role: 'assistant', content })),
        ...(latestTodoResult ? [latestTodoResult] : []),
      ],
    };
  } finally {
    if (cliSession) runtime.cliSessions.delete(cliSession);
    memory?.close();
    unbind?.();
    if (botSessionEntry && bot?.id) {
      const set = activeBotSessions.get(bot.id);
      if (set) {
        set.delete(botSessionEntry);
        if (set.size === 0) activeBotSessions.delete(bot.id);
      }
    }
    if (watching && typeof stopConversationWatch === 'function') {
      await stopConversationWatch(sessionPublicId, watchOwner).catch(() => {});
    }
    try {
      await conversation.abort(context, { background: true });
    } finally {
      await compactions.finish();
      updates.flush();
      for (const id of studio.ownedConversationIds([conversation.id])) {
        endBrowserSession(id);
        await releaseProviderSession(runtime, id);
      }
    }
  }
}

function enrichToolBlock(block, toolProgress) {
  if (block.type === 'toolCall' && toolProgress && toolProgress.has(block.id)) {
    return { ...block, ...toolProgress.get(block.id) };
  }
  return block;
}

function turnsMatchTail(turnBlocks, combinedBlocks) {
  if (!Array.isArray(turnBlocks) || !Array.isArray(combinedBlocks) || turnBlocks.length === 0 || combinedBlocks.length === 0) {
    return false;
  }
  const turnToolIds = turnBlocks.filter((b) => b.type === 'toolCall').map((b) => b.id);
  const combinedToolIds = combinedBlocks.filter((b) => b.type === 'toolCall').map((b) => b.id);
  if (turnToolIds.length !== combinedToolIds.length || turnToolIds.some((id, idx) => id !== combinedToolIds[idx])) {
    return false;
  }
  const turnText = turnBlocks.filter((b) => b.type === 'text').map((b) => b.text.trim()).join('\n\n');
  const combinedText = combinedBlocks.filter((b) => b.type === 'text').map((b) => b.text.trim()).join('\n\n');
  if (turnText && combinedText) return turnText === combinedText;
  const turnThink = turnBlocks.filter((b) => b.type === 'thinking').map((b) => b.thinking.trim()).join('\n\n');
  const combinedThink = combinedBlocks.filter((b) => b.type === 'thinking').map((b) => b.thinking.trim()).join('\n\n');
  return Boolean(turnThink && turnThink === combinedThink);
}

/**
 * Reconstruct chronological assistant blocks across a multi-step Durable submission.
 * `storage.entry(settled.answer)` only carries the final assistant entry, so earlier
 * tool calls must stay in their original pre-answer position rather than being appended
 * after the final reply text.
 */
function assembleFinalTranscriptBlocks({ committedTurns = [], combinedBlocks = [], latestLiveBlocks = [], toolProgress = new Map() }) {
  let ordered;
  if (committedTurns.length > 0) {
    const turns = committedTurns.slice();
    if (combinedBlocks.length > 0) {
      // A late manual summary may arrive after the final text. Never
      // duplicate that answer or let a status replace the reply boundary.
      const tail = turns.findLastIndex(turn => turn[0]?.type !== 'compaction');
      if (turnsMatchTail(turns[tail], combinedBlocks)) turns.splice(tail, 1);
      turns.push(combinedBlocks);
    }
    ordered = turns.flat().map((block) => enrichToolBlock(block, toolProgress));
  } else {
    const base = combinedBlocks.length > 0 ? combinedBlocks : latestLiveBlocks;
    ordered = base.map((block) => enrichToolBlock(block, toolProgress));
  }

  const seenTools = new Set(ordered.filter((block) => block.type === 'toolCall').map((block) => block.id));
  const missingTools = [];
  for (const tool of toolProgress.values()) {
    if (!seenTools.has(tool.id)) missingTools.push(tool);
  }
  // Missing tools from toolProgress belong to earlier turns before settled.answer, never after final text.
  return missingTools.length > 0 ? [...missingTools, ...ordered] : ordered;
}

module.exports = {
  createCompactionTrace,
  applyPiStudioBotPermissionMode,
  assembleFinalTranscriptBlocks,
  submissionFailure,
  executePiStudioAdapter,
  updateActivePiStudioPermissionMode,
};
