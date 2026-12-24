import type { TeamThreadEvent } from '../../types/team.ts';
import { stripMarkdownPreview } from '../../shared/markdown/markdown-preview.ts';
import { readableComposerReferences } from '../conversation/composer/references.ts';
import { partitionRoomTraceSteps, type RoomTraceStep } from './room-trace-text.ts';
import { pendingDecisionLabel, type projectRounds } from './thread-rounds.ts';
import { todoDetailsFromPayload } from './thread-todo.ts';
import { turnFileChanges } from './thread-turn-changes.ts';

type Transcript = ReturnType<typeof projectRounds>;
type Round = Transcript['rounds'][number];

export const statusNames = {
  submitted: '已提交', running: '进行中', answered: '已回答', stopped: '已停止',
  interrupted: '已中断', failed: '失败', empty: '无正文',
};

// The reader, overview and context picker must agree on the public answer.
// Never search tool output, intermediate steps, or raw reasoning.
export function answerParts(event: TeamThreadEvent) {
  const { steps, streaming, finalContent, error, stopped, interrupted } = event.payload ?? {};
  const raw = Array.isArray(steps) ? steps as RoomTraceStep[] : undefined;
  const parts = partitionRoomTraceSteps(raw, event.content, { settled: !streaming, finalContent });
  // Older snapshots can have clipped text steps. Sanitize their complete body
  // through the same parser instead of exposing an unfiltered fallback.
  if (typeof finalContent !== 'string' && (error || stopped || interrupted ||
    (!streaming && raw?.some(s => s.kind === 'text' && !s.id)))) {
    parts.trailingText = partitionRoomTraceSteps(undefined, event.content, { settled: !streaming }).trailingText;
  }
  return parts;
}

export function roundTitle(prompt: string) {
  return stripMarkdownPreview(readableComposerReferences(prompt), 140) || (prompt.trim() ? '代码片段' : '附件提问');
}

export function roundSummary(round: Round, cwd: string) {
  const event = round.events.find(ev => ev.id === round.turnId);
  const question = readableComposerReferences(round.prompt);
  const answer = event ? answerParts(event).trailingText : '';
  const files = event ? turnFileChanges(event, cwd).map(file => file.path) : [];
  const tasks = (todoDetailsFromPayload(event?.payload?.todos)?.tasks ?? []).filter(t => t.status !== 'deleted');
  const pending = round.events.find(pendingDecisionLabel);
  const status = pending ? pendingDecisionLabel(pending) : statusNames[round.status];
  const preview = stripMarkdownPreview(answer, 180) || (answer.trim() ? '代码片段' : '');
  return {
    question, title: roundTitle(round.prompt), answer, preview, files, tasks,
    done: tasks.filter(t => t.status === 'completed').length,
    pending, status, tone: pending ? 'waiting' : round.status,
  };
}

export type RoundSummary = ReturnType<typeof roundSummary>;

// Keep numbers chronological even when looking across branches or filtering.
export function matchRound(entry: RoundSummary, number: number, query: string) {
  const term = query.trim().toLowerCase();
  const match = (value: string) => value.toLowerCase().includes(term);
  if (!term || term === '#' + number) return { source: 'question', detail: entry.preview };
  if (/^#\d+$/.test(term)) return null;
  const file = entry.files.find(match);
  if (file) return { source: 'file', detail: file };
  const task = entry.tasks.find(t => match(t.subject));
  if (task) return { source: 'task', detail: task.subject };
  if (match(entry.question)) return { source: 'question', detail: entry.preview };
  const at = entry.answer.toLowerCase().indexOf(term);
  if (at < 0) return null;
  const start = Math.max(0, at - 12);
  const detail = entry.answer.slice(start, at + term.length + 75).replace(/\s+/g, ' ').trim();
  return { source: 'answer', detail: (start ? '…' : '') + detail };
}

// Compact a long history without implying adjacent chips are parent/child.
export function contextNumbers(transcript: Transcript, ids: readonly string[]) {
  const numbers = new Map(transcript.rounds.map((round, i) => [round.turnId, i + 1]));
  return ids.flatMap(id => {
    const number = numbers.get(id);
    return number ? [number] : [];
  });
}
