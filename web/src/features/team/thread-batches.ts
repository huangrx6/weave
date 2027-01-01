import type { TeamRoomBoard, TeamThreadEvent } from '../../types/team';
import { roomReviewForTurn } from './room-review.ts';
import { groupReplyPlans, type projectThreadActivity, type ThreadActivity } from './thread-receipts.ts';
import { planActivity } from './thread-task-board.ts';

type Activity = ReturnType<typeof projectThreadActivity>;
type Review = NonNullable<ReturnType<typeof roomReviewForTurn>>;
export type ThreadBatch = {
  plan: TeamThreadEvent;
  number?: number;
  progress: NonNullable<ReturnType<typeof planActivity>>;
  reports: ThreadActivity[];
  reviews: Review[];
  recoveryId?: string;
};

// Only consolidate records with a verified dispatch on the visible branch.
// Leave drafts, permission requests, legacy receipts and every conversation turn in place.
export function threadBatchTimeline(events: readonly TeamThreadEvent[], activity: Activity,
  board: TeamRoomBoard | undefined, ended: ReadonlySet<string>) {
  const cards = new Map<string, ThreadBatch>();
  const summaries = new Set<string>();
  const returnedSummaries = new Map<string, TeamThreadEvent>();
  const taskIndex = new Map<string, TeamRoomBoard['tasks'][number]>();
  const anchors = new Map<string, string>();
  const grouped = new Set<string>();

  if (board) for (const event of events) {
    if (event.kind === 'plan_proposal' && event.payload.roomPlan === true) {
      const progress = planActivity(event, board, ended);
      if (!progress) continue;
      cards.set(event.id, { plan: event, number: activity.batches.get(event.id)?.number, progress, reports: [], reviews: [] });
      for (const { task } of progress.tasks) taskIndex.set(task.id, task);
      continue;
    }
    if (event.kind === 'agent_turn') {
      const id = event.payload.roomSummaryPlanId;
      const batch = typeof id === 'string' && cards.get(id);
      if (!batch || batch.plan.threadId !== event.threadId || activity.hidden.has(event.id)) continue;
      summaries.add(event.id);
      const review = roomReviewForTurn(event, board);
      if (review) batch.reviews.push(review);
      // A returned verdict belongs to the history of this batch. Keep the
      // original turn for navigation, usage and copying, even during rework.
      if (review?.review.state === 'returned') returnedSummaries.set(event.id, event);
      continue;
    }
    const group = activity.activities.get(event.id);
    if (!group) continue;
    const taskId = event.payload.roomTaskId;
    const task = typeof taskId === 'string' && taskIndex.get(taskId);
    if (!task || task.memberId !== event.payload.childThreadId) continue;
    const batch = cards.get(task.planId);
    // groupThreadReceipts already splits on plan, thread and round boundaries.
    if (!batch || batch.plan.threadId !== event.threadId) continue;
    batch.reports.push(group);
    if (event.id === activity.retryAt) batch.recoveryId = event.id;
    for (const report of group.reports) grouped.add(report.id);
    anchors.set(task.planId, group.reports.at(-1)!.id);
  }

  // Keep the card at its last receipt (before the manager's summary). It
  // retains the plan key across updates, including retries after an aside.
  const atReceipt = new Map([...anchors].map(([planId, receiptId]) => [receiptId, cards.get(planId)!.plan]));
  const visible = cards.size ? events.flatMap(event => {
    const plan = atReceipt.get(event.id);
    if (plan) return [plan];
    if (anchors.has(event.id) || grouped.has(event.id) || returnedSummaries.has(event.id)) return [];
    return [event];
  }) : events;
  return { ...groupReplyPlans(visible, activity, cards), cards, summaries, returnedSummaries };
}
