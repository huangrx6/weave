import type { Nodes, PhrasingContent, Root } from 'mdast';

// CommonMark can leave ** around quoted Chinese phrases as plain text
// when the punctuation touches a Han character outside the delimiter.
// Only repair intact pairs in literal prose. Preserve original offsets for
// the board, and never reinterpret escapes, entities or inline code.
export function quotedStrong(root: Root, source: string) {
  if (!source.includes('**')) return;
  function visit(node: Nodes) {
    if (node.type !== 'paragraph' && node.type !== 'tableCell' && node.type !== 'heading') {
      if ('children' in node) node.children.forEach(visit);
      return;
    }
    node.children = node.children.flatMap((child): PhrasingContent[] => {
      if (child.type !== 'text' || !child.value.includes('**')) return [child];
      const { value, position } = child;
      const start = position?.start;
      if (!start || start.offset == null || start.line !== position?.end.line
        || source.slice(start.offset, position.end.offset) !== value) return [child];
      const point = (i: number) => ({ line: start.line, column: start.column + i, offset: start.offset! + i });
      const text = (a: number, b: number) => ({
        type: 'text' as const, value: value.slice(a, b), position: { start: point(a), end: point(b) },
      });
      let cursor = 0;
      const result: PhrasingContent[] = [];
      for (const match of value.matchAll(/(?<!\*)\*\*([^*\n]+)\*\*(?!\*)/gu)) {
        const a = match.index, b = a + match[0].length;
        if (!/\p{Script=Han}/u.test(match[1]) || /^\s|\s$/u.test(match[1])) continue;
        if (!/\p{Script=Han}\*\*["“「『《（]/u.test(value.slice(a - 1, a + 3))
          && !/["”」』》）]\*\*\p{Script=Han}/u.test(value.slice(b - 3, b + 1))) continue;
        if (cursor < a) result.push(text(cursor, a));
        result.push({ type: 'strong', children: [text(a + 2, b - 2)], position: { start: point(a), end: point(b) } });
        cursor = b;
      }
      if (!cursor) return [child];
      if (cursor < value.length) result.push(text(cursor, value.length));
      return result;
    });
  }
  visit(root);
}
