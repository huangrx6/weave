import dagre, { type Point } from '@dagrejs/dagre';
import { widthEm, type InkPoint, type InkSheet } from 'weave-cast';

export type Route = { id: string; from: string; to: string; note: string; both: boolean; returns: boolean; row: number };
export type Station = { id: string; name: string; point?: InkPoint; role: 'joint' | 'branch' | 'merge' | 'step' | 'root' | 'leaf' };
type Network = { nodes: Station[]; edges: Route[] };

export function networkOf(sheet: InkSheet) {
  const edges: Route[] = [];
  const nodes: Station[] = sheet.points.map(point => ({ id: String(point.id), point, name: point.name, role: 'step' }));
  for (const { point, inputs, index } of sheet.rows) {
    if (!inputs) continue;
    const target = String(point.id);
    const join = inputs.length > 1 ? 'j' + index : '';
    const add = (from: string, to: string, note: string, both = false, returns = false) =>
      edges.push({ id: 'e' + edges.length, from, to, note, both, returns, row: index });
    const caption = [inputs[0].condition, inputs[0].note].filter(Boolean).join(' · ');
    if (join) {
      nodes.push({ id: join, name: '+', role: 'joint' });
      add(join, target, caption);
    }
    for (const l of inputs) add(String(l.from.id), join || target, join ? '' : caption, l.both, l.returns);
  }
  for (const node of nodes) {
    if (!node.point) continue;
    const incoming = new Set(edges.flatMap(e => e.to === node.id ? [e.from] : e.both && e.from === node.id ? [e.to] : []));
    const outgoing = new Set(edges.flatMap(e => e.from === node.id ? [e.to] : e.both && e.to === node.id ? [e.from] : []));
    node.role = outgoing.size > 1 ? 'branch' : incoming.size > 1 ? 'merge'
      : !incoming.size ? 'root' : !outgoing.size ? 'leaf' : 'step';
  }
  return { nodes, edges };
}

// Never rank unrelated streams against one another. A disconnected chain
// should have its own readable space, not squeeze every other component.
export function componentsOf({ nodes, edges }: Network): Network[] {
  const remaining = new Set(nodes.map(n => n.id));
  const result: Network[] = [];
  for (const root of remaining) {
    const ids = new Set([root]);
    for (const id of ids) {
      remaining.delete(id);
      for (const e of edges) {
        if (e.from === id) ids.add(e.to);
        if (e.to === id) ids.add(e.from);
      }
    }
    result.push({ nodes: nodes.filter(n => ids.has(n.id)), edges: edges.filter(e => ids.has(e.from)) });
  }
  return result;
}

function wrap(text: string, limit: number) {
  // Aim for similarly long lines, without splitting an identifier that
  // fits the original measure or making the label any taller.
  const lines = breakLines(text, limit);
  if (lines.length < 2) return lines;
  const target = Math.ceil(widthEm(text) / lines.length);
  if (target >= limit) return lines;
  const balanced = breakLines(text, target, limit);
  return balanced.length === lines.length ? balanced : lines;
}

