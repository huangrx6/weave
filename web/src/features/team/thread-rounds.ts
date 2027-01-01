import type { TeamThreadDetail, TeamThreadDisplayState, TeamThreadEvent } from '../../types/team';
import { roomIdleLabel } from './team-display.ts';

type Round = {
  id: string;
  parentId?: string;
  contextAnswerIds?: string[];
  prompt: string;
  turnId?: string;
  status: 'submitted' | 'running' | 'answered' | 'stopped' | 'interrupted' | 'failed' | 'empty';
  canContinue: boolean;
  events: TeamThreadEvent[];
};

// A streaming body can already contain the entire answer. Wait for the
// individual turn's receipt, even if a sibling or the thread has settled.
export function answerStatus(event: TeamThreadEvent, text = event.content): Round['status'] {
  const data = event.payload || {};
  if (data.interrupted) return 'interrupted';
  if (data.stopped) return 'stopped';
  if (data.error) return 'failed';
  if (data.streaming || event.resolved === false) return 'running';
  return data.hasAnswer === false || data.cancelled || !text.trim() ? 'empty' : 'answered';
}

// Older cancellations only updated the task. Keep the original stop/error
// visible in the journal without presenting it as work to resume.
export function cancelledRoomTurn(turn?: TeamThreadEvent, board?: TeamThreadDetail['roomBoard']) {
  if (!turn) return false;
  if (turn.payload.cancelled === true) return true;
  const taskId = turn.payload.roomTaskId;
  return typeof taskId === 'string' && !!taskId && !!board?.tasks.some(task =>
    task.id === taskId && task.memberId === turn.threadId && task.status === 'cancelled');
}

