'use strict';

const { randomBytes } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getTeamBot } = require('./team-store.cjs');
const {
  appendThreadEvent, getThread, getThreadEvent, latestTurnEvent, messageByRequest, updateThread, updateThreadEvent,
} = require('./team-thread-store.cjs');
const { getEngineSpec } = require('./engines/catalog.cjs');
const { createUsageReporter } = require('./engines/engine-usage.cjs');
const { executeRemoteHostTask } = require('./engines/adapters/remote-adapter.cjs');
const { guardTeamRun } = require('./team-output.cjs');
const {
  boundTarget, checkBinding, checkRemoteMessage, checkedExcerpts, pendingAttempt, assignmentText,
} = require('./team-remote-members.cjs');
const board = require('./team-room-board.cjs');

const unresolved = new Set(['start_unknown', 'stop_unknown', 'output_incomplete']);

// The question, answer placeholder and dispatch key commit together, before
// the first SSH operation. Only this function can mint a new attempt.
function reserve(member, input, card) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const { target } = boundTarget(member);
    let question;
    if (card) {
      if (card.status === 'blocked') {
        checkBinding(member, card.node.remoteText?.version);
        const previous = card.id;
        board.retryRoomTask(member, card);
        card = board.currentTask(member);
        if (card?.id !== previous) throw new Error('远程分工已变化，请重新确认。');
      }
      if (card.status !== 'assigned' || card.node.remoteText?.memberId !== member.id
          || card.node.remoteText.version !== target.version) throw new Error('远程分工已变化，请重新确认。');
      question = latestTurnEvent(member.id, 'user_message');
      if (question?.payload.roomTaskId !== card.id || question.content !== assignmentText(card.node)) {
        throw new Error('远程分工材料已变化，请重新确认。');
      }
      // A retry retains the preceding attempt and its answer, even on the same card.
      if (question.payload.remote) question = appendThreadEvent(member.id, {
        kind: 'user_message', resolved: true, content: question.content,
        payload: { ...question.payload, parentAnswerEventId: null },
      });
    } else {
      const excerpts = checkRemoteMessage(member, input);
      const content = input.content.trim();
      const prior = messageByRequest(member.id, input.requestId);
      if (prior) {
        if (prior.content !== content || prior.payload.remote?.version !== input.remoteVersion ||
            JSON.stringify(prior.payload.remoteExcerpts || []) !== JSON.stringify(excerpts)) {
          throw new Error('该请求 ID 已被其他消息使用。');
        }
        return { question: prior, duplicate: true };
      }
      checkBinding(member, input.remoteVersion);
      if (board.hasOpenTasks(member.roomId, member.id)) throw new Error('请先处理该成员的分工。');
      // A separate handoff or a rejected send does not advance the private CLI session.
      const last = member.engineSessionId && studio.db.prepare(`SELECT a.answer_event_id AS id
        FROM weave_team_remote_attempts a JOIN weave_team_thread_events e ON e.id=a.answer_event_id
        WHERE a.member_thread_id=? AND a.finished_at IS NOT NULL
          AND json_extract(e.payload_json,'$.roomTaskId') IS NULL
          AND json_extract(e.payload_json,'$.remote.version')=?
          AND json_extract(e.payload_json,'$.remote.state')='completed'
        ORDER BY a.attempt DESC LIMIT 1`).get(member.id, target.version);
      question = appendThreadEvent(member.id, {
        kind: 'user_message', content, resolved: true,
        payload: { requestId: input.requestId, ...(excerpts.length && { remoteExcerpts: excerpts }),
          parentAnswerEventId: last?.id ?? null },
      });
    }
    if (pendingAttempt(member.id)) throw new Error('原远程任务尚未结束，请检查状态，勿重复发送。');
    const { attempt } = studio.db.prepare(`SELECT COALESCE(MAX(attempt),0)+1 AS attempt
      FROM weave_team_remote_attempts WHERE member_thread_id=?`).get(member.id);
    const requestKey = 'rk_' + randomBytes(16).toString('hex');
    const { hostName, hostId, workdir, version, roleRevision, engineId, model } = target;
    const remote = { hostName, hostId, workdir, version, roleRevision, attempt, state: 'running' };
    question = updateThreadEvent(question.id, { payload: { remote } });
    const answer = appendThreadEvent(member.id, {
      kind: 'agent_turn', turnNo: question.turnNo,
      payload: { userEventId: question.id, parentAnswerEventId: question.payload.parentAnswerEventId, remote,
        ...(card && { roomTaskId: card.id }), engineId, model, streaming: true, startedAt: Date.now(), streamSeq: 0 },
    });
    studio.db.prepare(`INSERT INTO weave_team_remote_attempts
      (answer_event_id,member_thread_id,user_event_id,request_key,attempt) VALUES (?,?,?,?,?)`)
      .run(answer.id, member.id, question.id, requestKey, attempt);
    updateThread(member.id, { displayState: 'running', internalSubstate: 'working', lastError: '' });
    return { question, answer, requestKey, target };
  });
}

