import { wavePaths, type WavePath } from './board-wave.ts';
import type { Nodes, Paragraph, RootContent } from 'mdast';
import { widthEm } from 'weave-cast';
import { containsMath, inkBlock, markdownBlocks, stepNotes, visibleText } from './board-local.ts';
import { sectionIndex, topicsOf, type TopicSet } from './board-answer-topics.ts';
import { tradeoffsOf, type Tradeoffs } from './board-answer-tradeoffs.ts';
import { comparisonOf, type Comparison } from './board-answer-comparison.ts';
import { listItems, parallelCaption, publicSentences } from './board-sentence.ts';

// The map is an index into ONE public answer. Every selectable part must
// resolve to its own passage in that snapshot, including after a revision.
type Point = { label: string; quote: string; start: number; cue?: string; detail?: string; fields?: string[] };
export type AnswerMap = {
  kind: 'contrast' | 'cause' | 'shift' | 'route' | 'group' | 'sequence' | 'sum' | 'different';
  heading?: Point;
  thesis?: Point;
  points: Point[];
  link?: string;
  qualifier?: Point;
};

const unsafe = /[？?]|例如|比如|举例|举个例子|假如|假设|示例|假定|仅供|待确认|尚未证实|如果|除非|不一定|未必/u;
const correction = /^(?:更正|修正前文|撤回|作废|推翻|取消此前|忽略上文|勘误|更改上述)/u;
const short = (s: string, max = 20) => !!s && !/[\n<>]|https?:\/\/|…|\.\.\./u.test(s) && widthEm(s) <= max;
const simple = (node: Nodes): boolean => node.type === 'text' || node.type === 'inlineCode'
  || (node.type === 'strong' || node.type === 'emphasis') && node.children.every(simple);
const summary = /^(?:先说结论|结论先行|核心结论|概括起来|一句话(?:总结|版本|概括)?|简短回答|结论|总结)[：:]\s*/u;
const caption = (s: string) => s.trim().replace(summary, '').replace(/[。；：]$/u, '').trim();
const operational = /(?:我(?:先|会|没|正在|已经|无法)|工具调用|仓库|工作区|权限不足|命令失败|基于你的描述|仅供参考)/u;
const hasCode = (node: Nodes): boolean => node.type === 'inlineCode' || 'children' in node && node.children.some(hasCode);

function cite(node: Nodes, source: string, label: string): Point {
  const start = node.position!.start.offset!;
  return { label, start, quote: source.slice(start, node.position!.end.offset!) };
}

