import type { BoardRound } from './board';
import type { TeamThreadEvent, TeamReviewProgress } from '../../types/team';

export const severityLabels = { must_fix: '必改', suggestion: '建议', question: '疑问' } as const;
export type Severity = keyof typeof severityLabels;
export type ReviewFinding = {
  severity: Severity;
  filePath: string;
  location: string;
  body: string;
};

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function readFinding(value: unknown): ReviewFinding[] {
  if (!value || typeof value !== 'object') return [];
  const input = value as Record<string, unknown>;
  const body = text(input.body);
  if (!body) return [];
  const severity = input.severity === 'must_fix' || input.severity === 'question' ? input.severity : 'suggestion';
  const start = count(input.startLine);
  const end = count(input.endLine);
  const location = start ? 'L' + start + (end > start ? '–' + end : '') : '';
  const filePath = text(input.filePath).replaceAll('\\', '/').replace(/^\.\//, '');
  return [{ severity, filePath, location, body }];
}

// Older manual reviews sometimes stored prose and a (possibly truncated) JSON
// fence as the summary. Recover only a complete report, never infer approval.
function legacyReport(summary: string) {
  const fence = /^```json\s*$/im.exec(summary);
  if (!fence && !summary.startsWith('{')) return;
  const prose = fence ? summary.slice(0, fence.index).trim() : '';
  const raw = fence ? summary.slice(fence.index + fence[0].length).split(/^```\s*$/m)[0] : summary;
  try {
    const report = JSON.parse(raw);
    if (Array.isArray(report?.notes) && text(report.summary)) {
      return { summary: text(report.summary), notes: report.notes as unknown[], changes: report.verdict === 'changes_requested' };
    }
  } catch { /* Partial reports are available in the conversation. */ }
  if (fence || /^\{\s*"(verdict|summary|notes)"/.test(summary)) {
    return { summary: prose, incomplete: true };
  }
}

export function readCodeReview(event: TeamThreadEvent) {
  const p = event.payload;
  if (event.kind !== 'system_notice' || !p?.reviewVerdict) return;
  const legacy = event.content.match(/^\[AI 审查(?:\s*·\s*([^\]]+))?\]\s*[^：:]*[：:]\s*([\s\S]*)$/);
  const summary = text(p.summary) || text(legacy?.[2]) || event.content;
  const recovered = legacyReport(summary);
  const raw: unknown[] = Array.isArray(p.reviewNotes) && p.reviewNotes.length ? p.reviewNotes : recovered?.notes || [];
  const notes = raw.flatMap(readFinding).sort((a, b) => Number(b.severity === 'must_fix') - Number(a.severity === 'must_fix'));
  const mustFix = Math.max(count(p.mustFixCount), notes.filter(n => n.severity === 'must_fix').length);
  const total = Math.max(notes.length, count(p.notesCount), count(p.findingsCount), mustFix);
  const verdict = mustFix || recovered?.changes || p.reviewVerdict === 'changes_requested' ? 'changes'
    : p.reviewVerdict === 'approved' && !recovered?.incomplete ? 'approved' : 'commented';
  return {
    id: event.id, reviewId: text(p.reviewId) || event.id, createdAt: event.createdAt, reviewer: text(p.reviewerName) || text(legacy?.[1]),
    verdict, label: recovered?.incomplete ? '报告不完整' : verdict === 'changes' ? '建议修改' : verdict === 'approved' ? '审查通过' : '已批注',
    summary: recovered?.summary ?? summary, incomplete: recovered?.incomplete, notes, mustFix, total,
    fileCount: new Set(notes.map(n => n.filePath).filter(Boolean)).size,
  };
}

export type CodeReview = NonNullable<ReturnType<typeof readCodeReview>>;

// Reviews are leaves in the graph only. They never enter the conversation
// round list, branch lineage, or custom context selection.
export function reviewNodes(rounds: BoardRound[], progress?: TeamReviewProgress | null) {
  const nodes: {
    id: string; owner: string; roundNumber: number; number: number;
    report?: CodeReview; progress?: TeamReviewProgress;
  }[] = [];
  const pending = progress && !rounds.some(r => r.codeReviews?.some(report => report.reviewId === progress.reviewId))
    ? progress : null;
  const target = pending?.answerEventId ? rounds.find(r => r.turnId === pending.answerEventId ||
    r.attempts?.some(attempt => attempt.id === pending.answerEventId)) : rounds.at(-1);
  rounds.forEach((round, index) => {
    const source = { owner: round.id, roundNumber: index + 1 };
    const reports = round.codeReviews ?? [];
    reports.forEach((report, i) => nodes.push({
      ...source, id: 'review:' + report.reviewId, number: i + 1, report,
    }));
    if (pending && round === target) nodes.push({
      ...source, id: 'review:' + pending.reviewId, number: reports.length + 1, progress: pending,
    });
  });
  return nodes;
}
