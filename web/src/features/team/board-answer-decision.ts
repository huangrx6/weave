import type { Code, List, Paragraph, RootContent } from 'mdast';
import { visibleText } from './board-local.ts';
import type { Branch } from './board-answer-drawing.ts';

type Caption = Branch['leaves'][number];
type Line = { paragraph: Paragraph; text: string; ordinal?: number };
type Arm = { when: Caption; then: Caption; following?: Caption[]; peers?: number[]; ordinal?: number };
export type Decision = { root?: Caption; ordinal?: number; arms: Arm[]; before?: string; after?: string; binary?: boolean; pending?: Caption;
  examples?: { intro: string; qualifier: string } };

const revision = /举例|假设|例如|示例|比如|勘误|撤回|修正|作废|更正|引用|https?:|[<>\n]/u;
const test = /是否|能否|有没有|是不是|可不可以|^(?:请)?先(?:看|判断|确认|检查|辨别)|按.+(?:分为|分成|分流)|根据.+(?:分别|处理|决定)|分(?:两|三|四|以下几)种情况/u;
const conditional = /^(?:若(?!干)|如果|一旦|如遇|当[^，。；]{1,30}时|只要|仅当)/u;
const alternative = /^(?:否则|不然|反之|其他情况|其余情况)/u;

function readable(p: Paragraph, ordinal?: number): Line | undefined {
  // Delimiters inside commands, links, quotations and examples do not
  // establish branches. Preserve the original Markdown on ambiguity.
  if (!p.children.every(n => n.type === 'text' ||
    (n.type === 'strong' || n.type === 'emphasis') && n.children.every(c => c.type === 'text'))) return;
  const text = visibleText(p).trim();
  if (!text || text.length > 200 || revision.test(text) || /^[“「『]/u.test(text)) return;
  return { paragraph: p, text, ordinal };
}

function caption(line: Line, begin = 0, end = line.text.length): Caption {
  const text = line.text.slice(begin, end).trim();
  const source = visibleText(line.paragraph);
  const start = source.indexOf(line.text) + line.text.indexOf(text, begin);
  let cursor = -start;
  const marks = line.paragraph.children.flatMap(child => {
    const from = cursor;
    cursor += visibleText(child).length;
    return (child.type === 'strong' || child.type === 'emphasis') && from < text.length && cursor > 0
      ? [{ from: Math.max(0, from), to: Math.min(text.length, cursor), type: child.type }] : [];
  });
  return { text, marks };
}