// Do not promote a fragment out of a conditional, example, aside or
// negated scope. A contrast keeps its actual polarity words on both sides.
function relation(p: Paragraph, source: string): AnswerMap | undefined {
  if (!p.children.every(simple) || hasCode(p)) return;
  const text = visibleText(p).trim();
  if (unsafe.test(text) || operational.test(text) || /但(?:是)?[，,]|例外|除外|实际并|上述说法/u.test(text)) return;
  const point = (s: string) => cite(p, source, s.trim());
  for (const segment of publicSentences(text)) {
    const line = caption(segment);
    // Preserve an explicitly paired change, including the words that
    // identify each side. The surrounding sentence stays in its citation.
    const change = line.match(/^([^：。；]{1,42})：((?:旧|原来|之前|过去|以前|从前)[^，；。]{2,28})，((?:新|现在|之后|后来|如今)[^，；。]{2,28})$/u);
    if (change && !/可能|也许|暂且|未必|不要|避免|反例|假设/u.test(line)) {
      const title = p.children.find(n => n.type === 'strong' && change[1].endsWith(visibleText(n)));
      if (title && short(visibleText(title))) {
        return { kind: 'contrast', heading: point(visibleText(title)), points: [point(change[2]), point(change[3])] };
      }
    }
    if (!short(line, 78) || /[（()）]|^[-*#]|并不是说|不是说/u.test(line)) continue;
    // A word equation in a public explanation is literal shorthand,
    // not a numeric calculation. Never split programming expressions.
    const equation = line.match(/(?:^|；)\s*([\p{Script=Han}]{2,12})\s*[=＝]\s*([\p{Script=Han} +＋]+)$/u);
    if (equation && !/不|否|非|没|未|不是/u.test(equation[1])) {
      const items = equation[2].split(/[+＋]/u).map(s => s.trim());
      if (items.length >= 2 && items.length <= 5 && items.every(s => s.length >= 2 && short(s, 12))) {
        return { kind: 'sum', heading: point(equation[1]), points: items.map(point) };
      }
    }
    const difference = line.match(/^([^，。；：]{2,22})(不等于|≠)([^，。；：]{2,22})$/u);
    if (difference && !/并非|不能|不是|否认/u.test(line)) {
      return { kind: 'different', link: difference[2], points: [point(difference[1]), point(difference[3])] };
    }
    // A stated reason can follow the observation. Orient the diagram from
    // reason to effect while keeping the citation in its original order.
    const direct = line.match(/^(?:因为|由于)([^，。；：]{2,34})[，,]\s*(?:所以|因此|因而)([^，。；：]{2,34})$/u);
    const reverse = line.match(/^([^，。；：]{2,32})[，,]\s*(?:是因为|原因是|这是因为)([^，。；：]{2,34})$/u);
    if ((direct || reverse) && !/或许|可能|并非|并不是|不是因为|大概|据说|也许|假如|[“”「」]|^[因由].*是因为/u.test(line)) {
      const parts = direct ? [direct[1], direct[2]] : [reverse![2], reverse![1]];
      return { kind: 'cause', points: parts.map(point) };
    }
    const effect = line.match(/^([^，。；：]{0,15}?)之所以([^，。；：]{2,20})[，,]?是因为(.{2,34})$/u);
    if (effect && !/可能|也许|并非|未必|并不|不是因为/u.test(line)) {
      return { kind: 'cause', heading: effect[1] ? point(effect[1]) : undefined,
        points: [point(effect[3]), point(effect[2])] };
    }
    const cause = line.match(/^([^，。；：]{2,26}?)(使得|造成了|造成|引发了|引发|导致了|导致)([^，。；：]{2,30})$/u);
    if (cause && !/没有|未|不|没|可能|也许|未必|会|疑似|担心|防止|避免|恐怕|容易|或|一旦|若/u.test(line)) {
      return { kind: 'cause', link: cause[2], points: [point(cause[1]), point(cause[3])] };
    }
    const pair = line.match(/^([^，。；：]{0,16}?)(不是|不在于|并非|不要|不应|无需)([^，。；]{2,28})[，,]\s*(而是|而在于|而应|而要|应该|要)([^，。；]{2,28})$/u);
    if (pair && !/不|没|未|若|仅|只|能否/u.test(pair[1]) && !/^(?:只有|仅仅|说)/u.test(pair[3])) {
      const pronoun = /^(?:这|那|它|这个|那个|这些|那些)$/u.test(pair[1]);
      return { kind: 'contrast', heading: pair[1] && !pronoun ? point(pair[1]) : undefined,
        points: [{ ...point(pair[3]), cue: pronoun ? pair[1] + pair[2] : pair[2] }, { ...point(pair[5]), cue: pair[4] }] };
    }
    const shift = line.match(/^(?:([^，。；：]{2,18})：)?([^，。；：]{0,18}?)从([^，。；]{2,28}?)(转向|转到|转变为|切换到|变为|改为|改成|变成|换成|迁移到)([^，。；]{2,28})(?:，(.{2,36}))?$/u);
    if (shift && !/不|没|未|若|可能|能否|也许|禁止|别|避免/u.test(line)) {
      return { kind: 'shift', thesis: shift[1] ? point(shift[1]) : undefined,
        heading: shift[2] ? point(shift[2]) : undefined, link: shift[4],
        points: [{ ...point(shift[3]), cue: '从' }, point(shift[5])],
        qualifier: shift[6] ? point(shift[6]) : undefined };
    }
    const [title, payload, extra] = line.split('：');
    if (extra !== undefined || payload && !short(title, 24)) continue;
    const terms = payload ?? title;
    if (terms.includes('→') && !/[←↔]|不能|不应|并非|不是|禁止/u.test(line)) {
      const labels = terms.split('→').map(s => s.trim());
      if (labels.length >= 2 && labels.length <= 5 && labels.every(x => short(x, 15) && !/[，；]/u.test(x))) {
        return { kind: 'route', heading: payload ? point(title) : undefined, points: labels.map(point) };
      }
    }
    const group = line.match(/^([^，。；]{2,18}?)(包括|包含|分为|分成|由)([^，。；：]{3,66})$/u);
    if (!group || /不|没|未|并非|可能|只需|若/u.test(group[1])) continue;
    if (group[2] === '由' && !/(?:组成|构成)$/u.test(group[3])) continue;
    const labels = listItems(group[2] === '由' ? group[3].replace(/(?:组成|构成)$/u, '') : group[3]);
    if (labels.length >= 2 && labels.length <= 5 && labels.every(x => short(x, 14))) {
      return { kind: 'group', heading: point(group[1]), link: group[2] === '由' ? undefined : group[2], points: labels.map(point) };
    }
  }
}

// A route inside a list is local to its item. Only lift a single,
// explicitly highlighted route with its own heading, never splice rows.
function listRoute(node: RootContent, source: string): AnswerMap | undefined {
  if (node.type !== 'list' || node.children.length > 16) return;
  let route: AnswerMap | undefined;
  for (const row of node.children) {
    const p = row.children[0];
    if (row.checked != null || row.children.length !== 1 || p?.type !== 'paragraph') continue;
    if (!p.children.some(n => n.type === 'strong' && visibleText(n).includes('→'))) continue;
    if (route || /(?:反例|错误|禁止|不要|不能|避免|不应|假设|不推荐)/u.test(visibleText(p).split('→')[0])) return;
    const candidate = relation(p, source);
    if (candidate?.kind !== 'route' || !candidate.heading) return;
    route = candidate;
  }
  return route;
}

function named(p: Paragraph, source: string) {
  if (!p.children.every(simple)) return;
  const first = p.children[0];
  const text = visibleText(p).trim();
  const label = first?.type === 'strong' ? visibleText(first).trim().replace(/[：。]$/u, '')
    : text.match(/^([^。！？，；：\n]{2,16})[：]/u)?.[1];
  if (!label || !short(label, 26) || unsafe.test(label) || correction.test(text)) return;
  if (!text.startsWith(label) || !/^(?:$|[：:，。\s—（(])/u.test(text.slice(label.length))) return;
  const point = cite(p, source, label);
  // Keep the definition with the term. Never clip a qualification to
  // fit the overview or promote the first half of an unfinished sentence.
  const detail = text.slice(label.length).replace(/^[：:，。\s—]+/u, '');
  if (short(detail, 30) && !/[：:，,；;—]$/u.test(detail) && !hasCode(p)) point.detail = detail;
  return point;
}

// A heading owns its local list. Never take the first few of a larger
// group, or connect independent bullets as successive steps.
function groupAt(nodes: RootContent[], index: number, source: string): AnswerMap | undefined {
  const node = nodes[index];
  if (node.type !== 'list' && node.type !== 'paragraph') return;
  const prior = nodes[index - 1];
  const context = prior && (prior.type === 'heading' || prior.type === 'paragraph') ? visibleText(prior).trim() : '';
  if ((unsafe.test(context) && prior?.type !== 'heading') || /示例|举例|反例|假设/u.test(context)) return;
  // An author can introduce a set at the end of a much longer paragraph.
  // Use the whole introductory sentence, retaining the paragraph as proof.
  const intro = prior?.type === 'paragraph' && /[：:]$/u.test(context)
    ? context.split(/[。！!]/u).at(-1)!.trim() : context;
  const heading = short(intro, 32) && (prior.type === 'heading' || /[：:]$/u.test(intro)
    || prior.type === 'paragraph' && prior.children.length === 1 && prior.children[0].type === 'strong')
    ? cite(prior, source, caption(intro)) : undefined;
  let points: (Point | undefined)[];
  if (node.type === 'list') {
    if (node.children.length < 2 || node.children.length > 5) return;
    points = node.children.map(item => {
      const p = item.children[0];
      if (item.checked != null || p?.type !== 'paragraph') return;
      if (item.children.length === 1) return named(p, source);
      if (node.ordered && stepNotes(item)) {
        const point = named(p, source);
        if (point) return cite(item, source, point.label);
      }
    });
  } else if (heading || /^1[.、．]/u.test(visibleText(node).trim())) {
    points = [];
    // A numbered subheading may own lists between it and its next sibling.
    // Keep the entire section as evidence and reject gaps, never a prefix.
    const numbering = /^(\d{1,2})[.、．]\s*/u;
    const numbered = numbering.test(visibleText(node).trim());
    for (let at = index; at < nodes.length; at++) {
      const n = nodes[at];
      if (n.type === 'heading' || n.type === 'thematicBreak') break;
      const point = n.type === 'paragraph' ? named(n, source) : undefined;
      // An explicitly named paragraph can own a following explanation
      // in bullets. Keep the whole list in that label's citation. A final
      // conclusion belongs to the chapter, never to just the last side.
      if (!numbered && node.children[0]?.type === 'strong') {
        const previous = points.at(-1);
        const prior = nodes[at - 1];
        if (previous && prior?.type === 'paragraph' && prior.children[0]?.type === 'strong'
          && n.type === 'list' && n.children.length <= 8 && n.children.every(row => row.checked == null
            && row.children.length === 1 && row.children[0].type === 'paragraph'
            && row.children[0].children.every(simple) && !correction.test(visibleText(row).trim()))) {
          previous.quote = source.slice(previous.start, n.position!.end.offset!);
          delete previous.detail;
          continue;
        }
        const next = nodes[at + 1];
        if (points.length >= 2 && n.type === 'paragraph' && n.children[0]?.type === 'text'
          && /^(?:所以|因此|综上|总之|综合来看|总的来说)/u.test(n.children[0].value)
          && (!next || next.type === 'heading' || next.type === 'thematicBreak')) break;
      }
      if (numbered) {
        const match = n.type === 'paragraph' && visibleText(n).trim().match(numbering);
        if (!match) {
          const previous = points.at(-1);
          if (!previous) return;
          const supportingText = n.type === 'paragraph' && n.children.every(simple) && !point;
          const supportingList = n.type === 'list' && !n.ordered && n.children.length <= 6 &&
            n.children.every(row => row.children.length === 1 && row.children[0].type === 'paragraph'
              && row.children[0].children.every(simple));
          if (!supportingText && !supportingList) return;
          previous.quote = source.slice(previous.start, n.position!.end.offset!);
          continue;
        }
        if (!point || Number(match[1]) !== points.length + 1) return;
        point.label = point.label.slice(match[0].length);
        if (!point.label) return;
      }
      if (!point || points.length === 5) return;
      points.push(point);
    }
  } else return;
  if (points.length < 2 || points.length > 5 || points.some(p => !p) ||
      new Set(points.map(p => p?.label)).size !== points.length) return;
  const count = heading?.label.match(/(?<!第)([一二两三四五六七八九十]|\d+)\s*[个条项种步类点]/u)?.[1];
  if (count) {
    const expected = Number(count) || '一二三四五六七八九十'.indexOf(count.replace('两', '二')) + 1;
    if (expected !== points.length) return;
  }
  const ordered = node.type === 'list' ? node.ordered && (node.start ?? 1) === 1 : /^\d{1,2}[.、．]/u.test(visibleText(node));
  if (node.type === 'list' && node.ordered && !ordered) return;
  return { kind: ordered && !parallelCaption(heading?.label || '') ? 'sequence' : 'group', heading, points: points as Point[] };
}

// When several alternatives use the same fields, drawing just the first
// list promotes one side of a comparison. Require an entire sibling set
// under one heading, with the same field order and a citation per side.
function alternativesAt(nodes: RootContent[], index: number, source: string): AnswerMap | undefined {
  const heading = nodes[index];
  if (heading.type !== 'heading' || !heading.children.every(simple)) return;
  const title = visibleText(heading).trim();
  if (!short(title, 38) || /示例|举例|反例|假设|勘误/u.test(title)) return;
  const points: Point[] = [];
  for (let i = index + 1; i < nodes.length; i += 2) {
    const label = nodes[i], list = nodes[i + 1];
    if (label.type === 'heading' || label.type === 'thematicBreak') break;
    if (points.length >= 5 || label.type !== 'paragraph' || label.children.length !== 1
      || label.children[0].type !== 'strong' || !simple(label.children[0])
      || list?.type !== 'list' || list.ordered || list.children.length < 2 || list.children.length > 5) return;
    const name = caption(visibleText(label));
    if (!short(name, 24) || unsafe.test(name)) return;
    const fields: string[] = [];
    for (const item of list.children) {
      const p = item.children[0];
      if (item.checked != null || item.children.length !== 1 || p?.type !== 'paragraph') return;
      const field = named(p, source);
      if (!field || !short(field.label, 12) || fields.includes(field.label)
        || (points.length && points[0].fields?.[fields.length] !== field.label)) return;
      fields.push(field.label);
    }
    if (points.length && fields.length !== points[0].fields?.length) return;
    const start = label.position!.start.offset!;
    points.push({ label: name, fields, start, quote: source.slice(start, list.position!.end.offset!) });
  }
  if (points.length < 2 || new Set(points.map(p => p.label)).size !== points.length) return;
  return { kind: 'group', heading: cite(heading, source, title), points };
}

function localMap(nodes: RootContent[], source: string): AnswerMap | undefined {
  const first = nodes.findIndex(n => n.type === 'paragraph');
  let section = '';
  let sectionPoint: Point | undefined;
  let group: AnswerMap | undefined;
  let choice: AnswerMap | undefined;
  let score = 0;
  let lead: Point | undefined;
  for (const [i, node] of nodes.entries()) {
    if (node.type === 'heading') {
      // A lead in another section can describe a different set entirely.
      // Do not make it the thesis of this section's numbered items.
      lead = undefined;
      section = visibleText(node).trim();
      sectionPoint = node.children.every(simple) && short(section, 28) ? cite(node, source, section) : undefined;
      if (!group || !group.heading) group = alternativesAt(nodes, i, source) ?? group;
    }
    if (/示例|举例|反例|假设|勘误/u.test(section)) continue;
    if (!choice && node.type === 'list' && !/错误|禁止|不要|避免|不推荐/u.test(section)) {
      const previous = nodes[i - 1];
      if (!previous || previous.type !== 'paragraph' || !unsafe.test(visibleText(previous))) {
        choice = listRoute(node, source);
      }
    }
    if (node.type === 'paragraph') {
      const text = visibleText(node).trim();
      const conclusion = summary.test(text) || /总结|结论|小结|一句话/u.test(section);
      const emphasized = node.children[0]?.type === 'strong';
      const primary = i === first || nodes[i - 1]?.type === 'heading';
      // Prefer a stated conclusion and the author's own emphasized claims.
      // Avoid promoting an incidental relation from deep in an example.
      if (primary || conclusion || emphasized || i === first + 1) {
        const weight = conclusion ? 5 : emphasized && primary ? 4 : i === first ? 3 : primary ? 2 : 1;
        if (weight > score) {
          const map = relation(node, source);
          if (map) { score = weight; choice = map; }
        }
        if (!lead && primary && node.children.every(simple) && !operational.test(text)) {
          const sentence = publicSentences(text)[0] ?? '';
          const line = caption(sentence);
          if (short(line, 54) && /[。！]$/u.test(sentence) && !unsafe.test(sentence)
            && !/^(?:我|让我们|好的|收到|首先|下面|先看|但是|不过|然而)/u.test(line)
            && !/^(?:不过|除非|除外|然而|但)/u.test(text.slice(sentence.length).trim())) {
            lead = cite(node, source, line);
          }
        }
      }
    }
    if (i < 26 && (!group || !group.heading)) {
      const candidate = groupAt(nodes, i, source);
      // Detached from the paragraph, a pronoun no longer identifies the
      // subject of the diagram. Use the cited section or omit the caption.
      const label = candidate?.heading?.label;
      if (candidate && (!label || /^(?:这句|上面|以上|以下|如下|前面|下面|这几|上述|这里)/u.test(label)
        || /^(?:把|将|让|用|对|给|从|为)?(?:它|这些|这个|这两|这类|那[个些]|前者|后者)/u.test(label))) {
        candidate.heading = sectionPoint;
      }
      if (candidate && (!group || candidate.heading)) {
        if (lead && lead.start < (candidate.heading ?? candidate.points[0]).start) candidate.thesis = lead;
        group = candidate;
      }
    }
  }
  if (choice) return choice;
  if (!group) return;
  return group.heading || group.thesis ? group : undefined;
}

// Only associate a label with content inside its own chapter. The renderer
// matches these titles against the headings that actually survived layout.
export type ChapterBranch = {
  title: string;
  note?: string;
  fields?: string[];
  kind?: 'members' | 'path' | 'columns' | 'heading' | 'terms' | 'first' | 'subheads' | 'subtitles';
  count?: number;
};
export type ChapterTree = { root?: string; branches: ChapterBranch[] };

function sentenceOf(p: Paragraph, limit = 42) {
  if (!p.children.every(simple) || hasCode(p)) return;
  const text = visibleText(p).trim();
  const first = publicSentences(text)[0];
  if (!first || !short(first, limit) || operational.test(first) || unsafe.test(first)
    || /^(?:我|先看|下面|以上|首先|这[些几]个|好的|收到|例如|具体|但是|然而|所以|否则)/u.test(first)
    || /^(?:但|然而|不过|除非|反过来|只是|例外|前提)/u.test(text.slice(first.length).trim())
    || /[：:，,；;]$/u.test(first)) return;
  if (first === text || /[。！.!]$/u.test(first)) return first;
}

function highlights(p: Paragraph) {
  // Terms are shown as a quotation of the author's emphasis. They do
  // not establish a direction, outcome, or relationship between them.
  const fields = p.children.filter(n => n.type === 'strong' || n.type === 'inlineCode')
    .map(n => visibleText(n).trim());
  if (fields.length === 1 && /^[\w.-]+(?:\s+\/\s+[\w.-]+){1,3}$/u.test(fields[0])) return fields;
  if (fields.length < 2 || fields.length > 4 || new Set(fields).size !== fields.length
    || !fields.every(field => short(field, 14) && !/[。；！？]/u.test(field))
    || widthEm(fields.join('')) > 32) return;
  return fields;
}

function chapterContent(title: string, body: RootContent[], source: string): ChapterBranch {
  const branch: ChapterBranch = { title };
  if (/示例|反例|假设|演示|勘误/u.test(title)) return branch;
  // A bold, numbered subheading may share a paragraph with the prose
  // beneath it. Keep every heading in the series or none of them.
  const subtitles = body.flatMap(n => {
    const first = n.type === 'paragraph' && n.children[0];
    if (!first || first.type !== 'strong' || !simple(first)) return [];
    const text = visibleText(first).trim();
    return /^\d+[.、．](?!\d)/u.test(text) ? [text] : [];
  });
  if (subtitles.length >= 2 && subtitles.length <= 5 && widthEm(subtitles.join('')) <= 84
    && subtitles.every((s, i) => Number.parseInt(s, 10) === i + 1 && short(s, 32))) {
    return { title, fields: subtitles, kind: 'subtitles' };
  }
  // A standalone name over a list describes only that list.
  if (body[0]?.type === 'paragraph' && body[0].children.length === 1
    && body[0].children[0].type === 'strong' && body[1]?.type === 'list'
    && body[2]?.type === 'paragraph' && body[2].children[0]?.type === 'strong') return branch;
  // A chapter may already state both the subject and the recommendation.
  // Split once, retaining the entire right side including any negation.
  const pair = title.match(/^([^“”「」？。！？：]{2,22})：\s*(.{3,52})$/u);
  if (pair && !/^(?:https?|file)$/iu.test(pair[1]) && short(pair[2], 40)) {
    return { title, kind: 'heading', note: pair[2] };
  }
  let note: string | undefined;
  // Only use the opening explanation or a complete set. A sample of the
  // first few bullets could silently omit the exception or the best option.
  for (const node of body.slice(0, 3)) {
    if (node.type === 'paragraph') {
      const text = visibleText(node).trim();
      if (correction.test(text) || operational.test(text) || !node.children.every(simple)) break;
      if (!/示例|举例|例如|假设/u.test(text)) {
        const fields = highlights(node);
        if (fields && widthEm(fields.join('')) <= 32) return { title, fields, kind: 'terms' };
      }
      if (unsafe.test(text)) break;
      const path = relation(node, source);
      if (path?.kind === 'route' && !path.heading) {
        const fields = path.points.map(p => p.label);
        if (widthEm(fields.join('')) <= 27) return { title, fields, kind: 'path' };
      }
      const line = sentenceOf(node, 58);
      if (!note && line && widthEm(line) >= 4 && !title.includes(caption(line))) note = line;
      if (!/[：:]$/u.test(text)) break;
    } else if (node.type === 'list' && node.children.length >= 2 && node.children.length <= 16) {
      const fields = node.children.map(row => {
        const p = row.children[0];
        if (p?.type !== 'paragraph' || row.checked != null || !p.children.every(simple)) return '';
        const first = p.children[0];
        const label = first?.type === 'strong' ? visibleText(first).trim().replace(/[：。]$/u, '')
          : named(p, source)?.label ?? sentenceOf(p);
        return label && short(label, 14) && !unsafe.test(label) && !/[！？；，、]$/u.test(label) ? label : '';
      });
      if (fields.length <= 5 && fields.every(Boolean) && new Set(fields).size === fields.length && widthEm(fields.join('')) <= 34) {
        return { title, fields, kind: 'members' };
      }
      if (!note) {
        // A recommendation in a list may follow a discussion of alternatives.
        // Accept only one explicitly stated recommendation in the chapter.
        const advice = node.children.flatMap(row => {
          const p = row.children[0];
          if (p?.type !== 'paragraph' || row.children.length !== 1 || !p.children.every(simple)
              || hasCode(p) || row.checked != null) return [];
          const text = visibleText(p).trim();
          if (unsafe.test(text) || operational.test(text) || correction.test(text)) return [];
          const last = publicSentences(text).at(-1);
          return last && /^(?:建议|更稳妥的|更可靠的|更好的做法|优先考虑|推荐|首选|关键在于)/u.test(last)
            && short(last, 44) && /[。！]$/u.test(last) ? [last] : [];
        });
        if (advice.length === 1) note = advice[0];
      }
      // A whole first entry is an example, not the entire set. Show its
      // scope explicitly. Never abbreviate a row or hide a check state.
      const row = node.children[0];
      const p = row.children[0];
      if (!note && row.checked == null && row.children.length === 1 && p?.type === 'paragraph'
        && p.children.every(simple) && (!node.ordered || node.start === 1)) {
        const first = visibleText(p).trim();
        if (short(first, 46) && !correction.test(first) && !operational.test(first)) {
          return { title, kind: 'first', count: node.children.length, note: first };
        }
      }
      break;
    } else if (node.type === 'table') {
      const fields = node.children[0].children.map(cell => visibleText(cell).trim());
      if (fields.length >= 2 && fields.length <= 4 && fields.every(x => short(x, 10))
        && new Set(fields).size === fields.length && widthEm(fields.join('')) <= 28) {
        return { title, fields, kind: 'columns' };
      }
      break;
    } else break;
  }
  return { title, note };
}

function chapterLevel(nodes: RootContent[]) {
  const headings = nodes.flatMap((node, i) => node.type === 'heading' ? [{ node, i }] : []);
  const depth = [1, 2, 3].find(d => headings.filter(h => h.node.depth === d).length >= 2);
  if (!depth) return;
  const level = headings.filter(h => h.node.depth === depth);
  if (headings.some(h => h.node.depth < depth && h.i > level[0].i)) return;
  return { headings, depth, level };
}

function chapterTree(nodes: RootContent[], source: string, chapters = chapterLevel(nodes)): ChapterTree | undefined {
  // The eight-branch drawing limit does not change chapter boundaries.
  // Longer answers still need the outline above a chapter-local chart.
  if (!chapters || chapters.level.length > 8) return;
  const { headings, depth, level } = chapters;
  const branches = level.map(({ node, i }, index): ChapterBranch => {
    const title = visibleText(node).trim();
    const end = level[index + 1]?.i ?? nodes.length;
    const children = headings.filter(h => h.i > i && h.i < end);
    // Use a complete set of sibling headings, never fuse the first
    // subsection's text into the parent or include the next chapter.
    const fields = children.filter(h => h.node.depth === depth + 1).map(h => visibleText(h.node).trim());
    if (fields.length >= 2 && fields.length <= 5 && fields.every(s => short(s, 32))
      && new Set(fields).size === fields.length && widthEm(fields.join('')) <= 88) {
      return { title, kind: 'subheads', fields };
    }
    return chapterContent(title, nodes.slice(i + 1, children[0]?.i ?? end), source);
  });
  if (new Set(branches.map(b => b.title)).size !== branches.length) return;
  const intro = nodes.slice(0, level[0].i).find(n => n.type === 'paragraph');
  // Only an explicit closing summary or an intact stand-alone lead may
  // sit above all branches. Don't use a local chapter as the root.
  const last = nodes.at(-1);
  const closing = last?.type === 'paragraph' && summary.test(visibleText(last).trim()) ? sentenceOf(last) : undefined;
  const lead = intro && sentenceOf(intro);
  const emphasis = intro?.children.at(-1);
  const line = emphasis?.type === 'strong' ? visibleText(emphasis).trim() : '';
  const explicit = intro && line && short(line, 62) && /[。！]$/u.test(line)
    && !unsafe.test(visibleText(intro)) && !operational.test(visibleText(intro))
    && /：\s*$/u.test(visibleText(intro).trim().slice(0, -line.length)) ? line : lead;
  const root = closing || (explicit && !/[一二两三四五六七八九十\d]+[项个种条步点类]/u.test(explicit) && widthEm(explicit) >= 6 ? explicit : undefined);
  if (!root && branches.filter(b => b.fields || b.note).length < 2) return;
  return { root, branches };
}

// A plain opening paragraph may stream for many seconds before a blank
// line. Reparse only when a complete sentence arrives. Keep the original
// block boundary for Markdown syntax, quotes, links and fenced examples.
export function stableAnswerEnd(text: string, live: boolean) {
  if (!live) return text.length;
  const blank = text.lastIndexOf('\n\n');
  if (blank >= 0 || text.length > 4096 || /[\n<>#*_~|\x60\[\]“”「」"]|^\s*(?:[-+]|\d+[.)])\s/u.test(text)) return blank;
  return Math.max(text.lastIndexOf('。'), text.lastIndexOf('！'), text.lastIndexOf('；')) + 1;
}

// A completed table row can be read while the next line is arriving.
// Keep the whole prefix so the parser sees enclosing code fences too.
export function tablePrefix(text: string, boundary: number) {
  if (text.length > 64000) return '';
  const line = text.lastIndexOf('\n');
  if (line <= boundary + 1) return '';
  const block = text.slice(Math.max(0, boundary), line);
  if (!/^[ \t]*\|?[ \t]*:?-+:?[ \t]*\|[ \t]*:?-+:?[ \t]*\|/mu.test(block)) return '';
  return text.slice(0, line);
}

type SectionGuide = { start: number; title: string } & ({ topics: TopicSet } | { comparison: Comparison });
type Landmark = { label: string; start: number; end: number; ordinal?: number };
export type ReadingTrail = { from?: Landmark; current: Landmark; nested: boolean };
type Guide = { withdrawn?: boolean; waves?: WavePath[]; map?: AnswerMap; tree?: ChapterTree; local?: boolean; topics?: TopicSet; trail?: ReadingTrail;
  tradeoffs?: Tradeoffs; comparison?: Comparison; sections?: SectionGuide[] };

// An opening diagram can be perfectly valid but several chapters behind
// the pen. Derive the reading position from the same closed Markdown as
// the drawing. Never match a number inside an example, quotation or code.
function readingTrail(nodes: RootContent[], guide: Guide): ReadingTrail | undefined {
  // Let a dedicated chart keep the space through its own explanation.
  // A later chapter or step is independent even when the table remains
  // the best overview of the answer as a whole.
  const chart = Math.max(-1, guide.comparison?.end ?? -1, guide.waves?.at(-1)?.start ?? -1,
    ...(guide.sections ?? []).map(s => 'comparison' in s ? s.comparison.end : s.start),
    ...(guide.tradeoffs?.sides ?? []).flatMap(side => [side.name.end, ...Array.from(side.fields.values(), p => p.end)]),
    guide.tradeoffs?.verdict?.end ?? -1);
  const covered = guide.topics?.topics.at(-1)?.start ?? guide.map?.points.at(-1)?.start ?? -1;
  const mark = (node: Nodes): Landmark | undefined => {
    const label = visibleText(node).trim();
    const plain = node.type === 'heading' ? node.children.every(simple) : simple(node);
    if (!plain || !short(label, 36) || /示例|假设|举例|反例|仅供参考/u.test(label)) return;
    return { label, start: node.position!.start.offset!, end: node.position!.end.offset! };
  };
  let at = nodes.length - 1;
  while (at >= 0 && nodes[at].type !== 'heading') at--;
  const chapter = at >= 0 ? mark(nodes[at]) : undefined;
  if (at >= 0 && !chapter) return;
  let previous: Landmark | undefined;
  let step: Landmark | undefined;
  for (let i = at + 1; i < nodes.length; i++) {
    const n = nodes[i];
    // A closing rule alone has no new subject. Keep the current chapter
    // through the separator instead of resurfacing a much earlier chart
    // for the duration of the next unfinished heading.
    if (n.type === 'thematicBreak') {
      if (i === nodes.length - 1) break;
      return;
    }
    if (n.type !== 'paragraph') continue;
    if (summary.test(visibleText(n).trim())) return;
    const [first, next] = n.children;
    if (first?.type !== 'strong' || next && next.type !== 'break' &&
      !(next.type === 'text' && /^\s*\n/u.test(next.value))) continue;
    const label = visibleText(first).trim();
    if (!/^(?:\d{1,2}[.、．)）](?!\d)|第\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*步[：:、，\s])/u.test(label)) {
      previous = step = undefined;
      continue;
    }
    previous = step;
    step = mark(first);
  }
  const last = nodes.at(-1);
  if (!step && last?.type === 'list' && last.ordered && last.children.every(item => item.checked == null)) {
    const itemAt = (i: number) => {
      const p = last.children[i]?.children[0];
      const first = p?.type === 'paragraph' && p.children[0];
      const item = first && first.type === 'strong' && mark(first);
      return item ? { ...item, ordinal: (last.start ?? 1) + i } : undefined;
    };
    step = itemAt(last.children.length - 1);
    previous = itemAt(last.children.length - 2);
  }
  // Keep the same chapter/step pair while a child list grows. This
  // list may temporarily qualify for its own map mid-step, or cease
  // to qualify when the next sibling arrives.
  if (step && step.start > chart && (chapter || step.start > covered)) {
    return { from: chapter ?? previous, current: step, nested: !!chapter };
  }
  if (chapter && chapter.start > Math.max(covered, chart) &&
    (covered >= 0 || chart >= 0 || (at > 0 && nodes.slice(0, at).some(n => n.type === 'heading')))) {
    return { current: chapter, nested: false };
  }
}

// Rebuild from the settled Markdown, never from a cached streaming frame.
// Keep original node positions so each drawing can still cite its source.
function sectionGuides(nodes: RootContent[], chapters: NonNullable<ReturnType<typeof chapterLevel>>, tablesOnly = false) {
  if (chapters.level.length > 8) return;
  const guides: SectionGuide[] = [];
  for (const [index, { node, i }] of chapters.level.entries()) {
    const title = visibleText(node).trim();
    if (!short(title, 46) || /示例|举例|假设|反例|勘误|误区|修正前|仅供参考/u.test(title)) continue;
    const section = nodes.slice(i, chapters.level[index + 1]?.i);
    const start = node.position!.start.offset!;
    const comparison = comparisonOf(section);
    if (comparison) guides.push({ start, title, comparison });
    else if (!tablesOnly) {
      const topics = topicsOf(section);
      if (topics) guides.push({ start, title, topics });
      else if (!section.slice(1).some(n => n.type === 'heading')) {
        const lists = section.filter(n => n.type === 'list');
        for (const list of lists) {
          const before = section[section.indexOf(list) - 1];
          const index = sectionIndex(list, before);
          if (!index) continue;
          if (lists.length === 1) guides.push({ start, title, topics: index });
          else if (index.title) {
            // In a chapter with several lists, only a distinct caption
            // immediately above a list can identify that drawing.
            guides.push({ start: before.position!.start.offset!, title: index.title, topics: index });
          }
        }
      }
    }
  }
  if (guides.length >= 2 && guides.length <= 8 && new Set(guides.map(g => g.title)).size === guides.length) return guides;
}

export function answerGuide(source: string, live = false): Guide {
  if (!source || source.length > 64000) return {};
  const blocks = markdownBlocks(source);
  if (blocks.some(n => correction.test(visibleText(n).trim()) || n.type === 'heading' && containsMath(n, source))) return { withdrawn: true };
  // Math is opaque to the text-only overview, exactly like code. Keep
  // block boundaries and offsets so a list cannot acquire a distant caption.
  const nodes = blocks.map((n): RootContent => containsMath(n, source)
    ? { type: 'code', value: '', position: n.position } : n);
  const paths = wavePaths(nodes);
  const guide = guideOf(nodes, source, live);
  if (paths.length) guide.waves = paths;
  if (live) guide.trail = readingTrail(nodes, guide);
  return guide;
}

function guideOf(nodes: RootContent[], source: string, live: boolean): Guide {
  // A chart supported by just one chapter is a detail of that chapter.
  // Resolve scope by source offsets, not by matching similar titles.
  const scope = (first: number, last: number, browse = true) => {
    const chapters = chapterLevel(nodes);
    if (!chapters) return;
    if (!chapters.level.some(({ node }, i) => node.position!.start.offset! <= first &&
      (chapters.level[i + 1]?.node.position!.start.offset ?? Infinity) >= last)) return;
    const candidates = browse && (!live || nodes.filter(n => n.type === 'table').length > 1)
      ? sectionGuides(nodes, chapters, live) : undefined;
    // Never displace the original map with drawings from other chapters.
    const sections = candidates?.some(s => 'topics' in s ? s.topics.topics[0].start === first
      : s.comparison.start === first) ? candidates : undefined;
    return { local: true, tree: chapterTree(nodes, source, chapters), sections };
  };
  const tradeoffs = tradeoffsOf(nodes);
  if (tradeoffs) return { tradeoffs, ...scope(tradeoffs.sides[0].name.start, tradeoffs.sides.at(-1)!.name.end, false) };
  const comparison = comparisonOf(nodes);
  if (comparison) return { comparison, ...scope(comparison.start, comparison.end) };
  // A trailing list can briefly qualify as an overview before its last
  // bullet arrives. Do not put a second automatic index above an inline
  // drawing. Keep chapter navigation and explicit comparisons available.
  if (!nodes.some(n => n.type === 'heading') && nodes.some(n =>
    n.type === 'code' && inkBlock(n))) return {};
  const topics = topicsOf(nodes, live);
  if (topics) {
    // Above numbered chapters, keep the author's own opening answer
    // when it stands alone. A subsection already has its own caption.
    if (topics.form === 'headings' && !topics.sides && !topics.title && nodes[0]?.type === 'paragraph'
      && nodes[1]?.position?.start.offset === topics.topics[0].start) {
      const lead = sentenceOf(nodes[0], 52);
      if (lead && widthEm(lead) >= 6) topics.title = lead;
    }
    const context = scope(topics.topics[0].start, topics.topics.at(-1)!.end);
    if (context?.tree) {
      for (const b of context.tree.branches) {
        if (b.title === topics.title && b.fields?.length === topics.topics.length &&
          b.fields.every((field, i) => caption(field) === caption(topics.topics[i].label))) b.fields = undefined;
      }
    }
    return { topics, ...context };
  }
  const tree = chapterTree(nodes, source);
  const map = localMap(nodes, source);
  if (!map && !live) {
    const chapters = chapterLevel(nodes);
    const sections = chapters && sectionGuides(nodes, chapters);
    if (sections) return { tree, sections, local: true };
  }
  const start = map?.points[0]?.start;
  const local = start != null && !!tree && nodes.some(n => n.type === 'heading'
    && n.position!.start.offset! < start && tree.branches.some(b => b.title === visibleText(n).trim()));
  if (tree && map?.heading && map.thesis && [tree.root, ...tree.branches.map(b => b.note)]
    .some(s => s && caption(s) === map.thesis?.label)) delete map.thesis;
  return { map, tree, local };
}
