import type { TeamRemoteMember, TeamThread, TeamThreadDetail, TeamThreadEvent, TeamThreadMessage } from '../../types/team';
import { answerParts } from './round-index.ts';
import { answerStatus } from './thread-rounds.ts';

export type RemoteExcerpt = NonNullable<TeamThreadMessage['remoteExcerpts']>[number];
export type RemoteDraft = { text: string; excerpts?: RemoteExcerpt[]; targetVersion?: string };

export function needsRemoteConfirmation(remote: TeamRemoteMember, draft: RemoteDraft) {
  return !remote.confirmed || !!draft.excerpts?.length || draft.targetVersion !== remote.target.version;
}

export function isRemoteThread(thread?: TeamThread | null) {
  return !!thread?.executionHostId && thread.executionHostId !== 'local';
}

export { remoteStateLabels } from './team-display.ts';

// The preview and the bridge share the same explicit allowlist. No branch,
// chat transcript, memory, task, or workspace attachment can hitch a ride.
export function remoteMessage(remote: TeamRemoteMember, draft: RemoteDraft, requestId: string): TeamThreadMessage | undefined {
  const content = draft.text.trim();
  if (remote.issue || remote.pending || remote.candidate || !remote.target.version || !content || !requestId) return;
  return {
    content, requestId, remoteVersion: remote.target.version, expectedRoomTaskId: null,
    ...(draft.excerpts?.length && { remoteExcerpts: draft.excerpts.map(({ answerEventId, text }) => ({ answerEventId, text })) }),
  };
}

export function remoteMaterials(target: TeamRemoteMember['target'], draft: RemoteDraft, engine: string, task = false) {
  return [
    [target.hostName, target.workdir, engine + ' · ' + (target.model || '远端默认模型')].join('\n'),
    '按远端账户和 CLI 权限运行，可能修改远程文件，无法保证只读。',
    (task ? '已批准的任务\n' : '你的消息\n') + (draft.text.trim() || '尚未输入'),
    ...(draft.excerpts ?? []).map((item, i) => '摘录 ' + (i + 1) + '\n' + item.text),
    '随附 Bot 指令\n' + (target.instructions || '无'),
    '不自动附带本地文件、记忆或其他成员的对话。',
  ].join('\n\n');
}

export function shareableReplies(detail: TeamThreadDetail | null, roomId: string, memberId: string) {
  if (!detail || detail.thread.id !== memberId || detail.thread.roomId !== roomId) return [];
  return detail.events.flatMap(event => {
    if (event.threadId !== memberId || !event.resolved || event.kind !== 'agent_turn') return [];
    const { trailingText } = answerParts(event);
    const publicText = typeof event.payload.finalContent === 'string' ? event.payload.finalContent : event.content;
    if (answerStatus(event, trailingText) !== 'answered' || !publicText.includes(trailingText)) return [];
    return [{ answerEventId: event.id, text: trailingText, turn: event.turnNo }];
  }).reverse();
}

export function remoteReceipt(event?: TeamThreadEvent) {
  const data = event?.payload.remote;
  if (!data || typeof data !== 'object' || !('state' in data) || typeof data.state !== 'string') return;
  return {
    state: data.state,
    host: 'hostName' in data && typeof data.hostName === 'string' ? data.hostName : '',
    workdir: 'workdir' in data && typeof data.workdir === 'string' ? data.workdir : '',
    version: 'version' in data && typeof data.version === 'string' ? data.version : undefined,
    attempt: 'attempt' in data && typeof data.attempt === 'number' ? data.attempt : undefined,
  };
}

// An explicit rejection after enrollment can arrive while the user is in
// another pane. Recover only the exact user event, never the latest prompt.
export function remoteRetryDraft(events: readonly TeamThreadEvent[], answer?: TeamThreadEvent): RemoteDraft | undefined {
  if (!answer || answer.kind !== 'agent_turn' || answer.payload.roomTaskId) return;
  const receipt = remoteReceipt(answer);
  if (receipt?.state !== 'not_sent' && receipt?.state !== 'failed') return;
  const prompt = events.find(e => e.threadId === answer.threadId && e.kind === 'user_message'
    && e.id === answer.payload.userEventId && !e.payload.roomTaskId);
  if (!prompt) return;
  const excerpts = prompt.payload.remoteExcerpts;
  return { text: prompt.content, ...(receipt.version && { targetVersion: receipt.version }),
    ...(Array.isArray(excerpts) && { excerpts }) };
}

// A blocked card can retain the previous attempt's answer ID while a new
// receipt is pending. Only retry the last settled attempt for this member.
export function remoteTaskRetry(detail: TeamThreadDetail | null, taskId?: string, answer?: TeamThreadEvent) {
  if (!detail || !taskId) return;
  const { thread, remote, roomBoard, events } = detail;
  if (!isRemoteThread(thread) || !thread.roomId || thread.parentThreadId !== thread.roomId ||
      !remote || remote.issue || remote.pending || remote.candidate || !remote.target.version ||
      thread.executionHostId !== remote.target.hostId || thread.displayState !== 'needs_you') return;
  const task = roomBoard?.tasks.find(item => item.id === taskId && item.memberId === thread.id);
  if (task?.status !== 'blocked' || (task.answerId ?? undefined) !== answer?.id) return;
  const receipt = remoteReceipt(answer);
  if (answer && (!answer.resolved || answer.threadId !== thread.id || answer.payload.roomTaskId !== taskId ||
      receipt?.version !== remote.target.version || !['not_sent', 'failed', 'stopped'].includes(receipt.state))) return;
  const prompt = events.filter(event => event.kind === 'user_message' && event.threadId === thread.id &&
    event.payload.roomTaskId === taskId && event.payload.roomAssignment).at(-1);
  if (!prompt?.content || (answer && answer.payload.userEventId !== prompt.id)) return;
  return { text: prompt.content, targetVersion: remote.target.version };
}
