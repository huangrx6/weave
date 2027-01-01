'use strict';

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { collectProfileMentions, readableRoleMentions } = require('../subagents/index.cjs');
const {
  appendThreadEvent, getThreadEvent, isFinishedAnswer, isReferenceableAnswer, latestTurnEvent, listThreadEvents, messageByRequest, nativeAnswerSession,
} = require('./team-thread-store.cjs');

function expandRoleMentionsForExternalEngine(text) {
  if (typeof text !== 'string' || !text.includes('[agent:')) {
    return { text: typeof text === 'string' ? text : '', roleGuidance: '' };
  }
  const { readable, profiles } = collectProfileMentions(text);
  if (!profiles.length) return { text: readable, roleGuidance: '' };
  const lines = ['[用户引用的智能体角色 · 请综合以下视角与职责协同作答]'];
  for (const role of profiles) {
    lines.push(`- ${role.name}：${role.description}`);
    if (role.instructions) {
      lines.push(`  专属要求：${role.instructions}`);
    }
  }
  return { text: readable, roleGuidance: lines.join('\n') };
}

const MAX_CUSTOM_CONTEXT_TURNS = 24;
const MAX_REFERENCED_FILES = 16;
const MAX_REPLAY_TOTAL_CHARS = 24_000;
const MAX_REPLAY_QUESTION_CHARS = 1_200;
const MAX_REPLAY_ANSWER_CHARS = 3_200;

