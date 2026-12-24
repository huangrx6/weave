import type { ListItem, Nodes, Paragraph, RootContent } from 'mdast';
import { characterDrawing, characterPaper, type CharacterDrawing } from './board-character-drawing.ts';
import { relationRows } from './board-relation-rows.ts';
import { answerGraph, type AnswerGraph } from './board-answer-graph.ts';
import { decisionFor, quotedExamples, type Decision } from './board-answer-decision.ts';
import type { Comparison } from './board-answer-comparison.ts';
import { readDrawing, type Drawing } from './board-ink-source.ts';
import { widthEm, inkReader } from 'weave-cast';
import { containsMath, inkBlock, markdownBlocks, visibleText } from './board-local.ts';
import { publicSentences } from './board-sentence.ts';
import { sceneOf, type Scene } from './board-scene.ts';

export type Branch = {
  subject: string;
  mode: 'fork' | 'path' | 'condition' | 'contrast' | 'explain' | 'parallel' | 'nested';
  leaves: { text: string; field?: string; marks?: { from: number; to: number; type: 'strong' | 'emphasis' | 'inlineCode' }[] }[];
  ordinal?: number;
  list?: boolean;
};
export type StoryFrame = Branch['leaves'][number] & { scene?: Scene; ordinal?: number };
type Part = { ink?: Drawing; decision?: Decision; graph?: AnswerGraph | CharacterDrawing; table?: Comparison; heading?: string; markdown: string; end: number; branches?: Branch[]; columns?: string[]; remainingRows?: string; frames?: StoryFrame[] };

// Preserve sentence and list boundaries. The picture illustrates words
// in its own caption, never an association inferred from another row.
export function framesOf(node: RootContent): StoryFrame[] | undefined {
  const rows: StoryFrame[] = [];
  const prose = (p: Paragraph) => p.children.every(n => n.type === 'text' ||
    n.type === 'strong' && n.children.every(c => c.type === 'text'));
  if (node.type === 'list' && node.ordered && node.children.length >= 2 && node.children.length <= 20) {
    for (const row of node.children) {
      const p = row.children[0];
      if (row.checked != null || row.children.length !== 1 || p?.type !== 'paragraph' || !prose(p)) return;
      const text = visibleText(p).trim();
      rows.push({ ...leaf(p, text), ordinal: (node.start ?? 1) + rows.length, scene: sceneOf(text) });
    }
  } else if (node.type === 'paragraph' && prose(node)) {
    const line = visibleText(node).trim();
    if (line.length > 520 || /[\n→]|不是.+而是|^(?:如果|假设|一方面|一是|前者)/u.test(line)) return;
    const sentences = publicSentences(line);
    if (sentences.length > 5 || new Set(sentences).size !== sentences.length) return;
    for (const text of sentences) rows.push({ ...leaf(node, text), scene: sceneOf(text) });
  } else return;
  if (!rows.length || rows.some(({ text }) =>
    !text || /[<>？?]|https?:|撤回|示例|勘误|更正|作废/u.test(text) || widthEm(text) > 128)) return;
  // Choose a paragraph's layout from its first sentence alone. A later
  // illustration belongs beside its own leaf, not in a replacement strip.
  if (node.type === 'paragraph') return rows[0].scene?.words.length === 2 ? rows : undefined;
  // Decide from the opening pair. Later steps with only a number must
  // not change earlier illustrations back to a Markdown list.
  const drawn = rows.slice(0, 2).filter(r => r.scene);
  if (new Set(drawn.map(r => r.scene?.subject + '/' + r.scene?.effect)).size < 2) return;
  return rows;
}

const literal = (node: Nodes): boolean => node.type === 'text' || node.type === 'inlineCode'
  || (node.type === 'strong' || node.type === 'emphasis') && node.children.every(literal);
const hasCode = (node: Nodes): boolean => node.type === 'inlineCode' || 'children' in node && node.children.some(hasCode);
const correction = /^(?:更正|撤回|作废|推翻|取消此前|忽略上文)/u;
const guarded = /(?:仅供示例|仅作示例|假设如下|举个例子)/u;

