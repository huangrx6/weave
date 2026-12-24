import type { Code } from 'mdast';

// Character diagrams describe geometry. Preserve the actual endpoints,
// including gaps and unconnected arrows. Do not infer a graph from proximity.
const pen = new Map<string, string>([
  ['─━', 'lr'], ['│┃', 'ud'], ['┌╭┏', 'rd'], ['┐╮┓', 'ld'],
  ['└╰┗', 'ru'], ['┘╯┛', 'lu'], ['├┣', 'urd'], ['┤┫', 'uld'],
  ['┬┳', 'lrd'], ['┴┻', 'lru'], ['┼╋', 'lrud'],
  ['↓▼⬇', 'D'], ['↑▲⬆', 'U'], ['→▶►➡', 'R'], ['←◀◄⬅', 'L'],
].flatMap(([symbols, code]) => Array.from(symbols, s => [s, code] as const)));
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const upper = /[┌╭┏][─━┬┳]{2,}[┐╮┓]/u;
const upright = /^ *[↓↑▼▲⬇⬆] *$/mu;
const asciiRule = /\+-{2,}\+/u;
const asciiArrows = /^(?=[ |v^]*[v^])[ |v^]+$/mu;
function asciiPaper(text: string) {
  // Require a box, a vertical lane and a distinct arrow row. Do not
  // interpret a grid table or the letter v inside a label as a flow.
  return asciiRule.test(text) && /^ *\|.*\| *$/mu.test(text) && asciiArrows.test(text);
}
export function characterStroke(value: string) {
  return value.replace(asciiArrows, ' ').replace(/\+(?:-+\+)+/gu, ' ').replace(/[|─━│┃┌╭┏┐╮┓└╰┗┘╯┛├┣┤┫┬┳┴┻┼╋↓▼⬇↑▲⬆→▶►➡←◀◄⬅]+/gu, ' ').trim();
}
const label = /[\p{L}\p{N}]/u;

export function characterPaper(block: Code) {
  if (block.meta || block.value.length > 12000 || /[\t\p{Cf}\p{Script=Hebrew}\p{Script=Arabic}]/u.test(block.value)) return false;
  // A model may draw the junction itself. Decide from the first row so
  // later text cannot turn an existing edge list into a different layout.
  if (block.lang?.toLowerCase() === 'weave') return /[┌┐└┘╭╮╰╯┏┓┗┛┬┴┼├┤│]/u.test(block.value.trimStart().split('\n', 1)[0]);
  return /^(?:text|plaintext|plain|ascii|markdown|md)?$/iu.test(block.lang ?? '') &&
    (upper.test(block.value) || upright.test(block.value) || asciiPaper(block.value));
}

function columns(symbol: string) {
  // Diagram rules and arrowheads occupy one cell even with a variation selector.
  if (pen.has(symbol[0])) return 1;
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\p{Emoji_Presentation}]/u.test(symbol) ? 2 : 1;
}

type Glyph = { x: number; symbol: string; mark?: string };

// Map only the geometry to the same pen as Unicode diagrams. A plus
// sign is a corner or junction according to its actual neighbours.
function markAscii(rows: Glyph[][], lines: string[]) {
  const verticals = rows.map((cells, row) => {
    const arrows = asciiArrows.test(lines[row]);
    const columns = new Set<number>();
    for (const cell of cells) {
      if (cell.symbol === '|') cell.mark = 'ud';
      else if (arrows && cell.symbol === 'v') cell.mark = 'D';
      else if (arrows && cell.symbol === '^') cell.mark = 'U';
      else continue;
      columns.add(cell.x);
    }
    return columns;
  });
  for (const [r, cells] of rows.entries()) {
    const rules = cells.map(c => c.symbol === '-' || c.symbol === '+' ? c.symbol : ' ').join('');
    for (const run of rules.matchAll(/\+(?:-+\+)+/gu)) {
      const end = run.index + run[0].length - 1;
      for (let i = run.index; i <= end; i++) {
        const cell = cells[i];
        if (cell.symbol === '-') cell.mark = 'lr';
        else {
          const up = verticals[r - 1]?.has(cell.x);
          const down = verticals[r + 1]?.has(cell.x);
          cell.mark = (i > run.index ? 'l' : '') + (i < end ? 'r' : '') + (up ? 'u' : '') + (down ? 'd' : '');
        }
      }
    }
  }
}
type Caption = { x: number; row: number; text: string; span: number };
type Frame = { x: number; row: number; right: number; bottom: number };
export type CharacterDrawing = {
  kind: 'character';
  width: number;
  origin: number;
  height: number;
  frames: Frame[];
  strokes: string[];
  tips: { x: number; y: number; angle: number }[];
  captions: Caption[];
  description: string;
};

