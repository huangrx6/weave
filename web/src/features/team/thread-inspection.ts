import type { BoardInspection } from './BoardInspection';
import type { TeamThreadDetail } from '../../types/team';

export type Inspection = BoardInspection | { kind: 'execution' | 'diff'; threadId: string; batchId?: string };

export function inspectionSource(detail: TeamThreadDetail, id: string, batchId?: string) {
  if (batchId) {
    const batch = detail.deliveryBatches?.find(b => b.roomId === detail.thread.id && b.batchId === batchId);
    const task = batch?.tasks.find(t => t.threadId === id);
    if (!batch || (!task && batch.threadId !== id)) return;
    return { name: task?.name || '项目经理', roomId: undefined,
      matches: (item: TeamThreadDetail) => item.deliveryOrigin?.batchId === batchId &&
        item.deliveryOrigin.roomId === detail.thread.id && item.thread.id === id };
  }
  const member = detail.children.find(m => m.id === id) ?? detail.removedMembers?.find(m => m.id === id);
  if (!member) return;
  return { name: member.title, roomId: member.roomId,
    matches: (item: TeamThreadDetail) => item.thread.id === id && item.thread.parentThreadId === detail.thread.id };
}

function same(left: Inspection, right: Inspection) {
  if (left.kind !== right.kind) return false;
  switch (left.kind) {
    case 'deliveries': return true;
    case 'delivery': return right.kind === 'delivery' && left.batchId === right.batchId;
    case 'task': return right.kind === 'task' && left.taskId === right.taskId && left.memberId === right.memberId;
    default: return 'threadId' in right && left.threadId === right.threadId && left.batchId === right.batchId;
  }
}

// A click in the main view starts a new path. Inside a detail, returning to
// an existing entry pops its descendants instead of duplicating that entry.
export function nextInspection(prior: Inspection[] = [], target: Inspection, nested = false): Inspection[] {
  if (!nested) return [target];
  const match = prior.findIndex(item => same(item, target));
  return match < 0 ? [...prior, target] : prior.slice(0, match + 1);
}
