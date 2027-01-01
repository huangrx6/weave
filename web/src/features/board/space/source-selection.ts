import type { SourceBody, SourceRange, SourceSummary } from './board-contract.ts';

type Passage = SourceBody['blocks'][number] & { offset: number };

function validOffset(text: string, index: number) {
  return Number.isInteger(index) && index >= 0 && index <= text.length &&
    !(index > 0 && text.codePointAt(index - 1)! > 0xffff);
}

// Clients return the public blocks of one immutable version. Even when reading
// an excerpt of an excerpt, retain offsets into those original blocks.
export function visiblePassages(body: SourceBody): Passage[] {
  if (body.status === 'unavailable') return [];
  const blocks = body.blocks.map(block => ({ ...block, text: block.text.replace(/\r\n?/g, '\n'), offset: 0 }));
  const positions = new Map(blocks.map(({ id }, index) => [id, index]));
  if (positions.size !== blocks.length) return [];
  if (!body.ranges) {
    if (body.part === 'excerpt') return [];
    return body.part === 'answer' || body.part === 'question'
      ? blocks.filter(block => block.role === body.part) : blocks;
  }
  const passages: Passage[] = [];
  let last = -1, previousEnd = 0;
  for (const { blockId, start, end } of body.ranges) {
    const index = positions.get(blockId);
    if (index === undefined || index < last || (index === last && start < previousEnd)) return [];
    const block = blocks[index];
    if (!validOffset(block.text, start) || !validOffset(block.text, end) || start >= end) return [];
    passages.push({ ...block, text: block.text.slice(start, end), offset: start });
    last = index;
    previousEnd = end;
  }
  return passages;
}

export function sourceSummary({ blocks, references, ...summary }: SourceBody): SourceSummary {
  return summary;
}

export function selectPassages(body: SourceBody, passages: Passage[], offsets: [number, number][]): SourceSummary | null {
  if (body.status !== 'complete' || passages.length !== offsets.length) return null;
  const ranges: SourceRange[] = [];
  const parts: string[] = [];
  for (const [i, { id, text, offset }] of passages.entries()) {
    const [start, end] = offsets[i];
    if (start === end) continue;
    if (!validOffset(text, start) || !validOffset(text, end) || start > end) return null;
    ranges.push({ blockId: id, start: start + offset, end: end + offset });
    parts.push(text.slice(start, end));
  }
  const selected = parts.join('\n');
  if (!selected.trim()) return null;
  const { part, ...summary } = sourceSummary(body);
  return { ...summary, ranges, excerpt: Array.from(selected.slice(0, 241)).slice(0, 120).join('') };
}
