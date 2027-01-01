import { Check, CheckCircle2, ChevronRight, Circle, CircleAlert, CircleDashed, Clock3, GitMerge, History, ShieldAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Markdown } from '../../shared/markdown/Markdown';
import { ReplyCard, ReplyCardHeader, ReplyCardMark } from '../../shared/ui/ReplyCard';
import type { TeamPlanNode, TeamRoomBoard, TeamThreadEvent } from '../../types/team';
import { useConfirmationInbox } from '../permissions/ConversationConfirmations';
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
  renderProposal: (event: TeamThreadEvent) => ReactNode;
  renderReturnedSummary: (eventId: string) => ReactNode;
  disabled: boolean;
  onRefresh: () => Promise<unknown>;
  recovery?: { id: string; message: string; action: ReactNode };
};

export function ThreadBatchCard({ batch, board, people, onInspect, onOpen, renderProposal, renderReturnedSummary, disabled, onRefresh, recovery }: Props) {
  const { plan, number, progress, reports, reviews, proposalReply, merge } = batch;
  const { requests, locate } = useConfirmationInbox();
  const approvals = new Map(requests.map(request => [request.owner?.key, request.id]));
  const needsApproval = progress.tasks.some(({ task }) => task.status === 'running' && approvals.has('thread:' + task.memberId));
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
  const reportCount = reports.reduce((count, group) => count + group.reports.length, 0);
  const returns = reviews.filter(item => item.review.state === 'returned').length;
  const reworking = returns > 0 && !failed && progress.tasks.some(({ task }) => task.status === 'running');
  const status = accepted ? '已验收通过' : needsApproval ? '等待授权'
    : reworking ? '重做中 · ' + progress.status : progress.status;
  const openReports = reports.some(group => group.reports.some(report =>
    report.payload.collaborationMode === 'discuss' && !group.superseded.has(report.id)));
  const title = '团队协作' + (number ? ' · 第 ' + number + ' 批' : '');

  return <ReplyCard as="section" id={'turn-' + plan.id} className="t2-msg thread-batch-card" aria-label={title}
    tone={failed ? 'error' : pending || needsApproval ? 'warning' : accepted ? 'success' : 'neutral'}>
    <ReplyCardHeader icon={<ReplyCardMark name="members" />} meta={merge ?
      <span className="thread-batch-merge" id={'turn-' + merge.id} title={merge.content}>
        <GitMerge aria-hidden />已合入 <bdi>{String(merge.payload.targetBranch)}</bdi>
      </span> : <>
      {failed ? <CircleAlert aria-hidden /> : pending ? <Clock3 aria-hidden /> : accepted && <CheckCircle2 aria-hidden />}
      {status}
    </>}>{title}</ReplyCardHeader>
    <div className="thread-batch-tasks">
      {progress.tasks.map(({ task, verdict }, index) => {
        const person = people.get(task.memberId);
        const name = nodes[index].assigneeName;
        const key = 'thread:' + task.memberId;
        const requestId = task.status === 'running' && approvals.get(key);
        const blocked = task.status === 'blocked' || task.invalidToolOutput || verdict === '未通过';
        const done = task.status === 'done' && !blocked && !task.awaitingMerge;
        const waiting = task.status === 'queued' && progress.tasks.some(item =>
          task.dependsOnKeys.includes(item.task.key) && (item.task.status !== 'done' ||
            (item.task.awaitingMerge && item.task.memberId !== task.memberId)));
        const state = requestId ? '查看授权' : waiting ? '等待前置任务' : done && verdict === '待验收' ? '已回报' : taskProgressLabel(task, verdict);
        const StateIcon = requestId ? ShieldAlert : blocked ? CircleAlert : done ? Check : task.status === 'running' ? CircleDashed : Circle;
        const previous = progress.tasks[index - 1]?.task;
        const connected = previous && task.dependsOnKeys.includes(previous.key);
        return <button key={task.id} type="button" className="thread-batch-task" data-overflow-hint="fields"
          data-linked={connected || undefined} data-state={requestId ? 'approval' : blocked ? 'blocked' : done ? 'done' : task.status}
          aria-label={(requestId ? '查看授权 · ' : '查看任务详情 · ') + task.title} aria-description={name + '，' + state}
          onClick={() => {
            if (!requestId) return onInspect(task);
            locate({ key, requestId });
            onOpen(task.memberId);
          }}>
          <span className="thread-batch-marker"><StateIcon aria-hidden /></span>
          <span className="thread-batch-title" data-hint-text="">{task.title}</span>
          <span className={'thread-batch-state' + (done ? ' sr-only' : '')}>{state}</span>
          <span className="thread-batch-assignee">
            <TeamBotAvatar id={person?.avatarId} name={name} engineId={person?.engineId} />
            <span className="thread-batch-owner" data-hint-text="">{name}</span>
          </span>
          <ChevronRight aria-hidden />
        </button>;
      })}
    </div>
    <div className="thread-activity thread-batch-records" id={recovery?.id}>
      <details className="thread-reports" open={openReports || undefined}>
        <summary className="thread-disclosure" onClick={event => revealReports(event.currentTarget)}>
          <History aria-hidden />
          <span>协作记录</span>
          {reportCount > 0 && <span>{reportCount} 次回报</span>}
          {returns > 0 && <span>{returns} 次退回</span>}
          <ChevronRight aria-hidden />
        </summary>
        <div className="reply-card-body thread-disclosure-body">
          {!!reports.length && <strong>成员回报</strong>}
          {reports.map(group => <ReportRows key={group.reports[0].id} inBatch activity={group} people={people} onOpen={onOpen} />)}
          <details className="thread-batch-proposal">
            <summary className="thread-disclosure"><strong>原始分工</strong><ChevronRight aria-hidden /></summary>
            <div className="thread-disclosure-body">
              {proposalReply && renderProposal(proposalReply)}
              <PlanDetails nodes={nodes} groupReview={false} roomPlan closed>
                {!plan.payload.manualAssignment && !plan.payload.summaryInAnswer && plan.content && <Markdown>{plan.content}</Markdown>}
              </PlanDetails>
            </div>
          </details>
          {history.map(({ review }, index) => <details key={review.eventId} className="thread-batch-review-log">
            <summary className="thread-disclosure">
              <strong>{history.length > 1 && '第 ' + (index + 1) + ' 次验收 · '}
                {review.state === 'accepted' ? '验收详情' : review.state === 'returned' ? '退回原因与原汇总' : reviewHistory[review.state][0]}</strong>
              <ChevronRight aria-hidden />
            </summary>
            <div className="thread-disclosure-body">
              <ReviewReasons review={review} people={people} />
              {review.state === 'returned' && renderReturnedSummary(review.eventId)}
            </div>
          </details>)}
          {merge && <div className="thread-batch-delivery">{status} · 变更 {String(merge.payload.changedFiles)} 个文件</div>}
        </div>
      </details>
      {recovery?.action}
    </div>
    {recovery && <div className="reply-card-body" role="alert">{recovery.message}</div>}
    {pending && <RoomReviewCard key={pending.review.eventId} {...pending} embedded board={board} people={people}
      roomId={plan.threadId} disabled={disabled} onRefresh={onRefresh} />}
  </ReplyCard>;
}
