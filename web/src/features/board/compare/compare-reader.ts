import type { SourceBody, SourceRange, SourceRef } from '../space/board-contract.ts';
import { selectPassages, visiblePassages } from '../space/source-selection.ts';

export type ReaderBinding = { left?: string; right?: string; active?: 'A' | 'B' };

export function compareKey({ roomId, sourceId, versionId }: SourceRef) {
  return JSON.stringify([roomId, sourceId, versionId]);
}

/** Re-resolve keys on every update. A previous binding must never retain the old body. */
export function readerPair(sources: SourceBody[], binding: ReaderBinding = {}) {
  const choices = new Map<string, SourceBody>();
  for (const source of sources) {
    if (source.roomId !== sources[0].roomId) continue;
    const key = compareKey(source);
    if (!choices.has(key) || source.status === 'unavailable') choices.set(key, source);
  }
  const ordered = [...choices.values()];
  const left = choices.get(binding.left ?? '') ?? ordered.at(0);
  const candidates = ordered.filter(source => source !== left);
  const right = candidates.find(source => compareKey(source) === binding.right) ?? candidates.at(0);
  return { left, right, candidates, ordered, active: right && binding.active === 'B' ? 'B' as const : 'A' as const };
}

export function visibleSources({ left, right, active }: ReturnType<typeof readerPair>, narrow: boolean) {
  if (!left) return [];
  if (!right) return [left];
  return narrow ? [active === 'A' ? left : right] : [left, right];
}

export function answerPassages(source: SourceBody) {
  return visiblePassages(source).filter(block => block.role !== 'question');
}

// The read-only editor and the board both count UTF-16 offsets after LF normalization.
// One display newline separates passages and never contributes to a source range.
export function readerRanges(source: SourceBody, start: number, end: number, passages = answerPassages(source)) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) return;
  let cursor = 0;
  const offsets: [number, number][] = passages.map(({ text }) => {
    const within = (offset: number) => Math.max(0, Math.min(text.length, offset - cursor));
    const pair: [number, number] = [within(start), within(end)];
    cursor += text.length + 1;
    return pair;
  });
  if (end <= cursor - 1) return selectPassages(source, passages, offsets)?.ranges;
}

/** Don't widen disjoint historical selections or search for the first occurrence of a quote. */
export function readerOffsets(source: SourceBody, ranges: SourceRange[], passages = answerPassages(source)) {
  let cursor = 0, start = -1, end = -1;
  const first = ranges[0], last = ranges.at(-1);
  for (const block of passages) {
    const limit = block.offset + block.text.length;
    if (block.id === first?.blockId && first.start >= block.offset && first.start < limit) {
      start = cursor + first.start - block.offset;
    }
    if (block.id === last?.blockId && last.end > block.offset && last.end <= limit) {
      end = cursor + last.end - block.offset;
    }
    cursor += block.text.length + 1;
  }
  const actual = readerRanges(source, start, end, passages);
  if (actual?.length === ranges.length && actual.every((range, i) => range.blockId === ranges[i].blockId &&
      range.start === ranges[i].start && range.end === ranges[i].end)) return { start, end };
}
