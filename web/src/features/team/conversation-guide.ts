import type { TeamThread, TeamThreadDetail, TeamThreadEvent } from '../../types/team.ts';
import {
  guideExcerpt, guideQuestion, publicGuideText, type GuideAnchor, type GuideField, type GuideRow, type GuideTarget,
} from '../conversation/outline/guide-model.ts';
import type { TeamParticipants } from './member-identity.ts';
import { roundSummary } from './round-index.ts';
import { assignmentInput, roomAssignmentInput } from './thread-input.ts';
import { roomBatchNumbers } from './room-batches.ts';
import { projectRounds } from './thread-rounds.ts';
import { threadSources } from './thread-sources.ts';

type Transcript = ReturnType<typeof projectRounds>;
type Round = Transcript['rounds'][number];
type Options = Pick<TeamThreadDetail, 'thread' | 'events' | 'roomBoard'> & {
  cwd: string;
  member?: boolean;
  people?: TeamParticipants;
  transcript?: Transcript;
  /** Only narrows the default reading path. Pass authorised events in events. */
  visibleEvents?: readonly TeamThreadEvent[];
};

export function teamGuideScope(thread: Pick<TeamThread, 'id' | 'workspace'>) {
  return JSON.stringify(['team', thread.workspace, thread.id]);
}

export const threadGuideAnchor: GuideAnchor = (feed, id) =>
  feed.querySelector<HTMLElement>('#' + CSS.escape('turn-' + id)) ??
  feed.querySelector<HTMLElement>('#' + CSS.escape('turn-error-' + id));
export const memberGuideAnchor: GuideAnchor = (feed, id) =>
  feed.querySelector<HTMLElement>('#' + CSS.escape('member-answer-' + id) + ', [data-message-id="' + CSS.escape(id) + '"]');

/** visitRound only changes the reading path. Never call pickBranch for a search result. */
export function guideVisitArgs(target: GuideTarget): [string, string?, string?] {
  const section = target.field === 'task' ? '.turn-todo-card'
    : target.field === 'file' ? '.thread-turn-changes' : undefined;
  return [target.eventId, section ? undefined : target.range?.text, section];
}

// A fork keeps its original chronological number, even when just that path is visible.
function branchNames(rounds: Round[]) {
  const labels = new Map<string, string>();
  const continued = new Set<string | undefined>();
  for (const [i, round] of rounds.entries()) {
    const parent = round.parentId;
    const label = continued.has(parent) ? '支路 #' + (i + 1) : parent && labels.get(parent);
    if (label) labels.set(round.id, label);
    continued.add(parent);
  }
  return labels;
}

function attachmentNames(round: Round, cwd: string) {
  const names = new Map<string, string[]>();
  for (const source of threadSources({ rounds: [round], byId: new Map(), leading: [] }, cwd)) {
    if (source.kind === 'quote') continue;
    const list = names.get(source.eventId) ?? [];
    list.push(source.label);
    names.set(source.eventId, list);
  }
  return names;
}

type Assignment = { text: string; origin: string };

function projectRow(round: Round, number: number, options: Options, assignment?: Assignment, taskTitle?: string): GuideRow {
  const { cwd, member, thread } = options;
  const fields: GuideField[] = [];
  const prompts = round.events.filter(e => e.kind === 'user_message');
  const attachments = prompts.some(e => !e.content.trim()) ? attachmentNames(round, cwd) : undefined;
  for (const event of prompts) {
    const prompt = event === prompts[0] && assignment ? assignment.text : event.content;
    const text = guideQuestion(prompt) || publicGuideText(attachments?.get(event.id)?.join('、') || '附件提问');
    fields.push({ kind: 'question', eventId: event.id, text });
  }

  const latest = roundSummary(round, cwd);
  const answers = round.events.filter(e => e.kind === 'agent_turn');
  // Older workers may have received only assignment metadata. The first reply
  // is their stable anchor, never a fabricated user event or a turn number.
  if (!prompts.length && assignment && answers.length) {
    fields.push({ kind: 'question', eventId: answers[0].id, text: guideQuestion(assignment.text) });
  }
  const question = fields.map(f => f.text).join('\n') ||
    (answers[0]?.payload.trigger === 'room_summary' ? '本轮汇总' : '本轮回答');
  let excerpt = '';
  for (const event of answers) {
    // Retries own their own public body, tasks and edits. Never attach a
    // previous attempt's hit to the current (possibly live) answer.
    const summary = event.id === round.turnId ? latest : roundSummary({ ...round, turnId: event.id }, cwd);
    const data = event.payload;
    const diagnostic = thread.internalSubstate === 'failed' && thread.lastError?.trim() === summary.answer.trim();
    const hidden = data.hasAnswer === false || diagnostic || (data.error && (!member || data.hasAnswer !== true)) ||
      (!member && (data.stopped || data.interrupted) && data.hasAnswer !== true);
    const text = hidden ? '' : publicGuideText(summary.answer);
    if (event.id === round.turnId) excerpt = guideExcerpt(text);
    fields.push({ kind: 'answer', eventId: event.id, text });
    for (const task of summary.tasks) {
      const subject = publicGuideText(task.subject);
      fields.push({ kind: 'task', eventId: event.id, text: subject });
    }
    for (const path of summary.files) fields.push({ kind: 'file', eventId: event.id, text: publicGuideText(path) });
  }
  // CollaborationPane also displays the assigned task in the answer header.
  // It is a room task, not a Durable todo, so it has no numeric todo id.
  const heading = taskTitle && publicGuideText(taskTitle);
  if (heading && round.turnId) fields.push({ kind: 'task', eventId: round.turnId, text: heading });
  const status = !latest.pending && round.status === 'submitted' ? '等待回复'
    : !latest.pending && round.status === 'answered' && !excerpt ? '无正文' : latest.status;
  // Match only the public fields. A second filter on raw Markdown would
  // exclude phrases crossing bold text, inline code or a link label.
  return {
    id: round.id, number, timestamp: round.events[0]?.createdAt, question, excerpt, status,
    origin: assignment && publicGuideText(assignment.origin), fields,
  };
}

