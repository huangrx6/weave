import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { TeamBlackboardEntry, TeamRoomBoard, TeamThreadEvent } from '../../types/team';
import { Select } from '../../shared/ui/Select';
import { errorText } from '../../shared/lib/error-text';
import type { TeamParticipants } from './member-identity';
import { ENGINE_META } from './TeamEngineBadge';
import { formatRelativeTime } from './team-display';
import { roomHandoffBatch, roomSummaryTarget } from './thread-task-board';
import { receiptFailed } from './thread-receipts';
import { currentRoomReview, endedReviewPlans, reviewResult } from './room-review';

type Props = {
  roomId: string;
  board?: TeamRoomBoard;
  events: TeamThreadEvent[];
  blackboard: TeamBlackboardEntry[];
  people?: TeamParticipants;
  references: (entry: TeamBlackboardEntry) => ReactNode;
  navigate: (action: () => void) => void;
  onMember?: (memberId: string, answerId?: string, taskId?: string) => void;
  onSummary?: (answerId: string) => void;
};

const statusLabel = {
  queued: '排队中', assigned: '已分配', running: '执行中', blocked: '受阻', done: '已完成', cancelled: '已取消',
};

// An explicit share in a conversation may have no task at all. Never substitute
// a later value from the mutable board for a completed task's original result.
function otherShares(entries: TeamBlackboardEntry[], events: TeamThreadEvent[]) {
  const published = new Map<string, TeamThreadEvent>();
  for (const event of events) {
    const { roomTaskId, blackboardKey } = event.payload;
    if (event.kind === 'child_receipt' && roomTaskId && typeof blackboardKey === 'string' && !receiptFailed(event)) {
      published.set(blackboardKey, event);
    }
  }
  return entries.filter(entry => {
    const receipt = published.get(entry.key);
    return !receipt || entry.producerThreadId !== receipt.payload.childThreadId || entry.updatedAt > receipt.createdAt;
  });
}

// Board updates include streaming events. Fetch the potentially large data only
// while this drawer is open and the selected batch gains a completed task.
function useResults(roomId: string, planId: string, done: TeamRoomBoard['tasks']) {
  // The task IDs, not the number of results, identify the visible batch.
  const scope = JSON.stringify([roomId, planId, done.map(task => [task.id, task.memberId, task.answerId])]);
  const [result, setResult] = useState<{ scope: string; entries?: TeamBlackboardEntry[]; error?: string }>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!planId || !done.length) return;
    let active = true;
    window.piApi.teamBlackboardList(roomId, { planId }).then(
      entries => {
        if (!active) return;
        const owners = new Map(done.map(task => [task.id, task.memberId]));
        const valid = entries.every(entry => entry.rootThreadId === roomId && entry.roomTaskId &&
          owners.get(entry.roomTaskId) === entry.producerThreadId);
        setResult(valid ? { scope, entries } : { scope, error: '任务或成员已变化，请重新读取。' });
      },
      error => { if (active) setResult({ scope, error: errorText(error) }); },
    );
    return () => { active = false; };
  }, [roomId, planId, scope, refresh]);
  const current = result?.scope === scope ? result : undefined;
  return {
    entries: done.length ? current?.entries : [],
    error: done.length ? current?.error : undefined,
    retry() { setResult(undefined); setRefresh(count => count + 1); },
  };
}

export function RoomHandoffs({ roomId, board, people, events, blackboard, references, navigate, onMember, onSummary }: Props) {
  const tasks = board?.tasks ?? [];
  const [selection, select] = useState<string>();
  const other = otherShares(blackboard.filter(entry => entry.rootThreadId === roomId), events);
  const { options, planId, batch, done, empty } = roomHandoffBatch(tasks, selection, other.length > 0);
  const { entries, error, retry } = useResults(roomId, planId, done);
  const items = planId ? entries : other;
  const summary = planId && roomSummaryTarget(board, events, planId);
  const review = currentRoomReview(board);
  const ended = endedReviewPlans(events);
  const member = (id: string) => people?.get(id) ?? board?.members.find(m => m.id === id);
  return <>
    <div className="t2-bb-overview t2-bb-batch">
      {options.length > 1 && <Select label="产物批次" options={options} value={planId} onChange={select} />}
      <span>{planId ? done.length : other.length} 项产物</span>
      {summary && onSummary && <button type="button" onClick={() => navigate(() => onSummary(summary.id))}>
        {summary.label}<ChevronRight aria-hidden />
      </button>}
    </div>
    {planId && error ? <div className="panel-block t2-insp-empty" role="alert">
      加载产物失败。{error} <button type="button" className="secondary-button" onClick={retry}>重试</button>
    </div> : !items ? <p className="panel-block t2-insp-empty" role="status">正在读取交接记录…</p>
      : !items.length ? <p className="panel-block t2-insp-empty">{empty}</p>
      : <div className="panel-stack t2-bb-list" key={planId}>
        {items.map(entry => {
          const task = done.find(t => t.id === entry.roomTaskId);
          const owner = member(task?.memberId ?? entry.producerThreadId);
          const title = task?.title || entry.key;
          const next = task ? batch.filter(t => t.dependsOnKeys.includes(task.key) && t.status !== 'cancelled') : [];
          const header = <>
            <strong>{title}</strong>
            {owner && <span>{owner.name}</span>}
            {entry.remoteSource && <span>远程 · {entry.remoteSource.hostName}</span>}
          </>;
          return <article key={entry.roomTaskId || entry.key} className="panel-block t2-bb-card t2-bb-result" aria-label={title}>
            {task && owner && onMember
              ? <button type="button" className="t2-bb-source" aria-label={'查看来源任务 · ' + title + ' · ' + owner.name}
                  onClick={() => navigate(() => onMember(task.memberId, task.answerId ?? undefined, task.id))}>
                  {header}<ChevronRight aria-hidden />
                </button>
              : <div className="t2-bb-source">{header}</div>}
            {entry.summary && <p className="t2-bb-summary">{entry.summary}</p>}
            {references(entry)}
            <div className="t2-bb-meta">
              <details className="t2-bb-data">
                <summary className="t2-bb-data-toggle">
                  交接数据<ChevronRight className="t2-bb-data-chevron" size={13} aria-hidden />
                </summary>
                <div className="t2-bb-origin">
                  {owner && <span>{ENGINE_META[owner.engineId]?.shortName || owner.engineId}</span>}
                  {entry.remoteSource && <span>{entry.remoteSource.workdir} · 第 {entry.remoteSource.attempt} 次派发</span>}
                  <code>{entry.key}</code>
                </div>
                {Object.keys(entry.data || {}).length > 0 && <pre className="t2-bb-json">{JSON.stringify(entry.data, null, 2)}</pre>}
              </details>
              <span>{formatRelativeTime(entry.updatedAt)}</span>
            </div>
            {next.length > 0 && <div className="t2-bb-next-list">
              {next.map(t => {
                const name = member(t.memberId)?.name;
                const result = reviewResult(t, review, ended);
                return <button key={t.id} type="button" className="t2-bb-next" disabled={!onMember || !name}
                  title={t.title} onClick={() => navigate(() => onMember?.(t.memberId, undefined, t.id))}>
                  <span>后续</span>
                  <span>{name && name + ' · '}{t.title}</span>
                  <span data-status={result || t.status}>{result || statusLabel[t.status]}</span>
                  {onMember && name && <ChevronRight aria-hidden />}
                </button>;
              })}
            </div>}
          </article>;
        })}
      </div>}
  </>;
}