function breakLines(text: string, limit: number, wordLimit = limit) {
  const lines: string[] = [];
  let current = '';
  for (const word of text.match(/[-a-zA-Z0-9_]+|./gu) ?? []) {
    for (const part of widthEm(word) <= wordLimit ? [word] : Array.from(word)) {
      if (current && widthEm(current + part) > limit) {
        lines.push(current);
        current = '';
      }
      current += part;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function arrange(network: Network, horizontal: boolean, compact: boolean, tight = false) {
  const graph = new dagre.graphlib.Graph({ multigraph: true });
  graph.setGraph({ rankdir: horizontal ? 'LR' : 'TB', nodesep: 34, edgesep: 26, ranksep: tight ? 32 : horizontal ? 38 : 34,
    marginx: 18, marginy: 18 });
  function size(text: string, limit: number, em: number, pad: number, minWidth: number) {
    const lines = wrap(text, limit);
    return { lines, width: Math.max(minWidth, ...lines.map(l => Math.ceil(widthEm(l) * em + pad))) };
  }
  const nodes = network.nodes.map(n => {
    const joint = !n.point;
    const badge = n.point?.code && n.point.code !== n.name ? Math.max(22, Math.ceil(widthEm(n.point.code) * 13 + 10)) : 0;
    const { lines, width } = size(n.name, tight ? 4 : compact ? 7 : 11, 17, badge + 28, 84);
    const box = { width: joint ? 32 : width, height: joint ? 32 : lines.length * 22 + 28 };
    graph.setNode(n.id, box);
    return { ...n, ...box, lines, badge };
  });
  const edges = network.edges.map(e => {
    const { lines, width } = size(e.note, tight ? Math.max(4, Math.min(10, Math.ceil(widthEm(e.note)/3))) : compact ? 8 : 13, 14, 12, 0);
    const height = lines.length ? lines.length * 19 + 10 : 0;
    graph.setEdge({ v: e.from, w: e.to, name: e.id }, { width, height, labelpos: 'c' });
    return { ...e, lines, width, height };
  });
  dagre.layout(graph);
  const positions = nodes.map(n => ({ ...n, ...graph.node(n.id) as Point }));
  let left = 0, top = 0, right = Number(graph.graph().width), bottom = Number(graph.graph().height);
  const routes = edges.map(e => {
    const { x, y, points } = graph.edge({ v: e.from, w: e.to, name: e.id }) as Point & { points: Point[] };
    for (const p of points) {
      left = Math.min(left, p.x - 12); right = Math.max(right, p.x + 12);
      top = Math.min(top, p.y - 12); bottom = Math.max(bottom, p.y + 12);
    }
    return { ...e, points, x, y };
  });
  return { nodes: positions, edges: routes, width: right - left, height: bottom - top, left, top };
}

type MapPlan = ReturnType<typeof arrange>;

// Fold only between two single stations with one forward wire between
// their ranks. Keep the whole of a fork, a loop or a joint on one line.
function folded(plan: MapPlan, available: number): MapPlan | undefined {
  if (plan.width <= available || plan.nodes.length < 4) return;
  const nodes = plan.nodes.slice().sort((a,b) => a.x - b.x);
  const x = new Map(nodes.map(n => [n.id, n.x]));
  const cuts = new Map<number, MapPlan['edges'][number]>();
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1], b = nodes[i];
    if (!a.point || !b.point || a.x === b.x || nodes[i-2]?.x === a.x || nodes[i+1]?.x === b.x) continue;
    const crossing = plan.edges.filter(e => (x.get(e.from)! < b.x) !== (x.get(e.to)! < b.x));
    if (crossing.length === 1 && crossing[0].from === a.id && crossing[0].to === b.id && !crossing[0].both)
      cuts.set(i, crossing[0]);
  }
  if (!cuts.size) return;
  // Find balanced lines. A stranded single station is costly, not forbidden.
  const stops = [0, ...cuts.keys(), nodes.length];
  const best = new Map([[0, { cost: 0, lines: [] as number[] }]]);
  const span = (a: number, b: number) => {
    const row = nodes.slice(a, b);
    const left = Math.min(...row.map(n => n.x - n.width/2));
    const right = Math.max(...row.map(n => n.x + n.width/2));
    return right - left;
  };
  const budget = available * 1.12 - 40;
  for (const end of stops.slice(1)) {
    for (const start of stops) {
      if (start >= end) break;
      const prev = best.get(start);
      if (!prev) continue;
      const slack = 1 - span(start, end) / budget;
      if (slack < 0) continue;
      const cost = prev.cost + 1 + slack * slack + (end === start + 1 ? .5 : 0);
      if (cost < (best.get(end)?.cost ?? Infinity)) best.set(end, { cost, lines: [...prev.lines, end] });
    }
  }
  const ends = best.get(nodes.length)?.lines;
  if (!ends || ends.length < 2) return;
  const folded: MapPlan = { left: 0, top: 0, width: 0, height: 0, nodes: [], edges: [] };
  let y = 18;
  for (const [index, end] of ends.entries()) {
    const start = ends[index-1] ?? 0;
    const row = nodes.slice(start, end);
    const ids = new Set(row.map(n => n.id));
    const wires = plan.edges.filter(e => ids.has(e.from) && ids.has(e.to));
    const boxes = [...row, ...wires.filter(e => e.note), ...wires.flatMap(e =>
      e.points.map(p => ({ ...p, width: 4, height: 4 })))];
    const left = Math.min(...boxes.map(b => b.x - b.width/2));
    const right = Math.max(...boxes.map(b => b.x + b.width/2));
    const top = Math.min(...boxes.map(b => b.y - b.height/2));
    const bottom = Math.max(...boxes.map(b => b.y + b.height/2));
    const turn = cuts.get(start);
    const gap = turn ? turn.height + 48 : 0;
    const middle = y + gap/2;
    y += gap;
    const move = <T extends Point>(p: T) => ({ ...p, x: 20 + (index % 2 ? right - p.x : p.x - left), y: p.y + y - top });
    const placed = row.map(move);
    if (turn) {
      const a = folded.nodes.at(-1)!, b = placed[0];
      const tx = Math.max(turn.width / 2 + 10, (a.x + b.x)/2);
      // Keep the label on the connector even when one line is shorter.
      const points = [{ x: a.x, y: a.y + a.height/2 }, { x: a.x, y: middle },
        { x: b.x, y: middle }, { x: b.x, y: b.y - b.height/2 }];
      folded.edges.push({ ...turn, x: tx, y: middle, points });
      folded.width = Math.max(folded.width, tx + turn.width/2 + 10);
    }
    folded.nodes.push(...placed);
    folded.edges.push(...wires.map(e => ({ ...move(e), points: e.points.map(move) })));
    folded.width = Math.max(folded.width, right - left + 40);
    y += bottom - top;
  }
  folded.height = y + 18;
  return folded;
}

export function planMap(network: Network, available: number) {
  const compact = available < 500;
  const candidates = [arrange(network, false, compact), arrange(network, true, compact)];
  if (candidates[1].width > available) {
    const tight = arrange(network, true, compact, true);
    candidates.push(tight);
    for (const plan of [candidates[1], tight]) {
      const wrapped = folded(plan, available);
      if (wrapped) candidates.push(wrapped);
    }
  }
  // Compare legibility first, then how much scrolling a reading costs.
  const cost = (p: typeof candidates[number]) => {
    const scale = Math.min(1, available / p.width);
    const scroll = Math.max(0, p.height * scale - 440);
    const wraps = [...p.nodes, ...p.edges].reduce((sum, b) => sum + Math.max(0, b.lines.length - 1), 0);
    return (1 / scale - 1) * 1250 + p.height * scale + scroll + wraps * 8;
  };
  return candidates.sort((a, b) => cost(a) - cost(b))[0];
}

// Round bends locally so a long shortcut cannot bow through a nearby label.
export function curvedRoute(points: Point[]) {
  let path = 'M' + points[0].x + ' ' + points[0].y;
  for (let i = 1; i + 1 < points.length; i++) {
    const b = points[i];
    const near = (p: Point) => {
      const dx = p.x - b.x, dy = p.y - b.y;
      const t = Math.min(.48, 22 / Math.max(1, Math.hypot(dx, dy)));
      return (b.x + t * dx) + ' ' + (b.y + t * dy);
    };
    path += ' L' + near(points[i - 1]) + ' Q' + b.x + ' ' + b.y + ' ' + near(points[i + 1]);
  }
  return path + ' L' + points.at(-1)!.x + ' ' + points.at(-1)!.y;
}
