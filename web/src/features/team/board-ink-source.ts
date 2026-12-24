import { inkReader, type InkSheet } from 'weave-cast';

export type Drawing = InkSheet & {
  sections?: Map<number, string>;
  groups?: Map<number, string>;
};

// A final closed label with no following endpoint is a caption on the
// completed pair. Never reinterpret text within an existing note or label.
function caption(line: string) {
  const suffix = /\s+(?:→|--?>)\s*\|([^|]+)\|\s*$/u.exec(line);
  if (!suffix || !suffix[1].trim()) return line;
  const pair = line.slice(0, suffix.index);
  if (!/^(?:[^:：|→]+)(?:→|--?>)[^:：|→]+$/u.test(pair)) return line;
  return pair + '：' + suffix[1];
}

// A model can include a flowchart header inside a weave fence. Keep
// section titles out of the graph topology and the original source intact.
// Unsupported forms remain visible as unparsed lines, never executable.
export function readDrawing(body: string, read = inkReader()): Drawing | undefined {
  if (body.length > 12000) return;
  const sheet = read(body.split('\n').map(caption).join('\n'));
  if (!sheet || !/^(?:flowchart|graph)\s+(?:LR|TD|TB)$/u.test(sheet.rows[0]?.text ?? '')) return sheet;
  const sections = new Map<number, string>([[0, '']]);
  const groups = new Map<number, string>();
  const stack: string[] = [];
  for (const row of sheet.rows.slice(1)) {
    if (row.point) {
      if (stack.length) groups.set(row.index, stack.join(' / '));
    } else if (row.text === 'end' && stack.length) {
      stack.pop();
      sections.set(row.index, '');
    } else {
      const group = /^subgraph\s+(?:[\p{L}\p{N}_-]+\s*\[\s*"?([^"\[\]]+)"?\s*\]|([^\[\]]+))$/u.exec(row.text);
      const name = (group?.[1] || group?.[2])?.trim();
      if (!name) continue;
      stack.push(name);
      sections.set(row.index, name);
    }
  }
  return { ...sheet, sections, groups };
}

// A separate entrance to a joint outcome may be deliberate. Expose it
// for review instead of silently imposing a prerequisite or deleting it.
export function alternativeEntrances(sheet: InkSheet) {
  const joint = new Set(sheet.rows.filter(row => (row.inputs?.length ?? 0) > 1).map(row => row.point?.id));
  return [...new Set(sheet.rows.flatMap(row => row.point && joint.has(row.point.id) &&
    row.inputs?.length === 1 && !row.inputs[0].returns ? [row.point.name] : []))];
}
