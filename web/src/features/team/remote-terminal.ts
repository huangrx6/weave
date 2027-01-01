import type { TeamThread } from '../../types/team';

// A stale room row must never open a terminal at a role's new destination.
// The terminal opens only on this explicit action, never on member selection.
export async function openRemoteThreadTerminal(thread: TeamThread) {
  const remoteHostId = thread.executionHostId;
  if (!remoteHostId || remoteHostId === 'local') throw new Error('请重新选择远程成员。');
  if (thread.roomId && thread.parentThreadId) {
    const current = await window.piApi.teamThreadGet(thread.id);
    const remote = current?.remote;
    if (current?.thread.id !== thread.id || current.thread.roomId !== thread.roomId || current.thread.workspace !== thread.workspace ||
      !remote || remote.target.hostId !== remoteHostId || remote.issue || remote.candidate ||
      (thread.remote && remote.target.version !== thread.remote.target.version)) {
      throw new Error('远程执行位置已变化或不可用，请返回对话核对。');
    }
  }
  await window.piApi.openToolWindow({ kind: 'terminal', remoteHostId });
}
