import { sectionTable } from './board-step-table.ts';
import { relationRows, relationTable } from './board-relation-rows.ts';
import { entityColumns } from './board-entity-table.ts';
import type { List, ListItem, Nodes, RootContent, TableRow } from 'mdast';
import { widthEm, type PublicBeat } from 'weave-cast';
import { protectMarkdownMath } from '../../shared/markdown/markdown-math.ts';
import { fork, framesOf } from './board-answer-drawing.ts';
import { decisionFor, quotedExamples } from './board-answer-decision.ts';
import { branchIcons, iconFor, issueIcon, stepIcon } from './board-icons.ts';
import { containsMath, markdownBlocks, stepNotes, visibleText } from './board-local.ts';
import { parallelCaption, reasonCaption, uncertain } from './board-sentence.ts';
import type { Slide, CastNode, CastField } from './board-cast.ts';

const offset = (node: Nodes) => node.position!.start.offset!;
const stop = (node: Nodes) => node.position!.end.offset!;
const simple = (node: Nodes): boolean => node.type === 'text' || node.type === 'inlineCode'
  || (node.type === 'strong' || node.type === 'emphasis') && node.children.every(simple);
const literal = (text: string) => !/[<>\n]|https?:\/\/|\.{3}|…/iu.test(text);
// The detail renderer preserves Markdown. Only code spans may contain
// literal angle brackets. Actual HTML is already excluded by simple().
const outsideCode = (n: Nodes): string => n.type === 'inlineCode' ? ' '
  : 'children' in n ? n.children.map(outsideCode).join('') : visibleText(n);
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

function completedRows(source: string, list: List, settled: boolean) {
  // The stream is trimmed upstream. Leave the last unfinished item in the
  // transcript until punctuation, another line, or the end of the answer.
  return !settled && stop(list) === source.length && !/[。！？.!?]$/u.test(source)
    ? list.children.slice(0, -1) : list.children;
}

// A code example and the explanation after it belong to this item. Keep
// the original fences and remove only the indentation of the list marker.
// Never mine a command, a nested heading or an example for another fact.
function continuationOf(source: string, row: ListItem, base: number) {
  const [first, ...rest] = row.children;
  if (!rest.length || first.type !== 'paragraph' ||
    !rest.every(block => block.type === 'code' ||
      (block.type === 'paragraph' && block.children.every(simple) &&
        !/^(?:更正|撤回|作废|勘误|修正)/u.test(visibleText(block).trim())))) return;
  const marker = source.slice(offset(row), offset(first));
  if (!/^(?:[-+*]|\d+[.)]) +$/u.test(marker)) return;
  const indent = first.position!.start.column - 1;
  const lines = source.slice(stop(first), stop(row)).split('\n').slice(1);
  if (lines.some(line => line.trim() && !line.startsWith(' '.repeat(indent)))) return;
  const markdown = lines.map(line => line.slice(indent)).join('\n').replace(/^\s*\n/u, '');
  return { start: base + offset(row), markdown };
}

