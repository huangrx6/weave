import type { Nodes, RootContent } from 'mdast';
import { widthEm } from 'weave-cast';
import { parallelCaption } from './board-sentence.ts';
import { visibleText } from './board-local.ts';

type Topic = { label: string; start: number; end: number; ordinal?: number };
export type TopicSet = { title?: string; topics: Topic[];
  sides?: { left: string; right: string; split: number };
  form: 'headings' | 'sections' | 'paragraphs' | 'items' | 'sentences' | 'index' };

const plain = (n: Nodes): boolean => n.type === 'text' || n.type === 'inlineCode'
  || (n.type === 'strong' || n.type === 'emphasis') && n.children.every(plain);
const start = (n: Nodes) => n.position!.start.offset!;
const end = (n: Nodes) => n.position!.end.offset!;
const label = (n: Nodes) => visibleText(n).trim();
const unsuitable = /示例|假设|举例|举个例子|撤回|作废|更正|勘误|反例|仅供|引用|工具调用|https?:\/\/|[<>\n]/u;
const numbered = /^(?:第?([一二三四五六七八九十]|\d{1,2})[、．.）)](?!\d)|第([一二三四五六七八九十]|\d{1,2})[点步个][，：:])/u;
function valid(items: Topic[]) {
  if (items.length < 3 || items.length > 8 || new Set(items.map(t => t.label)).size !== items.length) return false;
  const markers = items.map(t => t.label.match(numbered));
  const ordered = markers.some(Boolean);
  return items.every(({ label }, i) => {
    if (!label || widthEm(label) > 46 || unsuitable.test(label)) return false;
    if (!ordered) return true;
    const n = markers[i]?.[1] || markers[i]?.[2];
    return n === String(i + 1) || n === '一二三四五六七八'[i];
  });
}

// Only explicit labels can name branches. The explanation remains attached
// to its own original Markdown, including limitations and subparagraphs.
function leading(n: RootContent): Topic | undefined {
  if (n.type !== 'paragraph' || !n.children.every(plain)) return;
  const first = n.children[0];
  const text = label(n);
  const name = first?.type === 'strong' ? label(first)
    : text.match(/^([^。！？，；：\n]{2,22})：\s*\S/u)?.[1];
  if (!name || !text.startsWith(name) || text.length <= name.length) return;
  const rest = text.slice(name.length);
  if (!/^[：:，。\s—]/u.test(rest) && !/[。！：:]$/u.test(name)) return;
  if (!rest.replace(/^[：:，。\s—]+/u, '')) return;
  return { label: name, start: start(n), end: end(n) };
}

// A full list belongs to its own section, not to the whole answer. A
// numbered step can own nested evidence. Use the item's original Markdown
// range, including its marker, so indentation and numbering round-trip.
export function sectionIndex(list: Extract<RootContent, { type: 'list' }>, before: RootContent): TopicSet | undefined {
  if (list.children.length < 3 || list.children.length > 12) return;
  const intro = before?.type === 'paragraph' ? label(before) : '';
  if (unsuitable.test(intro)) return;
  const title = intro && /[：:]$/u.test(intro) && widthEm(intro) <= 32 ? intro : undefined;
  const topics: Topic[] = [];
  for (const item of list.children) {
    const p = item.children[0];
    if (item.checked != null || p?.type !== 'paragraph' || !p.children.every(plain) ||
      item.children.slice(1).some(c => c.type !== 'list' || c.children.some(r => r.checked != null))) return;
    const first = p.children[0];
    const text = label(p);
    const prefix = first?.type === 'strong' ? label(first) : '';
    const name = prefix && /^[：:。\s—]/u.test(text.slice(prefix.length)) ? prefix : text;
    if (!name || widthEm(name) > 34 || unsuitable.test(name) || numbered.test(name)) return;
    topics.push({ label: name, start: start(item), end: end(item), ordinal: list.ordered ? topics.length + (list.start ?? 1) : undefined });
  }
  if (new Set(topics.map(t => t.label)).size !== topics.length) return;
  return { title, topics, form: 'index' };
}

