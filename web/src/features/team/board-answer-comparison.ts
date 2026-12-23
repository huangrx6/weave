import { sectionTable } from './board-step-table.ts';
import { relationTable } from './board-relation-rows.ts';
import { cellText, entityColumns } from './board-entity-table.ts';
import type { Nodes, RootContent } from 'mdast';
import { widthEm } from 'weave-cast';
import { visibleText } from './board-local.ts';
import { publicSentences } from './board-sentence.ts';

// A projection of one complete GFM table. Coordinates always refer to
// the original table, even when the alternatives run across its top.
export type Comparison = {
  grid: string[][];
  across: boolean;
  keyColumn: number;
  start: number;
  end: number;
  context?: string;
  lead?: string;
};

const literal = (n: Nodes): boolean => n.type === 'text' || n.type === 'inlineCode'
  || (n.type === 'strong' || n.type === 'emphasis') && n.children.every(literal);
const distinct = (labels: string[], limit: number) => labels.every(s => widthEm(s) <= limit)
  && new Set(labels).size === labels.length;
const metric = /维度|对比项|指标|比较项|考量|考察点|属性|差异点|特性|衡量|评估项|关注点|判断项|^(?:项目|方面|特征|能力|因素|标准|dimension|criteria?|metric|feature|aspect)$/iu;
// With an unnamed corner, compare the row subjects if most of the
// column names are criteria. Read only the header so a stream cannot
// swap axes each time a new alternative arrives.
const criterion = /价格|价位|费用|预算|花费|成本|开销|耗时|时间|时长|速度|延迟|续航|距离|容量|噪[声音]|音量|重量|占地|体积|尺寸|面积|功耗|效率|频率|难度|强度|耐用|维护|优点|缺点|优势|劣势|风险|适合|适用|局限|场景|体验|特点|用途|原理|要求|比例|\b(?:price|cost|size|weight|duration|latency|speed|pros|cons|capacity)\b/iu;
const unsuitable = /举例|示例|例子|假设|反例|样例|虚构|演示|勘误|误区|错误做法|修正前|仅供参考|下表仅/u;
const conclusion = /结论|怎么选|选择建议|建议怎么|一句话|我的建议|推荐做法|优先选择|直接回答|核心判断/u;
const caveat = /^(?:但|不过|然而|只是|除非|前提|例外|注意|仅当|如果|若|仅限)/u;

