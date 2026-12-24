import type { Code, ListItem, Nodes, Paragraph, RootContent } from 'mdast';
import { questionMap } from './board-question.ts';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { quotedStrong } from '../../shared/markdown/markdown-quoted-strong.ts';
import { protectMarkdownMath } from '../../shared/markdown/markdown-math.ts';
import { isAbsoluteFileToken, pathToken } from '../../shared/files/file-path-links.ts';

const markdown = unified().use(remarkParse).use(remarkGfm).freeze();

// Some providers omit the fence language. Only infer a drawing when
// the very first row already contains an explicit identity and an ink
// arrow. Never promote an existing paragraph because of a later row.
export function inkBlock(block: Code) {
  if (block.meta) return false;
  if (block.lang) return block.lang.toLowerCase() === 'weave';
  const line = block.value.trimStart().split('\n', 1)[0];
  return line.length <= 360 && /\s[→↔]\s/u.test(line) &&
    /(?:^|[→↔+＋]\s*)(?:[\p{L}\p{N}][\p{L}\p{N}\p{M}_-]{0,15}[ \t]+)?[\p{L}\p{N}][\p{L}\p{N}\p{M}_-]{0,15}\[[^\[\]]{1,48}\](?=\s*(?:[→↔+＋:：]|$))/u.test(line);
}

export function markdownBlocks(source: string) {
  const tree = markdown.parse(source);
  quotedStrong(tree, source);
  return tree.children;
}

// A named step or topic can grow one level of supporting bullets.
// Keep those bullets with their parent and in their original order.
export function stepNotes(row: ListItem) {
  const [title, list] = row.children;
  if (row.children.length !== 2 || title?.type !== 'paragraph' || title.children[0]?.type !== 'strong'
    || list?.type !== 'list' || list.ordered || list.children.length > 8) return;
  const notes: Paragraph[] = [];
  for (const item of list.children) {
    const p = item.children[0];
    if (item.checked != null || item.children.length !== 1 || p?.type !== 'paragraph'
      || !p.children.every(n => n.type === 'text' || n.type === 'inlineCode' ||
        (n.type === 'strong' || n.type === 'emphasis') && n.children.every(c => c.type === 'text'))
      || /[<>\n]|撤回|作废|更正|勘误|修正|假设|举例|示例/u.test(visibleText(p))) return;
    notes.push(p);
  }
  return notes.length ? notes : undefined;
}

// Use the same delimiter and code-span rules as MarkdownRenderer. Reading
// the parsed text would already have lost the backslashes in some formulas.
export function containsMath(node: RootContent, source: string) {
  const raw = source.slice(node.position!.start.offset!, node.position!.end.offset!);
  return protectMarkdownMath(raw) !== raw;
}

export function visibleText(node: Nodes): string {
  if ('children' in node) return node.children.map(visibleText).join('');
  if ('alt' in node) return node.alt || '';
  return 'value' in node ? node.value : '';
}

export function boardTurnTitle(source: string) {
  const firstLine = source.trimStart().split('\n', 1)[0];
  if (/^#{1,6}\s/.test(firstLine)) {
    const heading = markdown.parse(firstLine).children[0];
    if (heading) return visibleText(heading).trim() || firstLine;
  }
  return source.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`\n]+)`/g, '$1').replace(/\s+/g, ' ').trim();
}

// Slice only between top-level Markdown text boundaries. Question marks in
// samples, quotes, links and table cells do not identify the user's request.
function questionExcerpt(source: string, blocks: RootContent[]) {
  let question: string | undefined;
  for (const block of blocks) {
    if (block.type === 'definition' || block.type === 'footnoteDefinition') return;
    if (block.type !== 'paragraph') continue;
    let start = block.position!.start.offset!;
    for (const part of block.children) {
      if (part.type === 'break') start = part.position!.end.offset!;
      if (part.type === 'strong' || part.type === 'emphasis') {
        const text = visibleText(part);
        if (/[？?]/.test(text)) {
          if (question || !/^[^？?。！\n]+[？?]$/u.test(text)) return;
          const end = part.position!.end.offset!;
          question = source.slice(start, end).trim();
          start = end;
        }
      }
      if (part.type !== 'text') continue;
      const offset = part.position!.start.offset!;
      const raw = source.slice(offset, part.position!.end.offset);
      for (const mark of raw.matchAll(/[。！？\n]|[.?!](?=\s|$)/gu)) {
        const end = offset + mark.index + 1;
        if (mark[0] === '？' || mark[0] === '?') {
          const candidate = source.slice(start, end).trim();
          if (question || candidate.length === 1 || /[”’」』）)*_]/.test(source[end] || '')) return;
          question = candidate;
        }
        start = end;
      }
    }
  }
  return question === source.trim() ? undefined : question;
}

// Preserve the complete source for disclosure and exact table matching.
export function frameMarkdown(source: string) {
  const blocks = markdown.parse(source).children;
  const question = questionExcerpt(source, blocks);
  const map = questionMap(blocks.flatMap(block => {
    if (block.type !== 'paragraph' && block.type !== 'heading') return [];
    // An inline identifier can name an endpoint. Code samples, quoted
    // examples, table rows and link destinations cannot assert relations.
    return [block.children.map(part => {
      if (part.type === 'inlineCode' && !/^[\w./:-]+$/u.test(part.value)) return '';
      return part.type === 'break' ? '\n' : visibleText(part);
    }).join('')];
  }));
  if (!map && !question && blocks.every(block => block.type === 'paragraph' && block.children.every(child => child.type === 'text'))) return;
  const tables = blocks.filter(block => block.type === 'table');
  return {
    source,
    question,
    map,
    containsTable(columns: string[], rows: { cells: string[]; before?: string[] }[]) {
      if (rows.some(row => row.before)) return false;
      const expected = [columns, ...rows.map(row => row.cells)];
      return tables.some(table => table.children.length === expected.length &&
        table.children.every((row, i) => row.children.length === expected[i].length &&
          row.children.every((cell, j) => visibleText(cell).trim() === expected[i][j])));
    },
  };
}

