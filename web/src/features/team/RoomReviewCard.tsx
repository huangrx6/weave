import { CircleCheck, ClipboardCheck, CornerDownLeft, OctagonX } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import { guardDecisionClick } from '../../shared/lib/decision-click';
import { errorText } from '../../shared/lib/error-text';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { ReplyCard, ReplyCardHeader } from '../../shared/ui/ReplyCard';
import type { TeamRoomBoard, TeamRoomReview, TeamRoomReviewInput } from '../../types/team';
import type { TeamParticipants } from './member-identity';
import { TaskRecordHeader } from './TaskRecordHeader';
import { taskSubject } from './room-batches';
import { reviewOptions, reviewReturn } from './room-review';
import './styles/room-review.css';

type Props = {
  roomId: string;
  review: TeamRoomReview;
  pending: boolean;
  embedded?: boolean;
  board?: TeamRoomBoard;
  batch?: { number?: number; title: string };
  people: TeamParticipants;
  disabled: boolean;
  onRefresh: () => void | Promise<unknown>;
};

export const reviewHistory = {
  accepted: ['已验收通过', CircleCheck],
  returned: ['已退回修改', CornerDownLeft],
  ended: ['未通过 · 已结束', OctagonX],
  pending: ['验收已过期', ClipboardCheck],
} as const;

export function ReviewReasons({ review, people }: Pick<Props, 'review' | 'people'>) {
  const shared = review.feedback && review.items.length > 1 && review.items.every(item => item.reason === review.feedback);
  return <>{review.items.map(item => <div key={item.taskId}>
    <strong>{item.title}</strong> {people.get(item.memberId)?.name}
    {!shared && item.reason && <div>{item.reason}</div>}
  </div>)}
    {review.feedback && (shared || !review.items.some(item => item.reason === review.feedback)) &&
      <div className="thread-review-feedback">{review.feedback}</div>}
  </>;
}

export function RoomReviewCard(props: Props) {
  const { board, review, pending, people, batch } = props;
  if (board && pending) return <PendingReview key={review.eventId} {...props} board={board} />;
  const [label, Icon] = reviewHistory[review.state];
  const subject = review.state === 'returned' ? taskSubject(review.items) : batch?.title;
  const details = !!(review.items.length || review.feedback);
  return <ReplyCard as={details ? 'details' : 'section'} className="thread-review thread-task-record" data-review-event={review.eventId}
    data-review-state={review.state === 'pending' ? 'expired' : review.state}>
    <TaskRecordHeader subject={subject || label} status={subject ? label : null}
      batch={batch?.number} icon={<Icon />} disclosure={details} />
    {details && <div className="reply-card-body"><ReviewReasons review={review} people={people} /></div>}
  </ReplyCard>;
}