function listFigure(source: string, list: List, settled: boolean, base: number, heading?: { label: string; start: number; depth?: number }, parentTitle = ''): Slide | undefined {
  const rows = completedRows(source, list, settled);
  // A complete labelled bullet already has a subject and a description.
  // Give it its eventual grid cell immediately, before its siblings arrive.
  if (!rows.length || rows.length > 20 || (rows.length === 1 && rows[0].checked != null)) return;
  const checks = rows.every(row => row.checked != null);
  if (!checks && rows.some(row => row.checked != null)) return;
  const context = heading?.label || parentTitle;
  const reasons = !checks && reasonCaption(context);
  const sequence = list.ordered && !parallelCaption(context);
  const view = checks ? 'checklist' : sequence ? 'steps' : 'topics';
  const title = heading?.label || (checks ? '核对清单' : sequence ? '按原文顺序' : '要点');
  // Keep the same sentence illustrations and the same source range
  // when later rows switch from bold captions to ordinary sentences.
  const opener = rows[0].children[0];
  const namedSteps = !!sequence && opener?.type === 'paragraph' && opener.children[0]?.type === 'strong';
  const frames = list.ordered && !checks && !namedSteps && !reasons ? framesOf({ ...list, children: rows }) : undefined;
  if (frames) {
    const start = heading?.start ?? offset(list);
    const end = stop(rows.at(-1)!);
    const beat = { start: base + start, end: base + end, quote: source.slice(start, end) };
    const nodes = frames.map(({ text, ordinal }, i) => ({ id: 'n' + i, label: text, ordinal, icon: iconFor(text, '') }));
    return { key: 'list-' + beat.start, view, title, nodes, beat, frames, headingDepth: heading?.depth,
      phase: settled ? 'answer' : 'progress', say: [heading?.label, ...frames.map(f => f.text)].filter(Boolean).join(' ') };
  }
  const nodes: CastNode[] = [];
  const paired = !reasons && !list.ordered && !checks && rows.every(row => row.children.length === 1 && row.children[0].type === 'paragraph'
    && row.children[0].children.every(c => c.type === 'text') && /^[^→\n]+→[^→\n]+$/u.test(visibleText(row)));
  const spoken: string[] = [];
  // A later long bullet cannot invalidate an already complete group of
  // independent points. Keep the rest as Markdown in its original position.
  // Never split a sequence, checklist, pair, example or correction.
  const canSplit = view === 'topics' && !list.ordered && !paired && rows.every(row =>
    row.children.length === 1 && row.children[0].type === 'paragraph'
    && row.children[0].children.every(simple) && !/撤回|作废|更正|勘误|修正|假设|举例|示例/u.test(visibleText(row)));
  for (const row of rows) {
    const p = row.children[0];
    // Keep the same topic cell when a bold bullet grows supporting
    // details. Otherwise the whole list changes to a different renderer.
    const notes = reasons || sequence || (!list.ordered && !checks) ? stepNotes(row) : undefined;
    const continuation = !checks && !notes ? continuationOf(source, row, base) : undefined;
    if ((!notes && !continuation && row.children.length !== 1) || p.type !== 'paragraph') return;
    // A hard Markdown break often separates an instruction from its
    // return condition. Keep both in the same labelled step.
    if (!p.children.every(n => simple(n) || (namedSteps && p.children[0]?.type === 'strong' && n.type === 'break'))) return;
    const first = p.children[0];
    const text = visibleText(p).trim();
    const raw = source.slice(offset(p), stop(p));
    const named = first?.type === 'strong' || first?.type === 'inlineCode';
    // A strong name and its paragraph often occupy consecutive lines.
    // Accept soft wraps inside that single paragraph, never nested blocks.
    // SQL fragments and other inline literals can contain a deliberate
    // ellipsis. Only unfinished prose disqualifies the preceding topics.
    const outside = outsideCode(p);
    const readable = named && !checks ? outside.replace(/\r?\n[ \t]*/gu, ' ') : outside;
    if (!text || !literal(readable) || /https?:\/\//iu.test(raw)
      || /^(?:例如|示例|假设|更正|撤回|作废|修正)[：:]/u.test(text)) return;
    // Only an explicit boundary separates the name from its explanation.
    // Keep the actual Markdown of the explanation for selectable inline code.
    const prefix = paired ? raw.match(/^([^→]+?)\s*→\s*/u) : raw.match(/^([\p{L}\d ._-]{1,28})(?:：|:\s+)/u);
    const label = (named ? visibleText(first) : prefix?.[1] || text).trim().replace(/[：:]$/u, '');
    const detail = named ? source.slice(stop(first), stop(p)).replace(/^\s*(?:[：:，。]|[=,.]\s+)?\s*/u, '')
      : prefix ? raw.slice(prefix[0].length).trim() : '';
    if (!label || !literal(label) || (paired && !detail)) return;
    // A conclusion is often bold in its entirety. It already has a
    // complete caption, even if no explanation follows the closing **.
    // A heading also puts a plain first bullet in context. Reserve its
    // final topic cell before the second bullet arrives.
    const headline = reasons || namedSteps || !!continuation || (canSplit && (!!heading || first?.type === 'strong' && p.children.length === 1));
    if (rows.length === 1 && !headline && !notes && (!detail || !(list.ordered ? named : canSplit))) return;
    // A final plain sentence can occupy the same vertical track as its
    // titled predecessors. Preserve the original limits for compact grids.
    const plainStep = (namedSteps || reasons) && !checks && !named && !prefix && p.children.every(c => c.type === 'text');
    const labelLimit = plainStep ? 80 : checks || named ? 40 : 24;
    if (widthEm(text) > (named && !checks ? 240 : 80) || widthEm(label) > labelLimit) {
      if (canSplit && nodes.length >= (heading ? 1 : 2)) break;
      return;
    }
    const index = nodes.length;
    const ordinal = list.ordered ? (list.start ?? 1) + index : undefined;
    const icon = reasons ? issueIcon(label) : view === 'steps' ? stepIcon(label, detail) : iconFor(label, iconFor(detail, ''));
    // An entry about validation is not evidence that it passed.
    nodes.push({ id: 'n' + index, label, icon: icon === 'verify' ? 'search' : icon,
      detail, ordinal, continuation, notes: notes?.map(n => source.slice(offset(n), stop(n))), checked: row.checked ?? undefined });
    spoken.push((checks ? row.checked ? '已勾选，' : '未勾选，' : '') + text + (/[。！？.!?]$/u.test(text) ? '' : '。'));
    if (notes) spoken.push(...notes.map(n => visibleText(n)));
    if (continuation) spoken.push(...row.children.slice(1).filter(n => n.type === 'paragraph').map(visibleText));
  }
  const start = heading?.start ?? offset(list);
  const end = stop(rows[nodes.length - 1]);
  const beat = { start: base + start, end: base + end, quote: source.slice(start, end) };
  return { key: 'list-' + beat.start, view, title, nodes, beat, paired, namedSteps, reasons, headingDepth: heading?.depth, phase: settled ? 'answer' : 'progress',
    say: (heading ? heading.label + '。' : '') + spoken.join('') };
}

