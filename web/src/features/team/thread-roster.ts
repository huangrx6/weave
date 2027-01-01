import type { TeamRoomBoard, TeamThread } from '../../types/team';
import { hasProjectMemory } from './thread-memory.ts';
import { isRemoteThread } from './remote-member.ts';
import { validMember } from './workspace-navigation.ts';

// Rooms and legacy plans own a roster. Autonomous executions assign transient workers.
export function splitThreadChildren(root: TeamThread, children: TeamThread[], taskBoard: boolean) {
  const direct = children.filter(child => child.id !== root.id && validMember(root, child) && child.internalSubstate !== 'removed');
  return taskBoard ? { members: direct, workers: [] } : { members: [], workers: direct };
}

// A member can be stopped from the rail without selecting its conversation.
// On an orchestrating root a stop without a turn can cancel the whole plan.
export function rosterControls(root: TeamThread, member: TeamThread, board?: TeamRoomBoard, readOnly = false, managerAnswer = false) {
  const leader = root.id === member.id;
  const remote = isRemoteThread(member);
  const pending = member.remote?.pending;
  const openTasks = board?.tasks.filter(task => task.status !== 'done' && task.status !== 'cancelled') ?? [];
  const locked = readOnly || root.groupMerged || member.groupMerged || root.displayState === 'settled';
  const active = member.displayState === 'running';
  const roomLeader = leader && root.roomId === root.id;
  const canRemove = !leader && !locked && root.executionHostId === 'local' && !root.parentThreadId &&
    member.kind === 'worker' && member.workspace === root.workspace && root.roomId === root.id && member.roomId === root.id &&
    member.parentThreadId === root.id && member.internalSubstate !== 'removed';
  const removeReason = !canRemove ? undefined :
    openTasks.some(task => task.memberId === member.id) ? '请先完成或取消该成员的任务' :
    active || member.displayState === 'pending' || member.verifyStatus === 'running' ? '请等待执行结束' :
    pending ? '请先核实远程执行状态' :
    member.internalSubstate?.startsWith('awaiting_') ? '请先处理待确认请求' :
    member.worktreeId ? '请先处理该成员的独立工作树' : '';

  return {
    memory: hasProjectMemory(member),
    location: !remote,
    stop: !locked && active && (!remote || (pending?.state === 'running' && !!pending.answerEventId)) &&
      (!roomLeader || managerAnswer),
    removeReason,
  };
}
