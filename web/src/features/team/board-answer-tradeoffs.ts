import type { Nodes, RootContent } from 'mdast';
import { widthEm } from 'weave-cast';
import { visibleText } from './board-local.ts';
import { publicSentences } from './board-sentence.ts';

export type Passage = {
  start: number;
  end: number;
  text: string;
  more?: boolean;
  // A shared section is quoted in full, while start identifies its own row.
  groupStart?: number;
};
type Side = { name: Passage; fields: Map<string, Passage> };
export type Tradeoffs = { sides: Side[]; fields: string[]; verdict?: Passage };

// Match the author's labels, including their polarity. "成本" and "风险"
// may be related, but must never be projected into one another's slots.
const role = /^(收益|好处|优势|优点|益处|价值|回报|亮点|优劣|风险|隐患|问题|成本|弊端|代价|缺点|劣势|局限性?|不足|适用场景|适合场景|适用范围|适用条件|适合|不适合|场景|前提|限制|注意事项|体验|实现难度|效果|做法|优先级|pros|cons)(?:$|\s*[：:]\s*|(?=(?:主要)?(?:是|在于|来自|包括|有)))/iu;
const caution = /例子|示例|举例|假设|反例|假如|模拟|勘误|更正|撤回|作废|误区|推翻上文|仅供参考/u;
const wrap = /^(?:[一二三四五六七八九十\d]+[、.．]\s*)?(?:(?:我的|综合|最终|个人|选择|落地|具体)?(?:建议|推荐|结论|选择|取舍|判断|倾向)|一句话(?:总结)?|总结|怎么选|先说结论|我建议|我倾向|我会怎么选|我会选)/u;
const plain = (n: Nodes): boolean => n.type === 'text' || n.type === 'inlineCode'
  || (n.type === 'strong' || n.type === 'emphasis') && n.children.every(plain);
const value = (n: Nodes) => visibleText(n).trim();
const start = (n: Nodes) => n.position!.start.offset!;
const end = (n: Nodes) => n.position!.end.offset!;
const whole = (n: Nodes): Passage => ({ start: start(n), end: end(n), text: value(n) });
const standalone = (n: RootContent) => n.type === 'paragraph' && n.children.length === 1
  && n.children[0].type === 'strong' && plain(n.children[0]);

// Show an intact excerpt, never a generated benefit or an inferred ranking.
// A subsequent condition stays with the sentence it limits.
function excerpt(text: string, limit = 54) {
  if (!text || /https?:\/\/|\n|撤回|作废|更正/u.test(text)) return;
  if (widthEm(text) <= limit) return text;
  const parts = publicSentences(text);
  if (parts.length > 1 && widthEm(parts[0]) <= 54 && /[。！？]$/u.test(parts[0])
    && !/^(?:但|然而|不过|除非|前提|只|仅|例外|如果|若|否则|注意)/u.test(parts[1])) return parts[0];
  const named = text.match(/^([^。；：！？]{2,24})：/u);
  if (named && !/^(?:当|若|只|如果|除非|但是)/u.test(text)) return named[1];
}

function fieldOf(section: RootContent[], i: number) {
  const n = section[i];
  if (n.type !== 'paragraph' && n.type !== 'heading') return;
  if (!n.children.every(plain)) return;
  const raw = value(n);
  const match = raw.match(role);
  if (!match) return;
  const label = match[1];
  const rest = raw.slice(match[0].length);
  const next = section[i + 1];
  const list = next?.type === 'list' ? next : undefined;
  const first = list?.children[0];
  const p = first ? first.children[0] : next;
  if (rest && !/[：:]$/u.test(rest)) {
    const text = excerpt(rest, /场景|条件/u.test(label) ? 80 : 54);
    if (text) return { label, passage: { ...whole(n), text, more: text !== rest } };
  } else if (p?.type === 'paragraph' && p.children.every(plain)
      && !role.test(value(p)) && (first || !standalone(p)) && first?.checked == null) {
    // A parent item's opening paragraph belongs to the field. Descendant
    // examples are part of its citation, never standalone alternatives.
    const lead = p.children[0];
    const shortName = lead?.type === 'strong' && widthEm(value(lead)) <= 24
      && /^[。！：]/u.test(value(p).slice(value(lead).length)) ? value(lead) : undefined;
    const text = shortName || excerpt(value(p));
    if (text) return { label, passage: { start: start(n), end: end(list || p), text,
      more: text !== value(p) || (list?.children.length ?? 0) > 1 || (first?.children.length ?? 0) > 1 } };
  }
}