// Some replies use successive bold numbered paragraphs with an unordered
// list of evidence under each one. Only group consecutive titles at the
// same level. The caption and every subitem retain their own source span.
function reasonGroups(blocks: RootContent[], at: number, source: string, settled: boolean, base: number) {
  const parent = blocks[at];
  const heading = parent.type === 'heading' ? parent : undefined;
  const title = heading ? visibleText(heading).trim() : '可能原因';
  const nodes: CastNode[] = [];
  const spoken = [title];
  let index = at + Number(!!heading);
  let end = stop(parent);
  while (nodes.length < 20) {
    const row = blocks[index];
    if (row?.type !== 'paragraph' || row.children[0]?.type !== 'strong' || containsMath(row, source)
      || !row.children.every(child => child.type === 'break' || simple(child))) break;
    const name = row.children[0];
    const label = visibleText(name).trim();
    const m = /^(\d{1,2})[.、．)]\s*([^\s].*)$/u.exec(label);
    if (!m || Number(m[1]) !== nodes.length + 1 || !literal(label) || widthEm(label) > 64 ||
      /撤回|作废|更正|勘误|假设|示例/u.test(visibleText(row))) break;
    const next = blocks[index + 1];
    // A closing quote can sit immediately outside the bold span. Keep
    // it on the title line without consuming the first word of a note.
    const tail = source.slice(stop(name), stop(row));
    const closing = /^[”’」』）)】》]+(?=\s|$)/u.exec(tail)?.[0] ?? '';
    const subject = m[2] + closing;
    const detail = tail.slice(closing.length).replace(/^\s*[：:]?\s*/u, '');
    let notes: string[] | undefined;
    if (next?.type === 'list' && !next.ordered) {
      if (containsMath(next, source)) break;
      const items = completedRows(source, next, settled);
      if (!items.length) break;
      const children = stepNotes({ type: 'listItem', children: [row, { ...next, children: items }] });
      if (!children) break;
      spoken.push(visibleText(row), ...children.map(visibleText));
      notes = children.map(p => source.slice(offset(p), stop(p)));
      end = stop(items.at(-1)!);
      index++;
    } else {
      // The writing lane has already closed the title line. Give it its
      // branch now, before the explanation or first bullet streams in.
      if (!settled && stop(row) === source.length && !/[。！？!?]$/u.test(source)) break;
      spoken.push(visibleText(row));
      end = stop(row);
    }
    nodes.push({ id: 'n' + nodes.length, ordinal: Number(m[1]), label: subject, detail, notes, icon: issueIcon(subject) });
    index++;
  }
  if (!nodes.length) return;
  const start = base + offset(parent);
  const beat = { start, end: base + end, quote: source.slice(offset(parent), end) };
  const slide: Slide = { key: 'list-' + start, nodes, reasons: true, beat, title, headingDepth: heading?.depth,
    view: 'topics', phase: settled ? 'answer' : 'progress', say: spoken.join('。') };
  return { slide, index };
}