// Each quoted arrow owns both its endpoints. The next opening quote
// starts a new pair, even without a comma. Keep the example qualifier
// beside the introduction and leave ambiguous or mixed prose untouched.
export function quotedExamples(p: Paragraph): Decision | undefined {
  if (!p.children.every(n => n.type === 'text' || (n.type === 'strong' || n.type === 'emphasis')
    && n.children.every(c => c.type === 'text'))) return;
  const text = visibleText(p).trim();
  if (text.length > 700 || !text.includes('→') || /[<>\n]|https?:|撤回|修正|作废|错误|更正|不成立|并非|不是/u.test(text)) return;
  const quotes = [...text.matchAll(/“[^“”]+”|「[^「」]+」|『[^『』]+』|"[^"]+"/gu)].filter(q => q[0].includes('→'));
  if (quotes.length < 2 || quotes.length > 9) return;
  const prefix = text.slice(0, quotes[0].index).trim();
  const lead = /^(.*?)([（(]?)\s*((?:(?:例如|比如|如|示例|举例)[：:]?)?)$/u.exec(prefix);
  if (!lead || prefix.includes('→') || prefix.length > 120) return;
  const line = { paragraph: p, text };
  const arms: Arm[] = [];
  let end = quotes[0].index;
  for (const match of quotes) {
    if (!/^\s*[、，,；;]?\s*$/u.test(text.slice(end, match.index))) return;
    const pair = match[0].slice(1, -1).split('→');
    if (pair.length !== 2 || pair.some(v => !v.trim() || v.length > 64 || /[？?]/u.test(v))) return;
    end = match.index + match[0].length;
    const middle = match.index + 1 + pair[0].length;
    arms.push({ when: caption(line, match.index + 1, middle), then: caption(line, middle + 1, end - 1) });
  }
  const closing = lead[2] === '（' ? '）' : lead[2] === '(' ? ')' : '';
  const suffix = text.slice(end).trim();
  if (!suffix.startsWith(closing) || !/^[。.!！]?$/u.test(suffix.slice(closing.length))) return;
  return { arms, examples: { intro: lead[1].trim(), qualifier: lead[3] } };
}

const outcome = /^(?:是|否|不是|有|无|没有|通过|不通过|未通过|成功|失败|可以|不可以|正常|异常)$/u;

function arm(line: Line, hasRoot: boolean, first: boolean, begin = 0, end = line.text.length): Arm | undefined {
  const text = line.text.slice(begin, end);
  const fallback = alternative.exec(text);
  if (fallback && first) return;
  const isIf = conditional.test(text);
  // An explicit arrow or "，就…" binds more tightly than a comma
  // inside a multi-part premise.
  const arrow = /^[^。？！!?；;→]{1,38}(?=→)/u.exec(text);
  const consequence = isIf && /^[^。？！!?；;→]{1,38}?(?=[，,]\s*(?:就|则|便|那么))/u.exec(text);
  const pivot = arrow || consequence || /^[^。？！!?；;→，,：:]{1,38}(?=[，,：:])/u.exec(text)
    || (isIf ? /^[^。？！!?；;→，,：:]{3,38}?(?=就(?!是|业|绪|近)|则(?!是))/u.exec(text) : null);
  const split = fallback?.[0].length ?? pivot?.[0].length;
  if (!split) return;
  const when = caption(line, begin, begin + split);
  const separator = text.slice(split).match(/^[\s，,：:→]*/u)![0];
  const then = caption(line, begin + split + separator.length, end);
  if (!when.text || !then.text || /[?？]|[，,。；;]\s*(?:否则|如果|若(?!干))/u.test(then.text)) return;
  if (!isIf && !fallback && !hasRoot) return;
  if (!isIf && !fallback && !/[→：:]/u.test(separator) &&
    !outcome.test(when.text)) return;
  return { when, then, ordinal: line.ordinal };
}

function choice(line: Line): Decision | undefined {
  if (!conditional.test(line.text)) return;
  const starts = [0];
  for (const match of line.text.matchAll(/[；;。，,]\s*/gu)) {
    const at = match.index + match[0].length;
    const rest = line.text.slice(at);
    if (alternative.test(rest) || (/[；;。]/u.test(match[0]) && conditional.test(rest))) starts.push(at);
  }
  if (starts.length < 2 || starts.length > 6) return;
  const arms: Arm[] = [];
  for (const [i, start] of starts.entries()) {
    const branch = arm(line, false, !i, start, starts[i+1]);
    if (!branch || conditional.test(branch.then.text) || /[。；;]\s*\S/u.test(branch.then.text)
      || (alternative.test(branch.when.text) && i < starts.length - 1)) return;
    arms.push(branch);
  }
  return { arms, binary: arms.length === 2 && alternative.test(arms[1].when.text) };
}

// Several directions in one paragraph form a set of pairs. Keep the
// punctuation with its row, and leave multi-hop paths to the trail reader.
function mappings(line: Line): Decision | undefined {
  const { text } = line;
  if (!text.includes('→') || !/[；;。]/u.test(text)) return;
  const title = /^[^：:；;。→]{1,36}[：:]\s*/u.exec(text)?.[0];
  const arms: Arm[] = [];
  let begin = title?.length ?? 0;
  while (begin < text.length) {
    const row = /^[^；;。]+[；;。]?\s*/u.exec(text.slice(begin))?.[0];
    if (!row || row.split('→').length !== 2 || arms.length >= 8) return;
    const end = begin + row.length;
    const branch = arm(line, true, !arms.length, begin, end);
    if (!branch || !/\p{Script=Han}/u.test(branch.when.text) || !/\p{Script=Han}/u.test(branch.then.text)
      || branch.then.text.includes('→') || arms.some(a => a.when.text === branch.when.text)) return;
    arms.push(branch);
    begin = end;
  }
  if (arms.length < 2) return;
  return title && test.test(title) ? { root: caption(line, 0, title.length), arms } : { before: title?.trim(), arms };
}

const numbered = /^\s*(?:[（(]?(?:\d+|[一二三四五六七八九十]+)[.、)）．]|(?:情况|情形|场景|第)\s*(?:\d+|[一二三四五六七八九十]+)(?:种|类|项|[：:、.\s]))\s*[^→]{1,46}$/u;
const subheading = (line: string) => line.length <= 46 && /\p{Script=Han}/u.test(line)
  && !/[→。！？；;|=]/u.test(line);

// A copyable notice often lives in a plain-text fence. Keep the notes
// outside an uninterrupted run of literal arrows, never as extra paths.
function notice(block: Code, open: boolean): Decision | undefined {
  if (block.meta || !/^(?:text|plain|plaintext)?$/iu.test(block.lang ?? '') ||
      block.value.length > 6000 || /[<>{}│─]|https?:|撤回|假设|示例|更正/u.test(block.value)) return;
  const lines = block.value.split(/\r?\n/u);
  const arms: Arm[] = [];
  let start = -1, end = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes('→')) continue;
    // A numbered heading immediately above an indented route names
    // the case. A bare arrow chain instead starts at its first label.
    const heading = i > 0 && (/^(?:\s|→)/u.test(line) && numbered.test(lines[i - 1]) ||
      /^\s*→/u.test(line) && subheading(lines[i - 1]));
    const row = heading ? i - 1 : i;
    const labels = line.split('→').map(s => s.trim());
    const peers: number[] = [];
    if (heading) {
      // A leading arrow connects the heading to the first step.
      if (!labels[0]) labels.shift();
      labels.unshift(lines[row].trim());
      // Leading arrows share a heading. Only arrows within a line
      // say that one action leads to the next.
      while (i + 1 < lines.length && /^\s*→/u.test(lines[i + 1])) {
        peers.push(labels.length - 1);
        labels.push(...lines[++i].split('→').slice(1).map(s => s.trim()));
      }
    }
    if (labels.length > 25 || labels[0].length > 46 || arms.length >= 24 ||
      labels.some(s => !/\p{Script=Han}/u.test(s) || s.length > 140)) return;
    if (start < 0) start = row;
    else if (lines.slice(end, row).some(l => l.trim())) return;
    end = i + 1;
    while (end < lines.length && /^ +[（(].+[）)]。?\s*$/u.test(lines[end]) && !lines[end].includes('→')) {
      labels[labels.length - 1] += '\n' + lines[end++].trim();
    }
    const [when, then, ...following] = labels.map(text => ({ text }));
    arms.push({ when, then, following, peers });
  }
  // A heading may precede its first completed arrow by many tokens.
  // Reserve its label in the same row without guessing a destination.
  const last = lines.at(-1)!;
  const pending = open && lines.length > end && subheading(last) && (numbered.test(last) || arms.length > 0)
    ? { text: last.trim() } : undefined;
  const stop = lines.length - Number(!!pending);
  if (!arms.length) {
    if (!open || !block.value.trim() || block.value.length > 180 ||
      !/\p{Script=Han}/u.test(block.value) || /[\[\]|`=]|^\s*[-+*]/mu.test(block.value.replace(/^\s*[-=]{3,}\s*$/gmu, ''))) return;
    return { arms, before: lines.slice(0, stop).join('\n').trim(), pending };
  }
  const after = lines.slice(end, stop).join('\n').trim();
  return { arms, before: lines.slice(0, start).join('\n').trim(),
    after: after && pending ? lines.slice(end).join('\n').trim() : after, pending: after ? undefined : pending };
}

function rowsOf(list: List) {
  return list.children.map((row, i) => {
    const p = row.children[0];
    if (row.checked != null || row.children.length !== 1 || p?.type !== 'paragraph') return;
    return readable(p, list.ordered ? (list.start ?? 1) + i : undefined);
  });
}

// A list alone supplies ordering, never a decision. Keep the actual
// question and the conditions in source order, including repeated outcomes.
export function decisionFor(node: RootContent, after?: RootContent, open = false): Decision | undefined {
  if (node.type === 'code') return notice(node, open);
  if (node.type !== 'list' && node.type !== 'paragraph') return;
  const lead = node.type === 'paragraph' ? readable(node) : undefined;
  if (node.type === 'paragraph' && after?.type !== 'list') return lead && (mappings(lead) ?? choice(lead));
  const list = node.type === 'list' ? node : after;
  if (list?.type !== 'list' || list.children.length > 9) return;
  const rows = rowsOf(list);
  const opening = node.type === 'list' ? rows[0] : lead;
  const root = opening && test.test(opening.text) && !conditional.test(opening.text) &&
    !opening.text.includes('→') && opening.text.length <= 96 ? opening : undefined;
  if (node.type === 'paragraph' && !root) return;
  if (root && node.type === 'list') rows.shift();
  if (rows.length < 2) return;
  const arms: Arm[] = [];
  for (const row of rows) {
    if (!row || (arms.length && alternative.test(arms.at(-1)!.when.text))) return;
    const branch = arm(row, !!root, !arms.length);
    if (!branch || arms.some(a => a.when.text === branch.when.text)) return;
    arms.push(branch);
  }
  // “是否” in the description of a named step does not turn subsequent
  // step titles into alternatives. Require an actual branch signal.
  if (root && node.type === 'list' && node.ordered && /^[^：:]{1,38}[：:]/u.test(root.text) &&
    !test.test(root.text.split(/[：:]/u, 1)[0]) && !arms.some(({ when }) =>
      conditional.test(when.text) || alternative.test(when.text) || outcome.test(when.text)) &&
    !rows.some(row => row?.text.includes('→'))) return;
  return { root: root && caption(root), ordinal: root?.ordinal, arms };
}