function normalizeReferencedFiles(raw, limit = MAX_REFERENCED_FILES) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('无效的引用文件列表');
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (out.length >= limit) break;
    if (!item || typeof item !== 'object') continue;
    const kind = item.kind === 'attachment' ? 'attachment' : 'workspace';
    const rawPath = typeof item.path === 'string' ? item.path.trim().replace(/\\/g, '/') : '';
    if (!rawPath || rawPath.length > 512 || rawPath.includes('\0') || rawPath.includes('\n')) continue;
    if (kind === 'workspace' && (rawPath.startsWith('/') || rawPath.split('/').some(seg => seg === '..'))) continue;
    const key = `${kind}:${rawPath}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const rawName = typeof item.name === 'string' && item.name.trim()
      ? item.name.trim()
      : (rawPath.split('/').pop() || rawPath);
    const entry = {
      path: rawPath,
      name: rawName.slice(0, 180),
      kind,
      ...(kind === 'attachment' && !item.isDirectory && Number.isSafeInteger(item.bytes) && item.bytes >= 0
        ? { bytes: item.bytes } : {}),
      ...(item.isDirectory ? { isDirectory: true } : {}),
    };
    if (kind === 'attachment' && typeof item.marker === 'string' && item.marker.trim()) {
      entry.marker = item.marker.trim().slice(0, 512);
    }
    out.push(entry);
  }
  return out;
}

function formatReferencedFilesBlock(files) {
  const list = normalizeReferencedFiles(files);
  if (!list.length) return '';
  const lines = ['[用户引用的文件 · 请结合这些文件内容作答]'];
  for (const file of list) {
    if (file.kind === 'attachment') {
      lines.push(file.marker ? `- 本地附件：${file.name}\n  ${file.marker}` : `- 本地附件：${file.name} (${file.path})`);
    } else if (file.isDirectory) {
      lines.push(`- 项目文件夹：${file.path}/`);
    } else {
      lines.push(`- 项目文件：${file.path}`);
    }
  }
  return lines.join('\n');
}

function questionFor(answer) {
  return answer.payload.userEventId
    ? getThreadEvent(answer.payload.userEventId)
    : latestTurnEvent(answer.threadId, 'user_message', answer.turnNo);
}

function readAnchor(anchor) {
  if (!anchor || typeof anchor.roundId !== 'string' || typeof anchor.answerEventId !== 'string'
      || !anchor.roundId.trim() || !anchor.answerEventId.trim()) throw new Error('无效的引用来源');
  return { roundId: anchor.roundId, answerEventId: anchor.answerEventId };
}

function checkedSource(thread, anchor) {
  const answer = getThreadEvent(anchor.answerEventId);
  if (!isReferenceableAnswer(answer) || answer.threadId !== thread.id || answer.id !== anchor.answerEventId) {
    throw new Error('找不到当前线程中可引用的回答');
  }
  const question = questionFor(answer);
  if ((question && (question.kind !== 'user_message' || question.threadId !== thread.id))
      || anchor.roundId !== (question?.id || answer.id)) {
    throw new Error('引用轮次与回答不匹配');
  }
  return { question, answer };
}

function readContextAnswerIds(thread, rawIds) {
  if (rawIds === undefined) return undefined;
  if (!Array.isArray(rawIds) || rawIds.length > MAX_CUSTOM_CONTEXT_TURNS) {
    throw new Error('无效的上下文选择列表');
  }
  const seen = new Set();
  const resolved = [];
  for (const rawId of rawIds) {
    if (typeof rawId !== 'string' || !rawId.trim()) throw new Error('无效的上下文回合 ID');
    const id = rawId.trim();
    if (seen.has(id)) continue;
    const answer = getThreadEvent(id);
    if (!isReferenceableAnswer(answer) || answer.threadId !== thread.id) {
      throw new Error('所选上下文包含不存在的回答');
    }
    seen.add(id);
    resolved.push(answer);
  }
  resolved.sort((a, b) => a.turnNo - b.turnNo);
  return resolved.map(ev => ev.id);
}

/**
 * Follow structural parents only up to the most recent explicit history.
 * That history is already ordered and complete. Expanding any of its members
 * would reintroduce omitted ancestors or lose a selected sibling.
 */
function ancestorAnswerChain(threadId, targetAnswerId) {
  if (!targetAnswerId) return [];
  const chain = [];
  const visited = new Set();
  let cursorId = targetAnswerId;
  let guard = 0;
  while (cursorId && !visited.has(cursorId) && guard < 64) {
    guard += 1;
    visited.add(cursorId);
    const ev = getThreadEvent(cursorId);
    if (!ev || ev.threadId !== threadId || ev.kind !== 'agent_turn') break;
    if (isReferenceableAnswer(ev)) chain.push(ev.id);
    if (Array.isArray(ev.payload.contextAnswerIds)) {
      for (const id of ev.payload.contextAnswerIds.toReversed()) {
        if (visited.has(id)) continue;
        const selected = getThreadEvent(id);
        if (selected?.threadId !== threadId || !isReferenceableAnswer(selected)) continue;
        visited.add(id);
        chain.push(id);
      }
      break;
    }
    const parentId = ev.payload?.parentAnswerEventId;
    cursorId = typeof parentId === 'string' && parentId ? parentId : null;
  }
  return chain.reverse();
}

function arraysEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function latestFinishedAnswer(threadId) {
  const all = listThreadEvents(threadId, { limit: 200 });
  for (let i = all.length - 1; i >= 0; i -= 1) {
    if (isFinishedAnswer(all[i])) return all[i];
  }
  return null;
}

function threadHasBranching(threadId) {
  const row = getStudioDatabase().db.prepare(`
    SELECT 1 FROM weave_team_thread_events
    WHERE thread_id = ? AND kind = 'user_message'
      AND (json_extract(payload_json, '$.from') IS NOT NULL
        OR json_extract(payload_json, '$.contextAnswerIds') IS NOT NULL)
    LIMIT 1
  `).get(threadId);
  return Boolean(row);
}

function eventsForAnswerChain(threadId, answerIds) {
  const list = [];
  for (const id of answerIds) {
    const answer = getThreadEvent(id);
    if (!answer || answer.threadId !== threadId || !isReferenceableAnswer(answer)) continue;
    const question = questionFor(answer);
    if (question && question.content) list.push(question);
    list.push(answer);
  }
  return list;
}

function prepareThreadMessage(thread, input, active) {
  const text = typeof input.content === 'string' ? input.content.trim() : '';
  if (!text) throw new Error('请输入消息内容');
  if (input.skipProjectMemory !== undefined && typeof input.skipProjectMemory !== 'boolean') {
    throw new Error('无效的本次项目记忆设置');
  }
  const from = input.from === undefined ? undefined : readAnchor(input.from);
  const quoted = input.quoted === undefined ? undefined : readAnchor(input.quoted);
  const contextAnswerIds = readContextAnswerIds(thread, input.contextAnswerIds);
  const referencedFiles = normalizeReferencedFiles(input.referencedFiles);
  if (from && quoted) throw new Error('请在从此继续和引用原文中选择一种');
  const hasContextDirective = Boolean(from || quoted || contextAnswerIds !== undefined);
  const requestId = input.requestId;
  if ((hasContextDirective || requestId !== undefined)
      && (typeof requestId !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,127}$/.test(requestId))) {
    throw new Error('缺少有效的消息请求 ID');
  }
  if (input.focus !== undefined && (typeof input.focus !== 'string' || input.focus.length > 240 || !hasContextDirective)) {
    throw new Error('无效的选中内容');
  }
  const focus = input.focus?.trim() || undefined;
  const target = input.steerAnswerEventId;
  if (target !== undefined && (hasContextDirective || typeof target !== 'string' || !target || !requestId)) {
    throw new Error('请指定正在生成的分支和插话请求 ID');
  }
  const previous = requestId && messageByRequest(thread.id, requestId);
  if (previous) {
    const data = previous.payload;
    if ((data.steeredIntoAnswerEventId || data.queuedAfterAnswerEventId) !== target
        // An omitted mode lets a room manager propose work. Explicit direct is a different request.
        || data.launchMode !== input.launchMode
        || (data.roomChat === true) !== (input.roomChat === true)
        || (data.rework === true) !== (input.rework === true)
        || (data.skipProjectMemory === true) !== (input.skipProjectMemory === true)
        || previous.content !== text || data.focus !== focus || JSON.stringify(data.from) !== JSON.stringify(from)
        || JSON.stringify(data.quoted) !== JSON.stringify(quoted)
        || JSON.stringify(data.contextAnswerIds) !== JSON.stringify(contextAnswerIds)
        || JSON.stringify(data.referencedFiles || []) !== JSON.stringify(referencedFiles)) {
      throw new Error('该请求 ID 已被其他消息使用');
    }
    return { event: previous, duplicate: true };
  }
  if (target && (!active || active.answerEventId !== target || active.controller.signal.aborted || thread.displayState !== 'running')) {
    throw new Error('这一轮已暂停或结束，请确认后重新发送');
  }
  if (from || quoted) checkedSource(thread, from || quoted);
  if (hasContextDirective) {
    if (thread.displayState === 'pending') {
      throw new Error('请等待当前队列开始执行后再引用历史回答');
    }
    const gate = getStudioDatabase().db.prepare(`
      SELECT 1 FROM weave_team_thread_events WHERE thread_id = ? AND resolved = 0
        AND kind IN ('permission_request', 'plan_proposal', 'escalation') LIMIT 1
    `).get(thread.id);
    if (gate) throw new Error('请先完成当前线程待处理的确认');
  } else if (thread.displayState === 'pending') {
    const queued = latestTurnEvent(thread.id, 'user_message')?.payload;
    if (queued?.from || queued?.quoted || queued?.contextAnswerIds !== undefined) {
      throw new Error('请等待上一条提问开始执行');
    }
  }
  const last = latestTurnEvent(thread.id, 'agent_turn');
  const parentAnswerEventId = from?.answerEventId
    ?? (contextAnswerIds !== undefined
      ? (contextAnswerIds.length > 0 ? contextAnswerIds.at(-1) : null)
      : last?.payload.cancelled ? null : (isReferenceableAnswer(last) ? last.id : last?.payload.parentAnswerEventId || null));
  const draft = {
    kind: 'user_message', content: text, resolved: true,
    payload: {
      parentAnswerEventId,
      ...(input.launchMode && { launchMode: input.launchMode }),
      ...(input.roomChat === true && { roomChat: true }),
      ...(input.rework === true ? { rework: true } : {}),
      ...(input.skipProjectMemory === true ? { skipProjectMemory: true } : {}),
      ...(target && !active.steer ? { queuedAfterAnswerEventId: target } : {}),
      requestId,
      from,
      quoted,
      focus,
      ...(contextAnswerIds !== undefined ? { contextAnswerIds } : {}),
      ...(referencedFiles.length > 0 ? { referencedFiles } : {}),
    },
  };
  // Do not create an orphan question if admission fails (including a
  // rejected permission check or a run that finished during submission).
  if (target && active.steer) return { draft };
  return { event: appendThreadEvent(thread.id, draft), duplicate: false };
}

// Derive associations from persisted inputs before creating the streaming
// placeholder. This also works after waiting for capacity or retrying a run.
function executionTurn(thread, { userEventId, concurrent = false } = {}) {
  let question = userEventId ? getThreadEvent(userEventId) : latestTurnEvent(thread.id, 'user_message');
  if (question?.payload.steeredIntoAnswerEventId) {
    const owner = getThreadEvent(question.payload.steeredIntoAnswerEventId);
    question = owner && owner.threadId === thread.id ? questionFor(owner) : undefined;
  }
  const previous = latestTurnEvent(thread.id, 'agent_turn');
  const data = question?.payload || {};
  const newQuestion = Boolean(userEventId && question) || Boolean(question && (!previous || question.turnNo > previous.turnNo));
  const failed = previous && !isFinishedAnswer(previous);
  const retry = !newQuestion && failed;
  const hasExplicitContext = Array.isArray(data.contextAnswerIds);
  const inputs = newQuestion && !concurrent && !data.from && !data.quoted && !hasExplicitContext
    ? getStudioDatabase().db.prepare(`
        SELECT id FROM weave_team_thread_events WHERE thread_id = ? AND kind = 'user_message'
          AND json_extract(payload_json, '$.steeredIntoAnswerEventId') IS NULL
          AND json_extract(payload_json, '$.cancelled') IS NOT 1
          AND turn_no > ? ORDER BY turn_no ASC
      `).all(thread.id, previous?.turnNo || 0).map(row => row.id)
    : retry ? previous?.payload.userEventIds : undefined;
  const parentAnswerEventId = data.parentAnswerEventId ?? null;
  const latestSettled = latestFinishedAnswer(thread.id);
  const isPiStudio = thread.engineId === 'pi-studio';
  const parentSession = isPiStudio && parentAnswerEventId && nativeAnswerSession(thread.id, parentAnswerEventId);

  let nativeBranch = false;
  let resetSession = false;
  let detachedCliFollowup = false;
  let replayAnswerIds;
  let fork = false;
  let sourceAnswerId = newQuestion || retry ? parentAnswerEventId : previous?.id;
  let contextMode;

  if ((newQuestion || retry) && hasExplicitContext) {
    const selectedIds = data.contextAnswerIds;
    if (selectedIds.length === 0) {
      // Pure zero-history turn: isolate completely on every engine.
      resetSession = true;
      // A room assignment already describes its scope and approved inputs.
      // Don't append the private "answer only this question" instruction.
      replayAnswerIds = data.roomAssignment ? undefined : [];
      contextMode = 'none';
      sourceAnswerId = null;
    } else {
      const anchorId = data.from?.answerEventId || selectedIds.at(-1);
      const anchorChain = ancestorAnswerChain(thread.id, anchorId);
      const matchesNativeChain = isPiStudio
        && arraysEqual(selectedIds, anchorChain)
        && Boolean(parentSession);
      if (matchesNativeChain) {
        if (!concurrent && anchorId === latestSettled?.id && !failed && !previous?.payload.resetSession
            && parentSession === thread.durableConversationId) {
          // Exact match with the active tail session — keep prompt cache warm.
          nativeBranch = Boolean(previous?.payload.branch);
        } else {
          nativeBranch = true;
          fork = true;
          sourceAnswerId = anchorId;
        }
        contextMode = 'path';
      } else {
        // Non-contiguous subset (e.g. [#1, #3] skipping #2) or external CLI:
        // isolate into a fresh session and replay strictly the selected turns.
        resetSession = true;
        replayAnswerIds = selectedIds;
        contextMode = 'custom';
      }
    }
  } else if ((newQuestion || retry) && data.from) {
    const anchorId = data.from.answerEventId;
    const anchorChain = ancestorAnswerChain(thread.id, anchorId);
    if (parentSession) {
      nativeBranch = true;
      fork = true;
      sourceAnswerId = anchorId;
      contextMode = 'path';
    } else {
      // Unified isolated branch for external CLIs (Codex / Claude / OpenCode / Antigravity):
      // reset the CLI session and inject strictly root -> anchorId so sibling turns are NEVER included.
      resetSession = true;
      replayAnswerIds = anchorChain;
      contextMode = 'branch';
    }
  } else if (concurrent && (newQuestion || retry)) {
    // Concurrent sibling run without native fork anchor: isolate in a fresh session
    // and replay strictly its ancestor chain so parallel runs never share live state.
    resetSession = true;
    replayAnswerIds = ancestorAnswerChain(thread.id, parentAnswerEventId);
    contextMode = replayAnswerIds.length ? 'branch' : 'none';
  } else if ((newQuestion || retry) && (
    previous?.payload.cancelled || (!thread.durableConversationId && !thread.engineSessionId)
    || (parentSession && parentSession !== thread.durableConversationId)
    || (failed && !parentSession && parentAnswerEventId === previous.id && (previous.payload.resetSession || previous.payload.branch))
  )) {
    // Stateless CLIs and a previous one-use reference require fresh transport,
    // even for a normal continuation of the latest successful answer.
    detachedCliFollowup = !isPiStudio && !failed && !previous?.payload.branch
      && Boolean(parentAnswerEventId && parentAnswerEventId === previous?.id);
    // A detached head, an older parallel run that settled last, or a failed
    // independent attempt can leave the thread pointing at another session.
    if (parentAnswerEventId) {
      if (parentSession) {
        nativeBranch = true;
        fork = true;
        sourceAnswerId = parentAnswerEventId;
        contextMode = 'path';
      } else {
        resetSession = true;
        replayAnswerIds = ancestorAnswerChain(thread.id, parentAnswerEventId);
        contextMode = replayAnswerIds.length ? 'branch' : 'none';
      }
    } else if (previous || getStudioDatabase().getConversation?.(`team-task-${thread.id}`)) {
      resetSession = true;
      replayAnswerIds = [];
      contextMode = 'none';
    }
  } else if (previous?.payload.branch && isPiStudio && !previous?.payload.resetSession) {
    nativeBranch = true;
    fork = Boolean(failed && (newQuestion || retry));
    contextMode = 'path';
  }

  const isolateContext = Boolean(nativeBranch || resetSession);
  let history;
  if (isolateContext) {
    history = [];
  } else if (threadHasBranching(thread.id)) {
    // Even on an ordinary follow-up after an earlier branch, never leak
    // sibling branches into [当前线程近期记录] — stick strictly to the active chain.
    const chainIds = ancestorAnswerChain(thread.id, parentAnswerEventId);
    history = eventsForAnswerChain(thread.id, chainIds);
  } else {
    history = listThreadEvents(thread.id, { limit: 40 });
  }

  const branch = Boolean(nativeBranch || (resetSession && data.from));
  const resolvedContextIds = Array.isArray(replayAnswerIds)
    ? replayAnswerIds
    : (hasExplicitContext ? data.contextAnswerIds : undefined);

  // Recover queued inputs by id even when the history window was trimmed.
  const questions = inputs?.length > 1
    ? inputs.map(getThreadEvent).filter(e => e?.threadId === thread.id && e.kind === 'user_message')
    : (newQuestion || retry) && question ? [question] : [];
  return {
    question,
    questions,
    history,
    codexUsageBaseline: !resetSession && previous?.resolved && thread.engineId === 'codex'
      ? previous.payload.codexUsageBaseline : undefined,
    fork,
    nativeBranch,
    resetSession,
    isolateContext,
    ...(detachedCliFollowup && { detachedCliFollowup }),
    replayAnswerIds,
    sourceAnswerId,
    includeInput: Boolean(newQuestion || retry),
    payload: {
      userEventId: question?.id,
      userEventIds: inputs?.length > 1 ? inputs : undefined,
      parentAnswerEventId,
      branch,
      ...(resetSession ? { resetSession: true } : {}),
      ...(contextMode ? { contextMode } : {}),
      ...(resolvedContextIds !== undefined ? { contextAnswerIds: resolvedContextIds } : {}),
      continuation: 'blocked',
    },
  };
}

const SENTINEL_ANSWER_TEXTS = new Set([
  '执行已手动停止',
  '已停止执行',
  '已完成本轮执行',
  '上次生成因应用重启而中断。',
]);

function answerStateLabel(answer) {
  const p = answer?.payload || {};
  if (p.streaming || answer?.resolved === false) return '执行中（未结束）';
  if (p.stopped) return '已手动停止';
  if (p.interrupted) return '因应用重启中断';
  if (p.cancelled) return '已取消';
  if (p.error) return '执行失败';
  if (p.hasAnswer === false) return '未输出完整回答';
  return '已完成';
}

/**
 * Build a compact, high-signal replay snapshot for an incomplete/stopped/failed/streaming
 * turn so the model can answer follow-up questions about the exact execution scene.
 */
function formatIncompleteAnswerScene(answer) {
  const p = answer?.payload || {};
  const lines = [`[节点状态：${answerStateLabel(answer)}]`];
  const rawContent = String(answer?.content || '').trim();
  if (p.error && rawContent && !SENTINEL_ANSWER_TEXTS.has(rawContent)) {
    lines.push(`错误/终止信息：${rawContent.slice(0, 600)}`);
  } else if (p.hasAnswer !== false && rawContent && !SENTINEL_ANSWER_TEXTS.has(rawContent)) {
    lines.push(`已输出部分内容：${rawContent.slice(0, 1_400)}`);
  }

  if (Array.isArray(p.todos) && p.todos.length > 0) {
    const visible = p.todos.filter(t => t && t.status !== 'deleted');
    if (visible.length > 0) {
      const done = visible.filter(t => t.status === 'completed' || t.status === 'done').length;
      const items = visible.slice(0, 10).map(t => {
        const mark = t.status === 'completed' || t.status === 'done'
          ? '✓'
          : (t.status === 'in_progress' || t.status === 'active' ? '▶' : '○');
        return `${mark} ${String(t.title || t.subject || '').trim()}`;
      });
      lines.push(`任务进度（${done}/${visible.length}）：${items.join(' | ')}`);
    }
  }

  const toolSteps = Array.isArray(p.steps)
    ? p.steps.filter(s => s && s.kind === 'tool')
    : (Array.isArray(p.toolCalls) ? p.toolCalls : []);
  if (toolSteps.length > 0) {
    const edited = [];
    const seenEdited = new Set();
    const failedTools = [];
    const recentTools = [];
    for (const tool of toolSteps) {
      const name = String(tool.name || '').toLowerCase();
      const summary = String(tool.summary || tool.arguments?.path || tool.arguments?.file_path || tool.arguments?.command || '').replace(/\s+/g, ' ').trim();
      if (['edit', 'write', 'patch'].includes(name) && summary && !seenEdited.has(summary)) {
        seenEdited.add(summary);
        edited.push(summary);
      }
      if (tool.status === 'failed' || tool.status === 'error') {
        const out = String(tool.output || '').replace(/\s+/g, ' ').trim().slice(0, 220);
        failedTools.push(`${name || 'tool'}(${summary.slice(0, 90)})${out ? ` => ${out}` : ''}`);
      }
      if (name !== 'todo' && summary) {
        recentTools.push(`${name}: ${summary.slice(0, 90)} [${tool.status || 'done'}]`);
      }
    }
    if (edited.length > 0) {
      lines.push(`涉及修改文件（${edited.length}）：${edited.slice(0, 12).join(', ')}`);
    }
    if (failedTools.length > 0) {
      lines.push(`失败的工具调用（共 ${failedTools.length} 次，最近 ${Math.min(3, failedTools.length)} 次）：\n- ${failedTools.slice(-3).join('\n- ')}`);
    }
    if (recentTools.length > 0) {
      lines.push(`最近执行步骤（共 ${toolSteps.length} 次调用，末尾 ${Math.min(5, recentTools.length)} 步）：\n- ${recentTools.slice(-5).join('\n- ')}`);
    }
  }

  const thinking = typeof p.thinking === 'string' ? p.thinking.trim() : '';
  if (thinking && lines.length <= 3) {
    lines.push(`末尾思考摘录：${thinking.slice(-450)}`);
  }

  return lines.join('\n').slice(0, MAX_REPLAY_ANSWER_CHARS);
}

function formatReplayContext(thread, answerIds) {
  if (!answerIds.length) {
    return '[上下文控制：纯净无历史提问]\n请忽略此前所有对话记录，仅基于本次新问题直接作答。';
  }
  const chunks = [
    `[选定上下文 · 严格仅包含以下 ${answerIds.length} 轮历史问答/执行现场；未列出的其他分支与历史轮次均不参与本次推理]`,
  ];
  let budget = MAX_REPLAY_TOTAL_CHARS;
  answerIds.forEach((id, index) => {
    const answer = getThreadEvent(id);
    if (!answer || answer.threadId !== thread.id || !isReferenceableAnswer(answer)) return;
    const question = questionFor(answer);
    const qText = String(question?.content || '').trim().slice(0, MAX_REPLAY_QUESTION_CHARS);
    const aText = isFinishedAnswer(answer)
      ? String(answer.content || '').trim().slice(0, MAX_REPLAY_ANSWER_CHARS)
      : formatIncompleteAnswerScene(answer);
    const diff = answer.payload?.diffStats;
    const diffLine = diff?.changedFiles
      ? `\n（该轮文件改动：${diff.changedFiles} 个文件，+${diff.totalAdded || 0}/-${diff.totalRemoved || 0}）`
      : '';
    const block = `--- 上下文第 ${index + 1} 轮 ---\n用户：${qText}\n助手：${aText}${diffLine}`;
    if (block.length <= budget) {
      chunks.push(block);
      budget -= block.length;
    } else if (budget > 200) {
      chunks.push(block.slice(0, budget) + '…');
      budget = 0;
    }
  });
  return chunks.join('\n\n');
}

function expandInlineSkill(text, cwd, skills) {
  const source = String(text || '');
  if (!cwd || !source.startsWith('/skill:')) return source;
  const { expandSkillCommand } = require('../skills/index.cjs');
  return expandSkillCommand(source, cwd, skills);
}

function extractWorkspaceMentions(text, referencedFiles) {
  const seen = new Set();
  const out = [];
  const add = (raw) => {
    const clean = typeof raw === 'string' ? raw.trim().replace(/\\/g, '/').replace(/\/+$/, '') : '';
    if (!clean || clean.startsWith('/') || clean.startsWith('~') || clean.split('/').some(seg => seg === '..')) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };
  for (const file of normalizeReferencedFiles(referencedFiles)) {
    if (file.kind === 'workspace') add(file.path);
  }
  const source = String(text || '');
  const re = /(?:^|[^A-Za-z0-9_])@(?:"((?:\\.|[^"\\])*)"|([^\s@'’‘，。、；：！？,;:!?()[\]{}（）【】「」『』]+))/gu;
  for (const match of source.matchAll(re)) {
    let raw = match[1] ?? match[2] ?? '';
    if (match[1]) {
      try { raw = JSON.parse(`"${match[1]}"`); } catch { /* keep raw */ }
    }
    if (!raw || raw.startsWith('[agent:')) continue;
    // Only treat path-like tokens (contains slash, trailing slash, dotfile, or extension) as mentions.
    const looksLikePath = /[/\\]/.test(raw) || raw.startsWith('.') || /\.[A-Za-z0-9]{1,8}$/.test(raw);
    if (looksLikePath) add(raw);
  }
  return out;
}

function assignmentText(task, requirements) {
  const criteria = requirements?.trim();
  return criteria && !task.endsWith(criteria) ? task + '\n\n验收要求\n' + criteria : task;
}

// User-facing transcripts never have to parse the formatted model prompt.
function turnDisplayText(thread, turn, trigger) {
  if (turn.questions.length) {
    return turn.questions.map(event => assignmentText(event.content, event.payload.roomAssignment?.acceptanceCriteria)).join('\n\n');
  }
  if (trigger === 'room_summary') return '汇总本批任务的结果';
  if (trigger === 'child_receipt') return '处理成员回报';
  if (trigger === 'continue_relay') return '继续推进';
  if (trigger === 'blackboard_rerun') return '根据更新后的共享结果重新执行';
  if (turn.isolateContext || turn.payload.branch || thread.roomId || turn.question) return '继续执行';
  return assignmentText(thread.description || thread.title, thread.acceptanceCriteria);
}

function turnNote(thread, turn, extraNote, skills, managed = false) {
  const question = turn.question;
  // Only expand for a role after the caller has selected the managed path.
  const cwd = thread?.botPresetId && thread.engineId !== 'pi-studio' && !managed ? undefined : thread?.workspace;
  if (!turn.includeInput || !question) return expandInlineSkill(extraNote, cwd, skills);
  const { from, quoted, focus } = question.payload;
  const questions = turn.questions?.length && !from && !quoted ? turn.questions : [question];
  const body = questions.map(input => {
    const files = formatReferencedFilesBlock(input.payload.referencedFiles);
    const text = expandInlineSkill(input.content, cwd, skills);
    return [files && readableRoleMentions(files), text].filter(Boolean).join('\n\n');
  }).join('\n\n');
  const note = !from && !quoted && extraNote && extraNote !== question.content
    ? [body, extraNote].filter(Boolean).join('\n\n') : body;
  // The orchestrator adds the verified board items *after* resolving live
  // mentions. Never replay a thread, a steering note or a sibling branch.
  if (turn.boardItems) return body;
  const hasReplay = Array.isArray(turn.replayAnswerIds);
  if (!turn.payload.branch && !quoted && !hasReplay) return note;
  const parts = [];
  if (hasReplay) {
    parts.push(formatReplayContext(thread, turn.replayAnswerIds));
  }
  if (quoted) {
    const source = checkedSource(thread, quoted);
    const answerBody = isFinishedAnswer(source.answer)
      ? source.answer.content
      : formatIncompleteAnswerScene(source.answer);
    parts.push('[引用原文，仅作为本次提问的参考材料]', JSON.stringify({
      question: source.question?.content || '',
      answer: answerBody,
    }));
  }
  if (focus) parts.push('[选中的原文]', focus);
  return [...parts.map(readableRoleMentions), hasReplay ? `[本轮新问题]\n${note}` : note].join('\n\n');
}

module.exports = {
  ancestorAnswerChain,
  executionTurn,
  expandRoleMentionsForExternalEngine,
  extractWorkspaceMentions,
  formatReferencedFilesBlock,
  normalizeReferencedFiles,
  prepareThreadMessage,
  turnNote,
  turnDisplayText,
};