// A bold ordinal belongs to the paragraph in Markdown. Recover a list only
// for contiguous, explicitly numbered step headings with return instructions.
// The original offsets (including the ordinal) still own the quoted source.
function numberedProcedure(blocks: RootContent[], at: number, source: string, settled: boolean, base: number) {
  const children: ListItem[] = [];
  let start = 0;
  for (const p of blocks.slice(at, at + 20)) {
    if (p.type !== 'paragraph' || p.children[0]?.type !== 'strong') break;
    const title = p.children[0];
    const name = title.children[0];
    if (title.children.length !== 1 || name.type !== 'text' || !/^(?:[ \t]*\r?\n|[ \t]*[：:])/u.test(source.slice(stop(title), stop(p)))) break;
    const match = name.value.match(/^(?:第\s*(\d{1,2})\s*步[：:、.．\s]+|(\d{1,2})[.、．)]\s*)([^\d\s].*)$/u);
    if (!match || containsMath(p, source) || !p.children.every(n => simple(n) || n.type === 'break')) break;
    const ordinal = Number(match[1] ?? match[2]);
    if (!children.length) start = ordinal;
    if (ordinal !== start + children.length || widthEm(match[3]) > 40 || widthEm(visibleText(p)) > 240) break;
    const caption = { ...title, children: [{ ...name, value: match[3] }] };
    children.push({ type: 'listItem', position: p.position,
      children: [{ ...p, children: [caption, ...p.children.slice(1)] }] });
  }
  const context = blocks[at - 1];
  const procedure = context && (context.type === 'heading' || context.type === 'paragraph') &&
    /流程|步骤|顺序|操作单|操作卡|值班卡|操作指南|操作规程/u.test(visibleText(context));
  if (!children.length || !procedure && !children.some(item => /回到?\s*[：:]?\s*(?:第|步骤)/u.test(visibleText(item)))) return;
  const list: List = { type: 'list', ordered: true, start, children,
    position: { start: children[0].position!.start, end: children.at(-1)!.position!.end } };
  return listFigure(source, list, settled, base);
}

type TableFigure = (columns: string[], rows: string[][]) => Slide | undefined;

// A response can carry additional conditions or fields. Keep those tied to
// their original event. Two arbitrary columns imply no direction.
const trigger = /^(?:(?:触发|用户)?事件|触发(?:时机|条件|点|方式)|用户(?:操作|动作)|场景|条件|操作|状态|情况|输入|event|trigger|input)$/iu;
const response = /^(?:(?:系统|界面|画板|应用|默认|对应|处理)?(?:行为|响应|操作|动作|反馈|处理方式|结果|处理|输出)|切换到|下一状态|状态变化|action|response|output|behavior)$/iu;
const problem = /^(?:问题|异常|症状|风险|现象|故障|problem|symptom)$/iu;
const remedy = /^(?:对策|解决方案|处理方式|应对措施|解决办法|修复方式|建议|solution|remedy)$/iu;
const magnitudeOnly = /^[+-]?\d+(?:[.,]\d+)*\s*[%％\p{L}]{0,5}$/u;

// Never parse a cell as a standalone Markdown block. A leading '#' is
// literal inside a cell. Only already-validated inline children reach here.
function cellRuns(cell: Nodes) {
  const runs: NonNullable<CastField['runs']> = [];
  function visit(node: Nodes, bold = false, italic = false) {
    if ('children' in node) {
      for (const child of node.children) visit(child, bold || node.type === 'strong', italic || node.type === 'emphasis');
    } else runs.push({ text: node.type === 'html' ? '\n' : visibleText(node), bold, italic, code: node.type === 'inlineCode' });
  }
  visit(cell);
  return runs;
}