function side(name: RootContent, body: RootContent[]): Side | undefined {
  const title = whole(name);
  if (!title.text || widthEm(title.text) > 40 || caution.test(title.text) || wrap.test(title.text)
    || role.test(title.text) || /[？?]|https?:\/\//u.test(title.text)) return;
  const fields = new Map<string, Passage>();
  const repeated = new Set<string>();
  const add = (key: string, point: Passage) => {
    if (fields.has(key)) repeated.add(key);
    fields.set(key, point);
  };
  for (const [i, node] of body.entries()) {
    // A child section with its own topic cannot supply its parent's fields.
    if (node.type === 'heading' && !role.test(value(node))) break;
    const entry = fieldOf(body, i);
    if (entry) add(entry.label, entry.passage);
    if (node.type !== 'list') continue;
    for (const row of node.children) {
      const p = row.children[0];
      if (row.checked != null || row.children.length !== 1 || p?.type !== 'paragraph') continue;
      const field = fieldOf([p], 0);
      if (field) add(field.label, field.passage);
    }
  }
  for (const key of repeated) fields.delete(key);
  if (fields.size) return { name: { ...title, end: end(body.at(-1)!) }, fields };
}

// Some authors describe the options first, then group one dimension
// under a shared heading. Require a complete one-to-one match by name.
function sharedField(nodes: RootContent[], at: number, sides: Side[]) {
  const title = nodes[at], list = nodes[at + 1];
  if (title?.type !== 'heading' || !title.children.every(plain)
      || list?.type !== 'list' || list.children.length !== sides.length) return;
  const label = value(title);
  if (!/^(?:各自|各方案|两者)?(?:最?适合的场景|适用场景|适用条件|优势|代价|风险|局限性?|注意事项)$/u.test(label)
      || sides.some(s => s.fields.has(label))) return;
  const rows = new Map<Side, Passage>();
  for (const row of list.children) {
    const p = row.children[0];
    if (row.checked != null || row.children.length !== 1 || p.type !== 'paragraph' || !p.children.every(plain)) return;
    const match = value(p).match(/^([^：:]{2,32})[：:]\s*(.+)$/u);
    if (!match) return;
    const key = match[1].trim();
    const matches = sides.filter(s => s.name.text.includes(key));
    const text = excerpt(match[2], 80);
    if (key.length < 2 || matches.length !== 1 || rows.has(matches[0]) || !text) return;
    rows.set(matches[0], { text, start: start(p), end: end(list), groupStart: start(title), more: text !== match[2] });
  }
  for (const [side, passage] of rows) side.fields.set(label, passage);
  return label;
}

function verdictOf(nodes: RootContent[], begin: number, stop: number, depth?: number) {
  const results: Passage[] = [];
  // Only the immediate introduction or the adjacent summary can speak for
  // these alternatives. Never borrow advice from a different chapter.
  for (const i of [begin - 1, stop]) {
    const node = nodes[i];
    if (!node || node.type !== 'heading' && node.type !== 'paragraph' || !node.children.every(plain)) continue;
    if (node.type === 'heading' && depth !== node.depth) continue;
    const text = value(node);
    if (!wrap.test(text) || caution.test(text) || /[？?]|https?:\/\//u.test(text)) continue;
    const detail = nodes[i + 1];
    if (i === stop && node.type === 'heading' && detail && standalone(detail)
        && widthEm(value(detail)) <= 76 && /[。！]$/u.test(value(detail)) && !caution.test(value(detail))) {
      results.push({ start: start(node), end: end(detail), text: value(detail) });
    } else if (node.type === 'heading' && /[：:]\s*\S{2}/u.test(text) && widthEm(text) <= 58) results.push(whole(node));
    else if (node.type === 'paragraph' && /[。！!]$/u.test(text) && widthEm(text) <= 86) results.push(whole(node));
    else if (i === stop && (node.type === 'heading' || standalone(node))) {
      const next = nodes[i + 1];
      if (next?.type !== 'paragraph' || !next.children.every(plain)) continue;
      const first = value(next);
      if (!caution.test(first) && !/[？?]/u.test(first) && widthEm(first) <= 76 && /[。！：]$/u.test(first)) {
        results.push({ start: start(node), end: end(next), text: first, more: first.endsWith('：') });
      }
    }
  }
  return results.length === 1 ? results[0] : undefined;
}

// Only join adjacent siblings within one parent. The first two may be
// present while a third is streaming. Re-evaluate against each snapshot.
export function tradeoffsOf(nodes: RootContent[]): Tradeoffs | undefined {
  for (const depth of [1, 2, 3, 4]) {
    const sections: number[] = [];
    for (const [i, node] of nodes.entries()) {
      if (node.type === 'heading' && node.depth <= depth || depth === 4 && standalone(node)
        && !role.test(value(node))) sections.push(i);
    }
    let sides: Side[] = [], first = 0;
    const finish = (stop: number) => {
      if (sides.length < 2 || sides.length > 4 || new Set(sides.map(s => s.name.text)).size !== sides.length) return;
      const fields = [...sides[0].fields.keys()].filter(k => sides.every(s => s.fields.has(k)));
      if (fields.length < 2 || fields.length > 5) return;
      const parent = nodes[first];
      const next = nodes[stop];
      const groupDepth = parent.type === 'heading' ? parent.depth : nodes.slice(0, first).reverse().find(n => n.type === 'heading')?.depth;
      const extra = next?.type === 'heading' && next.depth === groupDepth && fields.length < 5
        && sharedField(nodes, stop, sides);
      if (extra) fields.push(extra);
      return { sides, fields, verdict: verdictOf(nodes, first, extra ? stop + 2 : stop, groupDepth) };
    };
    for (const [j, i] of sections.entries()) {
      const node = nodes[i];
      const sibling = node.type === 'heading' ? node.depth === depth && node.children.every(plain) : depth === 4;
      const entry = sibling && side(node, nodes.slice(i + 1, sections[j + 1]));
      if (!entry) {
        const found = finish(i);
        if (found) return found;
        sides = [];
      } else {
        if (!sides.length) first = i;
        sides.push(entry);
      }
    }
    const found = finish(nodes.length);
    if (found) return found;
  }
}