function group(body: RootContent[], title?: string, live = false): TopicSet | undefined {
  if (title && (unsuitable.test(title) || widthEm(title) > 38)) return;
  // A named run may follow several paragraphs or a short introduction.
  // Locate its boundaries before stripping prose. Do not cross another
  // list, a restart in numbering, a code block, or a thematic break.
  const content = body.slice();
  while (content.at(-1)?.type === 'thematicBreak') content.pop();
  // An explicit numbered run is a boundary of its own. Introductory
  // prose or a different list after it must not erase the complete run.
  const numberedRows = content.flatMap((n, i) => n.type === 'paragraph' && numbered.test(label(n)) ? [i] : []);
  if (numberedRows.length >= 3) {
    const begin = numberedRows[0];
    const before = content[begin - 1];
    const caption = before?.type === 'paragraph' && before.children.every(plain) ? label(before) : '';
    if (unsuitable.test(caption)) return;
    const heading = /[：:]$/u.test(caption) && widthEm(caption) <= 32 ? caption : title;
    // A bold heading may end with a soft break inside a paragraph,
    // or sit directly above a list. Keep the entire explanation with it.
    if (numberedRows.every(i => {
      const n = content[i];
      if (n.type !== 'paragraph' || n.children[0]?.type !== 'strong' || !plain(n.children[0])) return false;
      const next = n.children[1];
      return !next || next.type === 'break' || (next.type === 'text' && /^\s*\n/u.test(next.value));
    })) {
      const topics: Topic[] = [];
      for (const [j, i] of numberedRows.entries()) {
        let next = numberedRows[j + 1] ?? content.length;
        // A new, unnumbered caption ends the numbered run. Its following
        // list must neither become the last step nor erase the whole map.
        if (next === content.length) {
          for (let k = i + 1; k < next; k++) {
            const n = content[k];
            if (n.type === 'paragraph' && n.children.length === 1 && n.children[0].type === 'strong') {
              next = k;
              break;
            }
          }
        }
        const heading = content[i];
        if (heading.type !== 'paragraph') return;
        const details = content.slice(i + 1, next);
        const inline = heading.children.length > 1;
        // A newly arrived heading must not erase the completed siblings
        // while its explanation is still in the streaming tail.
        if (!inline && !details.length && live && i === content.length - 1 && content.length === body.length) break;
        if (!inline && !details.length || details.some(n => n.type === 'list'
          ? n.ordered || n.children.some(row => row.checked != null)
          : n.type !== 'paragraph' || n.children.length === 1 && n.children[0].type === 'strong')) return;
        topics.push({ label: label(heading.children[0]), start: start(heading), end: end(details.at(-1) ?? heading) });
      }
      if (valid(topics)) return { title: heading, topics, form: 'sections' };
      return;
    }
    const rows = content.slice(begin, numberedRows.at(-1)! + 1).map(leading);
    if (rows.length === numberedRows.length && rows.every(t => t !== undefined) && valid(rows)) {
      return { title: heading, topics: rows, form: 'paragraphs' };
    }
    return;
  }
  const first = content.findIndex(n => n.type !== 'paragraph' || !!leading(n) || numbered.test(label(n)));
  if (first < 0 || content.slice(0, first).some(n => /示例|假设|举例|反例|勘误/u.test(label(n)))) return;
  const intro = first > 0 && content[first - 1];
  if (intro && !title && /[：:]$/u.test(label(intro)) && widthEm(label(intro)) <= 32) title = label(intro);
  const rows = content.slice(first);
  const list = rows[0];
  const caption = intro && /[：:]$/u.test(label(intro)) && parallelCaption(label(intro)) ? label(intro) : title;
  if (list?.type === 'list' && (!list.ordered || list.start === 1 && parallelCaption(caption || '')) && (rows.length === 1 || rows.length === 2 && rows[1].type === 'paragraph')) {
    const items = list.children.map(row => row.checked == null && row.children.length === 1 ? leading(row.children[0]) : undefined);
    if (items.every(t => t !== undefined) && valid(items)) return { title: caption || title, topics: items, form: 'items' };
    return;
  }
  while (rows.length) {
    const last = rows.at(-1)!;
    if (last.type !== 'paragraph' || leading(last) || numbered.test(label(last))) break;
    rows.pop();
  }
  const items = rows.map(leading);
  if (items.every(t => t !== undefined) && valid(items)) return { title, topics: items, form: 'paragraphs' };
}

