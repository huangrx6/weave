import { guideMarkdownText } from './guide-markdown.ts';
export { guideQuestion, publicGuideText } from './guide-text.ts';

export type GuideKind = 'question' | 'answer' | 'file' | 'task';
export type GuideSpeaker = { id: string; name: string };
export type GuideField = { kind: GuideKind; eventId: string; text: string; speaker?: GuideSpeaker };
export type GuideRow = {
  id: string;
  number: number;
  timestamp?: number;
  question: string;
  excerpt: string;
  status: string;
  origin?: string;
  branch?: string;
  inScope?: boolean;
  /** Only public, already projected text. The first event is the rail target. */
  fields: readonly GuideField[];
};
export type GuideTarget = {
  scopeKey: string;
  rowId: string;
  eventId: string;
  field: GuideKind;
  /** A single answer can have several tasks or files matching the same term. */
  label?: string;
  /** Offsets in the same visible projection used when matching the field. */
  range?: { start: number; end: number; text: string };
};
export type GuideAnchor = (feed: HTMLElement, eventId: string) => HTMLElement | null;
export type GuideLocateResult = 'located' | 'missing' | 'failed';

function plainExcerpt(text: string) {
  const plain = text.replace(/\s+/g, ' ').trim();
  return plain.length > 140 ? plain.slice(0, 140).trimEnd() + '…' : plain;
}

export function guideExcerpt(text: string): string {
  return plainExcerpt(text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+|^>\s?|^```\w*|\*\*|__|`/gm, ''));
}

// Parsing runs only on demand. Streaming replaces the edited field while
// stable fields keep their projection for future lookups.
const projected = new WeakMap<GuideField, string>();
export function guideFieldText(field: GuideField) {
  if (field.kind !== 'answer') return field.text;
  const cached = projected.get(field);
  if (cached !== undefined) return cached;
  const text = guideMarkdownText(field.text);
  projected.set(field, text);
  return text;
}

function fieldLabel(field: GuideField) {
  return field.kind === 'file' || field.kind === 'task' ? field.text : undefined;
}

export function guideTarget(scopeKey: string, result: { row: GuideRow; field: GuideField; range?: GuideTarget['range'] }): GuideTarget {
  const { row, field, range } = result;
  return { scopeKey, rowId: row.id, eventId: field.eventId, field: field.kind, range, label: fieldLabel(field) };
}

export function hasGuideTarget(rows: readonly GuideRow[], target: GuideTarget) {
  const { rowId, eventId, field, range } = target;
  return rows.find(row => row.id === rowId)?.fields.some(entry =>
    entry.kind === field && entry.eventId === eventId &&
    (target.label === undefined || entry.text === target.label) &&
    (!range || guideFieldText(entry).slice(range.start, range.end) === range.text)) ?? false;
}
