import type { Nodes, Table } from 'mdast';
import type { AnswerGraph } from './board-answer-graph.ts';

// A bare line break carries no attributes or behaviour. Retain it
// as text in every label and in the citation, never insert HTML.
export function cellText(n: Nodes): string | undefined {
  if (n.type === 'html' && /^<br\s*\/?>$/iu.test(n.value)) return '\n';
  if (n.type === 'text' || n.type === 'inlineCode') return n.value;
  if (n.type !== 'strong' && n.type !== 'emphasis' && n.type !== 'tableCell') return;
  const chunks = n.children.map(cellText);
  if (chunks.every(s => s !== undefined)) return chunks.join('');
}

// Reserve the table from the header onwards. A foreign key can point to
// a later row, so switching from a comparison after the first edge jumps.
export function entityColumns(header: string[]) {
  if (header.length > 16 || header.some(s => s.length > 80)) return;
  const titles = header.map(s => s.replace(/\s+/gu, ''));
  const name = titles.findIndex(s => /^(?:(?:中文|英文)?(?:表名?|数据表名?|实体名?)|table(?:name)?|entity)$/iu.test(s));
  const pk = titles.findIndex(s => /^(?:主键(?:[（(]PK[）)])?|PK|primarykey)$/iu.test(s));
  const fk = titles.findIndex(s => /^(?:外键(?:[（(](?:FK|[^（）()]{0,24}(?:指向|引用|→)[^（）()]{0,24})[）)]|及指向|与指向|→.*)?|FK|foreignkeys?)$/iu.test(s));
  if (name >= 0 && pk >= 0 && fk >= 0) return { name, pk, fk };
}

function aliases(label: string) {
  const pair = /^([\p{L}\d_-]+)(?:\s+([\p{L}\d_-]+)|\s*[（(]([\p{L}\d_-]+)[）)])?$/u.exec(label);
  if (!pair) return [label];
  const second = pair[2] || pair[3];
  // Only split bilingual names, never join "Order Item" to "Order".
  return second && /\p{Script=Han}/u.test(second) !== /\p{Script=Han}/u.test(pair[1])
    ? [pair[1], second] : [label];
}

export function entityTable(table: Table): AnswerGraph | undefined {
  const [header, ...rows] = table.children;
  if (!header || !rows.length || rows.length > 36) return;
  const titles = header.children.map(c => cellText(c)?.trim() ?? '');
  const columns = entityColumns(titles);
  const details: { title: string; value: string }[][] = [];
  if (!columns) return;
  const nodes: AnswerGraph['nodes'] = [];
  const links: AnswerGraph['links'] = [];
  const targets = new Map<string, string | null>();
  const refs: { from: string; text: string }[] = [];
  for (const row of rows) {
    if (row.children.length !== header.children.length) return;
    const cells = row.children.map(c => cellText(c)?.trim());
    if (cells.some(s => s === undefined)) return;
    const label = cells[columns.name]!, pk = cells[columns.pk]!, fk = cells[columns.fk]!;
    if (!label || label.length > 48 || pk.length > 96 || fk.length > 480 || nodes.some(n => n.id === label)) return;
    details.push(titles.flatMap((title, i) => i === columns.name || i === columns.pk || !cells[i]
      ? [] : [{ title, value: cells[i] }]));
    nodes.push({ id: label, label, shape: 'entity', fields: pk ? [pk] : [] });
    for (const alias of aliases(label)) targets.set(alias, targets.has(alias) ? null : label);
    if (fk && !/^(?:[—–-]+|无|none|n\/a)$/iu.test(fk)) refs.push({ from: label, text: fk });
  }

  // Resolve only explicit references. Similar field names, PK uniqueness
  // and optionality do not establish the cardinality of the relationship.
  let incomplete = false;
  for (const { from, text } of refs) {
    for (const part of text.split(/[,，、;；\n]+/u)) {
      if (!part.trim()) continue;
      const hit = /^([\p{L}\d_-]{1,48})\s*(?:→|->|指向|引用|references\s+)\s*([\p{L}\d_-]+)(?:\.[\p{L}\d_-]+|\s*\([\p{L}\d_-]+\))?$/iu.exec(part.trim());
      const to = hit && targets.get(hit[2]);
      if (!hit || !to) { incomplete = true; continue; }
      if (links.length >= 64) return;
      links.push({ from, to, label: hit[1] });
    }
  }
  return { kind: 'er', direction: 'LR', nodes, links, references: { incomplete, details } };
}
