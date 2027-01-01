import type { BoardDocument } from '../board/space/board-contract.ts';
import type { TeamDeliveryBatch } from '../../types/team.ts';
import type { TeamThread, TeamThreadDetail, TeamThreadEvent } from '../../types/team.ts';
import type { RequestEventsPage } from '../../types/usage-types.ts';
import { isRemoteThread } from './remote-member.ts';
import { roomTaskTarget } from './thread-task-board.ts';
import { currentRoomReview, reviewResult } from './room-review.ts';
import { turnFileChanges } from './thread-turn-changes.ts';
import { validMember } from './workspace-navigation.ts';

// A shared directory includes edits from the user and other participants.
// In that case only this conversation's successful writes belong here.
export function summaryEdits(thread: TeamThread, cwd: string, events: readonly TeamThreadEvent[]) {
  const paths = new Set<string>();
  const turns: TeamThreadEvent[] = [];
  if (!thread.worktreeId && cwd && !isRemoteThread(thread)) {
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index];
      if (event.threadId !== thread.id || event.kind !== 'agent_turn') continue;
      const changes = turnFileChanges(event, cwd);
      if (!changes.length) continue;
      turns.push(event);
      for (const file of changes) paths.add(/^[a-z]:/i.test(cwd) ? file.path.toLowerCase() : file.path);
    }
  }
  return { turns, count: paths.size };
}

export function summaryTasks(detail: TeamThreadDetail) {
  const { thread, roomBoard, children } = detail;
  const members = children.filter(member => validMember(thread, member));
  const targets = new Map(members.map(member => [member.id, member]));
  const latest = roomBoard?.tasks.at(-1)?.planId;
  const review = currentRoomReview(roomBoard);
  const tasks = (roomBoard?.tasks || []).flatMap(task => {
    if (task.planId !== latest || task.status === 'cancelled') return [];
    const member = targets.get(task.memberId);
    return [{ task, result: reviewResult(task, review), target: member ? roomTaskTarget(thread.id, task, member) : undefined }];
  });
  return { members, tasks, done: tasks.filter(row => !row.result && row.task.status === 'done').length };
}

export function summaryReview(board: TeamThreadDetail['roomBoard']) {
  const review = currentRoomReview(board);
  if (!board || review?.state !== 'pending') return;
  const tasks = board.tasks.filter(task => task.planId === review.planId && task.status === 'done');
  const label = tasks.length === 1 ? tasks[0].title.trim() : tasks.length ? tasks.length + ' 项任务' : '';
  return { eventId: review.eventId, label: label || '任务验收' };
}

// A delivery is one board card. Its execution threads can still be inspected
// individually, without counting idle room members or resurrecting old jobs.
export function deliveryAgents(owner: string, batches: TeamDeliveryBatch[] = []) {
  return batches.flatMap((batch, index) => {
    if (batch.roomId !== owner || !batch.threadId) return [];
    const finished = batch.stage === 'cancelled' || batch.stage === 'manual';
    return batch.tasks.map(task => ({
      id: task.threadId, batchId: batch.batchId, name: task.name, title: task.title, number: batches.length - index,
      state: batch.stage === 'delivered' ? 'done' : finished || task.state === 'settled' ? 'ended'
        : task.state === 'ready' ? 'done' : task.state === 'needs_you' ? 'blocked' : 'waiting',
    }));
  });
}

export function summaryCards(doc: BoardDocument) {
  const selected = new Set(doc.view.selected);
  const cards = doc.cards.filter(card => !card.hidden && !card.invalidated && card.source?.status !== 'unavailable');
  return {
    selected: cards.filter(card => selected.has(card.id)),
    cards: cards.filter(card => !selected.has(card.id)),
    total: cards.length,
  };
}

// External engines report turns rather than the provider's individual requests.
export function summaryCalls(page: Pick<RequestEventsPage, 'totalCount' | 'externalTotalCount'>) {
  const { totalCount, externalTotalCount } = page;
  return [totalCount && totalCount.toLocaleString() + ' 次请求',
    externalTotalCount && externalTotalCount.toLocaleString() + ' 轮执行'].filter(Boolean).join(' · ');
}
