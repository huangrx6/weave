'use strict';

const { createHash } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getTeamBot, getTeamSettings } = require('./team-store.cjs');
const { getThread, getThreadEvent, updateThread } = require('./team-thread-store.cjs');
const { isSettledAnswerEvent } = require('./team-round-graph.cjs');
const { resolveRemoteTarget } = require('./engines/adapters/remote-adapter.cjs');

class BindingError extends Error {}

function isRemoteMember(thread) {
  return Boolean(thread?.roomId && thread.parentThreadId && thread.executionHostId !== 'local');
}

function resolveBinding(member) {
  const role = member.botPresetId && getTeamBot(member.botPresetId);
  if (!role || role.executionHostId === 'local') throw new BindingError('原远程 Bot 已删除或已改为本机执行，请检查「设置 → Bot」。');
  const pref = getTeamSettings().engines?.[role.engineId];
  if (pref?.enabled === false) throw new BindingError('该远程引擎已停用。');
  const target = {
    ...resolveRemoteTarget(role), roleId: role.id, roleRevision: role.revision,
    engineId: role.engineId, model: role.engineModel || pref?.defaultModel || '',
    reasoning: role.engineReasoning === 'default' ? pref?.defaultReasoning || 'default' : role.engineReasoning,
    instructions: role.instructions || '',
  };
  // A preview for a different room or a different seat is never consent here.
  target.version = createHash('sha256').update(JSON.stringify([
    member.roomId, member.id, target, role.customEngine?.binaryPath,
  ])).digest('hex');
  return target;
}

function publicTarget({ hostId, hostName, workdir, engineId, model, version, instructions }) {
  return { hostId, hostName, workdir, engineId, model, version, instructions };
}

function saveBinding(member, target = resolveBinding(member)) {
  const { db } = getStudioDatabase();
  db.prepare(`INSERT INTO weave_team_remote_members(member_thread_id,root_thread_id,target_json)
    VALUES(?,?,?) ON CONFLICT(member_thread_id) DO UPDATE SET target_json=excluded.target_json,confirmed=0`)
    .run(member.id, member.roomId, JSON.stringify(target));
  return updateThread(member.id, {
    engineId: target.engineId, model: target.model, reasoning: target.reasoning, executionHostId: target.hostId,
    engineSessionId: '', durableConversationId: '', displayState: 'ready', internalSubstate: 'waiting_task', lastError: '',
  });
}

function boundTarget(member) {
  if (!isRemoteMember(member)) throw new Error('请选择远程成员。');
  const row = getStudioDatabase().db.prepare(`SELECT target_json,confirmed FROM weave_team_remote_members
    WHERE member_thread_id=? AND root_thread_id=?`).get(member.id, member.roomId);
  if (!row) throw new Error('缺少原始远程绑定，无法发送。');
  return { target: JSON.parse(row.target_json), confirmed: !!row.confirmed };
}

function pendingAttempt(id) {
  return getStudioDatabase().db.prepare(`SELECT answer_event_id AS answerEventId,user_event_id AS userEventId,
    request_key AS requestKey, attempt FROM weave_team_remote_attempts
    WHERE member_thread_id=? AND finished_at IS NULL`).get(id);
}

function memberDetail(member) {
  if (!isRemoteMember(member)) return;
  const { target, confirmed } = boundTarget(member);
  const detail = { target: publicTarget(target), confirmed };
  const attempt = pendingAttempt(member.id);
  if (attempt) {
    const { state, reason } = getThreadEvent(attempt.answerEventId)?.payload.remote ||
      { state: 'start_unknown', reason: '无法核实原始远程派发。' };
    detail.pending = { ...attempt, state, reason };
  }
  try {
    const current = resolveBinding(member);
    if (target.version !== current.version) {
      detail.issue = 'Bot、主机或执行目录已变化。请核对新目标，重新绑定后将开启独立会话。';
      detail.candidate = publicTarget(current);
    }
  } catch (err) {
    detail.issue = err.remoteState === 'not_sent' || err instanceof BindingError
      ? err.message : '无法核实当前远程执行位置。';
  }
  return detail;
}

function checkMember(member) {
  const room = member?.roomId && getThread(member.roomId);
  if (!isRemoteMember(member) || !room || room.id !== member.parentThreadId || room.executionHostId !== 'local'
    || room.displayState === 'settled' || member.displayState === 'settled' || member.isolation !== 'workspace' || member.worktreeId) {
    throw new Error('远程成员或工作空间已变化，请重新打开。');
  }
}

