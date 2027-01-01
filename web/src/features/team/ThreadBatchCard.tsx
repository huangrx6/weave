import { CheckCircle2, ChevronRight, CircleAlert, Clock3 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Markdown } from '../../shared/markdown/Markdown';
import { ReplyCard, ReplyCardHeader, ReplyCardMark } from '../../shared/ui/ReplyCard';
import type { TeamPlanNode, TeamRoomBoard } from '../../types/team';
import type { TeamParticipants } from './member-identity';
import { reviewHistory, ReviewReasons, RoomReviewCard } from './RoomReviewCard';
import { taskProgressLabel } from './room-review';
import { TeamBotAvatar } from './TeamBotAvatar';
import { PlanDetails } from './ThreadDecisions';
import { ReportRows, revealReports, type OpenReport } from './ThreadReceipts';
import type { ThreadBatch } from './thread-batches';
import './styles/thread-batch-card.css';

type Props = {
  batch: ThreadBatch;
  board: TeamRoomBoard;
  people: TeamParticipants;
  onInspect: (task: TeamRoomBoard['tasks'][number]) => void;
  onOpen: OpenReport;
  renderReturnedSummary: (eventId: string) => ReactNode;
  disabled: boolean;
  onRefresh: () => Promise<unknown>;
  recovery?: { id: string; message: string; action: ReactNode };
};

export function ThreadBatchCard({ batch, board, people, onInspect, onOpen, renderReturnedSummary, disabled, onRefresh, recovery }: Props) {
  const { plan, number, progress, reports, reviews } = batch;
  // A preset can be stored by id alone. Use the same verified member for
  // the task list and the expanded plan instead of showing a preset UUID.
  const approved: TeamPlanNode[] = Array.isArray(plan.payload.nodes) ? plan.payload.nodes : [];
  const nodes = progress.tasks.map(({ task }, index) => ({
    ...approved[index],
    assigneeName: people.get(task.memberId)?.name || approved[index]?.assigneeName ||
      board.members.find(member => member.id === task.memberId)?.name || '成员',
  }));
  const pending = reviews.find(item => item.pending);
  const last = reviews.at(-1)?.review;
  const history = reviews.filter(({ pending, review }) => !pending &&
    (review.state === 'returned' || review.state === 'pending' || review.items.length || review.feedback));
  const invalid = progress.tasks.some(({ task }) => task.invalidToolOutput);
  const failed = invalid || last?.state === 'ended' || progress.tasks.some(({ task }) => task.status === 'blocked');
  const accepted = !failed && last?.state === 'accepted';
  const status = accepted ? '已验收通过' : progress.status;
  const openReports = reports.some(group => group.reports.some(report =>
    report.payload.collaborationMode === 'discuss' && !group.superseded.has(report.id)));
  const title = '团队协作' + (number ? ' · 第 ' + number + ' 批' : '');

  return <ReplyCard as="section" id={'turn-' + plan.id} className="t2-msg thread-batch-card" aria-label={title}
    tone={failed ? 'error' : pending ? 'warning' : accepted ? 'success' : 'neutral'}>
    <ReplyCardHeader icon={<ReplyCardMark name="members" />} meta={<>
      {failed ? <CircleAlert aria-hidden /> : pending ? <Clock3 aria-hidden /> : accepted && <CheckCircle2 aria-hidden />}
      {status}
    </>}>{title}</ReplyCardHeader>
    <div className="thread-batch-tasks">
      {progress.tasks.map(({ task, verdict }, index) => {
        const person = people.get(task.memberId);
        const name = nodes[index].assigneeName;
        const state = verdict === '待验收' && !task.invalidToolOutput && !task.awaitingMerge
          ? '已回报' : taskProgressLabel(task, verdict);
        return <button key={task.id} type="button" className="thread-batch-task" data-overflow-hint="fields"
          aria-label={'查看任务详情 · ' + task.title} aria-description={name + '，' + state} onClick={() => onInspect(task)}>
          <TeamBotAvatar id={person?.avatarId} name={name} engineId={person?.engineId} />
          <span className="thread-batch-owner" data-hint-text="">{name}</span>
          <span className="thread-batch-title" data-hint-text="">{task.title}</span>
          <span className="thread-batch-state" data-blocked={task.status === 'blocked' || task.invalidToolOutput || verdict === '未通过'}>
            {state}
          </span>
          <ChevronRight aria-hidden />
        </button>;
      })}
    </div>
    <div className="thread-activity thread-batch-records" id={recovery?.id}>
      <details className="thread-reports" open={openReports || undefined}>
        <summary className="thread-disclosure" onClick={event => revealReports(event.currentTarget)}>
          {reports.length ? '查看分工与回报' : '查看分工详情'}<ChevronRight aria-hidden />
        </summary>
        <div className="reply-card-body thread-disclosure-body">
          {!!reports.length && <strong>成员回报</strong>}
          {reports.map(group => <ReportRows key={group.reports[0].id} activity={group} people={people} onOpen={onOpen} />)}
          <strong>分工详情</strong>
          <PlanDetails nodes={nodes} groupReview={false} roomPlan closed>
            {!plan.payload.manualAssignment && !plan.payload.summaryInAnswer && plan.content && <Markdown>{plan.content}</Markdown>}
          </PlanDetails>
          {history.map(({ review }) => <div key={review.eventId} className="thread-batch-review-log">
            <strong>{review.state === 'accepted' ? '验收详情' : reviewHistory[review.state][0]}</strong>
            <ReviewReasons review={review} people={people} />
            {review.state === 'returned' && renderReturnedSummary(review.eventId)}
          </div>)}
        </div>
      </details>
      {recovery?.action}
    </div>
    {recovery && <div className="reply-card-body" role="alert">{recovery.message}</div>}
    {pending && <RoomReviewCard key={pending.review.eventId} {...pending} embedded board={board} people={people}
      roomId={plan.threadId} disabled={disabled} onRefresh={onRefresh} />}
  </ReplyCard>;
}
