import type { TeamGroupMember, TeamGroupSnapshot, TeamThread, TeamThreadDetail } from '../../types/team';
import { answerParts } from './round-index.ts';
import { DISPLAY_STATE_LABEL, SUBSTATE_LABEL } from './team-display.ts';
import { summarizeThreadError } from './thread-error.ts';
import { answerStatus } from './thread-rounds.ts';

export function reviewSections(snapshot: TeamGroupSnapshot) {
  const blocked: TeamGroupMember[] = [];
  const waiting: TeamGroupMember[] = [];
  const submitted: TeamGroupMember[] = [];
  for (const member of snapshot.members) {
    if (member.state === 'blocked') blocked.push(member);
    else if (member.state === 'waiting') waiting.push(member);
    else submitted.push(member);
  }

  // Only suppress messages already explained by the visible sections.
  const { status, message, members } = snapshot;
  const redundant = status === 'pending' && (
    (message === '请先处理未完成或被阻塞的成员任务。' && (blocked.length > 0 || waiting.length > 0)) ||
    (message === '没有可集成的代码变更，可打开成员收下文字结果。' && members.length > 0 && members.every(m => m.state === 'result'))
  );
  return { blocked, waiting, submitted, message: redundant ? '' : message };
}

export function reviewMemberNote(item: TeamGroupMember, member?: TeamThread): string {
  if (item.state !== 'blocked' && item.state !== 'waiting') return '';
  if (item.reason && item.reason !== '请检查成员结果' && item.reason !== '等待任务完成') return item.reason;
  if (!member) return '成员已移除，请刷新验收信息';
  if (member.verifyStatus === 'running') return SUBSTATE_LABEL.verifying;
  if (member.internalSubstate === 'failed' && member.lastError?.trim()) {
    return summarizeThreadError(member.lastError.trim());
  }
  return SUBSTATE_LABEL[member.internalSubstate] || DISPLAY_STATE_LABEL[member.displayState] || item.reason;
}

export type ResultDecision = { kind: 'accept' } | { kind: 'return'; feedback: string };

// A submitted task may already have been accepted. Only filter the reading
// list, never the snapshot used for blockers, integration or confirmation.
export function reviewQueue(submitted: TeamGroupMember[], members: ReadonlyMap<string, TeamThread>,
  selected: string, pendingOnly: boolean) {
  const pending = submitted.filter(item => {
    const member = members.get(item.id);
    return item.state === 'result' && member?.displayState === 'ready' && member.internalSubstate !== 'accepted';
  });
  const canFilter = pending.length > 0 && pending.length < submitted.length;
  const filtered = pendingOnly && canFilter;
  const items = filtered ? pending : submitted;
  let index = items.findIndex(item => item.id === selected);
  if (index < 0 && filtered) {
    // A just-accepted item stays in the full list. Continue from its successor.
    const previous = submitted.findIndex(item => item.id === selected);
    const ids = new Set(pending.map(item => item.id));
    const next = submitted.slice(previous + 1).find(item => ids.has(item.id));
    index = next ? items.indexOf(next) : items.length - 1;
  }
  return { items, index: Math.max(0, index), canFilter, filtered, pendingCount: pending.length };
}

export function revisionRequest(feedback: string) {
  return { rework: true, content: '请按以下验收意见修改并重新提交结果。\n' + feedback.trim() };
}

// Accepting a worker changes the group signature. Once a candidate exists,
// its text results are accepted together with the integrated code.
export function canAcceptGroupResult(snapshot: TeamGroupSnapshot, item: TeamGroupMember, thread: TeamThread): boolean {
  const member = snapshot.members.find(entry => entry.id === item.id);
  return ['pending', 'available', 'stale'].includes(snapshot.status) && !snapshot.busy &&
    item.state === 'result' && !item.files.length && member?.state === 'result' && !member.files.length &&
    !!snapshot.threadId && snapshot.threadId === thread.parentThreadId && item.id === thread.id &&
    thread.kind === 'worker' && thread.groupReview !== false && !thread.groupMerged &&
    thread.displayState === 'ready' && thread.internalSubstate !== 'accepted' && !thread.worktreeId && !thread.changedFiles &&
    thread.verifyStatus !== 'running' && thread.verifyStatus !== 'failed' && thread.reviewVerdict !== 'changes_requested';
}

// An interrupted or incomplete last turn supersedes earlier answers and handoffs.
function reviewResult(detail: TeamThreadDetail) {
  const turn = detail.events.filter(event => event.kind === 'agent_turn').at(-1);
  if (!turn) return { turn, text: detail.thread.resultEnvelope?.summary?.trim() || '' };
  const text = answerParts(turn).trailingText;
  const readable = (!turn.threadId || turn.threadId === detail.thread.id) && answerStatus(turn, text) === 'answered';
  return { turn, text: readable ? text : '' };
}

export function reviewResultText(detail: TeamThreadDetail): string {
  return reviewResult(detail).text;
}

/** Recheck the specific answer shown before confirmation, including edits in place. */
export function sameGroupResult(seen: TeamThreadDetail, current: TeamThreadDetail): boolean {
  const a = seen.thread, b = current.thread;
  const before = reviewResult(seen), after = reviewResult(current);
  return a.id === b.id && a.parentThreadId === b.parentThreadId && a.workspace === b.workspace &&
    a.updatedAt === b.updatedAt && a.title === b.title && a.acceptanceCriteria === b.acceptanceCriteria &&
    a.resultEnvelope?.key === b.resultEnvelope?.key && a.resultEnvelope?.updatedAt === b.resultEnvelope?.updatedAt &&
    a.resultEnvelope?.producerThreadId === b.resultEnvelope?.producerThreadId &&
    a.resultEnvelope?.rootThreadId === b.resultEnvelope?.rootThreadId && a.resultEnvelope?.summary === b.resultEnvelope?.summary &&
    !!before.text && before.text === after.text && before.turn?.id === after.turn?.id &&
    before.turn?.createdAt === after.turn?.createdAt && before.turn?.content === after.turn?.content;
}

export function canMergeGroup(snapshot: TeamGroupSnapshot): boolean {
  return snapshot.status === 'candidate' && !!snapshot.revision && !!snapshot.evidenceId && !!snapshot.head && !!snapshot.branch &&
    !!snapshot.diff?.changed && !snapshot.diff.inspectionError && snapshot.canMerge && !snapshot.busy &&
    snapshot.diff.threadId === snapshot.threadId && snapshot.diff.revision === snapshot.revision &&
    !!snapshot.verifyCommand && snapshot.verification?.ok === true && snapshot.verifyCommand === snapshot.verification.command &&
    !snapshot.reviewPending && snapshot.review?.verdict !== 'changes_requested';
}

/** A confirmation belongs to the exact candidate and the evidence the user saw. */
export function sameConfirmation(seen: TeamGroupSnapshot, current: TeamGroupSnapshot): boolean {
  return canMergeGroup(seen) && canMergeGroup(current) && seen.threadId === current.threadId &&
    seen.evidenceId === current.evidenceId && seen.head === current.head && seen.branch === current.branch && seen.revision === current.revision &&
    seen.verification?.ranAt === current.verification?.ranAt &&
    seen.verification?.command === current.verification?.command &&
    seen.verification?.exitCode === current.verification?.exitCode &&
    seen.verification?.stdout === current.verification?.stdout && seen.verification?.stderr === current.verification?.stderr &&
    seen.review?.verdict === current.review?.verdict && seen.review?.summary === current.review?.summary &&
    seen.review?.notesCount === current.review?.notesCount;
}