function PendingReview({ roomId, review, board, people, disabled, onRefresh, batch, embedded }: Props & { board: TeamRoomBoard }) {
  const options = reviewOptions(review, board);
  const { choices, initial, canAccept, direct } = options;
  const [selected, setSelected] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState<TeamRoomReviewInput['action']>();
  const lock = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const confirmation = useActionConfirmation();
  const busy = disabled || !!submitting;
  const { input, problem, required, dependents } = reviewReturn(options, editing ? selected : initial, editing ? feedback : '');
  const canReturn = choices.some(choice => !choice.unavailable) &&
    !choices.some(({ task, unavailable }) => task.invalidToolOutput && unavailable);
  const title = review.verdict === 'rework' ? '项目经理建议退回修改' : review.verdict === 'pass' ? '项目经理建议通过' : '请确认本批交付';

  const simple = (embedded || !!batch?.title) && !editing && !review.disagreement && !review.items.length && review.verdict === 'pass'
    && canAccept && canReturn && !disabled && !error;

  function closeEditor() {
    setEditing(false);
    setError('');
    requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
  }

  async function decide(request: TeamRoomReviewInput) {
    if (busy || lock.current) return;
    lock.current = true;
    try {
      if (request.action === 'end' && !await confirmation.confirm({
        title: '结束本批任务？', tone: 'danger', confirmLabel: '确认结束', cancelLabel: '取消',
        description: '本批将记为未通过，保留已有对话和改动。结束后如需继续，请新建任务。',
      })) return;
      setSubmitting(request.action);
      setError('');
      await window.piApi.teamRoomReview(roomId, review.eventId, request);
      await onRefresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSubmitting(undefined);
      lock.current = false;
    }
  }

  const attrs = {
    className: 'thread-review', 'aria-label': '任务验收', tabIndex: -1,
    'data-review-event': review.eventId, 'data-review-state': 'pending', 'aria-busy': !!submitting,
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (editing && event.key === 'Escape' && !isComposingKey(event.nativeEvent)) {
        event.stopPropagation();
        if (!submitting) closeEditor();
      }
    },
  };
  const content = <>
    <div className="thread-review-layout" data-compact={simple}>
      <ReplyCardHeader icon={<ClipboardCheck />} meta={!editing && !simple && !embedded ? '待验收' : undefined} data-overflow-hint="fields">
        <span data-hint-text="">{editing ? '退回修改' : batch?.title || title}</span>
      </ReplyCardHeader>
      <div className="reply-card-body">
        {editing ? <>
          <div className="thread-review-choices" role="group" aria-label="要退回的任务">
            {choices.map(({ task, reason, unavailable }) => <label key={task.id}>
              <input type="checkbox" disabled={busy || !!unavailable} checked={selected.includes(task.id)}
                onChange={() => setSelected(ids => ids.includes(task.id) ? ids.filter(id => id !== task.id) : [...ids, task.id])} />
              <span><strong>{task.title}</strong> {people.get(task.memberId)?.name}
                {(unavailable || reason) && <span>{unavailable || reason}</span>}
              </span>
            </label>)}
          </div>
          <textarea aria-label="修改要求" autoFocus rows={3} maxLength={2000} disabled={busy} value={feedback}
            placeholder={required ? '请填写修改要求' : '替换所选任务的修改要求，留空则按原意见退回'}
            onChange={event => setFeedback(event.target.value)} />
        </> : <>
          {batch?.title && <span>{title}</span>}
          {review.disagreement && <span>成员的独立判断有分歧，请核对项目经理的取舍依据。</span>}
          {review.items.length ? <ReviewReasons review={review} people={people} />
            : review.verdict !== 'pass' ? <span>项目经理未给出明确结论，请核对成员回报。</span>
              : !embedded && !batch?.title && !review.disagreement && <span>请核对成员回报，确认是否通过验收。</span>}
          {canAccept && <span>通过仅确认本批结果，不会提交或合入代码。</span>}
        </>}
        {!canAccept && <span>成员未提交有效结果，暂时无法通过验收。</span>}
        {disabled && !submitting && <span role="status">请先处理当前请求或等待执行结束。</span>}
        {(editing || direct) && problem && <span role="status">{problem}</span>}
        {!canReturn ? <span>当前无法退回，请核对成员状态。成员已移除或任务在远程执行时，请新建任务。</span>
          : (editing || direct) && !!dependents.length && <span>退回后，依赖所选任务的「{dependents.join('」「')}」也会重新执行。</span>}
        {error && <span role="alert">{error}</span>}
      </div>
      <footer className="reply-card-footer">
        {editing ? <>
          <button type="button" className="reply-card-action" disabled={!!submitting} onClick={closeEditor}>取消</button>
          <button type="button" className="reply-card-action is-primary" disabled={busy || !!problem}
            onClickCapture={guardDecisionClick} onClick={() => void decide(input)}>
            {submitting === 'return' ? '正在退回…' : '确认退回'}
          </button>
        </> : <>
          <button type="button" className="reply-card-action is-danger-hover" disabled={busy}
            onClickCapture={guardDecisionClick} onClick={() => void decide({ action: 'end' })}>
            {submitting === 'end' ? '正在结束…' : '结束任务'}
          </button>
          {canReturn && <button type="button" ref={editButton} className="reply-card-action" disabled={busy}
            onClick={() => { setEditing(true); setError(''); }}>{direct ? '调整要求' : '退回修改'}</button>}
          {canAccept && <button type="button" disabled={busy} className={'reply-card-action' + (direct ? '' : ' is-primary')}
            onClickCapture={guardDecisionClick} onClick={() => void decide({ action: 'accept' })}>
            {submitting === 'accept' ? '正在验收…' : '验收通过'}
          </button>}
          {direct && <button type="button" className="reply-card-action is-primary" disabled={busy || !!problem}
            onClickCapture={guardDecisionClick} onClick={() => void decide(input)}>
            {submitting === 'return' ? '正在退回…' : '退回修改'}
          </button>}
        </>}
      </footer>
    </div>
    {confirmation.dialog}
  </>;
  return embedded ? <section {...attrs}>{content}</section> : <ReplyCard as="section" {...attrs}
    tone={review.verdict === 'pass' && canAccept && !review.disagreement ? 'info' : 'warning'}>{content}</ReplyCard>;
}