type Snapshot = { events: TeamThreadEvent[]; assignment?: Assignment; taskTitle?: string; row: GuideRow };

// A stale host projection must not resurrect deleted events or expose a
// same-named teammate's text. Stream patches replace individual objects.
function currentTranscript(events: TeamThreadEvent[], transcript?: Transcript) {
  if (transcript) {
    const current = new Set(events);
    const { leading, rounds } = transcript;
    if (leading.length + rounds.reduce((n, r) => n + r.events.length, 0) === events.length &&
      leading.every(e => current.has(e)) && rounds.every(r => r.events.every(e => current.has(e)))) return transcript;
  }
  return projectRounds(events);
}

/** One projector per feed. Stream patches preserve unaffected event objects.
 * Only the current snapshot is retained, including when a turn disappears. */
export function createTeamGuide() {
  let scope = '';
  let previous = new Map<string, Snapshot>();
  return (options: Options): GuideRow[] => {
    const { thread, cwd, member, roomBoard, visibleEvents, people = new Map() } = options;
    const key = JSON.stringify([teamGuideScope(thread), cwd, member, thread.internalSubstate === 'failed' && thread.lastError]);
    if (key !== scope) previous.clear();
    scope = key;
    const events = options.events.filter(e => e.threadId === thread.id);
    const visible = visibleEvents && new Set(visibleEvents.filter(e => e.threadId === thread.id).map(e => e.id));
    const { rounds } = currentTranscript(events, options.transcript);
    const labels = branchNames(rounds);
    const batches = roomBatchNumbers(roomBoard?.tasks);
    const tasks = new Map(roomBoard?.tasks.filter(t => t.memberId === thread.id).map(t => [t.id, t]));
    const legacy = thread.kind === 'worker' && assignmentInput(thread, events[0]);
    const next = new Map<string, Snapshot>();
    const rows = rounds.map((round, index) => {
      const first = round.events[0];
      const dispatch = roomAssignmentInput(thread, first, people);
      let assignment: Assignment | undefined;
      if (dispatch) {
        const task = tasks.get(first.payload.roomTaskId as string);
        const batch = task && batches.get(task.planId);
        assignment = { text: dispatch.text, origin: dispatch.sender.name + (batch ? ' · 第 ' + batch + ' 批' : '') };
      } else if (!index && legacy && (legacy.messageId === first.id || first.kind === 'agent_turn')) {
        assignment = { text: legacy.text, origin: people.get(thread.parentThreadId)?.name ?? '项目经理' };
      }
      const cached = previous.get(round.id);
      const taskId = member && tasks.size ? round.events.find(e => e.id === round.turnId)?.payload.roomTaskId : undefined;
      const taskTitle = typeof taskId === 'string' ? tasks.get(taskId)?.title : undefined;
      const branch = labels.size ? labels.get(round.id) ?? '主线' : undefined;
      const inScope = !visible || round.events.some(e =>
        (e.kind === 'user_message' || e.kind === 'agent_turn') && visible.has(e.id));
      const unchanged = cached && cached.row.number === index + 1 && cached.taskTitle === taskTitle &&
        cached.assignment?.text === assignment?.text && cached.assignment?.origin === assignment?.origin &&
        cached.events.length === round.events.length && cached.events.every((e, i) => e === round.events[i]);
      let row = unchanged ? cached.row : projectRow(round, index + 1, options, assignment, taskTitle);
      if (row.inScope !== inScope || row.branch !== branch) row = { ...row, branch, inScope };
      next.set(round.id, { events: round.events, assignment, taskTitle, row });
      return row;
    });
    previous = next;
    return rows;
  };
}