// Keep the original events. Concurrent answers, retries and permission requests
// follow their explicit owner, even when another question has arrived since.
export function projectRounds(events: TeamThreadEvent[]) {
  const rounds: Round[] = [];
  const byId = new Map<string, Round>();
  const byTurn = new Map<number, Round>();
  const grouped = new Map<string, string>();
  const leading: TeamThreadEvent[] = [];
  for (const event of events) {
    const data = event.payload;
    if (event.kind !== 'agent_turn' || typeof data?.userEventId !== 'string') continue;
    grouped.set(data.userEventId, data.userEventId);
    if (Array.isArray(data.userEventIds)) {
      for (const id of data.userEventIds) if (typeof id === 'string') grouped.set(id, data.userEventId);
    }
  }

  let previous: Round | undefined;
  function create(id: string, parent: unknown) {
    const round: Round = {
      id, events: [], prompt: '', status: 'submitted', canContinue: false,
      parentId: typeof parent === 'string' ? byId.get(parent)?.id : parent === null ? undefined : previous?.id,
    };
    rounds.push(round);
    byId.set(id, round);
    return round;
  }

  for (const event of events) {
    const data = event.payload || {};
    let owner: Round | undefined;
    if (event.kind === 'user_message') {
      const key = grouped.get(event.id);
      const supplement = data.steeredIntoAnswerEventId ?? (key ? undefined : data.queuedAfterAnswerEventId);
      owner = typeof supplement === 'string' ? byId.get(supplement) : undefined;
      owner ??= byId.get(key || event.id) ?? create(key || event.id, data.parentAnswerEventId);
      owner.prompt = owner.prompt ? owner.prompt + '\n' + event.content : event.content;
    } else if (event.kind === 'system_notice' && data.kind === 'peer_question' && typeof data.fromThreadId === 'string') {
      // A peer request owns its own turn, even if it arrived while the recipient was answering someone else.
      owner = create(event.id, null);
      owner.prompt = event.content.replace(/^\[来自线程 #\d+「.+?」的窄问答\]\s*/u, '');
    } else if (event.kind === 'agent_turn') {
      const last = rounds.at(-1);
      owner = typeof data.userEventId === 'string' ? byId.get(data.userEventId)
        : last && !last.turnId && last.events[0]?.kind !== 'system_notice' ? last : undefined;
      owner ??= create(event.id, data.parentAnswerEventId);
      if (typeof data.parentAnswerEventId === 'string') {
        const parent = byId.get(data.parentAnswerEventId);
        if (parent !== owner) owner.parentId = parent?.id;
      }
      owner.turnId = event.id;
      owner.status = answerStatus(event);
      owner.canContinue = owner.status === 'answered' && data.continuation !== 'blocked';
      previous = owner;
    } else {
      owner = typeof data.answerEventId === 'string' ? byId.get(data.answerEventId)
        : byTurn.get(event.turnNo) ?? rounds.at(-1);
    }
    if (!owner) {
      leading.push(event);
      continue;
    }
    if ((event.kind === 'agent_turn' || event.kind === 'user_message') && Array.isArray(data.contextAnswerIds)) {
      owner.contextAnswerIds = data.contextAnswerIds.filter((id): id is string => typeof id === 'string');
    }
    owner.events.push(event);
    byId.set(event.id, owner);
    if (event.turnNo && (event.kind === 'agent_turn' || event.kind === 'user_message')) {
      byTurn.set(event.turnNo, owner);
    }
  }
  return { rounds, byId, leading };
}

type Transcript = ReturnType<typeof projectRounds>;

// A board follow-up has a visual origin independent of its selected history.
// Only a non-adjacent question in this same conversation needs a jump link.
export function boardContinuation(transcript: Transcript, event: TeamThreadEvent) {
  const answerId = event.payload.boardParentAnswerId;
  if (event.kind !== 'user_message' || typeof answerId !== 'string') return;
  const parent = transcript.byId.get(answerId);
  const current = transcript.byId.get(event.id);
  if (!parent || !current || !parent.events.some(e =>
    e.id === answerId && e.kind === 'agent_turn' && e.threadId === event.threadId)) return;
  const number = transcript.rounds.indexOf(parent) + 1;
  if (number < 1 || number >= transcript.rounds.indexOf(current)) return;
  const prompt = parent.events.find(e => e.kind === 'user_message' || e.payload.kind === 'peer_question');
  if (prompt) return { id: prompt.id, number };
}

// Both views submit to the same answer. An unselected parallel run must never
// receive a message or a stop intended for one of its siblings.
export function replyTarget(transcript: Transcript, selectedId: string, running: boolean) {
  const selected = selectedId ? transcript.byId.get(selectedId) : undefined;
  const active = running ? transcript.rounds.filter(round => round.status === 'running') : [];
  const target = selectedId ? selected : (active.length === 1 ? active[0] : undefined);
  const steer = running && target?.status === 'running' ? target.turnId : undefined;
  const from = selected?.turnId && selected.canContinue
    ? { roundId: selected.id, answerEventId: selected.turnId } : undefined;
  return { from, steer, multiple: active.length > 1, needsSelection: (Boolean(selectedId) || active.length > 1) && !from && !steer };
}

export function pendingDecisionLabel(event: TeamThreadEvent) {
  if (event.resolved) return '';
  switch (event.kind) {
    case 'permission_request': return '待授权';
    case 'plan_proposal': return '计划待审';
    case 'escalation': return '待回复';
    default: return '';
  }
}

// The visual parent determines the position of the node. Explicit replay
// determines its history, including omitted ancestors and sibling selections.
function contextLineage(transcript: Transcript, targetRound: Round | undefined) {
  const lineageRounds: Round[] = [];
  const visited = new Set<string>();
  let cursor: Round | undefined = targetRound;
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    lineageRounds.push(cursor);
    if (cursor.contextAnswerIds) {
      for (let i = cursor.contextAnswerIds.length - 1; i >= 0; i--) {
        const id = cursor.contextAnswerIds[i];
        const selected = transcript.byId.get(id);
        if (selected?.turnId !== id || visited.has(selected.id)) continue;
        visited.add(selected.id);
        lineageRounds.push(selected);
      }
      break;
    }
    cursor = cursor.parentId ? transcript.byId.get(cursor.parentId) : undefined;
  }
  return lineageRounds.reverse();
}

export function branchLineageForEvent(transcript: Transcript, id: string) {
  const targetRound = transcript.byId.get(id);
  if (!targetRound) return null;
  const lineageRounds = contextLineage(transcript, targetRound);
  const eventIds = new Set(lineageRounds.flatMap(round => round.events.map(event => event.id)));
  // A branch filter must never hide an outstanding decision.
  for (const round of transcript.rounds) {
    for (const event of round.events) if (pendingDecisionLabel(event)) eventIds.add(event.id);
  }
  for (const event of transcript.leading) if (pendingDecisionLabel(event)) eventIds.add(event.id);
  return { targetRound, lineageRounds, totalRounds: transcript.rounds.length, eventIds };
}

export function descendantsOf(transcript: Transcript, id: string) {
  const root = transcript.byId.get(id);
  if (!root) return [];
  const ids = new Set([root.id]);
  return transcript.rounds.filter(round => {
    if (!round.parentId || !ids.has(round.parentId)) return false;
    ids.add(round.id);
    return true;
  });
}

export type ThreadHeaderSummary = {
  label: string;
  tone: 'running' | 'warning' | 'error' | 'ready' | 'pending' | 'settled';
  dotState: TeamThreadDisplayState;
  focusRoundId?: string;
  focusEventId?: string;
  clickable: boolean;
  hint?: string;
};

// The lead's last answer is independent of work still taking place on members.
export function collaborationMemberState(member: TeamThreadDetail['children'][number]) {
  if (member.displayState === 'needs_you' || member.reviewVerdict === 'changes_requested'
      || member.verifyStatus === 'failed') return 'blocked';
  if (member.verifyStatus === 'running') return 'waiting';
  if (member.displayState === 'settled') {
    return ['accepted', 'merged'].includes(member.internalSubstate) ? 'done' : 'blocked';
  }
  if (roomIdleLabel(member)) return 'idle';
  return member.displayState === 'ready' ? 'done' : 'waiting';
}

// Decisions take priority over concurrent work. Otherwise summarise active
// or interrupted branches before falling back to the thread delivery state.
export function summarizeThreadHeaderState(
  detail: Pick<TeamThreadDetail, 'thread' | 'events' | 'children' | 'roomBoard'>,
  options: { hasDiffChanges?: boolean; fallbackLabel?: string; transcript?: Transcript } = {},
): ThreadHeaderSummary {
  const { thread } = detail;
  if (thread.groupMerged) {
    return { label: '已整组合入', tone: 'settled', dotState: 'settled', clickable: false };
  }
  const { rounds, byId } = options.transcript ?? projectRounds(detail.events);
  const multiNode = rounds.length > 1;
  const decisions = detail.events.filter(pendingDecisionLabel);
  const pending = decisions[0];
  if (pending) {
    const focusRound = byId.get(pending.id);
    const label = decisions.length > 1 ? `${decisions.length} 处待处理` : pendingDecisionLabel(pending);
    return {
      label,
      tone: 'warning',
      dotState: 'needs_you',
      focusRoundId: focusRound?.id,
      focusEventId: pending.id,
      clickable: true,
      hint: '定位到待处理请求',
    };
  }

  const runningRounds = thread.displayState === 'running'
    ? rounds.filter((r) => r.status === 'running' || r.status === 'submitted')
    : [];

  if (runningRounds.length > 0 || thread.displayState === 'running') {
    const target = runningRounds.at(-1);
    const label = runningRounds.length > 1
      ? `${runningRounds.length} 路运行中`
      : thread.internalSubstate === 'orchestrating'
        ? '协作中'
        : '运行中';
    return {
      label,
      tone: 'running',
      dotState: 'running',
      focusRoundId: target?.id,
      focusEventId: target?.turnId || target?.id,
      clickable: Boolean(multiNode && target),
      hint: multiNode && target ? '定位到运行中的回答' : undefined,
    };
  }

  const abnormalRounds = rounds.filter(r => ['failed', 'stopped', 'interrupted'].includes(r.status)
    && !cancelledRoomTurn(r.events.find(event => event.id === r.turnId), detail.roomBoard));
  if (thread.internalSubstate === 'relay_cap') {
    return {
      label: '接力暂停',
      tone: 'warning',
      dotState: 'needs_you',
      clickable: false,
    };
  }

  if (abnormalRounds.length > 0) {
    const target = abnormalRounds.at(-1)!;
    const allSame = abnormalRounds.every((r) => r.status === target.status);
    const hasFailed = abnormalRounds.some((r) => r.status === 'failed');
    const singleWord = target.status === 'stopped'
      ? '已停止'
      : target.status === 'interrupted'
        ? '已中断'
        : '执行失败';
    const label = !multiNode
      ? singleWord
      : allSame
        ? `${abnormalRounds.length} 路${singleWord}`
        : `${abnormalRounds.length} 路需处理`;
    return {
      label,
      tone: hasFailed ? 'error' : 'warning',
      dotState: 'needs_you',
      focusRoundId: target.id,
      focusEventId: target.turnId || target.id,
      clickable: Boolean(multiNode),
      hint: multiNode ? '定位到异常回答' : undefined,
    };
  }

  if (thread.displayState === 'needs_you') {
    if (thread.roomId && thread.internalSubstate === 'orchestrating') {
      return { label: '待合回', tone: 'warning', dotState: 'needs_you', clickable: false };
    }
    const label = thread.internalSubstate === 'stopped'
      ? '已停止'
      : thread.internalSubstate === 'interrupted'
        ? '已中断'
        : thread.internalSubstate === 'failed'
          ? '执行失败'
          : (options.fallbackLabel || '需你决策');
    return {
      label,
      tone: thread.internalSubstate === 'failed' ? 'error' : 'warning',
      dotState: 'needs_you',
      clickable: false,
    };
  }

  if (thread.displayState === 'ready' && thread.kind === 'orchestrator' && thread.groupReview && detail.children?.length) {
    const states = detail.children.map(collaborationMemberState);
    const blocked = states.filter(s => s === 'blocked').length;
    if (blocked) return { label: blocked + ' 项待处理', tone: 'warning', dotState: 'needs_you', clickable: false };
    if (states.includes('waiting')) return { label: '协作中', tone: 'running', dotState: 'running', clickable: false };
    if (detail.children.every(c => c.internalSubstate === 'accepted')) {
      return { label: '已收下结果', tone: 'ready', dotState: 'ready', clickable: false };
    }
    return { label: '待整组验收', tone: 'warning', dotState: 'ready', clickable: false };
  }

  if (thread.displayState === 'ready') {
    return {
      label: options.hasDiffChanges ? '待审阅' : roomIdleLabel(thread) || '已回复',
      tone: options.hasDiffChanges ? 'warning' : 'ready',
      dotState: 'ready',
      clickable: false,
    };
  }

  if (thread.displayState === 'settled') {
    return {
      label: options.fallbackLabel || '已归档',
      tone: 'settled',
      dotState: 'settled',
      clickable: false,
    };
  }

  return {
    label: options.fallbackLabel || '待启动',
    tone: 'pending',
    dotState: thread.displayState,
    clickable: false,
  };
}

// null follows the selected branch natively. An explicit [] must reach the
// runtime unchanged: it starts a turn without replaying conversation history.
export const MAX_PICKED_TURNS = 24;

export function roundContext(transcript: Transcript, anchor: string, picked: readonly string[] | null) {
  const { rounds, byId } = transcript;
  const answers = rounds.flatMap(round => round.turnId ? [round.turnId] : []);
  const end = byId.get(anchor) ?? byId.get(answers.at(-1) ?? '');
  const path = new Set(contextLineage(transcript, end).flatMap(round => round.turnId ? [round.turnId] : []));
  const selected = picked === null ? path : new Set(picked);
  const ids = answers.filter(id => selected.has(id));
  return {
    end, path, answers, ids, included: new Set(ids), manual: picked !== null,
    stale: picked !== null && ids.length !== picked.length,
  };
}

export type RoundContext = ReturnType<typeof roundContext>;

export function contextMessage(context: RoundContext, reply: ReturnType<typeof replyTarget>) {
  if (!context.manual) {
    if (reply.needsSelection) throw new Error('请重新选择要继续的对话分支');
    return { ...(reply.steer && { steerAnswerEventId: reply.steer }), ...(reply.from && { from: reply.from }) };
  }
  if (context.stale || context.ids.length > MAX_PICKED_TURNS) throw new Error('请重新确认所选上下文');
  return {
    contextAnswerIds: context.ids,
    ...(reply.from && context.included.has(reply.from.answerEventId) && { from: reply.from }),
  };
}