function recover(member, answerEventId, stop = false, discardOutput = false) {
  const pending = pendingAttempt(member.id);
  if (!pending || pending.answerEventId !== answerEventId) throw new Error('这次派发已结束或已变更。');
  const answer = getThreadEvent(answerEventId);
  const question = getThreadEvent(pending.userEventId);
  const { target } = boundTarget(member);
  if (answer.threadId !== member.id || question.threadId !== member.id || answer.payload.userEventId !== question.id
      || answer.payload.remote.version !== target.version || answer.payload.remote.attempt !== pending.attempt) {
    throw new Error('无法核实原始远程派发。');
  }
  if (discardOutput) {
    // A missing or mismatched record is not proof that the remote CLI exited.
    // Only relinquish an unread, locally confirmed exit. Never cancel or
    // resubmit a process as a side effect of giving up its output.
    const record = require('../remote-hosts/index.cjs').getPlacement(pending.requestKey);
    if (stop || answer.payload.remote.state !== 'output_incomplete' || record?.state !== 'exited'
        || record.requestKey !== pending.requestKey || record.hostId !== target.hostId
        || record.hostRevision !== target.hostRevision || record.workdir !== target.workdir) {
      throw new Error('仅在原派发已确认退出且输出不完整时可放弃读取。请重新检查状态。');
    }
  }
  return { question, answer, requestKey: pending.requestKey, target, recover: true, stop, discardOutput };
}

function pendingMembers() {
  return getStudioDatabase().db.prepare(`SELECT member_thread_id AS id,answer_event_id AS answerEventId
    FROM weave_team_remote_attempts WHERE finished_at IS NULL`).all();
}

function pauseUnverified(member, turn, signal) {
  const state = turn.answer.payload.remote.state;
  const stopping = turn.stop || state === 'stop_unknown' || (signal.aborted && signal.reason !== 'detach');
  const pendingState = stopping ? 'stop_unknown' : state === 'output_incomplete' ? state : 'start_unknown';
  finish(member, turn, pendingState, '远程回执未保存，请检查原派发。');
}

function finish(member, turn, state, reason, result, codexUsage) {
  const { answer, question } = turn;
  const content = result?.transcript?.filter(m => m.role === 'assistant')
    .flatMap(m => m.content.filter(b => b.type === 'text').map(b => b.text)).join('\n\n').trim() || '';
  const pending = unresolved.has(state);
  const remote = { ...answer.payload.remote, state, reason };
  const success = state === 'completed';
  const studio = getStudioDatabase();
  studio.transaction(() => {
    if (pendingAttempt(member.id)?.answerEventId !== answer.id) return;
    const now = Date.now();
    if (!pending) studio.db.prepare('UPDATE weave_team_remote_attempts SET finished_at=? WHERE answer_event_id=?').run(now, answer.id);
    if (success && !answer.payload.roomTaskId) studio.db.prepare('UPDATE weave_team_remote_members SET confirmed=1 WHERE member_thread_id=?').run(member.id);
    const tokens = Number(result?.tokens || 0);
    const costUsd = Number(result?.costUsd || 0);
    updateThreadEvent(question.id, { payload: { remote } });
    updateThreadEvent(answer.id, {
      resolved: !pending, content: success ? content : reason,
      payload: { remote, streaming: false, streamSeq: (answer.payload.streamSeq || 0) + 1,
        error: !pending && !success && state !== 'stopped', stopped: state === 'stopped',
        continuation: 'blocked', hasAnswer: success, tokens, costUsd, durationMs: now - answer.payload.startedAt,
        ...(codexUsage && { codexUsage }) },
    });
    const child = updateThread(member.id, {
      displayState: success ? 'ready' : 'needs_you',
      internalSubstate: pending ? state : success ? 'answered' : state === 'stopped' ? 'stopped' : 'failed',
      lastError: reason, totalTokens: member.totalTokens + tokens, totalCostUsd: member.totalCostUsd + costUsd,
      // Text handoffs use a fresh CLI session. They never inherit, or
      // replace, the member's private direct-chat session.
      ...(!answer.payload.roomTaskId && !pending && state !== 'not_sent'
        && { engineSessionId: success ? result.engineSessionId : '' }),
    });
    if (answer.payload.roomTaskId && !pending) {
      const card = board.currentTask(child);
      if (card?.id === answer.payload.roomTaskId) {
        const summary = content.length > 1000 ? content.slice(0, 480) + '\n…（全文见成员回复）…\n' + content.slice(-480) : content;
        board.settleRoomTask(child, card, summary, { failed: !success });
      }
    }
  });
}

