import { hasSplitQuote } from './board-sentence.ts';
import { relationChain, relationTable, type RelationRow } from './board-relation-rows.ts';
import { entityTable } from './board-entity-table.ts';
import type { RootContent } from 'mdast';

type Shape = 'step' | 'decision' | 'end' | 'store' | 'entity';
type Vertex = { id: string; label: string; shape: Shape; fields: string[] };
type Link = { from: string; to: string; label: string; dashed?: boolean; counts?: [string, string] };
export type AnswerGraph = {
  kind: 'flow' | 'er';
  rows?: RelationRow[];
  heading?: { text: string; depth: number };
  references?: { incomplete: boolean; details: { title: string; value: string }[][] };
  direction: 'TB' | 'LR' | 'BT' | 'RL';
  nodes: Vertex[];
  links: Link[];
};

// Parse a small, inert subset. No generated markup, click handlers, styles
// or resource references reach the SVG. Retain the complete source on failure.
const cardinalities = new Map([
  ['||', '1'], ['|o', '0..1'], ['o|', '0..1'],
  ['}o', '0..*'], ['o{', '0..*'], ['}|', '1..*'], ['|{', '1..*'],
]);
const shapes = [
  ['([', '])', 'end'], ['((', '))', 'end'], ['[(', ')]', 'store'],
  ['[', ']', 'step'], ['{', '}', 'decision'], ['(', ')', 'end'],
] as const;

function plain(label: string) {
  return label.trim().replace(/^"(.*)"$/u, '$1').replace(/<br\s*\/?>/giu, '\n');
}

function flowLine(line: string, nodes: Map<string, Vertex>, links: Link[]) {
  let from = '';
  let label = '';
  let dashed = false;
  while (line && links.length < 64) {
    const id = line.match(/^[\p{L}\d_]+(?:-(?=[\p{L}\d_])[\p{L}\d_]+)*/u)?.[0];
    if (!id || id.length > 64 || /^(?:subgraph|end|classDef|click|style|direction|linkStyle)$/iu.test(id)) return false;
    line = line.slice(id.length).trimStart();
    const shape = shapes.find(([open]) => line.startsWith(open));
    if (shape) {
      const [open, close, type] = shape;
      const stop = line.indexOf(close, open.length);
      if (stop < 0) return false;
      const name = plain(line.slice(open.length, stop));
      if (!name || name.length > 140 || /[<>]/u.test(name)) return false;
      nodes.set(id, { id, label: name, fields: [], shape: type });
      line = line.slice(stop + close.length).trimStart();
    } else if (!nodes.has(id)) nodes.set(id, { id, label: id, fields: [], shape: 'step' });
    if (from) links.push({ from, to: id, label, dashed });
    if (!line) return !!shape || !!from;
    const arrow = line.match(/^(?:(-->|-\.->|==>)\s*(?:\|([^|]+)\|)?|--\s*(.+?)\s*-->|-\.\s*(.+?)\s*\.->)/u);
    if (!arrow) return false;
    dashed = arrow[1] === '-.->' || !!arrow[4];
    label = plain(arrow[2] ?? arrow[3] ?? arrow[4] ?? '');
    if (label.length > 48 || /[<>]/u.test(label)) return false;
    from = id;
    line = line.slice(arrow[0].length).trimStart();
  }
  return false;
}

function mermaid(body: string, streaming: boolean): AnswerGraph | undefined {
  if (body.length > 12000) return;
  const lines = body.split(/\r?\n/u).map(s => s.trim().replace(/;$/u, '')).filter(s => s && !s.startsWith('%%'));
  const header = lines.shift() ?? '';
  const flow = /^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)$/u.exec(header);
  if (!flow && header !== 'erDiagram') return;
  const direction = flow?.[1] ?? 'LR';
  const nodes = new Map<string, Vertex>();
  const links: Link[] = [];
  function entity(id: string) {
    if (!nodes.has(id)) nodes.set(id, { id, label: id, shape: 'entity', fields: [] });
    return nodes.get(id)!;
  }
  let fields: string[] | undefined;
  for (const line of lines) {
    if (line.length > 600 || nodes.size > 36 || links.length > 64) return;
    if (flow) {
      if (!flowLine(line, nodes, links)) return;
    } else {
      // A brace can share a line with the first or last field. Consume
      // only the boundary braces, never the cardinality on an ER edge.
      const start = !fields && line.match(/^([\p{L}\w-]+)(?:\s*\[([^\]]+)\])?\s*\{(.*)$/u);
      if (start) {
        const item = entity(start[1]);
        if (start[2]) item.label = plain(start[2]);
        fields = item.fields;
      }
      if (fields) {
        const rest = start ? start[3].trim() : line;
        const end = rest.endsWith('}');
        const field = end ? rest.slice(0,-1).trim() : rest;
        if (field) {
          if (field.length > 110 || fields.length >= 32 ||
            !/^[\w\p{L}()[\],.*-]+\s+[\w\p{L}*-]+(?:\s+(?:(?:PK|FK|UK)(?:,\s*)?)+)?(?:\s+"[^"]*")?$/iu.test(field)) return;
          fields.push(field);
        }
        if (end) fields = undefined;
        continue;
      }
      const edge = line.match(/^([\p{L}\w-]+)\s*(\|\||\|o|\}o|\}\|)(--|\.\.)(\|\||o\||o\{|\|\{)\s*([\p{L}\w-]+)\s*[:：]\s*(.+)$/u);
      if (!edge || edge[6].length > 48) return;
      const [, a, left, style, right, b, label] = edge;
      links.push({ from: entity(a).id, to: entity(b).id, dashed: style === '..', label: plain(label),
        counts: [cardinalities.get(left)!, cardinalities.get(right)!] });
    }
  }
  if ((fields && !streaming) || !nodes.size || nodes.size > 36 || links.length > 64) return;
  if (flow && !links.length && !streaming) return;
  return { kind: flow ? 'flow' : 'er', nodes: [...nodes.values()], links,
    direction: direction === 'LR' || direction === 'RL' || direction === 'BT' ? direction : 'TB' };
}

