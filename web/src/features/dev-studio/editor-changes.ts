import type { TeamThreadDiffFile } from '../../types/team';
import { splitUnifiedPatchByFile } from '../team/team-display.ts';

export const INITIAL_CHANGE_COUNT = 5;

export function patchesByPath(patch: string) {
  const result = new Map<string, string>();
  for (const chunk of patch.split(/(?=^diff --git )/m)) {
    if (!chunk.startsWith('diff --git ')) continue;
    // Git leaves spaces unquoted in many unified diff headers. Decode each
    // chunk separately so two paths sharing a first word cannot collide.
    const header = chunk.slice(0, chunk.indexOf('\n@@ '));
    const path = header.match(/^\+\+\+ b\/([^\t\r\n]+)/m)?.[1]
      ?? header.match(/^--- a\/([^\t\r\n]+)/m)?.[1]
      ?? Object.keys(splitUnifiedPatchByFile(chunk))[0];
    if (path) result.set(path, chunk);
  }
  return result;
}

export function changeStats(file: TeamThreadDiffFile, patch = '') {
  if (file.added || file.removed) return { added: file.added, removed: file.removed };
  const at = patch.search(/^@@ /m);
  if (at < 0) return;
  const hunks = patch.slice(at);
  return { added: hunks.match(/^\+/gm)?.length ?? 0, removed: hunks.match(/^-/gm)?.length ?? 0 };
}

type Change = { start: number; end: number };

// A line number alone does not establish identity. Only a complete, unique
// post-image (including unchanged context) is safe to use as an anchor.
export function verifiedChanges(patch: string, text: string): Change[] {
  if (!patch || !text) return [];
  const current = '\n' + text.replace(/\r\n/g, '\n') + '\n';
  const changes: Change[] = [];
  const hunks = patch.split(/^@@ /m).slice(1);
  let previousOffset = 0, previousLine = 1;
  for (const hunk of hunks.slice(0, 128)) {
    const [header, ...rows] = hunk.split(/\r?\n/);
    const match = header.match(/^-\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (!match) continue;
    const after = rows.filter(row => row[0] === ' ' || row[0] === '+');
    if (!after.length || after.length !== Number(match[2] ?? 1)) continue;
    const block = '\n' + after.map(row => row.slice(1)).join('\n') + '\n';
    const at = current.indexOf(block);
    if (at < 0 || current.indexOf(block, at + 1) >= 0) continue;
    if (at < previousOffset) { previousOffset = 0; previousLine = 1; }
    for (let i = previousOffset + 1; i <= at; i++) if (current[i] === '\n') previousLine++;
    const start = previousLine;
    previousOffset = at;
    after.forEach((row, index) => {
      if (row[0] !== '+') return;
      const line = start + index;
      const prev = changes.at(-1);
      if (prev?.end === line - 1) prev.end = line;
      else changes.push({ start: line, end: line });
    });
  }
  return changes;
}
