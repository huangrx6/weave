import { isComposingKey, restoreDismissedFocus } from '../../shared/lib/keyboard-navigation';
import { Fragment, useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight, Circle, CircleAlert, CircleCheck, CircleDashed, CircleDot, ClipboardCheck,
  Columns2, FileDiff, FileText, History, Layers3, LayoutDashboard, PencilLine, Plus, Rocket,
} from 'lucide-react';
import { Disclosure } from '../../shared/ui/useDisclosure';
import { DetailDialog, DetailHeader } from '../../shared/ui/DetailDialog';
import { HintButton } from '../../shared/ui/HintButton';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { guardDecisionClick } from '../../shared/lib/decision-click';
import { visibleDraftMembers, type TeamParticipants } from './member-identity';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META } from './TeamEngineBadge';
import { answerParts } from './round-index';
import { ParallelOptionsReview } from '../board/compare/ParallelOptions';
import { CompareReader } from '../board/compare/CompareReader';
import { parallelStatus, type ParallelGroup, type ParallelTarget } from '../board/compare/parallel-options';
import type { SourceBody } from '../board/space/board-contract';
import { AnswerNavigation } from './ThreadAnswerActions';
import { useParallelTrials } from './useParallelTrials';
import { planDecisions, roomManagerBusy } from './plan-editor';
import type { BoardInspection } from './BoardInspection';
import { deliveryStageLabel } from './TeamDeliveryBatches';
import {
  deliveryBoardLanes, deliveryGoalTitle,
  matchesTaskTarget, projectThreadTasks, remainingRoomPlan, resolveTaskTarget, roomSummaryTarget, roomTaskTarget, taskCardActions,
  type ThreadTask, type ThreadTaskSource,
} from './thread-task-board';
import type { TeamDeliveryBatch, TeamThreadDetail, TeamThreadEvent } from '../../types/team';
import '../board/compare/styles/board-compare.css';
import './styles/thread-task-board.css';

type Props = ThreadTaskSource & {
  deliveries?: TeamDeliveryBatch[];
  onInspect: (target: BoardInspection) => void;
  locateTrial?: { batchId: string };
  people: TeamParticipants;
  onLeader: () => void;
  events: readonly TeamThreadEvent[];
  onSummary: (eventId: string) => void;
  onEdit: (key: string, planId?: string) => void;
  onArtifacts?: () => void;
  onReview: () => void;
  onRefresh: () => void | Promise<void>;
  onPlan?: (cancelId?: string) => void | Promise<void>;
  onPlanWithLead?: () => void;
  onIntegrate: (id: string) => void;
  pendingId?: string;
};

function ordinaryCancellation(planId: string, events: readonly TeamThreadEvent[]) {
  return events.some(event => event.id === planId && event.kind === 'plan_proposal' && event.resolved &&
    !event.payload.automation && !event.payload.autoDelivery);
}

