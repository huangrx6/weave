import { visibleTextNodes } from '../../../shared/markdown/visible-text.ts';
import { excerpt, plain, sourceKey, type ReaderDocument, type ReaderRange } from './material.ts';

const blockSelector = '[data-reader-block]';

function checkedNodes(block: HTMLElement, source: ReaderDocument) {
  const item = source.blocks.find(b => b.blockId === block.dataset.readerBlock);
  if (!item) return;
  const nodes = visibleTextNodes(block);
  const rendered = nodes.map(node => node.data).join('');
  const expected = plain(item);
  // A Markdown code fence adds a trailing newline. Never search by snippet:
  // repeated prose, lazy fallbacks or a changed file could select another passage.
  if (rendered === expected || (block.querySelector('pre') && rendered === expected + '\n')) {
    return { nodes, length: expected.length };
  }
}

function offsets(nodes: Text[], range: Range, length: number) {
  let cursor = 0, start = -1, end = -1;
  for (const node of nodes) {
    if (range.intersectsNode(node)) {
      if (start === -1) start = cursor + (node === range.startContainer ? range.startOffset : 0);
      end = cursor + (node === range.endContainer ? range.endOffset : node.length);
    }
    cursor += node.length;
  }
  return { start, end: Math.min(end, length) };
}

export function readSelection(root: HTMLElement, source: ReaderDocument, range: Range) {
  if (range.collapsed || !root.contains(range.commonAncestorContainer)) return;
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(blockSelector)).filter(block => range.intersectsNode(block));
  if (!blocks.length) return;
  const key = sourceKey(source);
  if (source.unavailable || blocks.some(block => block.dataset.readerSource !== key) ||
      !blocks[0].contains(range.startContainer) || !blocks.at(-1)!.contains(range.endContainer)) return;
  const ranges: ReaderRange[] = [];
  for (const block of blocks) {
    const data = checkedNodes(block, source);
    if (!data) return;
    const { start, end } = offsets(data.nodes, range, data.length);
    if (end > start) ranges.push({ blockId: block.dataset.readerBlock!, start, end });
  }
  return excerpt(source, ranges);
}