// Spoken prose often enumerates ideas without Markdown. Split only
// adjacent, complete, explicitly numbered clauses in a single text node.
// Keep their full wording and source offsets; don't promote fragments
// from a quote, code span, link, escaped character or multiline example.
function spoken(node: RootContent): TopicSet | undefined {
  if (node.type !== 'paragraph' || node.children.length !== 1 || node.children[0].type !== 'text') return;
  const text = node.children[0].value;
  if (end(node) - start(node) !== text.length || unsuitable.test(text) || /[“”「」"？?]|如果|除非|例如|但(?:是)?[，,]/u.test(text)) return;
  const markers = [...text.matchAll(/(?:^|(?<=[。：；！]))\s*(?:第([一二三四五六七八九十])[，、：]|([一二三四五六七八九十])是)/gu)];
  if (markers.length < 3 || markers.length > 8) return;
  const title = text.slice(0, markers[0].index).trim();
  if (title && (!title.endsWith('：') || widthEm(title) > 28)) return;
  const topics: Topic[] = [];
  for (const [i, mark] of markers.entries()) {
    if ((mark[1] || mark[2]) !== '一二三四五六七八'[i]) return;
    const from = mark.index + mark[0].length - mark[0].trimStart().length;
    const to = markers[i+1]?.index ?? text.length;
    const clause = text.slice(from, to).trimEnd();
    if (!/[。；！]$/u.test(clause) || widthEm(clause) > 44 || clause.length <= mark[0].trim().length + 1) return;
    topics.push({ label: clause, start: start(node) + from, end: start(node) + from + clause.length });
  }
  return { title: title || undefined, topics, form: 'sentences' };
}

// Share a parent by Markdown scope, never by matching a word elsewhere in
// the answer. Prefer a broad series over a single list in a sub-section.
export function topicsOf(nodes: RootContent[], live = false): TopicSet | undefined {
  const headings = nodes.flatMap((n, i) => n.type === 'heading' ? [{ n, i }] : []);
  if (!headings.length) return (nodes.length === 1 ? spoken(nodes[0]) : undefined) ?? group(nodes, undefined, live);
  const depth = Math.min(...headings.map(h => h.n.depth));
  const chapters = headings.filter(h => h.n.depth === depth);
  let outline: TopicSet | undefined;
  const series = chapters.filter(h => numbered.test(label(h.n)));
  if (series.length >= 3 && series.every((h, i) => h.n.children.every(plain)
      && h === chapters[chapters.indexOf(series[0]) + i])) {
    const index = chapters.indexOf(series[0]);
    const topics = series.map(({ n }, j) => ({
      label: label(n), start: start(n), end: end(nodes[(chapters[index + j + 1]?.i ?? nodes.length) - 1]),
    }));
    if (valid(topics)) outline = { topics, form: 'headings' };
  }
  const candidates: TopicSet[] = [];
  for (const [j, { n, i }] of headings.entries()) {
    if (!n.children.every(plain) || unsuitable.test(label(n)) || widthEm(label(n)) > 38) continue;
    const children: typeof headings = [];
    let k = j + 1;
    while (k < headings.length && headings[k].n.depth > n.depth) {
      if (headings[k].n.depth === n.depth + 1) children.push(headings[k]);
      k++;
    }
    const stop = headings[k]?.i ?? nodes.length;
    if (j + 1 === k) {
      const set = group(nodes.slice(i + 1, stop), label(n), live && stop === nodes.length);
      if (set) candidates.push(set);
    } else if (children.length >= 3 && children.every(c => c.n.children.every(plain))) {
      const topics = children.map(({ n: h }, t) => ({
        label: label(h), start: start(h), end: end(nodes[(children[t + 1]?.i ?? stop) - 1]),
      }));
      if (valid(topics)) candidates.push({ title: label(n), topics, form: 'headings' });
    }
  }
  // A single group may be the main explanation. Do not choose a side
  // when the author gives multiple sections equal prominence.
  const sections = candidates.filter(c => c.form === 'headings' || c.form === 'sections');
  const groups = sections.length ? sections : candidates;
  // A closing list of advice shouldn't displace two explicitly titled
  // explanations. Don't resolve a tie between three explanations.
  const named = groups.filter(c => c.title && parallelCaption(c.title));
  const sets = groups.length > 2 && named.length === 2 ? named : groups;
  // Prefer the full pair to a later skeleton of the same chapters.
  // Each column already passed the per-group size and numbering checks.
  if (sets.length === 1) return outline ?? sets[0];
  if (sets.length !== 2) return outline;
  const [a, b] = sets;
  if (!a.title || !b.title || a.title === b.title || a.form !== b.form) return outline;
  // A second complete sibling should expand the drawing, not replace
  // the first group. Never pair unrelated lists from distant sections.
  const owner = (set: TopicSet) => chapters.findIndex(({ n }, j) =>
    label(n) === set.title && start(n) < set.topics[0].start &&
    (chapters[j + 1] == null || start(chapters[j + 1].n) >= set.topics.at(-1)!.end));
  const left = owner(a);
  if (left < 0 || owner(b) !== left + 1) return outline;
  return { form: a.form, topics: a.topics.concat(b.topics),
    sides: { left: a.title, right: b.title, split: a.topics.length } };
}
