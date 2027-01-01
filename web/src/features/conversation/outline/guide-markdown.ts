import type { Nodes } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { quotedStrong } from '../../../shared/markdown/markdown-quoted-strong.ts';
import { publicGuideText } from './guide-text.ts';

const parser = unified().use(remarkParse).use(remarkGfm);

// Match MarkdownRenderer's visible inline text. Keep code literal, keep link
// labels, and never treat the link target or a definition as message prose.
export function guideMarkdownText(source: string) {
  if (!/[\\*_\x60~\[<&]|^[ \t]*(?:[#>|+-]|\d+[.)])/mu.test(source)) return source;
  const parts: string[] = [];
  function visit(node: Nodes) {
    if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') parts.push(node.value);
    else if (node.type === 'break') parts.push('\n');
    else if ('children' in node) node.children.forEach(visit);
    if (['paragraph', 'heading', 'code', 'tableCell'].includes(node.type)) parts.push('\n');
  }
  try {
    const root = parser.parse(source);
    quotedStrong(root, source);
    visit(root);
  } catch {
    // A malformed answer should not prevent searching the other turns.
    return '';
  }
  return publicGuideText(parts.join('').trim());
}