function mapping(columns: string[], rows: string[][], cells: TableRow[]): Slide | undefined {
  if (columns.length < 2 || columns.length > 4 || rows.length < 2 || rows.length > 8) return;
  const [from, ...fields] = columns;
  if (!(trigger.test(from) && fields.some(s => response.test(s)))
    && !(problem.test(from) && fields.some(s => remedy.test(s)))) return;
  if (columns.some(s => !s || widthEm(s) > 12) || new Set(columns).size !== columns.length
    || new Set(rows.map(row => row[0])).size !== rows.length
    || rows.some(row => row.length !== columns.length || widthEm(row[0]) > 36
      || widthEm(row.join('')) > 160 || row.some(s => !s || magnitudeOnly.test(s)))) return;
  const nodes = rows.map(([label, ...values], i) => ({
    id: 'pair-' + i, label, icon: iconFor(label, ''),
    attributes: values.map((text, j) => ({ name: fields[j], text, runs: cellRuns(cells[i + 1].children[j + 1]) })),
  }));
  return { key: 'mapping', phase: 'answer', view: 'topics', title: from + ' → ' + fields.join(' · '),
    nodes, paired: true, mapping: true,
    say: nodes.map(n => from + '，' + n.label + '。' + n.attributes.map(a => a.name + '，' + a.text).join('。')).join('\n') };
}