function opening(nodes: RootContent[], start: number) {
  for (const [i, n] of nodes.slice(0, start).entries()) {
    if (n.type !== 'paragraph' || !n.children.every(literal)) continue;
    const prev = nodes[i - 1];
    const text = visibleText(n).trim();
    const explicit = prev?.type === 'heading' && conclusion.test(visibleText(prev))
      || /^(?:先说结论|结论|我的建议|建议|一句话|简短回答|核心判断)[：:]/u.test(text);
    if (!explicit && (i > 1 || n.children[0]?.type !== 'strong')) continue;
    if (unsuitable.test(text) || /我先|调用|仓库|我会|我没|我无法|[？?]|https?:\/\//u.test(text)) continue;
    const first = publicSentences(text)[0];
    if (!first || !/[。！!]$/u.test(first) || widthEm(first) > 94 || widthEm(first) < 6) continue;
    const next = nodes[i + 1];
    const remainder = text.slice(first.length).trim() || (next?.type === 'paragraph' && visibleText(next).trim());
    if (remainder && caveat.test(remainder)) continue;
    return first;
  }
  const end = nodes.at(-1);
  if (end?.type === 'paragraph' && end.children.every(literal)) {
    const text = visibleText(end).trim();
    if (/^(?:总结|结论|一句话(?:总结|概括)?|最终建议|我的建议)[：:]/u.test(text)
      && !unsuitable.test(text) && widthEm(text) <= 110 && /[。！!]$/u.test(text)) return text;
  }
  // Prefer a single explicit verdict over a detail lifted from a list.
  // Keep the whole heading, including "if" and "only" qualifications.
  const verdicts = nodes.slice(start + 1).flatMap(n => {
    if (n.type !== 'heading' || n.depth > 3 || !n.children.every(literal)) return [];
    const text = visibleText(n).trim();
    return /^(?:综合选择|综合建议|我的建议|结论|我的选择|最终建议|最终选择|先做哪一种)[：:].{3,}/u.test(text)
      && !/[？?]/u.test(text) && !unsuitable.test(text) && widthEm(text) <= 64 ? [text] : [];
  });
  if (verdicts.length === 1) return verdicts[0];
}

export function comparisonOf(nodes: RootContent[]): Comparison | undefined {
  const parents: string[] = [];
  for (const [i, n] of nodes.entries()) {
    if (n.type === 'heading') {
      parents.length = n.depth;
      parents[n.depth - 1] = visibleText(n).trim();
      continue;
    }
    if (n.type !== 'table' || n.children.length < 3 || n.children.length > 33) continue;
    const prev = nodes[i - 1];
    const intro = prev?.type === 'paragraph' ? visibleText(prev).trim() : '';
    if (parents.some(s => unsuitable.test(s)) || unsuitable.test(intro)) continue;
    const width = n.children[0].children.length;
    if (width < 2 || width > 10 || n.children.some(row => row.children.length !== width)) continue;
    const grid: string[][] = [];
    for (const row of n.children) {
      const cells = row.children.map(cell => cellText(cell)?.trim());
      if (!cells.every(s => s !== undefined)) break;
      grid.push(cells);
    }
    if (grid.length !== n.children.length) continue;
    const [header, ...body] = grid;
    if (entityColumns(header) || relationTable(n) || sectionTable(n.children)) continue;
    // A numbered gutter belongs in the source table. Its values are not
    // subjects, and removing them must not shift evidence coordinates.
    const keyColumn = width > 2 && /^(?:#|序号|编号|No\.?|序)$/iu.test(header[0])
      && body.every((row, j) => row[0] === String(j + 1)) ? 1 : 0;
    const [corner, ...cols] = header.slice(keyColumn);
    const rows = body.map(row => row[keyColumn]);
    // Angle brackets in code spans and inequalities are literal text.
    // Preserve a blank corner in the source.
    const blankCorner = !corner && keyColumn === 0 && cols.length >= 2;
    // A missing value is still an addressable cell. A missing axis
    // label, on the other hand, cannot identify a row or column.
    if ((!corner && !blankCorner) || rows.includes('') || cols.includes('') || widthEm(corner) > 20
      || grid.some(row => row.some(s => s.split('\n').length > 5 || /https?:\/\//u.test(s)))
      || body.some(row => row.slice(1).some(s => widthEm(s) > 132))
      || body.every(row => row.slice(1).every(s => /^[\d.%％ +,-]+$/u.test(s)))) continue;
    // Never change orientation solely because the next row arrived.
    const across = blankCorner ? cols.filter(s => criterion.test(s)).length <= cols.length / 2
      : cols.length > 1 && metric.test(corner);
    const [subjects, dimensions] = across ? [cols, rows] : [rows, cols];
    if (!distinct(subjects, 60) || !distinct(dimensions, 20) || widthEm(dimensions.join('')) > 128) continue;
    const context = parents.at(-1);
    const lead = opening(nodes, i);
    return { grid, across, keyColumn, start: n.position!.start.offset!, end: n.position!.end.offset!, lead,
      context: context && widthEm(context) <= 42 && !(lead && conclusion.test(context)) ? context : undefined };
  }
}

// Each drawing uses one literal unit and one uninterrupted numeric
// expression per cell. Keep estimates, decimal precision and ranges in
// the visible value. Never infer a midpoint, a ranking or a conversion.
const units = /^(?:[¥￥$€£%％]|ms|s|秒|毫秒|分钟|小时|天|个月|年|KB|MB|GB|TB|MB\/s|GB\/s|Mbps|Gbps|km\/h|kg|g|km|cm|mm|m|m²|cm²|mm²|㎡|平方厘米|平方毫米|平方米|米|公里|千克|克|元|万元|美元|人民币|人|件|张|个|次|项|W|kW|Wh|kWh|瓦|度电|升|毫升|L|mL|dB|分贝)(?:[/／](?:人|次|件|张|天|晚|月|年|小时|分钟|米|m²|㎡|平方米))?$/u;
const reading = /^(?:约为?|大约|≈|~)?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([^\d\s~～–—至到-]*)\s*(?:[~～–—至到-]\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(\S*))?$/u;

export function comparisonScale(dimension: string, cells: string[]) {
  if (cells.length < 2 || cells.length > 8 || /版本|日期|编号|年[份度]|序号|型号|排名|代码|标识|\bID\b/iu.test(dimension)) return;
  const hint = dimension.match(/[（(]([^()（）]+)[）)]$/u)?.[1].trim();
  const declared = hint && units.test(hint) ? hint : undefined;
  const spans: { low: number; high: number }[] = [];
  let maximum = 0;
  let unit = declared;
  for (const cell of cells) {
    // A trailing note stays in full beside the mark. Only a leading
    // self-contained reading can set the endpoints.
    if (cell.length > 100 || widthEm(cell) > 44) return;
    const main = cell.replace(/(?:（[^（）\n]+）|\([^()\n]+\))?(?:，(?!.*(?:\d|更正|实际|不含|另计|至少|起步))[^（）()\n]+)?$/u, '').trim();
    const money = main.match(/^(?:约为?|大约|≈|~)?\s*([¥￥$€£])\s*(.+)$/u);
    const parsed = reading.exec(money?.[2] ?? main);
    if (!parsed) return;
    const [, first, a, last, b] = parsed;
    if (a && last && b !== a) return;
    if (money && (a || b)) return;
    const suffix = money?.[1] || b || a || declared;
    if (!suffix || !units.test(suffix) || (unit && suffix !== unit)) return;
    unit = suffix;
    const low = Number(first.replaceAll(',', ''));
    const high = last ? Number(last.replaceAll(',', '')) : low;
    if (!(low <= high && high <= Number.MAX_SAFE_INTEGER)) return;
    maximum = Math.max(maximum, high);
    spans.push({ low, high });
  }
  if (!maximum || !unit) return;
  return { unit, maximum, spans };
}

// Two lengths can share a physical scale. Never draw a quantity × price,
// a 3-D box, or a mix of pixels and physical dimensions as flat footprints.
const lengthUnit = /^(?:mm|cm|m|毫米|厘米|米|英寸|寸|in|px|像素)$/u;
export function comparisonSizes(dimension: string, cells: string[]) {
  if (cells.length < 2 || cells.length > 5 || !/尺寸|规格|长宽|宽高|分辨率|大小|面积|画幅|[长宽高]\s*[x×*]\s*[长宽高]|dimensions?|size|resolution/iu.test(dimension)) return;
  const hint = dimension.match(/[（(\s/／]([a-z]+|[毫厘英]?米|英?寸|像素)[）)]?$/u)?.[1];
  const declared = hint && lengthUnit.test(hint) ? hint : undefined;
  const sizes: { x: number; y: number }[] = [];
  let unit = declared;
  for (const cell of cells) {
    const pair = cell.match(/^(?:约|≈)?\s*(\d+(?:\.\d+)?)\s*([a-z米毫厘英寸像素]*)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*([a-z米毫厘英寸像素]*)$/u);
    if (!pair || (pair[2] && pair[2] !== pair[4])) return;
    const suffix = pair[4] || declared;
    if (!suffix || !lengthUnit.test(suffix) || (unit && unit !== suffix)) return;
    unit = suffix;
    sizes.push({ x: Number(pair[1]), y: Number(pair[3]) });
  }
  const lengths = sizes.flatMap(s => [s.x, s.y]);
  const maximum = Math.max(...lengths);
  if (!maximum || maximum > Number.MAX_SAFE_INTEGER || Math.min(...lengths) / maximum < .04) return;
  return sizes.map(s => ({ width: s.x * 96 / maximum, height: s.y * 96 / maximum }));
}