export function characterDrawing(block: Code, streaming: boolean): CharacterDrawing | undefined {
  if (!characterPaper(block)) return;
  const text = block.value;
  const boxed = upper.test(text);
  const lines = text.split(/\r?\n/u);
  if (lines.length > 120 || lines.some(line => line.length > 220)) return;
  // A stray pointer in code or a table is insufficient. A box can start
  // drawing before the first arrow, while the answer is still arriving.
  if (!boxed && lines.filter(l => label.test(l)).length < (streaming ? 1 : 2)) return;
  if (/[\u2500-\u257f]/u.test(characterStroke(text))) return;
  let width = 0;
  let origin = 0;
  const rows = lines.map(line => {
    let x = 0;
    const row: Glyph[] = [];
    for (const { segment: symbol } of segmenter.segment(line)) {
      row.push({ x, symbol, mark: pen.get(symbol[0]) });
      x += columns(symbol);
    }
    const first = row.find(c => c.symbol.trim());
    if (!origin && first) origin = 10 + (first.x + x) * 5;
    width = Math.max(width, x);
    return row;
  });
  if (width > 160) return;
  if (asciiPaper(text)) markAscii(rows, lines);

  // CJK and circled numerals often make the trailing wall ragged by a
  // cell. Align only paired walls between explicit matching corners.
  const frames: Frame[] = [];
  const captions: Caption[] = [];
  const strokes: string[] = [];
  const tips: CharacterDrawing['tips'] = [];
  const open: Frame[] = [];
  for (const [row, cells] of rows.entries()) {
    for (const [i, cell] of cells.entries()) {
      if (cell.mark !== 'rd' && cell.mark !== 'ru') continue;
      const top = cell.mark === 'rd';
      let j = i + 1;
      while (cells[j]?.mark?.startsWith('lr')) j++;
      if (j < i + 3 || cells[j]?.mark !== (top ? 'ld' : 'lu')) continue;
      const right = cells[j].x;
      if (top) open.push({ x: cell.x, row, right, bottom: row });
      else {
        const index = open.findIndex(f => f.x === cell.x && f.right === right);
        if (index >= 0) {
          const [box] = open.splice(index, 1);
          box.bottom = row;
          frames.push(box);
        }
      }
    }
    // Count the padding between neighbouring boxes from the preceding
    // wall. A wide label in column one must not offset the rest of a row.
    const walls = cells.filter(c => c.mark === 'ud');
    const active = open.filter(box => box.row !== row).sort((a, b) => a.x - b.x);
    for (const box of active) {
      const left = walls.findIndex(c => c.x === box.x);
      const right = left < 0 ? undefined : walls[left + 1];
      if (!right) {
        open.splice(open.indexOf(box), 1);
        continue;
      }
      const at = cells.indexOf(right);
      const diff = box.right - right.x;
      if (!diff || cells[at+1]?.mark) continue;
      const body = cells.slice(cells.indexOf(walls[left]) + 1, at);
      if (Math.abs(diff) > 3) {
        // A single long CJK caption may push the last wall past the
        // corners. Only fit a modest overrun with no neighbouring art
        // to move, no internal lines, and no second column of labels.
        const line = body.map(c => c.symbol).join('').trim();
        const fits = diff < 0 && -diff <= (box.right - box.x) * .3 &&
          walls.length === 2 && cells.slice(at + 1).every(c => !c.symbol.trim()) &&
          !body.some(c => c.mark) && label.test(line) && !/ {2}/u.test(line);
        if (!fits) {
          open.splice(open.indexOf(box), 1);
          continue;
        }
      }
      if (body.some(c => c.mark && c.x >= box.right)) continue;
      for (let k = at; k < cells.length; k++) cells[k].x += diff;
      width = Math.max(width, cells.at(-1)!.x + 1);
    }
    for (let i = 0; i < cells.length; i++) {
      const { x, mark, symbol } = cells[i];
      if (!mark) {
        if (!symbol.trim()) continue;
        const start = i;
        while (i + 1 < cells.length && !cells[i+1].mark && !(cells[i+1].symbol === ' ' && cells[i+2]?.symbol === ' ')) i++;
        const value = cells.slice(start, i+1).map(c => c.symbol).join('').trimEnd();
        const last = cells[i].symbol.trim() ? cells[i] : cells[i-1];
        const stop = cells[i+1]?.x ?? Infinity;
        const span = Math.min(stop, last.x + columns(last.symbol)) - x;
        if (span < 1) return;
        captions.push({ x, row, text: value, span });
        continue;
      }
      const cx = x * 10 + 15, cy = row * 24 + 16;
      if (mark === 'lr') {
        while (cells[i+1]?.mark === 'lr') i++;
        strokes.push('M' + (cx-5) + ' ' + cy + 'H' + (cells[i].x*10+20));
      } else if (mark === 'ud') {
        strokes.push('M' + cx + ' ' + (cy-12) + 'v24');
      } else if (mark === mark.toUpperCase()) {
        tips.push({ x: cx, y: cy, angle: { R: 0, D: 90, L: 180, U: 270 }[mark]! });
      } else {
        const at = 'M' + cx + ' ' + cy;
        strokes.push([...mark].map(d => at + ({ l: 'h-5', r: 'h5', u: 'v-12', d: 'v12' }[d])).join(''));
      }
    }
  }
  if (width > 160 || (!streaming && !captions.length) || captions.length > 250 || strokes.length > 1100 || tips.length > 80) return;
  return { kind: 'character', origin, width: width * 10 + 20, height: lines.length * 24 + 8, frames, strokes, tips, captions, description: text };
}