// Quantifiers in prose give relative multiplicity, not optionality.
// Keep "多" as stated. Never promote it to either 0..* or 1..*.
function statedRelations(text: string): AnswerGraph | undefined {
  const nodes = new Map<string, Vertex>();
  const links: Link[] = [];
  const rows = text.replace(/[。；;]$/u, '').split(/[。；;\n]+/u);
  if (rows.length > 12) return;
  for (const row of rows) {
    const match = row.trim().match(/^([\p{L}\d_-]{1,20})\s*(?:与|和|对|到|→)\s*([\p{L}\d_-]{1,20}?)\s*(?:之间)?(?:的关系)?(?:是|为|[：:])\s*(一|多)对(一|多)(?:的?关系)?$/u);
    if (!match) return;
    const [, from, to, left, right] = match;
    if ([from, to].some(s => /[与和]|可能|如果|不是|并非|暂定|建议|假设|例如|比如|应该|可以|不能|并不|(?:不|未|也|都|均|应|只|间|关系)$/u.test(s))) return;
    for (const id of [from, to]) nodes.set(id, { id, label: id, fields: [], shape: 'entity' });
    links.push({ from, to, counts: [left, right], label: left + '对' + right });
  }
  return { kind: 'er', direction: 'LR', nodes: [...nodes.values()], links };
}

// A prose path must be explicit. Never turn the order of a bullet list
// into dependencies, or infer a foreign key from two similar field names.
export function answerGraph(block: RootContent, streaming: boolean): AnswerGraph | undefined {
  if (block.type === 'table') return entityTable(block) ?? relationTable(block);
  if (block.type === 'code' && block.lang?.toLowerCase() === 'mermaid' && !block.meta) {
    return mermaid(block.value, streaming);
  }
  if (block.type === 'code' && !block.meta && /^(?:text|plain|plaintext)?$/iu.test(block.lang ?? '')) {
    return relationChain(block.value);
  }
  if (block.type !== 'paragraph' || !block.children.every(c => c.type === 'text' || c.type === 'inlineCode')) return;
  const text = block.children.map(c => c.value).join('').trim();
  if (text.length > 800) return;
  if (block.children.length === 1 || block.children.every(c => c.type === 'text' || /^[\p{L}\d_]+$/u.test(c.value))) {
    const chain = relationChain(text);
    if (chain) return chain;
  }
  if (block.children.some(c => c.type === 'inlineCode' && !/^[\p{L}\d_-]+$/u.test(c.value))) return;
  if (/[一多]对[一多]/u.test(text)) return statedRelations(text);
  if (block.children.some(c => c.type === 'inlineCode')) return;
  const order = text.match(/^(先[^，。！？；\n]{1,26})，((?:再|然后|接着)[^，。！？；\n]{1,26})，(最后[^，。！？；\n]{1,26})。?$/u);
  if (order && !/如果|假如|否则|不必|不用|不要|不能|假设|更正|可能|先前|先后|先生|[?？]/u.test(text)) {
    const nodes = order.slice(1).map((label, i): Vertex => ({ id: String(i), label, shape: 'step', fields: [] }));
    return { kind: 'flow', direction: 'LR', nodes, links: nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id, label: '' })) };
  }
  if (/[？?：:；;。，,！!、]|https?:|[<>]|不成立|错误|撤回|假设/u.test(text.replace(/-+>/gu, '→').replace(/。$/u, ''))) return;
  const rows = text.replace(/。$/u, '').split('\n');
  const nodes = new Map<string, Vertex>();
  const links: Link[] = [];
  for (const row of rows) {
    const names = row.split(/→|--?>/u).map(s => s.trim());
    if (names.length < (rows.length > 1 ? 2 : 3) || names.some(s => !s || s.length > 28 || hasSplitQuote(s))) return;
    names.forEach((label, i) => {
      nodes.set(label, { id: label, label, shape: 'step', fields: [] });
      if (i) links.push({ from: names[i - 1], to: label, label: '' });
    });
  }
  if (nodes.size > 20 || links.length > 30) return;
  return { kind: 'flow', direction: nodes.size <= 4 ? 'LR' : 'TB', nodes: [...nodes.values()], links };
}
