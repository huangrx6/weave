import { useRef, useState, type ReactNode } from 'react';
import type { TeamThread, TeamThreadEvent } from '../../types/team';
import { useToast } from '../../shared/ui/Toast';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useConversationConfirmation } from '../permissions/ConversationConfirmations';
import type { BoardCard } from '../board/space/board-contract';
import { AnswerNavigation } from './ThreadAnswerActions';
import { ThreadInput } from './ThreadMessages';
import { ThreadPermissionDecision, ThreadQuestionDecision, type QuestionDraft } from './ThreadDecisions';
import { roomAssignmentInput, userSender, peerInput } from './thread-input';
import { pendingDecisionLabel, projectRounds } from './thread-rounds';
import { groupReplyPlans, projectThreadActivity } from './thread-receipts';
import { ThreadReceipts } from './ThreadReceipts';
import { RoomReviewCard } from './RoomReviewCard';
import { roomReviewForTurn } from './room-review';
import { roomManagerBusy } from './plan-editor';
import { memberMessageTarget, paneRetry, paneRetryTarget } from './collaboration-stream';
import { PaneAnswer, usePaneDetail, type CollaborationPaneProps } from './CollaborationPane';
import type { TeamParticipants } from './member-identity';
import { isRemoteThread } from './remote-member';
import './styles/board-round.css';

type Props = {
  root: TeamThread;
  card: BoardCard;
  people: TeamParticipants;
  onMember: (memberId: string, answerId?: string, taskId?: string) => void;
  renderDecision: (event: TeamThreadEvent) => ReactNode;
  onOpenDiff: (id: string) => void;
} & Pick<CollaborationPaneProps, 'onOpenHistory' | 'onOpenFile' | 'onInspectRequests'>;

export function TurnControl({ card }: { card: BoardCard }) {
  const source = card.source;
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const id = source?.threadId;
  if (!source || !id || source.status === 'complete') return null;
  const live = source.status === 'running' && !!source.eventId && source.eventId !== source.userEventId;
  async function stop() {
    if (!id || !live || !source?.eventId || busy) return;
    setBusy(true);
    try { await window.piApi.teamThreadStop(id, { answerEventId: source.eventId }); }
    catch (err) { toast.error(err); }
    finally { setBusy(false); }
  }
  const labels = { queued:'排队中', running:'正在回答', stopping:'正在停止', stopped:'已停止', failed:'执行失败',
    unknown:'待处理', paused:'已暂停', unavailable:'来源不可用' };
  return <div className="ws-request-state" data-state={source.status}>
    <span role="status">{labels[source.status]}</span>
    {live && <button className="text-button" type="button" onClick={() => void stop()} disabled={busy}>停止回答</button>}
  </div>;
}