// Intentionally bypass local role expansion, project memory, the shared
// checkout, team tools and local engine flags. Recovery never needs live role
// data or outbound prompt construction to retrieve an already issued receipt.
async function execute(member, turn, signal, notify) {
  const { question, answer, requestKey, target, recover, stop } = turn;
  if (turn.discardOutput) {
    return finish(member, turn, 'failed', '远程进程已退出，已放弃读取此次输出。再次执行可能重复产生变更。');
  }
  const { engineId, hostId, hostRevision, workdir, model, version, instructions, roleId } = target;
  const cardId = answer.payload.roomTaskId;
  const excerpts = question.payload.remoteExcerpts || [];
  function validate() {
    checkBinding(getThread(member.id), version);
    if (board.currentTask(member)?.id !== cardId || pendingAttempt(member.id)?.answerEventId !== answer.id) {
      throw new Error('远程任务已变更。');
    }
    checkedExcerpts(member, excerpts);
  }
  if (!recover) {
    try { validate(); } catch {
      return finish(member, turn, 'not_sent', '执行位置、任务或材料已变化，未发出。请重新核对。');
    }
  }
  const role = !recover && getTeamBot(roleId);
  const bot = {
    engineId, engineModel: model, engineReasoning: target.reasoning, executionHostId: hostId,
    roleId, name: member.title, defaultIsolation: 'workspace', engineLaunchMode: 'chat',
    customEngine: { binaryPath: role?.customEngine?.binaryPath },
  };
  const prompt = [instructions && '角色指令\n' + instructions, '用户消息\n' + question.content,
    ...excerpts.map((e, i) => '用户选取的摘录 ' + (i + 1) + '\n' + e.text)].filter(Boolean).join('\n\n');
  const state = answer.payload.remote.state;
  const previous = question.payload.parentAnswerEventId && getThreadEvent(question.payload.parentAnswerEventId);
  const task = {
    id: member.id, seqNo: member.seqNo, engineSessionId: cardId ? '' : member.engineSessionId,
    resetSession: !!cardId, displayText: question.content, codexUsageBaseline: previous?.payload.codexUsage?.snapshot,
    remote: { requestKey, hostId, hostRevision, hostIdentity: target.hostIdentity, workdir, recover, stop, beforeDispatch: validate,
      onRunning() {
        if (!recover || pendingAttempt(member.id)?.answerEventId !== answer.id) return;
        const remote = { ...answer.payload.remote, state: 'running', reason: '' };
        getStudioDatabase().transaction(() => {
          updateThreadEvent(answer.id, { content: '', payload: { streaming: true, remote } });
          updateThreadEvent(question.id, { payload: { remote } });
          updateThread(member.id, { displayState: 'running', internalSubstate: 'working', lastError: '' });
        });
        notify();
      },
      state: state === 'running' ? 'dispatching' : state },
  };
  let codexUsage;
  const reportUsage = createUsageReporter({ task, thread: member, run: { id: answer.id }, bot, spec: getEngineSpec(engineId),
    onCodexUsage: data => { codexUsage = data; } });
  let result;
  try {
    result = await guardTeamRun(executeRemoteHostTask)({ task, bot, prompt, signal, reportUsage });
  } catch (err) {
    if (err.code === 'INVALID_TOOL_OUTPUT') return finish(member, turn, 'failed', err.message);
    const uncertain = stop || state === 'stop_unknown' ? 'stop_unknown' : 'start_unknown';
    return finish(member, turn, err.remoteState || uncertain, err.remoteState ? err.message : '无法核实远程派发，请检查原记录。');
  }
  finish(member, turn, 'completed', '', result, codexUsage);
}

module.exports = { reserve, recover, pendingMembers, execute, pauseUnverified };
