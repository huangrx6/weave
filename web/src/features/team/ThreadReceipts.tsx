import { ReplyMarkdown } from '../conversation/transcript/ReplyMarkdown';
import { Check, ChevronRight, CircleAlert, CircleCheck, Clock, History, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { ReplyCard, ReplyCardMark } from '../../shared/ui/ReplyCard';
import { afterDisclosureResize } from '../../shared/ui/useDisclosure';
import type { TeamThreadEvent } from '../../types/team';
import { TaskRecordHeader } from './TaskRecordHeader';
import { TeamBotAvatar } from './TeamBotAvatar';
import type { TeamParticipants } from './member-identity';
import { receiptFailed, receiptSummary, receiptTarget, type ThreadActivity } from './thread-receipts';

export type OpenReport = (memberId: string, answerId?: string, taskId?: string) => void;

// Only a reader opening the group should move the feed. A programmatic
// reveal (e.g. a canvas link) already has a more specific scroll target.
export function revealReports(header: HTMLElement) {
  const group = header.closest('details');
  const feed = header.closest<HTMLElement>('.t2-chat-feed');
  const surface = group?.closest('.thread-activity');
  if (!feed || !group || !surface || group.open) return;
  let last = feed.scrollTop;
  // Follow the card's own transition instead of starting a second scroll
  // animation after it opens. Stop following if the reader scrolls manually.
  const fit = () => {
    if (!group.isConnected || !group.open || Math.abs(feed.scrollTop - last) > 1 || !feed.clientHeight) return;
    const card = surface.getBoundingClientRect();
    const view = feed.getBoundingClientRect();
    const dy = Math.min(card.bottom - view.bottom + 12, card.top - view.top - 12);
    if (dy > 0) {
      feed.scrollTop += dy;
      last = feed.scrollTop;
    }
  };
  requestAnimationFrame(() => {
    const observer = new ResizeObserver(fit);
    observer.observe(surface);
    afterDisclosureResize(group, () => { observer.disconnect(); fit(); });
  });
}

function MemberReport({ event, onOpen, historical, people, result, inBatch }: {
  event: TeamThreadEvent; onOpen: OpenReport; historical: boolean; people?: TeamParticipants;
  inBatch?: boolean;
  result?: '待验收' | '未通过';
}) {
  const target = receiptTarget(event, historical, people);
  const { childTitle, childThreadId } = event.payload;
  const owner = typeof childThreadId === 'string' ? people?.get(childThreadId)?.name : undefined;
  const title = typeof childTitle === 'string' && childTitle.trim() || '成员任务';
  const failed = receiptFailed(event);
  const Status = result === '待验收' ? Clock : failed || result ? CircleAlert : historical ? History : Check;
  const status = result || (failed ? '受阻' : historical ? '已替换' : '已完成');
  const contribution = !historical && !failed && event.payload.collaborationMode;
  const summary = contribution || (!result && (failed || !target)) ? receiptSummary(event) : undefined;
  // The batch already lists task titles. Identify each revision by its actual reply.
  const preview = inBatch && target && !summary && !failed ? receiptSummary(event).text.trim() : '';
  const label = <span className="thread-report-content">
    <Status className="reply-card-row-icon" aria-hidden data-failed={failed || result === '未通过'} data-review={result} />
    <span className="thread-report-name">{preview || title}</span>
    {historical && <span className="thread-report-history">历史</span>}
    {owner && <span className="thread-report-owner">{owner}</span>}
    {target ? <ChevronRight aria-hidden /> : <span className="sr-only">{status}</span>}
  </span>;
  return <li id={'turn-' + event.id}>
    {target ? <button type="button" className="thread-report-row" data-history={historical || undefined}
      aria-label={'查看成员对话 · ' + title}
      aria-description={[owner, historical && '历史', status, preview || summary?.text].filter(Boolean).join('，')}
      title={[title, owner, status, preview].filter(Boolean).join(' · ')}
      onClick={() => onOpen(target.memberId, target.answerId, target.taskId)}>
      {label}
      {summary?.text && <span className="thread-report-note" title={summary.text}>{summary.text}</span>}
    </button> : <div className="thread-report-row" data-history={historical || undefined}>
      {label}
      {summary?.text && <div className="thread-report-note t2-msg-markdown"><ReplyMarkdown>{summary.text}</ReplyMarkdown></div>}
      {summary?.changes && <span className="thread-report-note">{summary.changes}</span>}
    </div>}
  </li>;
}

/** Count only the latest result per task, or per member for older plans. */
function ReportMeter({ completed, failed }: Pick<ThreadActivity, 'completed' | 'failed'>) {
  const total = completed + failed;
  if (total < 2) return null;
  return <span className="thread-report-meter" aria-hidden="true">
    {total <= 12 ? Array.from({ length: total }, (_, i) => <span key={i} data-failed={i >= completed} />) : <>
      {completed > 0 && <span style={{ flexGrow: completed }} />}
      {failed > 0 && <span data-failed="true" style={{ flexGrow: failed }} />}
    </>}
  </span>;
}

function ReportCount({ count, state }: { count: number; state: 'completed' | 'failed' | 'retrying' }) {
  if (!count) return null;
  const label = count + (state === 'failed' ? ' 项受阻' : state === 'retrying' ? ' 项重试中' : ' 项完成');
  const Icon = state === 'failed' ? CircleAlert : state === 'retrying' ? RefreshCw : CircleCheck;
  return <span className={state === 'failed' ? 'thread-disclosure-failure' : undefined}>
    <span className="thread-report-label">{label}</span>
    <span className="thread-report-compact" role="img" aria-label={label} title={label}>
      <Icon aria-hidden />{count}
    </span>
  </span>;
}

export function ReportRows({ activity, onOpen, people, inBatch }: {
  activity: ThreadActivity; onOpen: OpenReport; people?: TeamParticipants; inBatch?: boolean;
}) {
  return <ul>{activity.reports.map(report => <MemberReport key={report.id} event={report} inBatch={inBatch}
    historical={activity.superseded.has(report.id)} result={activity.results?.get(report.id)} onOpen={onOpen} people={people} />)}</ul>;
}

export function ThreadReceipts({ activity, onOpen, recovery, people }: {
  activity: ThreadActivity;
  onOpen: OpenReport;
  people?: TeamParticipants;
  recovery?: { id: string; message: string; action: ReactNode };
}) {
  const { reports, completed, failed, retrying, subject, superseded, results } = activity;
  const pending = [...(results?.values() ?? [])].filter(label => label === '待验收').length;
  const rejected = (results?.size ?? 0) - pending;
  const owner = activity.reporter ? people?.get(activity.reporter) : undefined;
  const single = completed + pending === 1 && !failed && !rejected && !retrying;
  const byline = [owner ? owner.name + '已回报' : '成员已回报', pending ? '待验收' : ''].filter(Boolean).join(' · ');
  const counts = <span className="thread-report-stats" role={recovery ? 'alert' : undefined} aria-label={recovery?.message}>
    {!retrying && <ReportMeter completed={completed} failed={failed} />}
    {!completed && !failed && !retrying && !results && <span>历史</span>}
    {pending > 0 && <span>{pending} 项待验收</span>}
    {rejected > 0 && <span className="thread-disclosure-failure">{rejected} 项未通过</span>}
    <ReportCount count={completed} state="completed" />
    <ReportCount count={retrying} state="retrying" />
    <ReportCount count={failed} state="failed" />
  </span>;
  return <ReplyCard className="t2-msg thread-activity thread-task-record" id={recovery?.id} tone="info">
    <details className="thread-reports" open={reports.some(report =>
      report.payload.collaborationMode === 'discuss' && !superseded.has(report.id)) || undefined}>
      <TaskRecordHeader icon={owner ? <TeamBotAvatar id={owner.avatarId} name={owner.name} engineId={owner.engineId} />
        : <ReplyCardMark name="members" />} label="查看成员回报" subject={subject || '成员回报'} batch={activity.batch}
        status={single && subject && !recovery ? byline : counts}
        onClick={event => revealReports(event.currentTarget)} />
      <div className="reply-card-body thread-disclosure-body">
        {recovery && <div className="thread-report-reason">{recovery.message}</div>}
        <ReportRows activity={activity} onOpen={onOpen} people={people} />
      </div>
    </details>
    {recovery?.action}
  </ReplyCard>;
}
