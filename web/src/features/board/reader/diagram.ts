import type { BoardExplanation, SourceRef } from '../space/board-contract.ts';
import { materialKey, toRef } from '../space/materials.ts';

export function diagramAnchor(source: SourceRef) {
  const ref = toRef(source);
  if (!ref.ranges && !ref.part) ref.part = 'answer';
  return ref;
}

type Versions = { latest?: BoardExplanation; complete?: BoardExplanation; previous?: BoardExplanation };
// A snapshot is immutable. Build the index once per update, even on large boards.
const indexes = new WeakMap<BoardExplanation[], Map<string, Versions>>();
export function diagramVersions(rows: BoardExplanation[], source: SourceRef): Versions {
  let index = indexes.get(rows);
  if (!index) {
    index = new Map();
    for (const row of rows) {
      if (row.mode !== 'iui' || row.state === 'unavailable' || row.roomId !== row.anchor.roomId ||
          row.roomId !== row.source.roomId || row.versionId !== row.source.versionId) continue;
      const key = materialKey(row.anchor);
      const versions = index.get(key) ?? {};
      if (row.latest) versions.latest = row;
      if (row.state === 'complete') {
        versions.previous = versions.complete;
        versions.complete = row;
      }
      index.set(key, versions);
    }
    indexes.set(rows, index);
  }
  return index.get(materialKey(diagramAnchor(source))) ?? {};
}

// Some providers wrap the entire answer even with an explicit no-fence instruction.
export function diagramMarkup(raw: string) {
  return raw.trimStart().replace(/^```(?:iui|mdx|xml|html|jsx|markdown)?\s*\n/i, '').replace(/\n?```\s*$/, '');
}
