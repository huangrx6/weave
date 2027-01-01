import type { TeamRoomBoard, TeamThreadEvent } from '../../types/team.ts';
import type { RoomToolCallItem } from './room-trace-text.ts';

// The caller supplies only the visible branch. A decision parks its own
// answer, without hiding concurrent replies or another member's timer.
export function liveThreadReplies(events: readonly TeamThreadEvent[], threadId: string,
  waiting: (event: TeamThreadEvent) => boolean) {
  return events.filter(event => event.threadId === threadId && event.kind === 'agent_turn' &&
    !event.resolved && event.payload.streaming && !event.payload.error && !event.payload.stopped &&
    !event.payload.interrupted && !waiting(event));
}

export function threadToolCalls(raw: unknown): RoomToolCallItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(item => item && typeof item.name === 'string').map(item => ({
    ...item,
    status: ['done', 'completed'].includes(item.status) ? 'completed'
      : ['failed', 'error'].includes(item.status) ? 'failed' : 'running',
  }));
}

// A running tool or compaction is more useful than a generic phase label.
export function threadActivityLabel(event: TeamThreadEvent, label: string) {
  if (label !== '正在思考' && label !== '正在回复') return label;
  if (event.payload.roomSummaryPlanId) return '正在汇总结论';
  if (event.payload.collaborationMode === 'review') return '正在独立核对';
  if (event.payload.collaborationMode === 'discuss') return '正在参与讨论';
  return label;
}

export function projectTaskProgress(unfinished: TeamRoomBoard['tasks'], board?: TeamRoomBoard) {
  const blocked = unfinished.filter(task => task.status === 'blocked');
  const active = blocked.length ? blocked : unfinished.filter(task => task.status === 'running');
  if (!active.length) return '还有 ' + unfinished.length + ' 项任务';
  const first = active[0];
  const member = board?.members.find(item => item.id === first.memberId);
  if (!member) return blocked.length ? '有任务受阻' : '还有 ' + unfinished.length + ' 项任务';
  const name = Array.from(member.name);
  const people = new Set(active.map(task => task.memberId)).size;
  const subject = (name.length > 12 ? name.slice(0, 12).join('') + '…' : member.name)
    + (people > 1 ? '等 ' + people + ' 人' : '');
  if (blocked.length) return subject + '的任务受阻';
  if (first.collaborationMode === 'review') return subject + '正在独立核对';
  if (first.collaborationMode === 'discuss') {
    // Other batches may be interleaved. Only describe an approved direct dependency.
    const tasks = board?.tasks ?? [];
    let index = tasks.findIndex(task => task.id === first.id) - 1;
    while (index >= 0 && tasks[index].planId !== first.planId) index--;
    const prior = tasks[index];
    const speaker = prior?.status === 'done' && first.dependsOnKeys.includes(prior.key)
      && board?.members.find(item => item.id === prior.memberId);
    return subject + (speaker && Array.from(speaker.name).length <= 12 ? '正在回应' + speaker.name : '正在参与讨论');
  }
  return subject + '正在执行 · 剩余 ' + unfinished.length + ' 项';
}