type Block = { id: string; depth: number } & (
  | { kind: 'heading' | 'paragraph' | 'quote'; text: string; marker?: string }
  | { kind: 'table'; columns: string[]; rows: string[][] }
);

// Use the same Markdown grammar as the transcript. Only project visible text
// and cells. Code, raw HTML and model control blocks never become clickable.
export function localDrawing({ source }: { source: string }) {
  const blocks: Block[] = [];
  const paths = new Set<string>();

  function considerFile(token: string) {
    const path = pathToken(token)?.replace(/^\.\//, '');
    if (!path || isAbsoluteFileToken(path) || /[\\%?#\x00-\x1f]/.test(path)
        || path.split('/').some(part => !part || part === '.' || part === '..')) return;
    paths.add(path);
  }

  function inline(node: Nodes): string {
    switch (node.type) {
      case 'break': return '\n';
      case 'image': case 'imageReference': return node.alt || '';
      case 'link': considerFile(node.url); return node.children.map(inline).join('');
      case 'inlineCode': considerFile(node.value); return node.value;
      case 'text':
        node.value.split(/[\s，。、；：！？（）「」【】()[\],;]+/u).forEach(considerFile);
        return node.value;
      default: return 'children' in node ? node.children.map(inline).join('') : '';
    }
  }

  function visit(node: RootContent, depth: number, quote = false, marker?: string) {
    const id = 'source-' + node.position?.start.offset;
    switch (node.type) {
      case 'list':
        node.children.forEach((item, index) => {
          const prefix = item.checked != null ? (item.checked ? '☑' : '☐')
            : node.ordered ? (node.start ?? 1) + index + '.' : '•';
          item.children.forEach((child, i) => visit(child, depth + 1, quote, i ? undefined : prefix));
        });
        break;
      case 'blockquote':
        node.children.forEach(child => visit(child, depth + 1, true));
        break;
      case 'heading':
      case 'paragraph': {
        const text = inline(node).trim();
        if (text) blocks.push({ kind: quote ? 'quote' : node.type, id, depth, marker, text });
        break;
      }
      case 'table': {
        const [columns, ...rows] = node.children.map(row => row.children.map(inline));
        blocks.push({ kind: 'table', id, depth, columns, rows });
        break;
      }
    }
  }

  try {
    const visible = source.replace(/<(think|thinking|analysis|skill)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '');
    if (visible.trim()) markdown.parse(visible).children.forEach(node => visit(node, 0));
  } catch {
    // An excessively nested document must not take down the entire canvas.
    return { blocks: [], paths: [] };
  }
  return { blocks, paths: [...paths] };
}

// Preserve the exact Markdown inside each section. Never split a code fence,
// a nested list or a document with references spanning multiple sections.
export function answerLayout(source: string) {
  if (source.length > 64000 || !/(?:^|\n)(?:#{1,4} |\*\*|[-*+] |\d+[.)] )/.test(source)
    || /<(?:think|thinking|analysis|skill)\b/i.test(source)) return;
  let blocks: RootContent[];
  try {
    blocks = markdown.parse(source).children;
  } catch {
    return;
  }
  if (blocks.some(b => b.type === 'definition' || b.type === 'footnoteDefinition')) return;
  const panels: { title: string; body: string }[] = [];
  const last = blocks.at(-1);
  const simpleTitle = (node?: Nodes) => {
    if (node && 'children' in node && node.children.length === 1 && node.children[0].type === 'text') {
      const label = node.children[0].value.trim().replace(/[：:]$/, '');
      return label.length <= 48 ? label : '';
    }
    return '';
  };
  if (last?.type === 'list' && blocks.length <= 2 && (blocks.length === 1 || blocks[0].type === 'paragraph')) {
    for (const item of last.children) {
      const p = item.children[0];
      if (item.checked != null || item.children.length !== 1 || p.type !== 'paragraph') return;
      const first = p.children[0];
      if (first?.type !== 'strong') return;
      const title = simpleTitle(first);
      const body = source.slice(first.position!.end.offset, p.position!.end.offset).replace(/^\s*[：:]?\s*/, '');
      if (!title || !body) return;
      panels.push({ title, body });
    }
    if (panels.length >= 2 && (last.ordered ? last.start === 1 : panels.length <= 8)) {
      return { panels, sequence: last.ordered === true, intro: source.slice(0, last.position!.start.offset).trim() };
    }
    return;
  }
  const headings = blocks.filter(b => b.type === 'heading');
  const depth = [1, 2, 3, 4].find(d => headings.filter(h => h.depth === d).length >= 2);
  const starts = blocks.filter(b => depth ? b.type === 'heading' && b.depth === depth
    : b.type === 'paragraph' && b.children.length === 1 && b.children[0].type === 'strong');
  if (starts.length < 2 || starts.length > 8) return;
  if (depth && headings.some(h => h.depth < depth && h.position!.start.offset! > starts[0].position!.start.offset!)) return;
  for (const [i, block] of starts.entries()) {
    const title = simpleTitle(block.type === 'paragraph' ? block.children[0] : block);
    const body = source.slice(block.position!.end.offset, starts[i + 1]?.position!.start.offset).trim();
    if (!title || !body) return;
    panels.push({ title, body });
  }
  return { panels, sequence: false, intro: source.slice(0, starts[0].position!.start.offset).trim() };
}
