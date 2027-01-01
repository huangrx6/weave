// A reader selection is tied to one specific immutable source version.
export type ReaderIdentity = { scopeKey: string; sourceId: string; versionId: string };
export type ReaderBlock = {
  blockId: string;
  /** Public plain text with LF line endings. Offsets never refer to Markdown source. */
  text: string;
  markdown?: string;
  /** Visible offsets where adjacent text came from separate source ranges. */
  selectionBreaks?: readonly number[];
  stable?: boolean;
};
export type ReaderDocument = ReaderIdentity & {
  blocks: readonly ReaderBlock[];
  question?: string;
  streaming?: boolean;
  unavailable?: boolean;
};
export type ReaderRange = { blockId: string; start: number; end: number };
export type ReaderMaterial = ReaderIdentity & {
  part: 'excerpt'; ranges: readonly ReaderRange[]; quote: string; inProgress?: boolean;
};

export function identity({ scopeKey, sourceId, versionId }: ReaderIdentity): ReaderIdentity {
  return { scopeKey, sourceId, versionId };
}

export function sourceKey(source: ReaderIdentity) {
  return JSON.stringify([source.scopeKey, source.sourceId, source.versionId]);
}

export function plain(block: ReaderBlock) {
  return block.text.replace(/\r\n?/g, '\n');
}

function boundary(text: string, at: number) {
  return Number.isSafeInteger(at) && at >= 0 && at <= text.length &&
    !(at && /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at]));
}

export function excerpt(source: ReaderDocument, ranges: readonly ReaderRange[]): ReaderMaterial | undefined {
  if (!ranges.length || source.unavailable) return;
  const blocks = new Map(source.blocks.map((block, index) => [block.blockId, { block, index }]));
  if (blocks.size !== source.blocks.length) return;
  let previous = -1, offset = 0;
  const pieces = [];
  const selected: ReaderRange[] = [];
  for (const { blockId, start, end } of ranges) {
    const entry = blocks.get(blockId);
    if (!entry || entry.index < previous || (entry.index === previous && start < offset)) return;
    if (source.streaming && !entry.block.stable) return;
    const text = plain(entry.block);
    if (!boundary(text, start) || !boundary(text, end) || start >= end) return;
    let cursor = start;
    const breaks = entry.block.selectionBreaks?.filter(at => at > start && at < end) ?? [];
    for (const at of [...breaks, end]) {
      selected.push({ blockId, start: cursor, end: at });
      pieces.push(text.slice(cursor, at));
      cursor = at;
    }
    previous = entry.index;
    offset = end;
  }
  const quote = pieces.join('\n');
  if (!quote.trim()) return;
  return { ...identity(source), part: 'excerpt', ranges: selected, quote, inProgress: source.streaming || undefined };
}

export function canResolve(source: ReaderDocument, material: ReaderMaterial) {
  if (source.unavailable || sourceKey(source) !== sourceKey(material)) return false;
  return excerpt(source, material.ranges)?.quote === material.quote;
}