export function ThreadTaskBoard({
  people, events, onSummary, onLeader, onEdit, onInspect, onArtifacts, onReview, onPlan, onPlanWithLead,
  onIntegrate, onRefresh, pendingId, deliveries = [], locateTrial, ...source
}: Props) {
  const { thread, members, roomBoard } = source;
  const taskResults = useContext(AnswerNavigation)?.taskResults;
  const parallel = useParallelTrials(thread.id, roomBoard, events, onRefresh);
  const { lanes, draft, progress, currentCount, trials } = projectThreadTasks(source, events, parallel.groups);
  const batches = deliveries.filter(batch => batch.roomId === thread.id);
  const deliveryLanes = deliveryBoardLanes(batches);
  const drafts = draft ? visibleDraftMembers(source.proposal || [], source.bots, thread, members, people, ENGINE_META) : [];
  const remaining = remainingRoomPlan(roomBoard);
  const openPlan = remaining.planId;
  const readOnly = thread.displayState === 'settled' || !!thread.groupMerged;
  const canCancel = !!onPlan && !!openPlan && !pendingId && !draft && !readOnly &&
    ordinaryCancellation(openPlan, events);
  const scope = JSON.stringify([thread.id, openPlan, remaining.revision]);
  const [cancelScope, setCancelScope] = useState<string>();
  const [cancelling, setCancelling] = useState(false);
  const [comparison, setComparison] = useState<{ body: SourceBody; task: ThreadTask }[]>();
  const origin = useRef<{ element: HTMLElement; keyboard: boolean }>();
  const toast = useToast();
  const board = useRef<HTMLElement>(null);
  const [selectedTrial, setSelectedTrial] = useState<string>();
  const trial = selectedTrial ? trials.get(selectedTrial) : undefined;
  const group = trial?.group;
  const requestedTrial = locateTrial && trials.has(locateTrial.batchId) ? locateTrial.batchId : undefined;
  useLayoutEffect(() => {
    if (requestedTrial) setSelectedTrial(requestedTrial);
  }, [locateTrial, requestedTrial]);
  useLayoutEffect(() => {
    if (selectedTrial && !trial) setSelectedTrial(undefined);
  }, [selectedTrial, trial]);
  const sequence = useRef(0);
  const latest = useRef(roomBoard);
  latest.current = roomBoard;
  useLayoutEffect(() => () => { sequence.current++; }, [thread.id, thread.workspace]);
  const trigger = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const promptId = useId();
  // A live board can finish the current plan while the prompt is visible.
  const confirming = canCancel && scope === cancelScope;
  useLayoutEffect(() => {
    if (confirming) keep.current?.focus();
    else if (cancelScope) {
      setCancelScope(undefined);
      if (canCancel) trigger.current?.focus({ preventScroll: true });
    }
  }, [confirming, cancelScope, canCancel]);
  function keepTasks() {
    setCancelScope(undefined);
    trigger.current?.focus({ preventScroll: true });
  }
  async function stale() {
    toast.info('任务或来源已变化，请重新核对看板。');
    return onRefresh();
  }
  async function checked(id: string, action: (detail: TeamThreadDetail) => void | Promise<void>) {
    const ticket = ++sequence.current;
    try {
      const detail = await window.piApi.teamThreadGet(id);
      if (ticket !== sequence.current) return;
      if (!detail || detail.thread.id !== id || detail.thread.workspace !== thread.workspace ||
        detail.thread.roomId !== thread.roomId ||
        detail.roomBoard?.tasks.at(-1)?.planId !== roomBoard?.tasks.at(-1)?.planId ||
        latest.current?.tasks.at(-1)?.planId !== roomBoard?.tasks.at(-1)?.planId) return await stale();
      await action(detail);
    } catch (error) {
      if (ticket === sequence.current) toast.error(errorText(error));
    }
  }
  async function cancelTasks() {
    if (!confirming || !onPlan || cancelling || !openPlan) return;
    setCancelling(true);
    try {
      await checked(thread.id, async detail => {
        const current = remainingRoomPlan(detail.roomBoard);
        if (detail.thread.displayState === 'settled' || detail.thread.groupMerged || current.planId !== openPlan ||
          current.revision !== remaining.revision || remainingRoomPlan(latest.current).revision !== remaining.revision ||
          !ordinaryCancellation(openPlan, detail.events)) return stale();
        await onPlan(openPlan);
      });
    } finally {
      setCancelling(false);
      setCancelScope(undefined);
    }
  }
  const room = !!thread.roomId || !!roomBoard;
  function adjust(key?: string) {
    if (!key) return onLeader();
    if (!room) return onEdit(key);
    void checked(thread.id, detail => {
      if (detail.thread.displayState === 'settled' || !pendingId ||
        planDecisions(thread.id, detail.events).proposal?.id !== pendingId) return stale();
      onEdit(key, pendingId);
      if (lanes.todo.some(item => item.candidate && item.proposalKey === key)) {
        requestAnimationFrame(() => document.getElementById('turn-' + pendingId)
          ?.querySelector<HTMLTextAreaElement>('.parallel-option[aria-label="方案 ' + CSS.escape(key.slice(-1)) + '"] textarea')?.focus());
      }
    });
  }
  function report(eventId: string, planId?: string) {
    void checked(thread.id, detail => {
      if (!planId || roomSummaryTarget(detail.roomBoard, detail.events, planId)?.id !== eventId ||
        !detail.events.some(event => event.id === eventId && event.threadId === thread.id)) return stale();
      onSummary(eventId);
    });
  }
  function visit(task: ThreadTask, mergeId?: string, view: 'task' | 'changes' | 'pin' = 'task') {
    const target = task.target;
    if (!target) {
      if (task.proposalKey) adjust(task.proposalKey);
      else if (task.memberId) onInspect({ kind: 'task', memberId: task.memberId, taskId: '' });
      return;
    }
    const { roomId, memberId, taskId } = target;
    if (mergeId) {
      const source = lanes.review.find(item => item.taskId === mergeId && item.planId === target.planId)?.target;
      void checked(roomId, detail => {
        if (!source || !matchesTaskTarget(target, detail.roomBoard) || !matchesTaskTarget(source, detail.roomBoard) ||
          !matchesTaskTarget(target, latest.current) || !matchesTaskTarget(source, latest.current)) return stale();
        const button = board.current?.querySelector<HTMLButtonElement>('[data-task-id="' + CSS.escape(mergeId) + '"]');
        if (!button) return stale();
        button.scrollIntoView({ block: 'nearest' });
        button.focus({ preventScroll: true });
      });
      return;
    }
    if (view === 'task') return onInspect({ kind: 'task', memberId, taskId });
    void checked(memberId, detail => {
      const result = resolveTaskTarget(target, detail, thread.workspace);
      if (!result || !matchesTaskTarget(target, latest.current)) return stale();
      if (view === 'pin') {
        if (!taskResults || readOnly || target.status !== 'done' || !result.answer?.resolved) return stale();
        return taskResults([result.answer], 'place');
      }
      if (task.integrate && !readOnly) {
        const member = members.find(item => item.id === memberId);
        if (!member?.worktreeId || member.worktreeId !== detail.thread.worktreeId) return stale();
        return onIntegrate(memberId);
      }
      onInspect({ kind: 'task', memberId, taskId });
    });
  }
  function trialTask(batchId: string, taskId: string): ThreadTask | undefined {
    const task = roomBoard?.tasks.find(row => row.planId === batchId && row.id === taskId);
    const member = members.find(item => item.id === task?.memberId);
    if (!task || !member) return;
    return {
      memberId: member.id, taskId, planId: batchId, title: task.title, engineId: member.engineId,
      target: roomTaskTarget(thread.id, task, member), note: task.summary,
      previousBatch: roomBoard?.tasks.at(-1)?.planId !== batchId ? trials.get(batchId)?.number : undefined,
    };
  }
  function openTrial(input: ParallelTarget, view: 'task' | 'changes' | 'pin') {
    const task = trialTask(input.batchId, input.taskId);
    if (!task || input.roomId !== thread.id) return void stale();
    if (view === 'changes') {
      if (trials.get(input.batchId)?.group?.winner === input.candidateId) return onReview();
      task.integrate = true;
    }
    visit(task, undefined, view);
  }
  async function compareTrial(group: ParallelGroup) {
    const ticket = ++sequence.current;
    const button = document.activeElement;
    const keyboard = document.documentElement.dataset.focusModality === 'keyboard';
    try {
      const results = await Promise.all(group.candidates.map(async candidate => {
        const task = trialTask(group.batchId, candidate.taskId);
        const target = task?.target;
        if (!task || !target) return;
        const detail = await window.piApi.teamThreadGet(target.memberId);
        const result = resolveTaskTarget(target, detail, thread.workspace);
        if (!result || !matchesTaskTarget(target, latest.current)) return;
        const answer = result.answer;
        const text = answer && answerParts(answer).trailingText;
        // This in-memory projection is only for reading. Only the board client
        // can turn a task event into a reference suitable for sharing.
        const body: SourceBody = {
          roomId: thread.id, sourceId: answer?.id ?? target.taskId, versionId: candidate.revision || String(answer?.createdAt ?? candidate.status),
          author: people.get(target.memberId)?.name, title: task.title, kind: 'report', excerpt: '',
          batch: '第 ' + trials.get(group.batchId)?.number + ' 批',
          status: target.status === 'done' ? 'complete' : target.status === 'cancelled' ? 'stopped'
            : target.status === 'blocked' ? 'failed' : target.status === 'queued' ? 'queued' : 'running',
          blocks: [{ id: target.taskId, role: 'text', text: text || candidate.message || parallelStatus[candidate.status] }],
        };
        return { body, task, answer };
      }));
      if (ticket !== sequence.current) return;
      const [a, b] = results;
      if (!a || !b || !matchesTaskTarget(a.task.target!, latest.current) || !matchesTaskTarget(b.task.target!, latest.current)) {
        return await stale();
      }
      if (taskResults && a.answer?.resolved && b.answer?.resolved &&
          a.task.target?.status === 'done' && b.task.target?.status === 'done') {
        return taskResults([a.answer, b.answer], 'compare');
      }
      if (button instanceof HTMLElement && board.current?.contains(button)) origin.current = { element: button, keyboard };
      setComparison([a, b].map(({ body, task }) => ({ body, task })));
    } catch (error) {
      if (ticket === sequence.current) toast.error(errorText(error));
    }
  }
  const pair = comparison?.every(({ task: { target } }) => target?.roomId === thread.id && matchesTaskTarget(target, roomBoard)
    && members.some(member => member.id === target.memberId)
    && trials.get(target.planId)?.group?.candidates.some(item => item.taskId === target.taskId)) ? comparison : undefined;
  useLayoutEffect(() => {
    if (pair) return;
    if (comparison) setComparison(undefined);
    if (origin.current && document.activeElement === document.body) {
      restoreDismissedFocus(origin.current.element, origin.current.keyboard);
    }
    origin.current = undefined;
  }, [comparison, pair]);
  const mixed = room && [...members, ...drafts].some(member => member.engineId && member.engineId !== thread.engineId);
  const empty = Object.values(lanes).every(lane => !lane.length);
  const emptyRoom = room && empty && !draft && !batches.length && !trials.size;
  const summary = !draft && !openPlan && roomSummaryTarget(roomBoard, events);
  const groupReview = !room && members.length > 0 && (thread.groupReview || thread.groupMerged);
  const ended = lanes.done.some(task => task.marker === '未通过');
  const columns = [
    { id: 'todo', label: '待开始', Icon: Circle },
    { id: 'active', label: '进行中', Icon: CircleDashed },
    { id: 'review', label: '待验收', Icon: CircleDot },
    { id: 'done', label: ended ? '已结束' : '已完成', Icon: ended ? Circle : CircleCheck },
  ] as const;
  const status = draft ? '分工草案 · 未派发'
    : room && empty && !trials.size ? ''
    : roomBoard ? progress + (thread.internalSubstate === 'summary_queued' ? ' · 等待项目经理汇总' : '')
    : thread.groupMerged ? '已整组合入'
    : members.length ? lanes.done.length + ' / ' + members.length + ' 已完成' : '';
  const canStart = !readOnly && !openPlan && !pendingId && !draft && !roomManagerBusy(thread, events)
    && !planDecisions(thread.id, events).decision;
  const newTask = onPlan && canStart && (
    <button type="button" className={emptyRoom ? 'primary-button' : 'secondary-button'}
      onClickCapture={guardDecisionClick} onClick={() => void onPlan()}>
      <Plus size={14} aria-hidden />新建任务
    </button>
  );

  return <>
  {pair && <div className="board-compare">
    <CompareReader sources={pair.map(item => item.body)} readOnly onChoose={() => {}} onExit={() => setComparison(undefined)}
      onOpenSource={ref => {
        const item = pair.find(row => row.body.sourceId === ref.sourceId);
        setComparison(undefined);
        if (item) visit(item.task);
      }} />
  </div>}
  <section ref={board} className="thread-task-board" hidden={!!pair} aria-label="任务看板" onKeyDown={event => {
    if (confirming && !cancelling && event.key === 'Escape' && !isComposingKey(event.nativeEvent)) {
      event.preventDefault();
      event.stopPropagation();
      keepTasks();
    }
  }}>
    <div className="thread-task-toolbar">
      <h2>任务看板</h2>
      {status && <span role="status">{status}</span>}
      <div className="thread-task-actions">
        {batches.length > 0 && <button type="button" className="secondary-button" onClick={() => onInspect({ kind: 'deliveries' })}>
          <History size={14} aria-hidden />交付记录
        </button>}
        {summary && <button type="button" className="secondary-button" onClick={() => report(summary.id, roomBoard?.tasks.at(-1)?.planId)}>
          {summary.label}<ArrowUpRight size={14} aria-hidden />
        </button>}
        {emptyRoom && canStart && onPlanWithLead && <button type="button" className="secondary-button" onClick={onPlanWithLead}>让项目经理规划</button>}
        {newTask}
        {canCancel && <button type="button" className="secondary-button" ref={trigger}
          aria-expanded={confirming} aria-controls={promptId}
          disabled={cancelling} onClickCapture={guardDecisionClick} onClick={() => {
            if (confirming) keepTasks();
            else setCancelScope(scope);
          }}>
          取消剩余任务
        </button>}
        {draft && !readOnly && <button type="button" className="secondary-button" onClick={() => adjust(source.proposal?.[0]?.key)}>
          <PencilLine size={14} aria-hidden />调整分工
        </button>}
        {((!room && !members.length && !draft) || (emptyRoom && !newTask && (!canStart || !onPlanWithLead))) &&
          <button type="button" className="secondary-button" onClick={onLeader}>返回项目经理对话</button>}
        {onArtifacts && (room || members.length > 0) && <button type="button" className="secondary-button" onClick={onArtifacts}>
          <Layers3 size={14} aria-hidden />共享产物
        </button>}
        {room && thread.changedFiles > 0 && <button type="button" className="secondary-button" onClick={onReview}>
          <FileDiff size={14} aria-hidden />查看变更
        </button>}
        {groupReview && <button type="button" className="secondary-button" onClick={onReview}>
          <ClipboardCheck size={14} aria-hidden />整组验收
        </button>}
      </div>
    </div>
    {canCancel && <Disclosure open={confirming} id={promptId} key={scope}>
      <div className="thread-task-confirm" role="group"
        aria-labelledby={promptId + '-title'} aria-describedby={promptId + '-scope'}>
        <CircleAlert size={17} aria-hidden />
        <div>
          <strong id={promptId + '-title'}>取消本批剩余的 {remaining.total} 项任务？</strong>
          <p id={promptId + '-scope'}>{remaining.running} 项正在执行，{remaining.queued} 项排队
            {remaining.blocked > 0 && '，' + remaining.blocked + ' 项受阻'}。{remaining.running > 0 && '正在执行的任务将停止。'}已完成的结果和现有文件改动会保留。</p>
        </div>
        <div className="thread-task-actions">
          <button type="button" className="secondary-button" ref={keep} disabled={cancelling} onClick={keepTasks}>保留任务</button>
          <button type="button" className="secondary-button danger-button" disabled={cancelling}
            onClickCapture={guardDecisionClick} onClick={() => void cancelTasks()}>{cancelling ? '正在取消…' : '确认取消'}</button>
        </div>
      </div>
    </Disclosure>}
    {trial && selectedTrial && !pair && <DetailDialog size="lg" label={'第 ' + trial.number + ' 批并行试做'}
      onClose={() => setSelectedTrial(undefined)}>
      {close => <>
        <DetailHeader title="并行试做" context={'第 ' + trial.number + ' 批'} onClose={close} />
        <div className="detail-body" data-scroll data-trial={selectedTrial}>
        {group ? <ParallelOptionsReview group={group} readOnly={readOnly}
          historical={draft || roomBoard?.tasks.at(-1)?.planId !== selectedTrial}
          roleNames={Object.fromEntries(group.candidates.map(({ roleId }) => [roleId, source.bots[roleId]?.name || '原执行者']))}
          canPin={target => {
            const task = trialTask(target.batchId, target.taskId)?.target;
            return !!taskResults && task?.status === 'done' && !!task.answerId;
          }}
          onAction={parallel.onAction}
          onOpen={(target, view) => {
            setSelectedTrial(undefined);
            openTrial(target, view);
          }}
          onCompare={value => {
            setSelectedTrial(undefined);
            void compareTrial(value);
          }} />
          : <div role="status">{parallel.errors[selectedTrial] || '并行试做记录待核对'}
            <button type="button" className="secondary-button is-compact"
              onClick={() => { parallel.reload(); void onRefresh(); }}>重新读取</button>
          </div>}
        </div>
      </>}
    </DetailDialog>}
    <div className="thread-task-lanes">
        {columns.map(({ id, label, Icon }) => <section className="thread-task-lane" key={id} data-lane={id}
          data-ended={id === 'done' && ended || undefined} aria-label={label}>
          <h3><Icon size={15} aria-hidden="true" />{label}<small>{currentCount(id) + deliveryLanes[id].length}</small>
            {lanes[id].length > currentCount(id) && <small>历史 {lanes[id].length - currentCount(id)}</small>}
          </h3>
          {!lanes[id].length && !deliveryLanes[id].length && <span className="thread-task-empty">暂无任务</span>}
          {deliveryLanes[id].map(batch => <div key={batch.batchId} className="thread-task-item">
            <button type="button" className="thread-task-card" data-batch-id={batch.batchId} data-stage={batch.stage}
              data-overflow-hint="fields" onClick={() => onInspect({ kind: 'delivery', batchId: batch.batchId })}>
              <strong data-hint-text="">{deliveryGoalTitle(batch.goal)}</strong>
              <span className="thread-task-footer">
                <span className="thread-task-byline"><Rocket size={14} aria-hidden /><span>自动交付</span></span>
                <span className="thread-task-engine" data-hint-text="">{deliveryStageLabel(batch)}</span>
              </span>
            </button>
          </div>)}
          {lanes[id].map((task, index) => {
            const { taskId, title, engineId, assignee, memberId, proposalKey, note, waitForMerge, attention, previousBatch } = task;
            const draftMember = proposalKey ? drafts.find(d => d.taskKeys.includes(proposalKey)) : undefined;
            const person = memberId ? people.get(memberId) : task.candidate ? undefined : draftMember;
            const engineName = ENGINE_META[engineId]?.shortName;
            const executor = person?.name || assignee || engineName || engineId;
            const engine = mixed && engineName !== executor ? engineName : '';
            const batch = previousBatch ? '第 ' + previousBatch + ' 批' : '';
            const startBatch = batch && previousBatch !== lanes[id][index - 1]?.previousBatch;
            const history = task.historySummary && task.planId ? roomSummaryTarget(roomBoard, events, task.planId) : undefined;
            const sequential = !task.candidate && draftMember && draftMember.taskKeys.length > 1 && !attention &&
              !source.proposal?.find(node => node.key === proposalKey)?.dependsOnKeys?.length;
            const description = sequential ? '同一成员逐项执行' : note + (waitForMerge ? '合回' : '');
            const integrate = task.integrate && !readOnly;
            const { inspect, review, target, alternative, canPlace } = taskCardActions(task, {
              readOnly, trialReady: !!task.planId && !!trials.get(task.planId)?.group, canPlace: !!taskResults,
            });
            const badge = task.trialNumber ? '并行试做' : '';
            const context = inspect && trials.get(inspect)?.group?.goal;
            return <Fragment key={taskId || memberId || proposalKey || index}>
              {startBatch && <div className="thread-task-batch"><span>历史 · {batch}</span>
                {history && <button type="button" aria-label={'查看' + batch + '汇总'} onClick={() => report(history.id, task.planId)}>
                  查看汇总<ArrowUpRight size={13} aria-hidden />
                </button>}
              </div>}
              <div className="thread-task-item">
                <button type="button" className="thread-task-card" data-task-id={taskId} data-trial-card={inspect}
                  disabled={readOnly && !!proposalKey} onClick={() => review ? setSelectedTrial(inspect) : visit(task)}
                  data-overflow-hint="fields" title={task.waitDetails}
                  aria-label={[badge, title, context, executor, engine, batch, task.marker, description, task.waitDetails,
                    review || proposalKey ? target : '查看任务详情'].filter(Boolean).join('，')}>
                  {(badge || task.marker) && <span className="thread-task-tags">
                    {badge && <span>{badge}</span>}
                    {task.marker && <span data-blocked={task.marker === '受阻' || task.marker === '未通过'}>{task.marker}</span>}
                  </span>}
                  <strong data-hint-text="">{title}</strong>
                  {context && context !== title && <span className="thread-task-goal" data-hint-text="">{context}</span>}
                  <span className="thread-task-note" data-hint-text={task.waitDetails ? undefined : ''} title={task.waitDetails}
                    data-attention={attention || undefined}>{task.marker === '已取消' ? '保留任务记录' :
                      task.marker === '受阻' ? description.replace(/^受阻 · /, '') : description}</span>
                  <span className="thread-task-footer">
                    <span className="thread-task-byline">
                      <TeamBotAvatar id={person?.avatarId} engineId={engineId} name={executor} className="t2-avatar-sm" />
                      <span data-hint-text="">{executor}</span>
                    </span>
                    {engine && <span className="thread-task-engine" data-hint-text="">{engine}</span>}
                  </span>
                </button>
                {(alternative || canPlace || integrate) && <div className="thread-task-tools">
                  {integrate && <HintButton className="icon-button is-compact"
                    aria-label={'查看独立变更 · ' + title} hint="查看独立变更" onClick={() => visit(task, undefined, 'changes')}>
                    <FileDiff aria-hidden />
                  </HintButton>}
                  {alternative && <HintButton className="icon-button is-compact"
                    aria-label={alternative + ' · ' + title} hint={alternative}
                    onClick={() => review ? visit(task) : setSelectedTrial(inspect)}>
                    {review ? <FileText aria-hidden /> : <Columns2 aria-hidden />}
                  </HintButton>}
                  {canPlace && <HintButton className="icon-button is-compact"
                    aria-label={'定位到画板 · ' + title} hint="定位到画板" onClick={() => visit(task, undefined, 'pin')}>
                    <LayoutDashboard aria-hidden />
                  </HintButton>}
                </div>}
                {task.mergeSources?.map(item => <button key={item.id} type="button"
                  className="thread-task-dependency" onClick={() => visit(task, item.id)}>定位「{item.title}」的待合回任务</button>)}
              </div>
            </Fragment>;
          })}
        </section>)}
      </div>
  </section></>;
}
