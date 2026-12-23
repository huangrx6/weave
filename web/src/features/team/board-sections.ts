import type { List, Nodes } from 'mdast';
import { widthEm, type PublicBeat } from 'weave-cast';
import { iconFor } from './board-icons.ts';
import { markdownBlocks, visibleText } from './board-local.ts';
import { uncertain } from './board-sentence.ts';
import type { Slide, CastNode } from './board-cast.ts';

const offset = (node: Nodes) => node.position!.start.offset!;
const stop = (node: Nodes) => node.position!.end.offset!;
const simple = (node: Nodes): boolean => node.type === 'text' || node.type === 'inlineCode'
  || (node.type === 'strong' || node.type === 'emphasis') && node.children.every(simple);
const literal = (text: string) => !/[<>\n]|https?:\/\/|\.{3}|…/iu.test(text);
const empty = () => ({
  resume: undefined as { at: number; paragraphs: number; figures: number; headings: number } | undefined,
  paragraphs: [] as Array<{ start: number; end: number }>,
  headings: [] as string[],
  figures: [] as Slide[],
});

// Keep the complete caption of a Markdown list. A negative word in a
// heading is significant, but does not invalidate the literal list below.
// Examples, hypotheses and revisions must stay in ordinary prose.
const illustrative = /例子|示例|举例|例如|假设|假如|比方|比如|设想|原文|引用|模拟|演示|撤回|作废|更正|待确认|预计|预期|预测|计划|待办|^(?:若|如果|倘若|要是|可能)|\b(?:example|sample|hypothesis|expected)\b/iu;

function listFigure(source: string, list: List, settled: boolean, base: number, heading?: { label: string; start: number; depth?: number }): Slide | undefined {
  const rows = list.children.slice();
  // The stream is trimmed upstream. Leave the last unfinished item in the
  // transcript until punctuation, another line, or the end of the answer.
  if (!settled && stop(list) === source.length && !/[。！？.!?]$/u.test(source)) rows.pop();
  if (rows.length < 2 || rows.length > 8) return;
  const checks = rows.every(row => row.checked != null);
  if (!checks && rows.some(row => row.checked != null)) return;
  const view = checks ? 'checklist' : list.ordered ? 'steps' : 'topics';
  const title = heading?.label || (checks ? '核对清单' : list.ordered ? '按原文顺序' : '要点');
  const nodes: CastNode[] = [];
  const paired = !list.ordered && !checks && rows.every(row => row.children.length === 1 && row.children[0].type === 'paragraph'
    && row.children[0].children.every(c => c.type === 'text') && /^[^→\n]+→[^→\n]+$/u.test(visibleText(row)));
  const spoken: string[] = [];
  for (const row of rows) {
    const p = row.children[0];
    if (row.children.length !== 1 || p.type !== 'paragraph' || !p.children.every(simple)) return;
    const first = p.children[0];
    const text = visibleText(p).trim();
    const raw = source.slice(offset(p), stop(p));
    const named = first?.type === 'strong' || first?.type === 'inlineCode';
    // A strong name and its paragraph often occupy consecutive lines.
    // Accept soft wraps inside that single paragraph, never nested blocks.
    const readable = named && !checks ? raw.replace(/\r?\n[ \t]*/gu, ' ') : raw;
    if (!text || !literal(readable) || widthEm(text) > (named && !checks ? 240 : 80) || /^(?:例如|示例|假设|更正|撤回|作废|修正)[：:]/u.test(text)) return;
    // Only an explicit boundary separates the name from its explanation.
    // Keep the actual Markdown of the explanation for selectable inline code.
    const prefix = paired ? raw.match(/^([^→]+?)\s*→\s*/u) : raw.match(/^([\p{L}\d ._-]{1,28})(?:：|:\s+)/u);
    const label = (named ? visibleText(first) : prefix?.[1] || text).trim().replace(/[：:]$/u, '');
    const detail = named ? source.slice(stop(first), stop(p)).replace(/^\s*(?:[：:，]|[=,]\s+)?\s*/u, '')
      : prefix ? raw.slice(prefix[0].length).trim() : '';
    if (!label || !literal(label) || widthEm(label) > (checks ? 40 : 24) || (paired && !detail)) return;
    const index = nodes.length;
    const ordinal = list.ordered ? (list.start ?? 1) + index : undefined;
    const icon = iconFor(label, iconFor(detail, ''));
    nodes.push({ id: 'n' + index, label, icon, detail, ordinal, checked: row.checked ?? undefined });
    spoken.push((checks ? row.checked ? '已勾选，' : '未勾选，' : '') + text + (/[。！？.!?]$/u.test(text) ? '' : '。'));
  }
  const start = heading?.start ?? offset(list);
  const end = stop(rows.at(-1)!);
  const beat = { start: base + start, end: base + end, quote: source.slice(start, end) };
  return { key: 'list-' + beat.start, view, title, nodes, beat, paired, headingDepth: heading?.depth, phase: settled ? 'answer' : 'progress',
    say: (heading ? heading.label + '。' : '') + spoken.join('') };
}

