import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Nodes } from 'mdast';
import type { SourceBody } from './board-contract.ts';

type Passage = SourceBody['blocks'][number] & { offset: number };
type Span = { start: number; end: number; offset: number };
type Section = Passage & { markdown?: string; spans?: Span[] };
const parser = unified().use(remarkParse).use(remarkGfm);

// The owner indexes the public message as one block. Keep an exact mapping
// from rendered text back to source offsets, not a search for selected words.
// Formatting delimiters and link destinations never become implicit material.
export function readerSections(passage: Passage): Section[] {
  const { text, offset } = passage;
  if (passage.role !== 'answer' || !/[\n#*_~\x60\[|>]/.test(text)) return [passage];
  const tree = parser.parse(text);
  // Preserve a document's cross-block link definitions in the same renderer.
  if (tree.children.some(node => node.type === 'definition' || node.type === 'footnoteDefinition')) {
    return [{ ...passage, markdown: text }];
  }
  if (!tree.children.length) return [passage];
  return tree.children.map(node => {
    const start = node.position!.start.offset!, end = node.position!.end.offset!;
    const markdown = text.slice(start, end);
    const spans: Span[] = [];
    let visible = '';
    function collect(part: Nodes) {
      if ('children' in part) return part.children.forEach(collect);
      if (part.type !== 'text' && part.type !== 'inlineCode' && part.type !== 'code') return;
      const from = part.position?.start.offset;
      if (from === undefined || !part.value) return;
      let index = from;
      if (part.type === 'inlineCode') index += text.slice(from).match(/^\x60+/)?.[0].length ?? 0;
      if (part.type === 'code') index = text.indexOf('\n', from) + 1;
      if (index < from || text.slice(index, index + part.value.length) !== part.value) return;
      const last = spans.at(-1);
      if (last && last.offset + last.end - last.start === offset + index) last.end += part.value.length;
      else spans.push({ start: visible.length, end: visible.length + part.value.length, offset: offset + index });
      visible += part.value;
    }
    collect(node);
    // Unsupported transformed text is still readable. Selection requires
    // the complete rendered text to match the projection in selection.ts.
    return { ...passage, offset: offset + start, text: visible || markdown, markdown, spans };
  });
}
