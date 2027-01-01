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

function progressSubject(active: TeamRoomBoard['tasks'], board?: TeamRoomBoard) {
  const ids = [...new Set(active.map(task => task.memberId))];
  const nameOf = (id: string) => board?.members.find(item => item.id === id)?.name;
  const first = nameOf(ids[0]);
  if (!first) return '';
  const second = ids.length === 2 && nameOf(ids[1]);
  if (second && first !== second && Array.from(first + second).length <= 22) return first + '、' + second;
  const name = Array.from(first);
  const label = name.length > 12 ? name.slice(0, 12).join('') + '…' : first;
  return ids.length > 1 ? label + ' 等 ' + ids.length + ' 人' : label;
}

export function projectTaskProgress(unfinished: TeamRoomBoard['tasks'], board?: TeamRoomBoard) {
  const blocked = unfinished.filter(task => task.status === 'blocked');
  const running = unfinished.filter(task => task.status === 'running');
  const active = blocked.length ? blocked : running;
  if (!active.length) return unfinished.length ? unfinished.length + ' 项待执行' : '';
  const first = active[0];
  const subject = progressSubject(active, board);
  const prefix = subject ? subject + ' · ' : '';
  if (blocked.length) return prefix + '任务受阻' + (running.length ? '，另有 ' + running.length + ' 项执行中' : '');
  if (running.every(task => task.collaborationMode === 'review')) return prefix + '正在独立核对';
  if (running.length === 1 && first.collaborationMode === 'discuss') {
    // Other batches may be interleaved. Only describe an approved direct dependency.
    const tasks = board?.tasks ?? [];
    let index = tasks.findIndex(task => task.id === first.id) - 1;
    while (index >= 0 && tasks[index].planId !== first.planId) index--;
    const prior = tasks[index];
    const speaker = prior?.status === 'done' && first.dependsOnKeys.includes(prior.key)
      && board?.members.find(item => item.id === prior.memberId);
    return prefix + (speaker && Array.from(speaker.name).length <= 12 ? '正在回应 ' + speaker.name : '正在参与讨论');
  }
  return prefix + (running.length === 1 && subject ? '正在执行' : running.length + ' 项执行中')
    + (unfinished.length > running.length ? '，' + (unfinished.length - running.length) + ' 项待执行' : '');
}