type TableFigure = (columns: string[], rows: string[][]) => Slide | undefined;

// A single source walk owns heading scope, list boundaries and chart order.
// A paragraph inside a quote, fence or nested list is never a separate fact.
export function readSections(source: string, settled: boolean, tableFigure: TableFigure, prior?: ReturnType<typeof empty>) {
  const resume = prior?.resume;
  const base = resume?.at ?? 0;
  const text = source.slice(base);
  if (!/^(?: {0,3})(?:#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|[=-]{2,}\s*$)|\|/mu.test(text)) return;
  const result = empty();
  if (source.length > 64000) return result;
  if (resume && prior) {
    result.paragraphs = prior.paragraphs.slice(0, resume.paragraphs);
    result.figures = prior.figures.slice(0, resume.figures);
    result.headings = prior.headings.slice(0, resume.headings);
  }
  try {
    const blocks = markdownBlocks(text);
    let blockedAt = 0;
    let heading: { label: string; start: number; depth?: number } | undefined;
    let example = false;
    for (const [i, node] of blocks.entries()) {
      if (node.type === 'heading') {
        heading = undefined;
        example = false;
        if (blockedAt && node.depth > blockedAt) continue;
        const label = visibleText(node).trim();
        blockedAt = uncertain(label) ? node.depth : 0;
        const simpleTitle = label && literal(label) && node.children.every(simple) && widthEm(label) <= 32;
        // A prospective heading can label a literal list of named items.
        // Keep the heading verbatim. Do not mine this section for facts,
        // charts or completed tasks, even if its description mentions them.
        const next = blocks[i + 1];
        if (blockedAt && simpleTitle && !illustrative.test(label) && next?.type === 'list'
          && next.children.every(item => item.checked == null && item.children[0]?.type === 'paragraph'
            && item.children[0].children[0]?.type === 'strong')) {
          const list = listFigure(text, next, settled, base, { label, start: offset(node), depth: node.depth });
          if (list) result.figures.push(list);
        }
        if (!blockedAt && simpleTitle) {
          // Only a complete, top-level ATX heading outside a blocked scope
          // can restart the walk. A line resembling a heading inside a
          // quote, fenced example or HTML block never reaches this branch.
          if (!settled && text[offset(node)] === '#' && stop(node) < text.length) {
            result.resume = { at: base + offset(node), paragraphs: result.paragraphs.length,
              figures: result.figures.length, headings: result.headings.length };
          }
          heading = { label, start: offset(node), depth: node.depth };
          result.headings.push(label);
        }
        continue;
      }
      if (blockedAt) continue;
      const title = heading;
      heading = undefined;
      if (node.type === 'paragraph') {
        const value = visibleText(node).trim();
        const caption = node.children.length === 1 && node.children[0].type === 'strong'
          && /[：:]$/u.test(value) && widthEm(value) <= 36 && literal(value)
          && node.children[0].children.every(simple) && !illustrative.test(value);
        if (caption && blocks[i + 1]?.type === 'list') {
          heading = { label: value.slice(0, -1), start: offset(node) };
        }
        example = /[：:]$/u.test(value) && (illustrative.test(value) || (!caption && uncertain(value)));
        result.paragraphs.push({ start: base + offset(node), end: base + stop(node) });
        continue;
      }
      if (example) { example = false; continue; }
      if (node.type === 'list') {
        const figure = listFigure(text, node, settled, base, title);
        if (figure) result.figures.push(figure);
      }
      if (node.type === 'table') {
        // Never include a partially typed numeric cell. During streaming,
        // publish only complete rows, and leave the tail in the transcript.
        const cells = node.children.slice();
        if (!settled && i === blocks.length - 1 && stop(node) === text.length && !text.endsWith('|')) cells.pop();
        if (cells.length < 3) continue;
        if (!cells.every(row => row.children.every(cell => cell.children.every(simple)))) continue;
        const [columns, ...rows] = cells.map(row => row.children.map(cell => visibleText(cell).trim()));
        if (!columns.every(s => literal(s) && !uncertain(s)) || rows.some(row => !row.every(literal))
          || columns.some(s => /预测|预估|估算|推算|模拟|forecast|predict/iu.test(s))) continue;
        const chart = tableFigure(columns, rows);
        if (!chart) continue;
        if (!settled && cells.length !== node.children.length && chart.view !== 'trend') continue;
        const start = base + offset(node), end = base + stop(cells.at(-1)!);
        const beat: PublicBeat = { start, end, quote: source.slice(start, end) };
        result.figures.push({ ...chart, beat, key: 'table-' + start, phase: settled ? 'answer' : 'progress' });
      }
    }
    return result;
  } catch {
    // Preserve the full Markdown fallback for malformed/deeply nested input.
    return empty();
  }
}

// Replace only complete, verifiable spans. Keep every intervening paragraph,
// preface and trailing fragment in its original position. Out-of-order
// revisions and cross-block definitions still need a single Markdown root.
export function paperPassages(text: string, drawings: readonly Slide[]) {
  if (!drawings.some(d => ['steps', 'topics', 'checklist', 'trend', 'cause', 'choice', 'contrast', 'projection'].includes(d.view))
    || /^\s{0,3}\[[^\n]+\]:/mu.test(text)) return;
  const passages: string[] = [];
  let cursor = 0;
  for (const drawing of drawings) {
    const source = drawing.beat;
    if (!source || source.start < cursor || text.slice(source.start, source.end) !== source.quote) return;
    const before = text.slice(cursor, source.start);
    if (before.trim() && cursor > 0 && !/^[ \t]*\r?\n/u.test(before)) return;
    if (before.trim() && !/\n[ \t]*$/u.test(before)) return;
    passages.push(before.trim());
    cursor = source.end;
    for (const limit of drawing.limits || []) {
      if (limit.start < cursor || text.slice(cursor, limit.start).trim()
        || text.slice(limit.start, limit.end) !== limit.quote) return;
      cursor = limit.end;
    }
  }
  const tail = text.slice(cursor);
  if (tail.trim() && !/^[ \t]*\r?\n/u.test(tail)) return;
  passages.push(tail.trim());
  return passages;
}

// Parse the stable prefix of a live answer. Incomplete words still appear in
// the Markdown tail. The cache belongs to one mounted turn and compares the
// whole prefix, so a same-length edit cannot reuse stale claims.
export function liveSectionReader(): typeof readSections {
  let previous: string | undefined;
  let cached: ReturnType<typeof readSections>;
  return (text, settled, tableFigure) => {
    if (settled || text.length > 64000) return readSections(text, settled, tableFigure);
    const lineStart = text.lastIndexOf('\n') + 1;
    const tail = text.slice(lineStart);
    const list = /^ {0,3}(?:[-*+]|\d{1,9}[.)])\s/u.test(tail);
    let end = lineStart;
    // Opening a new row or completing only its timestamp must not make
    // the entire graph vanish for a token.
    if (tail.includes('|')) {
      if (/\|[^|]+\|$/u.test(tail.trimStart().replace(/^\|/u, ''))) end = text.length;
    } else if (/[。！？；!?]$/u.test(tail)) end = text.length;
    else if (!list) {
      for (const match of tail.matchAll(/[。！？；]|[.!?](?=\s)/gu)) end = lineStart + match.index + 1;
    }
    const prefix = text.slice(0, end);
    if (previous !== prefix) {
      // A definition appended at the end may change link parsing anywhere
      // in the document. Edits and truncations also force a fresh walk.
      const append = previous && prefix.startsWith(previous) && !prefix.includes(']:');
      cached = readSections(prefix, false, tableFigure, append ? cached : undefined);
      previous = prefix;
    }
    return cached;
  };
}