function checkBinding(member, version) {
  checkMember(member);
  const { target } = boundTarget(member);
  if (version !== target.version || member.executionHostId !== target.hostId || member.engineId !== target.engineId
      || member.model !== target.model || resolveBinding(member).version !== version) {
    throw new Error('远程执行位置或 Bot 已变化，请核对目标后重新绑定。');
  }
  return target;
}

function rebindMember(member, version) {
  checkMember(member);
  const target = resolveBinding(member);
  if (target.version !== version || boundTarget(member).target.version === version) throw new Error('目标已变化，请重新核对。');
  if (pendingAttempt(member.id) || getStudioDatabase().db.prepare(`SELECT 1 FROM weave_team_room_tasks
      WHERE member_thread_id=? AND status IN ('queued','assigned','blocked')`).get(member.id)) {
    throw new Error('请先核实原派发或处理当前分工。');
  }
  return getStudioDatabase().transaction(() => saveBinding(member, target));
}

function checkedExcerpts(member, excerpts = []) {
  if (!Array.isArray(excerpts) || excerpts.length > 8) throw new Error('最多选择 8 条摘录。');
  return excerpts.map(item => {
    const { answerEventId, text } = item || {};
    const event = typeof answerEventId === 'string' && getThreadEvent(answerEventId);
    if (!isSettledAnswerEvent(event) || getThread(event.threadId)?.roomId !== member.roomId
        || typeof text !== 'string' || !text.trim() || text.length > 4000
        || !(event.payload.finalContent ?? event.content).includes(text)) {
      throw new Error('摘录不是当前工作空间内可分享的已完成回答，请重新选择原文。');
    }
    return { answerEventId, text };
  });
}

function checkRemoteMessage(member, input) {
  const keys = ['content', 'requestId', 'remoteVersion', 'expectedRoomTaskId', 'remoteExcerpts'];
  if (input.fileAccess === 'read-only' || input.readOnly) throw new Error('远程执行无法保证只读。');
  if (Object.keys(input).some(k => !keys.includes(k) && input[k] !== undefined
      && !(['images','referencedFiles'].includes(k) && Array.isArray(input[k]) && !input[k].length))) {
    throw new Error('远程成员仅接受文字与明确选取的摘录，不能发送图片、文件、记忆或其他上下文。');
  }
  if (typeof input.requestId !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,127}$/.test(input.requestId)) {
    throw new Error('缺少有效的消息请求 ID。');
  }
  if (typeof input.content !== 'string' || !input.content.trim() || input.content.length > 32000) {
    throw new Error('请输入不超过 32000 字的消息。');
  }
  if (input.expectedRoomTaskId != null) throw new Error('远程任务仅接受已批准的文本材料。');
  return checkedExcerpts(member, input.remoteExcerpts);
}

function assignmentText(node) {
  return [node.title, node.description !== node.title && node.description,
    node.acceptanceCriteria && '验收条件\n' + node.acceptanceCriteria,
    '请用文字交接结论，文件留在远程主机。'].filter(Boolean).join('\n\n');
}

// Model proposals cannot opt in. The approval must identify an already
// invited member and the exact outbound text, independently of node data.
function approveTextTask(parent, role, node, raw, consent) {
  const allowed = ['key', 'title', 'description', 'acceptanceCriteria', 'engineId', 'model', 'assigneeName',
    'botPresetId', 'inputKeys', 'dependsOnKeys', 'remoteText'];
  if (!consent || !raw?.remoteText || !role || role.executionHostId === 'local'
      || node.botPresetId !== role.id || node.inputKeys.length || node.model
      || Object.keys(raw).some(key => raw[key] !== undefined && !allowed.includes(key))) {
    throw new Error('远程分工仅支持单独授权的文本交接，不能要求只读、本地工作树、文件或自动合并。');
  }
  const member = typeof consent.memberId === 'string' && getThread(consent.memberId);
  if (member?.roomId !== parent.id || member.botPresetId !== role.id || raw.remoteText.memberId !== member.id
      || raw.remoteText.version !== consent.version || consent.text !== assignmentText(node)) {
    throw new Error('远程成员、执行位置或外发材料已变化，请重新确认本批分工。');
  }
  const { version, hostName, workdir } = checkBinding(member, consent.version);
  node.remoteText = { memberId: member.id, version, hostName, workdir };
}

module.exports = {
  assignmentText, approveTextTask,
  isRemoteMember, saveBinding, memberDetail, boundTarget, checkBinding, rebindMember,
  checkRemoteMessage, checkedExcerpts, pendingAttempt,
};
