import type { TeamRoomBoard, TeamThreadEvent } from '../../types/team';
import { roomReviewForTurn } from './room-review.ts';
import { groupReplyPlans, type projectThreadActivity, type ThreadActivity } from './thread-receipts.ts';
import { answerStatus } from './thread-rounds.ts';
import { planActivity } from './thread-task-board.ts';

type Activity = ReturnType<typeof projectThreadActivity>;
type Review = NonNullable<ReturnType<typeof roomReviewForTurn>>;
export type ThreadBatch = {
  plan: TeamThreadEvent;
  proposalReply?: TeamThreadEvent;
  merge?: TeamThreadEvent;
  number?: number;
  progress: NonNullable<ReturnType<typeof planActivity>>;
  reports: ThreadActivity[];
  reviews: Review[];
  recoveryId?: string;
};

// The current board only owns the newest review. A historical receipt
// must match the accepted summary visible on this exact branch.
function mergeTarget(event: TeamThreadEvent, cards: ReadonlyMap<string, ThreadBatch>,
  answers: ReadonlyMap<string, TeamThreadEvent>) {
  const { roomMergePlanId, roomMergeReviewEventId, deliveryMode, targetBranch, changedFiles } = event.payload;
  if (!event.resolved || deliveryMode !== 'merge' || typeof targetBranch !== 'string' || !targetBranch.trim() ||
      typeof changedFiles !== 'number' || !Number.isSafeInteger(changedFiles) || changedFiles <= 0 ||
      typeof roomMergePlanId !== 'string' || !roomMergePlanId.trim() ||
      typeof roomMergeReviewEventId !== 'string' || !roomMergeReviewEventId.trim()) return;
  const batch = cards.get(roomMergePlanId);
  const review = batch?.reviews.at(-1)?.review;
  const summary = answers.get(roomMergeReviewEventId);
  if (!batch || batch.plan.threadId !== event.threadId || review?.state !== 'accepted' ||
      review.eventId !== roomMergeReviewEventId || !summary || answerStatus(summary) !== 'answered' ||
      (batch.plan.payload.reviewEventId != null && batch.plan.payload.reviewEventId !== review.eventId) ||
      batch.progress.tasks.some(({ task }) => task.status !== 'done' || task.invalidToolOutput || task.awaitingMerge)) return;
  return roomMergePlanId;
}

// The owner must precede the proposal. Never move a reply with another
// proposal or pending controls into a collapsed history.
function groupBatchHistory(events: readonly TeamThreadEvent[], cards: ReadonlyMap<string, ThreadBatch>,
  hidden: ReadonlySet<string>, grouped: Set<string>) {
  const answers = new Map<string, TeamThreadEvent>();
  const proposals = new Map<string, TeamThreadEvent | null>();
  const pendingTurns = new Set<string>();
  const merges = new Map<string, TeamThreadEvent | null>();

  for (const event of events) {
    if (event.kind === 'agent_turn') {
      if (!hidden.has(event.id)) answers.set(event.id, event);
    } else if (event.kind === 'plan_proposal' || event.kind === 'permission_request' || event.kind === 'escalation') {
      const { answerEventId } = event.payload;
      if (!event.resolved) {
        if (typeof answerEventId === 'string' && answerEventId.trim()) proposals.set(answerEventId, null);
        else pendingTurns.add(event.threadId + ':' + event.turnNo);
      } else if (event.kind === 'plan_proposal' && typeof answerEventId === 'string' && answerEventId.trim()) {
        const owner = answers.get(answerEventId);
        const eligible = owner && !proposals.has(answerEventId) && !event.payload.manualAssignment &&
          owner.threadId === event.threadId && owner.resolved && answerStatus(owner) === 'answered' &&
          !owner.payload.roomSummaryPlanId && !owner.payload.roomReview && owner.payload.trigger !== 'room_summary';
        proposals.set(answerEventId, eligible ? owner : null);
      }
    } else if (event.kind === 'system_notice') {
      const planId = mergeTarget(event, cards, answers);
      if (planId) merges.set(planId, merges.has(planId) ? null : event);
    }
  }

  for (const batch of cards.values()) {
    const id = batch.plan.payload.answerEventId;
    const reply = typeof id === 'string' && proposals.get(id);
    if (reply && !pendingTurns.has(reply.threadId + ':' + reply.turnNo)) {
      batch.proposalReply = reply;
      grouped.add(reply.id);
    }
    const merge = merges.get(batch.plan.id);
    if (merge) {
      batch.merge = merge;
      grouped.add(merge.id);
    }
  }
}

// Only consolidate records with a verified dispatch on the visible branch.
// Leave drafts, permission requests, legacy receipts and unrelated turns in place.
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

  if (cards.size) groupBatchHistory(events, cards, activity.hidden, grouped);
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
