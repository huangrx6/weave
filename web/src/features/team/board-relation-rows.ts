import type { Nodes, RootContent, Table } from 'mdast';
import { cellText } from './board-entity-table.ts';
import type { AnswerGraph } from './board-answer-graph.ts';

export type Relation = {
  from: string; to: string; counts: [string, string]; label: string; note: string; ordinal?: number;
  separateCounts?: boolean; indirect?: boolean; marker?: string;
};
export type RelationRow = Relation | { fields: { title: string; value: string }[] };
type Match = { graph: AnswerGraph; end: number };

// The words at the two ends are taken from the same declaration. Never
// turn a pair of mentions, or the direction of an arrow, into a quantity.
const oneOrMany = /^(?:([一多])对([一多])|([1NM])\s*[:：—–-]\s*([1NM]))$/iu;
// Spaced endpoint counts can mix digits with Chinese quantifiers. Keep
// the exact connector in the caption and the two counts in source order.
const spacedPair = /^([\p{L}\d_]{1,24})[ \t]+(([一多1NM])[ \t]*(?:—+|–+|-{1,3}>?|→|↔)[ \t]*([一多1NM]))[ \t]+([\p{L}\d_]{1,24})(?:[ \t]*([（(，,。；;：:].*))?$/u;
const markedPair = /^([\p{L}\d_]{1,24})\s*[（(]\s*([1NM])\s*[）)]\s*(?:—+|–|-+>|-+|→|↔|与|和)\s*([\p{L}\d_]{1,24})\s*[（(]\s*([1NM])\s*[）)](?:\s*[：:，,。；;]\s*([\s\S]*))?$/u;
const names = /^[“「]?([\p{L}\d_]{1,24})[”」]?\s*(→|->|↔|⇄|⇌|<->|—+|–|-|与|和|对|到)\s*[“「]?([\p{L}\d_]{1,24})[”」]?$/u;
const uncertain = /不一定|如果|可能|假如|假设|错误|误解|更正|撤回|作废|其实是|而是|并非|[？?]/u;
// Recognise explicit descriptions of the relationship, never infer one
// from a path length or a mention of another entity in the explanation.
function indirect(note: string) {
  return note.split(/[，。；：,;:\n]/u).some(part => {
    const clause = part.trim();
    if (/(?:并非|不是|不|非|无|也非|不能)(?:直接或)?(?:间接|派生|推导)/u.test(clause)) return false;
    return /^(?:(?:这是|属于|为|是|但这是)?(?:跨层|传递)?(?:间接|派生|推导出)(?:的?(?:关系|关联|联系)|[（(]|的?$)|(?:不是|并非|非)直接(?:关系|关联))/u.test(clause)
      || /^(?:经由?|通过|由|沿)[^，。；：,;:]{1,40}间接(?:关联|连接|联系|成立|得到|确定)/u.test(clause);
  });
}
const valid = (name: string) => /^[\p{L}\d_]{1,24}$/u.test(name)
  && !/(?:不|未|也|才|仅|都|均|应|只|之间|关系|不是|为|属于)$|与|和|可以|应该|建议|例如|比如|暂定|^每|^一个/u.test(name);

function readCounts(label: string): Relation['counts'] | undefined {
  const qty = oneOrMany.exec(label);
  if (qty) return qty[1] ? [qty[1], qty[2]] : [qty[3].toUpperCase(), qty[4].toUpperCase()];
}

function relation(from: string, to: string, label: string, note: string, counts = readCounts(label)): Relation | undefined {
  if (!counts || !valid(from) || !valid(to) || from === to || uncertain.test(from + to) ||
    /^(?:不成立|不正确|是错|还是|或|吗)/u.test(note)) return;
  return { from, to, label, counts, note, indirect: indirect(note) };
}

function plain(n: Nodes): string | undefined {
  if (n.type === 'text' || n.type === 'inlineCode') return n.value;
  if (n.type === 'heading' || n.type === 'paragraph' || n.type === 'strong' || n.type === 'emphasis') {
    const words = n.children.map(plain);
    if (words.every(w => w !== undefined)) return words.join('');
  }
}

function readLine(text: string, inherited?: string) {
  // A later counterexample does not change a preceding declaration.
  // Keep the entire explanation, but reject corrections anywhere.
  if (!text || text.length > 520 || /错误|误解|更正|撤回|作废|其实是|而是|并非|并不|不是|不属于|不正确|有误/u.test(text)) return;
  const statement = text.split('。', 1)[0];
  if (uncertain.test(statement) || /除非|不能说|未必|不代表|不意味着|未确定|是否|通常|或许|据说/u.test(statement)) return;
  const spaced = spacedPair.exec(text);
  if (spaced) {
    const [, from, label, left, right, to, rest = ''] = spaced;
    // A numeric score on its own does not establish a relationship.
    if ((!/[多NM]/u.test(left + right) && !inherited) || conditional.test(rest)) return;
    const row = relation(from, to, label, rest.replace(/^[，,：:。；;]\s*/u, ''), [left, right]);
    return row && agrees(row, inherited) ? row : undefined;
  }
  const marked = markedPair.exec(text);
  if (marked) {
    const [, from, left, to, right, note] = marked;
    const row = relation(from, to, left + ':' + right, note ?? '');
    if (row && agrees(row, inherited)) return { ...row, separateCounts: true };
    return;
  }
  const inline = /^([\p{L}\d_]{1,24})\s+([1NM]\s*[:：—–-]\s*[1NM])\s+([\p{L}\d_]{1,24})([（(，,。；：:].*)?$/iu.exec(text);
  if (inline) {
    const row = relation(inline[1], inline[3], inline[2], inline[4] ?? '');
    return row && agrees(row, inherited) ? row : undefined;
  }
  const split = /^(.{1,60}?)\s*(?:之间)?(?:的关系)?\s*(?:是|为|属于|[：:（(])\s*(.+)$/u.exec(text);
  if (!split) return;
  const pair = names.exec(split[1]);
  if (!pair) return;
  const [, from, join, to] = pair;
  const direct = /^([一多]对[一多]|[1NM]\s*[:：—–-]\s*[1NM])(?:的?关系)?(?:[）)])?(?=$|[，,。：:；;（(、\s])([\s\S]*)$/iu.exec(split[2]);
  if (!direct) {
    if (!inherited || !/[：:]/u.test(text) || join === '到') return;
    if (/[一多]对[一多]/u.test(split[2].replaceAll(inherited, ''))) return;
  }
  const label = direct?.[1] ?? inherited;
  if (!label) return;
  const rest = direct ? direct[2].replace(/^[，,：:。；;]\s*/u, '') : split[2];
  const row = relation(from, to, label, rest);
  return row && agrees(row, inherited) ? row : undefined;
}

function quantityName(row: Relation) {
  return row.counts.map(c => c === '一' || c === '1' ? '一' : '多').join('对');
}

function agrees(row: Relation, title?: string) {
  return !title || quantityName(row) === title;
}

function titleQuantity(prev?: RootContent) {
  if (!prev || !(prev.type === 'heading' || prev.type === 'paragraph' &&
    prev.children.length === 1 && prev.children[0].type === 'strong')) return;
  const title = plain(prev)?.trim().replace(/\s+([（(])/u, '$1');
  if (!title || uncertain.test(title)) return;
  const match = /^(?:[一二三四五六七八九\d]+[、.．]\s*)?(?:先说|再说|最后说|先看|再看|最后看|哪些是)?([一多]对[一多])(?:关系)?(?:[（(][^()（）]{1,48}[）)]|，也就是[^。]{1,55})?[：:]?$/u.exec(title);
  if (match && !/[一多]对[一多]/u.test(title.replace(match[1], ''))) return match[1];
}

function graphFor(rows: RelationRow[]): AnswerGraph {
  const confirmed = rows.filter((row): row is Relation => 'counts' in row);
  const ids = new Set(confirmed.flatMap(r => [r.from, r.to]));
  const links = confirmed.map(row => row.indirect ? { ...row, dashed: true } : row);
  return { kind: 'er', direction: 'LR', rows, links,
    nodes: [...ids].map(id => ({ id, label: id, shape: 'entity', fields: [] })) };
}

// In a linear ER sketch each ratio belongs to its two immediate
// neighbours. Consume the entire line. Never connect the end of one
// line with the beginning of the next, or parse an executable fence.
export function relationChain(text: string): AnswerGraph | undefined {
  if (text.length > 1200 || !/[—–─-]/u.test(text)) return;
  const ids = new Set<string>();
  const links: AnswerGraph['links'] = [];
  // A semicolon starts a separate path. Only identical entity names
  // connect paths, never the position of their endpoints in the block.
  for (const line of text.trim().replace(/[;；]$/u, '').split(/[;；\r\n]+/u)) {
    const cells = line.trim().replace(/。$/u, '').split(/\s*[—–─-]{1,8}\s*([1NM]\s*[:：]\s*[1NM]|[一多]对[一多])\s*[—–─-]{1,8}\s*/u);
    if (cells.length < 3) return;
    for (let i = 1; i < cells.length; i += 2) {
      const link = relation(cells[i - 1], cells[i + 1], cells[i], '');
      if (!link || !/\p{L}/u.test(link.from) || !/\p{L}/u.test(link.to) || links.length >= 20) return;
      ids.add(link.from);
      ids.add(link.to);
      // The two endpoints already display their original quantities.
      links.push({ from: link.from, to: link.to, counts: link.counts, label: '' });
    }
  }
  if (!links.length) return;
  return { kind: 'er', direction: 'LR', links,
    nodes: [...ids].map(id => ({ id, label: id, shape: 'entity', fields: [] })) };
}

// Prefer explicit column roles over their physical order. A generic
// "关系" can name either the two entities or the ratio between them.
function relationColumns(columns: string[]) {
  const titles = columns.map(c => c.replace(/\s+/gu, '').replace(/[（(](?:含义|说明|解释|简写|含解释|含说明|基数|数量关系|1[:：]N|cardinality)[）)]$/iu, ''));
  const left = titles.findIndex(c => /^(?:(?:实体|对象|表)(?:A|甲|一|1)|左(?:侧)?实体|来源实体|entityA)$/iu.test(c));
  const right = titles.findIndex(c => /^(?:(?:实体|对象|表)(?:B|乙|二|2)|右(?:侧)?实体|目标实体|entityB)$/iu.test(c));
  const pair = titles.findIndex(c => /^(?:对象|实体|对象关系|实体关系|关联对象|关系双方|对象对|实体对|两端|关系描述|实体组合|实体双方|实体间关系|entities)$/iu.test(c));
  const ends = left >= 0 && right >= 0 ? [left, right] : [pair >= 0 ? pair : titles.indexOf('关系')];
  if (ends[0] < 0) return;
  let quantity = titles.findIndex((c, i) => !ends.includes(i) && /^(?:基数|关系基数|数量关系|多重性|cardinality)$/iu.test(c));
  if (quantity < 0) quantity = titles.findIndex((c, i) => !ends.includes(i) && /^(?:类型|关系类型|对应关系|关系)$/u.test(c));
  if (quantity >= 0) return { ends, quantity };
}

// Keep qualifications attached to the row. Multiple competing ratios,
// conditions and corrections must not become a single unconditional edge.
const conditional = /不一定|如果|可能|假如|假设|错误|误解|更正|撤回|作废|其实是|而是|有误|不成立|不正确|未确定|待定|待确认|视.+而定|取决于|仅当|未必|(?:并非|不是|不属于)\s*(?:[一多]对|[1NM]\s*[:：])|[？?]/iu;
function tableRelation(columns: string[], cells: string[], ends: number[], quantity: number) {
  const pair = ends.length === 1 ? names.exec(cells[ends[0]]) : undefined;
  if (ends.length === 1 && !pair) return;
  const from = pair ? pair[1] : cells[ends[0]];
  const to = pair ? pair[3] : cells[ends[1]];
  const qty = /^([一多]对[一多]|[1NM]\s*[:：—–-]\s*[1NM])(?:关系)?(?:\s*[（(]([^（）()]+)[）)])?(?:\s*[，,；;：:]\s*(.+))?$/iu.exec(cells[quantity]);
  if (!qty || cells.some(c => conditional.test(c))) return;
  const extra = cells.flatMap((c, i) => ends.includes(i) || i === quantity || !c ? [] : [{ title: columns[i], value: c }]);
  const notes = extra.map(({ title, value }) => extra.length > 1 ? title + '：' + value : value);
  const gloss = [qty[2], qty[3]].filter(Boolean).join('，');
  if (gloss) notes.unshift(gloss);
  const row = relation(from, to, qty[1], notes.join(' · '));
  if (!row) return;
  for (const match of row.note.matchAll(/[一多]对[一多]|[1NM]\s*[:：]\s*[1NM]/giu)) {
    const other = relation(from, to, match[0], '');
    if (!other || quantityName(row) !== quantityName(other)) return;
  }
  if (extra.some(c => indirect(c.value)) || indirect(gloss)) row.indirect = true;
  return row;
}

export function relationTable(node: Table): AnswerGraph | undefined {
  if (node.children.length < 2 || node.children.length > 37) return;
  const [header, ...body] = node.children;
  const columns = header.children.map(c => cellText(c)?.trim() ?? '');
  if (columns.length > 6 || columns.some(c => !c || c.length > 64) || new Set(columns).size !== columns.length) return;
  const roles = relationColumns(columns);
  if (!roles) return;
  const rows: RelationRow[] = [];
  for (const row of body) {
    const cells = row.children.map(c => cellText(c)?.trim());
    if (cells.length !== columns.length || !cells.every((c): c is string => c !== undefined && c.length <= 400)) return;
    const link = tableRelation(columns, cells, roles.ends, roles.quantity);
    rows.push(link ?? { fields: columns.map((title, i) => ({ title, value: cells[i] })) });
  }
  if (rows.some(row => 'counts' in row)) return graphFor(rows);
}

// A list may start with a declaration and finish with a mnemonic. Stop
// at the last supported item and leave the remainder as Markdown.
export function relationRows(node: RootContent, prev?: RootContent, source?: string): Match | undefined {
  if (node.type === 'paragraph' || node.type === 'heading') {
    const original = plain(node)?.trim();
    if (!original) return;
    const marker = /^(?:[①-⑳]|[（(][一二三四五六七八九十\d]{1,3}[）)]|[一二三四五六七八九十\d]{1,3}[、.．])/u.exec(original)?.[0];
    const text = marker ? original.slice(marker.length).trimStart() : original;
    if (!text || !/(?:[一多]对[一多]|[1NM]\s*[:：—–-]\s*[1NM]|[（(]\s*[1NM]\s*[）)])/iu.test(text)
      && !spacedPair.test(text)) return;
    if (node.type === 'heading' || marker) {
      const row = readLine(text);
      if (!row || row.note || original.length > 80) return;
      // A real Markdown heading remains the outline target. A standalone
      // numbered caption only needs its literal marker beside the drawing.
      const graph = graphFor([node.type === 'heading' ? row : { ...row, marker }]);
      if (node.type === 'heading') graph.heading = { text: original, depth: node.depth };
      return { graph, end: node.position!.end.offset! };
    }
    const clauses = text.replace(/[。;；]$/u, '').split(/[。;；\n]+/u);
    if (clauses.length > 1 && clauses.length <= 12) {
      const rows = clauses.map(s => readLine(s.trim()));
      if (rows.every(r => r !== undefined)) return { graph: graphFor(rows), end: node.position!.end.offset! };
    }
    const row = readLine(text);
    if (row) return { graph: graphFor([row]), end: node.position!.end.offset! };
    return;
  }
  if (node.type !== 'list') return;
  const inherited = titleQuantity(prev);
  const rows: Relation[] = [];
  for (const item of node.children) {
    if (item.checked != null || item.children.length !== 1 || item.children[0].type !== 'paragraph' || rows.length >= 20) break;
    const text = plain(item.children[0])?.trim();
    const row = text && readLine(text, inherited);
    if (!row) break;
    if (node.ordered) row.ordinal = (node.start ?? 1) + rows.length;
    rows.push(row);
  }
  // Markdown may repeat "1." for every item. Preserve numbering by only
  // taking a supported prefix when the next literal ordinal agrees.
  if (node.ordered && rows.length < node.children.length) {
    const start = node.children[rows.length].position!.start.offset!;
    const next = source?.slice(start, start + 12).match(/^(\d+)[.)]/u);
    if (!next || Number(next[1]) !== (node.start ?? 1) + rows.length) return;
  }
  if (rows.length) return { graph: graphFor(rows), end: node.children[rows.length - 1].position!.end.offset! };
}
