import type { Point, Rect } from './board-layout.ts';

const clearance = 12;
const lead = 24;
const length = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const pair = (a: Point) => a.x + ' ' + a.y;
const overlaps = (a: Point, b: Point, box: Rect, gap = clearance) =>
  Math.max(a.x, b.x) > box.x - gap && Math.min(a.x, b.x) < box.x + box.width + gap &&
  Math.max(a.y, b.y) > box.y - gap && Math.min(a.y, b.y) < box.y + box.height + gap;

// Prefer the gap between rows, even when the destination is one lane over.
// Check small bounding boxes of the monotone curve; using the full bounding
// box would reject clear diagonals around a card's corner.
function direct(a: Rect, b: Rect, obstacles: Rect[]) {
  const ax = a.x + a.width / 2, ay = a.y + a.height / 2;
  const bx = b.x + b.width / 2, by = b.y + b.height / 2;
  const dx = Math.abs(ax - bx), dy = Math.abs(ay - by);
  const vertical = dy >= (a.height + b.height) / 2 + lead &&
    (dy >= dx / 3 || dx < (a.width + b.width) / 2 + lead);
  const sign = (vertical ? by >= ay : bx >= ax) ? 1 : -1;
  const start = { x: ax + (vertical ? 0 : sign * a.width / 2), y: ay + (vertical ? sign * a.height / 2 : 0) };
  const end = { x: bx - (vertical ? 0 : sign * b.width / 2), y: by - (vertical ? sign * b.height / 2 : 0) };
  const mx = (start.x + end.x) / 2, my = (start.y + end.y) / 2;
  const controls = vertical ? [start.x, my, end.x, my] : [mx, start.y, mx, end.y];
  const path = 'M' + pair(start) + ' C' + controls.join(' ') + ' ' + pair(end);
  const candidates = obstacles.filter(r => r !== a && r !== b && overlaps(start, end, r));
  if (!candidates.length) return { path, clear: true };
  let previous = start;
  for (let i = 1; i <= 12; i++) {
    const t = i / 12, u = 1 - t;
    const point = {
      x: u ** 3 * start.x + 3 * u * t * (u * controls[0] + t * controls[2]) + t ** 3 * end.x,
      y: u ** 3 * start.y + 3 * u * t * (u * controls[1] + t * controls[3]) + t ** 3 * end.y,
    };
    if (candidates.some(r => overlaps(previous, point, r))) return { path, clear: false };
    previous = point;
  }
  return { path, clear: true };
}

function ports(r: Rect) {
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  return [
    { x, y: r.y - lead, end: { x, y: r.y } },
    { x: r.x + r.width + lead, y, end: { x: r.x + r.width, y } },
    { x, y: r.y + r.height + lead, end: { x, y: r.y + r.height } },
    { x: r.x - lead, y, end: { x: r.x, y } },
  ];
}

function rounded(points: Point[]) {
  const step = (a: Point, b: Point, d: number) =>
    ({ x: a.x + Math.sign(b.x - a.x) * d, y: a.y + Math.sign(b.y - a.y) * d });
  let path = 'M' + pair(points[0]);
  const line = (a: Point, b: Point) => a.x === b.x ? ' V' + b.y : ' H' + b.x;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1];
    const radius = Math.min(16, length(a, b) / 2, length(b, c) / 2);
    path += line(a, step(b, a, radius)) + ' Q' + pair(b) + ' ' + pair(step(b, c, radius));
  }
  return path + line(points.at(-2)!, points.at(-1)!);
}

// When a direct curve hits a third card, route along the gutters. A* only
// visits intersections of card edges and port axes, never one cell per pixel.
function detour(a: Rect, b: Rect, boxes: Rect[]) {
  const ends = (r: Rect) => ports(r).filter(p => !boxes.some(o => o !== r && overlaps(p, p.end, o)));
  const starts = ends(a), goals = ends(b);
  if (!starts.length || !goals.length) return;
  const all = [...starts, ...goals];
  const sorted = (values: number[]) => [...new Set(values)].sort((l, r) => l - r);
  const xs = sorted([...all.map(p => p.x), ...boxes.flatMap(r => [r.x - lead, r.x + r.width + lead])]);
  const ys = sorted([...all.map(p => p.y), ...boxes.flatMap(r => [r.y - lead, r.y + r.height + lead])]);
  type Step = { i: number; j: number; cost: number; rank: number; path: Point[] };
  const queue: Step[] = [];
  const best = new Map<number, number>();
  function visit(i: number, j: number, cost: number, path: Point[]) {
    if (i < 0 || i >= xs.length || j < 0 || j >= ys.length) return;
    const next = { x: xs[i], y: ys[j] };
    const here = path.at(-1)!;
    const prev = path.at(-2);
    const straight = prev && (prev.x === here.x) === (here.x === next.x);
    const id = (i * ys.length + j) * 2 + Number(here.x === next.x);
    const distance = cost + length(here, next) + (prev && !straight ? 36 : 0);
    if (distance >= (best.get(id) ?? Infinity) || (prev && boxes.some(r => overlaps(here, next, r)))) return;
    best.set(id, distance);
    const rank = distance + Math.min(...goals.map(goal => length(goal, next)));
    const at = queue.findIndex(n => n.rank < rank);
    queue.splice(at < 0 ? queue.length : at, 0, { i, j, rank, cost: distance,
      path: [...(straight ? path.slice(0, -1) : path), next] });
  }
  for (const p of starts) visit(xs.indexOf(p.x), ys.indexOf(p.y), 0, [p.end]);
  // Bound work while dragging through dense or overlapping manual layouts.
  for (let seen = 0; queue.length && seen < 3000; seen++) {
    const { i, j, cost, path } = queue.pop()!;
    const goal = goals.find(p => p.x === xs[i] && p.y === ys[j]);
    if (goal) return rounded([...path, goal.end]);
    visit(i, j + 1, cost, path);
    visit(i, j - 1, cost, path);
    visit(i + 1, j, cost, path);
    visit(i - 1, j, cost, path);
  }
}

// Index the occupied area once. Ordinary links only have to inspect the
// two or three cells around the current turn, even in a long history.
export function createRouter(surfaces: Rect[]) {
  const cell = (n: number) => Math.floor(n / 512);
  const grid = new Map<string, Rect[]>();
  for (const box of surfaces) {
    for (let x = cell(box.x); x <= cell(box.x + box.width); x++) {
      for (let y = cell(box.y); y <= cell(box.y + box.height); y++) {
        const key = x + ',' + y;
        const list = grid.get(key) ?? [];
        list.push(box);
        grid.set(key, list);
      }
    }
  }
  return (a: Rect, b: Rect) => {
    const x1 = cell(Math.min(a.x, b.x) - clearance), y1 = cell(Math.min(a.y, b.y) - clearance);
    const x2 = cell(Math.max(a.x + a.width, b.x + b.width) + clearance);
    const y2 = cell(Math.max(a.y + a.height, b.y + b.height) + clearance);
    const nearby = (margin: number) => {
      if ((x2 - x1 + 1) * (y2 - y1 + 1) >= surfaces.length) return surfaces;
      const boxes = new Set<Rect>();
      for (let x = x1 - margin; x <= x2 + margin; x++) {
        for (let y = y1 - margin; y <= y2 + margin; y++) {
          for (const box of grid.get(x + ',' + y) ?? []) boxes.add(box);
        }
      }
      return [...boxes];
    };
    const route = direct(a, b, nearby(0));
    return route.clear ? route.path : detour(a, b, nearby(1)) ?? route.path;
  };
}