// A single source walk owns heading scope, list boundaries and chart order.
// A paragraph inside a quote, fence or nested list is never a separate fact.
export function readSections(source: string, settled: boolean, tableFigure: TableFigure, prior?: ReturnType<typeof empty>) {
  const resume = prior?.resume;
  const base = resume?.at ?? 0;
  const text = source.slice(base);
  if (!/^(?: {0,3})(?:#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|(?:\*\*|__)(?:第\s*\d{1,2}\s*步|\d{1,2}[.、．)])|[=-]{2,}\s*$)|\|/mu.test(text)) return;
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
    let exceptionHeading = false;
    let reasonTableAt = -1;
    let heading: { label: string; start: number; depth?: number } | undefined;
    let example = false;
    let consumed = 0;
    for (const [i, node] of blocks.entries()) {
      if (i < consumed) continue;
      if (containsMath(node, text)) {
        heading = undefined;
        example = false;
        if (node.type === 'heading') { blockedAt = node.depth; exceptionHeading = false; }
        continue;
      }
      if (node.type === 'heading') {
        heading = undefined;
        example = false;
        exceptionHeading = false;
        if (blockedAt && node.depth > blockedAt) continue;
        const label = visibleText(node).trim();
        blockedAt = uncertain(label) ? node.depth : 0;
        exceptionHeading = !!blockedAt && /问题|异常|返工|退回|出错|怎么办/u.test(label)
          && !/举例|示例|误区|假设|反例|更正|作废|撤回|未确认/u.test(label);
        const simpleTitle = label && literal(label) && node.children.every(simple) && widthEm(label) <= 32;
        const reasons = simpleTitle && reasonCaption(label) && !/引用|原文|假设|举例|例如|示例|演示|比方|模拟/u.test(label);
        if (reasons) reasonTableAt = i + 1;
        if (reasons && blocks[i + 1]?.type === 'paragraph') {
          const group = reasonGroups(blocks, i, text, settled, base);
          if (group) {
            result.figures.push(group.slide);
            consumed = group.index;
            if (!blockedAt) result.headings.push(label);
            continue;
          }
        }
        // A prospective heading can label a literal list of named items.
        // Keep the heading verbatim. Do not mine this section for facts,
        // charts or completed tasks, even if its description mentions them.
        const intro = blocks[i + 1];
        const hasIntro = intro?.type === 'paragraph' && intro.children.every(simple)
          && /[：:]$/u.test(visibleText(intro)) && !illustrative.test(visibleText(intro));
        const next = hasIntro ? blocks[i + 2] : intro;
        if (blockedAt && simpleTitle && (reasons || !illustrative.test(label)) && next?.type === 'list' && !containsMath(next, text)
          && next.children.every(item => item.checked == null && !/撤回|作废|更正|勘误|假设|示例/u.test(visibleText(item)))) {
          // A plain closing note doesn't invalidate preceding named bullets.
          // Only consume the contiguous prefix, leaving the rest on paper.
          const count = next.children.findIndex(item => item.children[0]?.type !== 'paragraph' ||
            item.children[0].children[0]?.type !== 'strong');
          const prefix = reasons || count < 0 ? next : { ...next, children: next.ordered ? [] : next.children.slice(0, count) };
          const list = prefix.children.length && listFigure(text, prefix, settled || count > 0, base,
            hasIntro ? undefined : { label, start: offset(node), depth: node.depth }, label);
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
          if (!relationRows(node)) heading = { label, start: offset(node), depth: node.depth };
          result.headings.push(label);
        }
        continue;
      }
      // Exception captions are often questions. Preserve the question
      // and show the source cells in order, including negative instructions.
      if (node.type === 'table' && !example && (!blockedAt || exceptionHeading || i === reasonTableAt)) {
        const cells = node.children.slice();
        if (!settled && i === blocks.length - 1 && stop(node) === text.length && !text.endsWith('|')) cells.pop();
        const table = sectionTable(cells);
        const permitted = !blockedAt || (table?.reasons
          ? i === reasonTableAt || exceptionHeading : exceptionHeading && !table?.numbers);
        if (table && permitted && cells.length > 1 && !entityColumns(table.columns)
          && !relationTable({ ...node, children: cells })) {
          const { columns, numbers, reasons } = table;
          const start = base + offset(node), end = base + stop(cells.at(-1)!);
          const nodes = cells.slice(1).map((row, i) => {
            const attributes = row.children.map((cell, j) => {
              const runs = cellRuns(cell);
              return { name: columns[j], text: runs.map(run => run.text).join(''), runs };
            });
            if (numbers) {
              const action = attributes[1];
              const label = action.text;
              return { id: 'step-' + i, ordinal: numbers[i], label, action, icon: stepIcon(label.split(/[：:，。]/u)[0], ''),
                attributes: attributes.length > 2 ? attributes.slice(2) : undefined };
            }
            const label = attributes[0].text;
            if (reasons) return { id: 'reason-' + i, label, icon: issueIcon(label), action: attributes[0],
              attributes: attributes.slice(1) };
            return { id: 'case-' + i, label, icon: issueIcon(label), attributes };
          });
          result.figures.push({ key: (numbers ? 'procedure-' : reasons ? 'reasons-' : 'case-') + start,
            view: numbers ? 'steps' : 'topics', title: columns.join(numbers || reasons ? ' · ' : ' → '), nodes,
            namedSteps: !!numbers, reasons, stepColumns: numbers || reasons ? undefined : columns,
            beat: { start, end, quote: source.slice(start, end) }, phase: settled ? 'answer' : 'progress',
            say: cells.slice(1).map(row => row.children.map((cell, j) =>
              columns[j] + '，' + visibleText(cell)).join('。')).join('\n') });
          heading = undefined;
          continue;
        }
      }
      if (blockedAt) continue;
      const title = heading;
      heading = undefined;
      if (node.type === 'paragraph') {
        // Some responses introduce the reasons in prose. Keep that prose
        // outside the quote and only consume the explicitly numbered run.
        const previous = blocks[i - 1];
        if (!example && previous?.type === 'paragraph' && node.children[0]?.type === 'strong'
          && previous.children.every(simple) && !containsMath(previous, text)) {
          const lead = visibleText(previous);
          if (lead.length <= 240 && /(?:列出|以下|下面|可能的?|常见的?).{0,16}(?:原因|成因)/u.test(lead)
            && !/示例|假设|引用|举例|更正|撤回|作废|步骤|流程|顺序/u.test(lead)) {
            const group = reasonGroups(blocks, i, text, settled, base);
            if (group) {
              result.figures.push(group.slide);
              consumed = group.index;
              continue;
            }
          }
        }
        if (!example && !parallelCaption(title?.label ?? '') && node.children[0]?.type === 'strong') {
          const steps = numberedProcedure(blocks, i, text, settled, base);
          if (steps) {
            result.figures.push(steps);
            consumed = i + steps.nodes.length;
            continue;
          }
        }
        const value = visibleText(node).trim();
        const caption = node.children.length === 1 && (node.children[0].type === 'strong' ||
          node.children[0].type === 'text' && parallelCaption(value) && !uncertain(value))
          && /[：:]$/u.test(value) && widthEm(value) <= 36 && literal(value)
          && simple(node.children[0]) && !illustrative.test(value);
        if (caption && blocks[i + 1]?.type === 'list') {
          heading = { label: value.slice(0, -1), start: offset(node) };
        }
        example = /[：:]$/u.test(value) && (illustrative.test(value) || (!caption && uncertain(value)));
        result.paragraphs.push({ start: base + offset(node), end: base + stop(node) });
        continue;
      }
      if (example) { example = false; continue; }
      if (node.type === 'list') {
        // The introductory paragraph stays outside the figure's source
        // range. Only inherit the enclosing heading's list semantics.
        const intro = blocks[i - 1], parent = blocks[i - 2];
        // Leave both sides in the same source passage. A numbered
        // alternative is not the next step after its sibling.
        const complete = { ...node, children: completedRows(text, node, settled) };
        if (relationRows(complete, intro, text)) continue;
        if (decisionFor(complete) || (intro?.type === 'paragraph' && decisionFor(intro, complete))) continue;
        // An introductory line and its bullets form one drawing from the
        // first completed row. Do not switch to a topic grid on row two.
        const first = node.children[0]?.children[0];
        if (!node.ordered && !reasonCaption(title?.label ?? '') && intro?.type === 'paragraph' && !relationRows(intro) && first?.type === 'paragraph'
          && first.children[0]?.type !== 'strong' && !containsMath(intro, text)
          && result.paragraphs.at(-1)?.start === base + offset(intro)) {
          const rows = completedRows(text, node, settled);
          const branch = fork(intro, { ...node, children: rows });
          if (branch?.list) {
            const start = offset(intro), end = stop(rows[branch.leaves.length - 1]);
            const beat = { start: base + start, end: base + end, quote: text.slice(start, end) };
            const icons = branchIcons(branch.leaves.map(row => row.text));
            result.paragraphs.pop();
            result.figures.push({ key: 'list-' + beat.start, view: 'topics', title: branch.subject,
              phase: settled ? 'answer' : 'progress', beat, fork: branch,
              nodes: branch.leaves.map(({ text }, i) => ({ id: 'n' + i, label: text, icon: icons[i] })),
              say: [branch.subject, ...branch.leaves.map(row => row.text)].join(' ') });
            continue;
          }
        }
        const parallel = !title && intro?.type === 'paragraph' && parent?.type === 'heading'
          && parent.children.every(simple) && parallelCaption(visibleText(parent))
          && !/步骤|顺序|依次|流程|先后|逐步|示例|举例/u.test(visibleText(intro));
        const figure = listFigure(text, node, settled, base, title, parallel ? visibleText(parent) : '');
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
        if (entityColumns(columns) || relationTable({ ...node, children: cells })) continue;
        if (!columns.every(s => literal(s) && !uncertain(s)) || rows.some(row => !row.every(literal))
          || columns.some(s => /预测|预估|估算|推算|模拟|forecast|predict/iu.test(s))) continue;
        const chart = mapping(columns, rows, cells) ?? tableFigure(columns, rows);
        if (!chart) continue;
        if (!settled && cells.length !== node.children.length && chart.view !== 'trend' && !chart.mapping) continue;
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
export function paperPassages(text: string, drawings: readonly Slide[], committed = false) {
  // A complete path is already a block even before the next list arrives.
  // Otherwise the first path is drawn above its own heading and repeated
  // in the answer until another block enables inline placement.
  if (!drawings.some(d => (committed && (d.view === 'trail' || d.view === 'cluster')) ||
    ['steps', 'topics', 'checklist', 'trend', 'cause', 'choice', 'contrast', 'projection'].includes(d.view))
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

// Check the most recent possible stop first. Mask completed math and
// code spans only for the boundary test, never for slicing the source.
function sentenceEnd(line: string) {
  if (/^(?: {4}|\t| {0,3}(?:[-+*>]|#{1,6}|\d+[.)])\s)/u.test(line)) return 0;
  // Two closed pairs are enough to start the drawing. Leave the next
  // separator and any unfinished pair in the writing lane. Use the same
  // parser as the final answer, including its checks on qualifiers.
  if (line.includes('→') && !/[|`*~<>$\\[\]]/u.test(line)) {
    const pairs = [...line.matchAll(/“[^“”→]+→[^“”→]+”|「[^「」→]+→[^「」→]+」|『[^『』→]+→[^『』→]+』|"[^"→]+→[^"→]+"/gu)];
    const last = pairs.at(-1);
    if (last && pairs.length >= 2) {
      const end = last.index + last[0].length;
      if (/^\s*[、，,；;]?\s*(?:$|[“「『"])/u.test(line.slice(end))) {
        const blocks = markdownBlocks(line.slice(0, end));
        if (blocks.length === 1 && blocks[0].type === 'paragraph' && quotedExamples(blocks[0])) return end;
      }
    }
  }
  const stops = [...line.matchAll(/(?:[。！？]|[.!?](?=[”’"')]*\s))[”’"』」）)]*(?:\*\*)?/gu)];
  for (let i = stops.length - 1; i >= 0; i--) {
    const end = stops[i].index + stops[i][0].length;
    const prefix = line.slice(0, end);
    if (/(?:\b[A-Z]|\b(?:Dr|Mr|Mrs|Ms|Prof|vs|etc)|\b\w\.\w)\.$/u.test(prefix)) continue;
    const plain = protectMarkdownMath(prefix).replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/gu, '');
    if (!/[|`~<>$\\[\]]/u.test(plain) && (plain.match(/\*\*/gu)?.length ?? 0) % 2 === 0) return end;
  }
  return 0;
}

// Keep the unfinished phrase out of both the paper and the scene index.
// Both consume exactly the same prefix on the same render. Never divide
// a code block, table row, list item or inline formula at a full stop.
export function writingBoundary(source: string, lineClosed = false) {
  if (!source || source.length > 64000) return;
  if (lineClosed) return { paper: source, writing: '' };
  const start = source.lastIndexOf('\n') + 1;
  const line = source.slice(start);
  // Keep multi-line literals in one Markdown tree, then resume on the
  // very next ordinary line. A closed formula must not disable the rest
  // of an answer. Ignore math delimiters inside code.
  if (/^ {0,3}(?:`{3}|~{3}|\$\$)/mu.test(source)) {
    let fence = '';
    let math = false;
    for (const row of source.slice(0, start).split('\n')) {
      const mark = row.match(/^ {0,3}(`{3,}|~{3,})/u)?.[1];
      if (fence) {
        if (mark?.startsWith(fence) && row.trim() === mark) fence = '';
      } else if (mark && !math) fence = mark;
      else if (math || /^ {0,3}\$\$/u.test(row)) {
        if ((row.match(/(?<!\\)\$\$/gu)?.length ?? 0) % 2) math = !math;
      }
    }
    // Don't unmount the writing lane when a literal begins. Only finished
    // code lines go on the paper. A display formula stays in one renderer.
    if (math || (!fence && /^ {0,3}\$\$/u.test(line))) return { paper: source, writing: '' };
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/u)?.[1];
    if (marker && (!fence || (marker.startsWith(fence) && line.trim() === marker))) {
      return { paper: source, writing: '' };
    }
    if (fence) {
      return { paper: source.slice(0, start).trimEnd(), writing: line, literal: true };
    }
  }
  const end = start + sentenceEnd(line.slice(0, 640));
  // A single short line can be the public introduction to a tool call.
  // Keep it visible next to the question until a new sentence, line or
  // work event establishes its role. No timer or second model call.
  if (!start && end === line.length && widthEm(line) <= 36 &&
    !/[。！？!?→]|->/u.test(line.slice(0, -1))) return { paper: '', writing: line };
  return { paper: source.slice(0, end).trimEnd(), writing: source.slice(end).trimStart() };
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
