import { useEffect, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import { LoadingState } from '../../shared/ui/LoadingState';
import type { TeamDeliveryDraft, TeamThreadDetail, TeamThreadTab } from '../../types/team';
import { ReplyMarkdown } from '../conversation/transcript/ReplyMarkdown';
import type { TeamParticipants } from './member-identity';
import { taskInspection } from './task-inspection';
import { roomMemberAccess } from './collaboration-stream';
import { TeamDeliveryBatches } from './TeamDeliveryBatches';

type TaskTarget = { kind: 'task'; taskId: string; memberId: string };
export type BoardInspection = { kind: 'deliveries' } | { kind: 'delivery'; batchId: string } | TaskTarget;

type Props = {
  target: BoardInspection;
  detail: TeamThreadDetail;
  people: TeamParticipants;
  onInspect: (target: BoardInspection) => void;
  onOpen: (threadId: string, tab?: TeamThreadTab) => void;
  onRefresh: () => Promise<void>;
  onPrepare: (draft: TeamDeliveryDraft) => void;
  onAsk: (batchId: string, threadId?: string) => void;
  onMember: (id: string, answerId?: string, taskId?: string) => void;
  onSummary: (eventId: string) => void;
};

function TaskDetail({ target, detail, people, onMember, onOpen, onSummary, onRefresh }: Props & { target: TaskTarget }) {
  const { memberId, taskId } = target;
  const visible = useSurfaceActive();
  const member = detail.children.find(item => item.id === memberId) ?? detail.removedMembers?.find(item => item.id === memberId);
  const task = detail.roomBoard?.tasks.find(item => item.id === taskId && item.memberId === memberId);
  const [source, setSource] = useState<TeamThreadDetail | null>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const bound = !!member && (taskId ? !!task : !detail.thread.roomId);
  useEffect(() => {
    if (!visible || !bound) return;
    let current = true;
    setLoading(true);
    setError('');
    void window.piApi.teamThreadGet(memberId).then(next => {
      if (current) setSource(next);
    }).catch(cause => {
      if (current) setError(errorText(cause));
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [visible, bound, memberId, member?.updatedAt, task?.status, task?.answerId, task?.awaitingMerge, task?.awaitingOwnMerge, attempt]);

  const record = bound && source ? taskInspection(detail, source, memberId, taskId) : undefined;
  if (!record && loading && bound) return <LoadingState variant="section">正在读取任务…</LoadingState>;
  if (!record || error) return <div role="alert">
    <p>{error || '任务记录已变化，请重新读取。'}</p>
    <button type="button" className="secondary-button is-compact" onClick={() => {
      setAttempt(value => value + 1);
      void onRefresh();
    }}>重新读取</button>
  </div>;
  const { title, prompt, criteria, answer, conclusion, note, summary } = record;
  const name = people.get(memberId)?.name || member?.title || '成员';
  const supplement = !!taskId && !task?.remoteText && roomMemberAccess(member, detail.roomBoard).taskId === taskId;
  return <section className="board-task-detail panel-stack" data-task-id={taskId} aria-label="任务详情">
    <div className="panel-block">
      <header className="board-inspection-heading">
        <h3>{title}</h3><span role="status">{record.status}</span>
      </header>
      {note && note !== record.status && <p className="t2-muted">{note}</p>}
    </div>
    {prompt && prompt !== title && <section className="panel-block">
      <h4 className="panel-block-title">任务说明</h4>
      <p>{prompt.startsWith(title + '\n\n') ? prompt.slice(title.length).trimStart() : prompt}</p>
    </section>}
    {criteria && <section className="panel-block"><h4 className="panel-block-title">验收要求</h4><p>{criteria}</p></section>}
    <section className="panel-block">
      <h4 className="panel-block-title">{name} · 回复</h4>
      {conclusion || answer ? <div className="board-task-answer">
        {conclusion && <div className="markdown markdown-plain">{conclusion}</div>}
        {answer && <ReplyMarkdown>{answer}</ReplyMarkdown>}
      </div> : <p className="t2-muted">暂无回复</p>}
    </section>
    <footer className="board-inspection-actions">
      {record.active && <button type="button" className="secondary-button is-compact"
        aria-label={supplement ? '补充给成员 · 打开成员对话' : undefined}
        onClick={() => onMember(memberId, record.answerId, taskId || undefined)}>{supplement ? '补充给成员' : '打开成员对话'}</button>}
      {record.changes && <button type="button" className="secondary-button is-compact"
        onClick={() => onOpen(memberId, 'diff')}>查看独立变更</button>}
      {summary && <button type="button" className="secondary-button is-compact"
        onClick={() => onSummary(summary.id)}>{summary.label}</button>}
    </footer>
  </section>;
}

export function BoardInspectionView(props: Props) {
  const { target, detail, onInspect, onOpen, onPrepare, onRefresh } = props;
  const key = JSON.stringify([detail.thread.id, target]);
  return <div key={key} className="panel-body-scroll board-inspection" data-panel-content="">
    {target.kind === 'task' ? <TaskDetail {...props} target={target} /> :
      <TeamDeliveryBatches batches={detail.deliveryBatches?.filter(batch => batch.roomId === detail.thread.id) ?? []}
        batchId={target.kind === 'delivery' ? target.batchId : undefined}
        onSelect={batchId => onInspect({ kind: 'delivery', batchId })}
        onOpen={onOpen} onPrepare={onPrepare} onAsk={props.onAsk} onRefresh={onRefresh} />}
  </div>;
}