// Reuse the same thread events, tool confirmation owner and permission decisions
// as the timeline. Resolve one round only, never walk an adjacent member's feed.
export function BoardThreadRound({ root, card, people, onMember, renderDecision, onOpenFile, onOpenDiff, onOpenHistory, onInspectRequests }: Props) {
  const source = card.source!;
  const id = source.threadId!;
  const { detail, failure, synced, refresh, diffFiles } = usePaneDetail(id, root.workspace, true, root.id);
  const [questions, setQuestions] = useState<Record<string, QuestionDraft>>({});
  const [busy, setBusy] = useState('');
  const lock = useRef(false);
  const approval = useConversationConfirmation('thread:' + id);
  const toast = useToast();
  if (failure) return <div role="alert">{failure}<button type="button" className="text-button" onClick={() => refresh.current()}>重试</button></div>;
  if (!detail) return <LoadingState variant="panel">正在读取问答…</LoadingState>;
  const { thread, events, roomBoard } = detail;
  const transcript = projectRounds(events);
  const round = transcript.byId.get(source.eventId || '') ?? transcript.byId.get(source.userEventId || '');
  if (!round || thread.id !== id || !people.has(id)) return <p role="status">这轮问答已不可用。</p>;
  const person = people.get(id)!;
  const cwd = isRemoteThread(thread) ? '' : thread.workspace;
  const waiting = round.events.some(event => !!pendingDecisionLabel(event));
  const proposals = id === root.id ? groupReplyPlans(round.events) : undefined;
  // Group receipts in their original positions. Keep the plan and summary
  // visible separately so the reader can still act on the original request.
  const activity = projectThreadActivity(round.events, transcript.byId, undefined, roomBoard);
  const { turn, taskId } = paneRetryTarget(thread, events, roomBoard);
  const retry = !isRemoteThread(thread) && !waiting && turn && turn.id === round.turnId && paneRetry(thread, turn, roomBoard);
  const busyAction = busy || (synced ? '' : 'disabled');
  async function run(key: string, action: () => Promise<unknown>) {
    if (busyAction || lock.current) return;
    lock.current = true; setBusy(key);
    try { await action(); refresh.current(); }
    catch (err) { toast.error(err); }
    finally { lock.current = false; setBusy(''); }
  }
  return <AnswerNavigation.Provider value={null}>
    <div className="ws-round-body">
      {(proposals?.entries ?? round.events).map(event => {
        if (event.threadId !== id) return null;
        if (event.kind === 'child_receipt') {
          const group = activity.activities.get(event.id);
          return group && <ThreadReceipts key={event.id} activity={group} people={people} onOpen={onMember} />;
        }
        const delegated = roomAssignmentInput(thread, event, people);
        const input = delegated ?? peerInput(event, people);
        if (event.kind === 'user_message' || input) return <div key={event.id} className="t2-msg t2-msg-user">
          <ThreadInput thread={thread} event={event} cwd={cwd} onOpenFile={onOpenFile} text={input?.text ?? event.content}
            sender={input?.sender ?? userSender(event)} requirements={delegated?.requirements} />
        </div>;
        if (event.kind === 'agent_turn') {
          const requested = approval.request?.owner?.answerEventId === event.id;
          const plans = proposals?.plansByAnswer.get(event.id);
          const review = id === root.id && roomReviewForTurn(event, roomBoard);
          return <PaneAnswer key={event.id} event={event} active cwd={cwd} name={person.name} avatarId={person.avatarId}
            engineId={typeof event.payload.engineId === 'string' ? event.payload.engineId : thread.engineId} targeted={false} waiting={waiting || requested}
            task={roomBoard?.tasks.find(task => task.answerId === event.id)}
            approval={plans || requested || review ? <>
              {requested && approval.card}{plans?.map(renderDecision)}
              {review && <RoomReviewCard {...review} batch={activity.batches.get(review.review.planId)} roomId={id} board={roomBoard} people={people}
                disabled={!!busyAction || waiting || roomManagerBusy(thread, events) || !!thread.groupMerged || thread.displayState === 'settled'}
                onRefresh={() => refresh.current()} />}
            </> : undefined}
            diffFiles={diffFiles} onOpenFile={onOpenFile}
            onOpenHistory={onOpenHistory} onRequests={e => onInspectRequests(e, thread)} onOpenDiff={() => onOpenDiff(id)} />;
        }
        if (id === root.id && ['permission_request', 'escalation', 'plan_proposal'].includes(event.kind)) return renderDecision(event);
        if (event.kind === 'permission_request') return <ThreadPermissionDecision key={event.id} event={event} busyAction={busyAction}
          onResolve={(eventId, answer) => void run(eventId, () => window.piApi.teamThreadResolvePermission(id, eventId, answer))} />;
        if (event.kind === 'escalation') return <ThreadQuestionDecision key={event.id} event={event} busyAction={busyAction}
          draft={questions[event.id]} onDraftChange={draft => setQuestions(old => ({ ...old, [event.id]: draft }))}
          onReply={(eventId, reply) => void run(eventId, () => window.piApi.teamThreadReplyEscalation(id, eventId, { reply: reply.trim(), resume: true }))} />;
        return event.content ? <details key={event.id}><summary>执行记录</summary>
          <div className="board-preview-text">{event.content}</div></details> : null;
      })}
      <TurnControl card={card} />
      {retry && <button type="button" className="secondary-button" disabled={!!busyAction}
        onClick={() => void run('retry', async () => {
          const fresh = await window.piApi.teamThreadGet(id);
          const latest = fresh && paneRetryTarget(fresh.thread, fresh.events, fresh.roomBoard);
          if (!fresh || latest?.turn?.id !== round.turnId || latest?.taskId !== taskId || fresh.events.some(e =>
            pendingDecisionLabel(e) || (e.kind === 'agent_turn' && !e.resolved))) throw Error('状态有变化，请先重新打开节点。');
          return window.piApi.teamThreadDispatch(id, { ...retry.options, ...memberMessageTarget(thread, taskId) });
        })}>继续执行</button>}
    </div>
  </AnswerNavigation.Provider>;
}