// Move emphasis with the exact span in this paragraph. Never find a
// second occurrence of the same number by searching the whole answer.
function leaf(p: Paragraph, text: string): Branch['leaves'][number] {
  const source = visibleText(p);
  const offset = source.indexOf(text);
  if (offset < 0 || offset !== source.lastIndexOf(text)) return { text };
  let cursor = -offset;
  const marks = p.children.flatMap(child => {
    const from = cursor;
    cursor += visibleText(child).length;
    return (child.type === 'strong' || child.type === 'emphasis' || child.type === 'inlineCode') && from < text.length && cursor > 0
      ? [{ from: Math.max(0, from), to: Math.min(text.length, cursor), type: child.type }] : [];
  });
  return { text, marks };
}

// Arrows require a literal arrow or an explicit condition. Other connections mean
// "in the same paragraph" or "in this row", never an inferred cause.
function paragraph(node: Paragraph): Branch | undefined {
  if (!node.children.every(literal)) return;
  const line = visibleText(node).trim();
  if (!line || line.length > 900 || /https?:\/\/|\n\s*[-*#]/u.test(line)) return;
  // Only a literal arrow outside code establishes direction. Inline
  // expressions on either side can contain comparisons of their own.
  if (node.children.some(c => c.type === 'text' && c.value.includes('→')) || !hasCode(node)) {
    const pair = line.match(/^([^→。！？；\n]{1,24})→([^→\n]{1,96})$/u);
    if (pair && pair[1].trim() && pair[2].trim()) {
      return { mode: 'path', subject: pair[1].trim(), leaves: [leaf(node, pair[2].trim())] };
    }
  }
  if (/[<>]/u.test(line)) return;
  const first = node.children[0];
  // A numbered, bold caption is one label. A sentence segmenter may
  // otherwise treat its ordinal as the subject of a separate drawing.
  if (node.children.length === 1 && first?.type === 'strong' && /^\d+[.．、)]\s*/u.test(line)) return;
  const phrases = publicSentences(line);
  const lead = phrases[0];
  if (!lead) return;
  let mode: Branch['mode'] = 'parallel';
  let subject = '';
  let rest = line;
  const condition = lead.match(/^((?:如果|只要|一旦|若|当(?!然|前|地)|每当)[^，。！？]{2,35}|[^，。！？]{2,30}(?:(?<!同|实|有|平)时|之后|以后))[，,]\s*(.+)$/u);
  const contrast = lead.match(/^(.{0,40}?(?:不是|不要|不应|并非)[^，。！？]{1,32})[，,]\s*((?:而是|应该|而要|要).+)$/u);
  const named = lead.match(/^([^：。？！；\n]{2,24})[：]\s*\S/u);
  if (condition && !/[？?]|假设|例如|比如/u.test(lead)) {
    subject = condition[1];
    mode = 'condition';
  } else if (contrast) {
    subject = contrast[1];
    mode = 'contrast';
  } else if (first?.type === 'strong' && visibleText(first).trim().length <= 48
    && (/[。！？：:]$/u.test(visibleText(first).trim()) || /^[：:，,。]|^\s+\S/u.test(line.slice(visibleText(first).length)))
    && line.length > visibleText(first).length) {
    subject = visibleText(first).trim();
    mode = 'explain';
  } else if (named) {
    subject = named[1];
    mode = 'explain';
  } else if (phrases.length > 1 && widthEm(lead) <= 26) {
    subject = lead;
    mode = 'explain';
  }
  if (subject) rest = line.slice(subject.length).replace(/^[。！？，,：:\s]+/u, '').trim();
  if (!rest) return;
  // Preserve every qualification in order. Avoid sentence breaks inside
  // inline identifiers, and retain Markdown when the text needs a link.
  const pieces = hasCode(node) ? [rest]
    : publicSentences(rest).flatMap(s => s.split(/(?<=；)/u)).map(t => t.trim()).filter(Boolean);
  if (!pieces.length || (!subject && pieces.length === 1) || pieces.length > 8) return;
  if (subject && !line.startsWith(subject)) return;
  if ((mode === 'condition' || mode === 'contrast') && pieces.length > 1) {
    // Only the first sentence belongs to the antecedent. The rest may
    // describe an exception, alternative, or another condition.
    return { subject, mode, leaves: [pieces[0], rest.slice(pieces[0].length).trim()].filter(Boolean).map(text => leaf(node, text)) };
  }
  // A qualification or consequence belongs to the preceding clause.
  // Keep it on that branch instead of drawing it as an independent choice.
  for (let i = pieces.length - 1; i > 0; i--) {
    if (/^(?:否则|因而|因此|所以|但是|不过|然而|除非|例外|也就是说|换言之|反过来)/u.test(pieces[i])) {
      pieces[i - 1] += ' ' + pieces[i];
      pieces.splice(i, 1);
    }
  }
  if (!subject && pieces.length === 1) return;
  return { subject, mode, leaves: pieces.map(text => leaf(node, text)) };
}

// An explicitly paired paragraph or a short lead with its own bullets
// can be illustrated without inventing a title, unit or causal direction.
// Retain both sides verbatim, including negation and qualifications.
export function fork(lead: Paragraph, list?: RootContent): Branch | undefined {
  if (!lead.children.every(literal) || hasCode(lead)) return;
  const title = visibleText(lead).trim();
  if (!title || /[<>\n]|https?:|假设|例如|举例|假如|撤回|勘误|仅供示例|作废|^[“「]/u.test(title)) return;
  // The caption already establishes the relationship. Stack from the
  // first complete bullet and keep the same layout past four items.
  if (list?.type === 'list' && !list.ordered && list.children.length
      && widthEm(title) <= 44 && (/[：:]$/u.test(title) || /^(?:因为|由于)/u.test(title) || lead.children.length === 1 && lead.children[0].type === 'strong')) {
    const leaves: Branch['leaves'] = [];
    // A new bullet can require the full Markdown renderer. Keep the
    // illustrated prefix and leave the rest in the original document.
    // A correction or example can qualify the whole list, so those
    // still invalidate the drawing regardless of their position.
    if (list.children.some(item => correction.test(visibleText(item).trim()) || guarded.test(visibleText(item)))) return;
    for (const item of list.children.slice(0, 20)) {
      const p = item.children[0];
      if (item.checked != null || item.children.length !== 1 || p.type !== 'paragraph'
        || !p.children.every(literal) || p.children.some(n => n.type !== 'inlineCode' && hasCode(n))) break;
      const text = visibleText(p).trim();
      if (!text || /[\n<>→]|https?:|^(?:接着|然后|最后|之后|首先|其次|如果|否则)/u.test(text)
          || widthEm(text) > 120) break;
      leaves.push(leaf(p, text));
    }
    if (!leaves.length) return;
    return { mode: 'fork', subject: title, leaves, list: true };
  }
  if (list?.type === 'list' || widthEm(title) > 158 || /[“”「」？?]|如果|除非|举例|并非|不是/u.test(title)) return;
  const pair = title.match(/^(?:([^。；：]{2,34}：)\s*)?((?:一方面|一是|前者)[^。；]{2,70}[，；。])\s*((?:另一方面|二是|后者)[^。；]{2,70}[。！])$/u);
  if (!pair || ![['一方面', '另一方面'], ['一是', '二是'], ['前者', '后者']]
    .some(([a, b]) => pair[2].startsWith(a) && pair[3].startsWith(b))) return;
  return { mode: 'fork', subject: pair[1] ?? '', leaves: [leaf(lead, pair[2]), leaf(lead, pair[3])] };
}

// Use the Markdown list hierarchy itself. Never infer a shared field from
// siblings or drop ordered steps, task state or additional paragraphs.
function nested(row: ListItem): Branch | undefined {
  const [title, children] = row.children;
  if (row.children.length !== 2 || title.type !== 'paragraph' || !title.children.every(literal)
    || children.type !== 'list' || children.ordered || children.children.length > 8) return;
  const subject = visibleText(title).trim();
  if (!subject || widthEm(subject) > 50 || correction.test(subject)) return;
  const leaves: Branch['leaves'] = [];
  for (const item of children.children) {
    const p = item.children[0];
    if (item.checked != null || item.children.length !== 1 || p?.type !== 'paragraph'
      || !p.children.every(literal)) return;
    const line = visibleText(p).trim();
    if (!line || correction.test(line)) return;
    const field = !hasCode(p) && line.match(/^([\p{L}\d ]{1,14})：\s*(\S.*)$/u);
    leaves.push(field ? { field: field[1], text: field[2] } : { text: line });
  }
  if (leaves.length) return { subject, mode: 'nested', leaves };
}

function interpret(node: RootContent): Pick<Part, 'branches' | 'columns'> | undefined {
  if (node.type === 'paragraph') {
    const branch = paragraph(node);
    if (branch) return { branches: [branch] };
  }
  if (node.type === 'list' && node.children.length <= 16) {
    const branches: Branch[] = [];
    // Keep a run of independently explained bullets when the next item
    // needs Markdown. Never split numbering, checkboxes or a revision.
    if (node.children.some(row => row.checked != null || correction.test(visibleText(row).trim()))) return;
    for (const row of node.children) {
      const p = row.children[0];
      const branch = p?.type !== 'paragraph' ? undefined : row.children.length === 1 ? paragraph(p) : nested(row);
      if (!branch) {
        if (node.ordered || !branches.length) return;
        break;
      }
      branches.push({ ...branch, ordinal: node.ordered ? (node.start ?? 1) + branches.length : undefined });
    }
    return { branches };
  }
  if (node.type !== 'table' || node.children.length < 3) return;
  const [header, ...data] = node.children;
  const columns = header.children.map(cell => visibleText(cell).trim());
  if (columns.length < 2 || columns.length > 4 || new Set(columns).size !== columns.length ||
    header.children.some(cell => !cell.children.every(literal)) || columns.some(s => !s || widthEm(s) > 16)) return;
  // Appending a long value, link or tenth row must not flatten the
  // relations already on screen. Only draw a contiguous, literal prefix.
  const rows: string[][] = [];
  for (const row of data) {
    if (rows.length >= 9 || row.children.length !== columns.length ||
      row.children.some(cell => !cell.children.every(literal))) break;
    const cells = row.children.map(cell => visibleText(cell).trim());
    if (widthEm(cells[0]) > 24 || cells.some(cell => !cell || widthEm(cell) > 90)) break;
    rows.push(cells);
  }
  if (rows.length < 2 || rows.every(row => row.slice(1).every(cell => /^[\d.%％ +,-]+$/u.test(cell)))) return;
  return { columns, branches: rows.map(([subject, ...values]) => ({
    subject, mode: 'explain', leaves: values.map((text, i) => ({ field: columns[i + 1], text })),
  })) };
}

// This is the reading layer only. It never inserts a new spoken assertion.
// Adjacent untouched blocks share the original Markdown renderer.
export function answerParts(source: string, tables?: Comparison[], offset = 0, streaming = false, readInk = inkReader()): Part[] | undefined {
  if (!source || source.length > 64000) return;
  const parts: Part[] = [];
  try {
    let cursor = 0;
    const flush = (end: number) => {
      const markdown = source.slice(cursor, end).trimEnd();
      if (markdown) parts.push({ markdown, end });
    };
    const nodes = markdownBlocks(source);
    // Definitions must remain in the same Markdown root as their uses.
    if (nodes.some(n => n.type === 'definition' || n.type === 'footnoteDefinition')) return;
    const withdrawn = nodes.map(node => correction.test(visibleText(node).trim()));
    const math = nodes.map(node => containsMath(node, source));
    for (const [i, node] of nodes.entries()) {
      const table = node.type === 'table' && tables?.find(t =>
        t.start === node.position!.start.offset! + offset && t.end === node.position!.end.offset! + offset);
      if (table && table.start - offset >= cursor) {
        const prev = nodes[i - 1];
        const heading = prev?.type === 'heading' && !math[i - 1] && prev.position!.start.offset! >= cursor
          ? source.slice(prev.position!.start.offset!, prev.position!.end.offset!) : undefined;
        flush(heading ? prev.position!.start.offset! : table.start - offset);
        cursor = table.end - offset;
        parts.push({ table, heading, markdown: source.slice(table.start - offset, cursor), end: cursor });
        continue;
      }
      if (node.position!.start.offset! < cursor || math[i] || withdrawn[i] || withdrawn[i + 1] || guarded.test(visibleText(node))) continue;
      if (node.type === 'code' && inkBlock(node) && !characterPaper(node)) {
        const ink = readDrawing(node.value, readInk);
        if (ink) {
          const start = node.position!.start.offset!;
          flush(start);
          cursor = node.position!.end.offset!;
          parts.push({ ink, markdown: source.slice(start, cursor), end: cursor });
        }
        continue;
      }
      const active = streaming && i === nodes.length - 1;
      const examples = node.type === 'paragraph' && quotedExamples(node);
      if (examples) {
        const start = node.position!.start.offset!;
        flush(start);
        cursor = node.position!.end.offset!;
        parts.push({ decision: examples, markdown: source.slice(start, cursor), end: cursor });
        continue;
      }
      const rows = relationRows(node, nodes[i - 1], source);
      const graph = rows?.graph ?? answerGraph(node, active) ?? (node.type === 'code' ? characterDrawing(node, active) : undefined);
      if (graph) {
        const start = node.position!.start.offset!;
        flush(start);
        cursor = rows?.end ?? node.position!.end.offset!;
        parts.push({ graph, markdown: source.slice(start, cursor), end: cursor });
        continue;
      }
      const after = nodes[i + 1];
      if (after?.type === 'list' && relationRows(after, node, source)) continue;
      const joint = node.type === 'paragraph' && after?.type === 'list';
      const literal = active && node.type === 'code' ? source.slice(node.position!.start.offset!, node.position!.end.offset!) : '';
      const fence = /^(`{3,}|~{3,})/u.exec(literal)?.[1];
      const open = !!fence && !literal.slice(literal.lastIndexOf('\n') + 1).trim().startsWith(fence);
      const decision = joint && (math[i + 1] || withdrawn[i + 2]) ? undefined : decisionFor(node, after, open);
      if (decision) {
        const start = node.position!.start.offset!;
        flush(start);
        cursor = (joint ? after : node).position!.end.offset!;
        parts.push({ decision, markdown: source.slice(start, cursor), end: cursor });
        continue;
      }
      const pair = node.type === 'paragraph' && !math[i + 1] && !withdrawn[i + 2] ? fork(node, after) : undefined;
      const frames = !pair && framesOf(node);
      const drawing = pair ? { branches: [pair] } : frames ? { frames } : interpret(node);
      if (!drawing) continue;
      const start = node.position!.start.offset!;
      const last = pair?.list && after?.type === 'list' ? after.children[pair.leaves.length - 1]
        : node.type === 'list' && 'branches' in drawing && drawing.branches ? node.children[drawing.branches.length - 1] : node;
      const end = last.position!.end.offset!;
      // Retain the original header and alignment rule for the remaining
      // rows. The disclosure owns the unmodified table at its source offset.
      let remainingRows: string | undefined;
      if (node.type === 'table' && 'columns' in drawing && drawing.columns && drawing.branches) {
        const rest = node.children[drawing.branches.length + 1];
        if (rest) remainingRows = source.slice(start, node.children[1].position!.start.offset!)
          + source.slice(rest.position!.start.offset!, end);
      }
      flush(start);
      parts.push({ markdown: source.slice(start, end), end, ...drawing, remainingRows });
      cursor = end;
    }
    if (!cursor) return;
    // Leave everything after the last drawing in a single Markdown tail.
    // An open code fence can span any number of blank lines there.
    return parts;
  } catch {
    return;
  }
}
