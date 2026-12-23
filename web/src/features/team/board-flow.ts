export type FlowTone = 'neutral' | 'accent' | 'success' | 'warning' | 'error';
export type FlowDirection = 'LR' | 'TB';

export interface FlowNodeInput {
  id: string;
  label: string;
  role?: string;
  icon?: string;
  quote?: string;
  source?: number;
  group?: string;
  tone?: FlowTone;
  before?: string;
  revised?: boolean;
}

export interface FlowEdgeInput {
  from: string;
  to: string;
  label?: string;
  status?: 'confirmed' | 'pending';
}

export interface LaidOutFlowNode extends FlowNodeInput {
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  order: number;
}

export interface LaidOutFlowEdge extends FlowEdgeInput {
  id: string;
  path: string;
  labelX: number;
  labelY: number;
  labelWidth: number;
  floated?: boolean;
}

export interface LaidOutFlowGroup {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowLayoutResult {
  direction: FlowDirection;
  width: number;
  height: number;
  nodes: LaidOutFlowNode[];
  edges: LaidOutFlowEdge[];
  groups: LaidOutFlowGroup[];
}

export type FlowMetrics = {
  available: number;
  nodeHeights: Map<string, number>;
  labelHeights: Map<number, number>;
  forceDirection?: boolean;
  compact?: boolean;
  /** Square at the top of each illustrated stop. Connect to the art, not the captions. */
  illustrationSize?: number;
};

/**
 * Deterministic layered layout for ArchitectureFlow.
 * Handles DAGs, disconnected graphs, grouped nodes without edges, and cyclic graphs safely.
 */
export function layoutArchitectureFlow(
  rawNodes: FlowNodeInput[],
  rawEdges: FlowEdgeInput[],
  preferredDirection?: FlowDirection,
  metrics?: FlowMetrics,
): FlowLayoutResult {
  const seen = new Set<string>();
  const nodes: FlowNodeInput[] = [];
  for (const node of rawNodes) {
    const id = typeof node.id === 'string' ? node.id.trim() : '';
    const label = typeof node.label === 'string' ? node.label.trim() : '';
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    nodes.push({
      id,
      label,
      ...(node.icon ? { icon: node.icon } : {}),
      role: typeof node.role === 'string' && node.role.trim() ? node.role.trim() : undefined,
      group: typeof node.group === 'string' && node.group.trim() ? node.group.trim() : undefined,
      quote: node.quote,
      source: node.source,
      tone: node.tone || 'neutral',
      ...(node.before ? { before: node.before } : {}),
      ...(node.revised ? { revised: node.revised } : {}),
    });
  }

  if (!nodes.length) {
    return { direction: preferredDirection || 'LR', width: 320, height: 120, nodes: [], edges: [], groups: [] };
  }

  const nodeById = new Map(nodes.map(n => [n.id, n]));
  const edges: FlowEdgeInput[] = [];
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const n of nodes) {
    outgoing.set(n.id, []);
    incoming.set(n.id, []);
  }
  for (const edge of rawEdges) {
    const from = typeof edge.from === 'string' ? edge.from.trim() : '';
    const to = typeof edge.to === 'string' ? edge.to.trim() : '';
    if (!from || !to || from === to || !nodeById.has(from) || !nodeById.has(to)) continue;
    edges.push({
      from,
      to,
      label: typeof edge.label === 'string' && edge.label.trim() ? edge.label.trim() : undefined,
      ...(edge.status === 'pending' ? { status: 'pending' } : {}),
    });
    outgoing.get(from)!.push(to);
    incoming.get(to)!.push(from);
  }

  // Assign layers: if there are edges, run cycle-safe topological longest-path layering;
  // otherwise group by `group` name so grouped architectures still form clean tiers.
  const layerMap = new Map<string, number>();
  if (edges.length > 0) {
    const inDegree = new Map<string, number>();
    for (const n of nodes) inDegree.set(n.id, incoming.get(n.id)!.length);

    const queue: string[] = [];
    for (const n of nodes) {
      if (inDegree.get(n.id) === 0) {
        queue.push(n.id);
        layerMap.set(n.id, 0);
      }
    }

    const processed = new Set<string>();
    const processQueue = () => {
      while (queue.length > 0) {
        const curr = queue.shift()!;
        if (processed.has(curr)) continue;
        processed.add(curr);
        const currLayer = layerMap.get(curr) ?? 0;
        for (const next of outgoing.get(curr) || []) {
          const candidate = currLayer + 1;
          if (!processed.has(next)) {
            layerMap.set(next, Math.max(layerMap.get(next) ?? 0, candidate));
          }
          const deg = (inDegree.get(next) ?? 1) - 1;
          inDegree.set(next, deg);
          if (deg <= 0 && !processed.has(next)) queue.push(next);
        }
      }
    };
    processQueue();

    // Break cycles deterministically for any remaining nodes
    while (processed.size < nodes.length) {
      const remaining = nodes.find(n => !processed.has(n.id));
      if (!remaining) break;
      const maxPrev = (incoming.get(remaining.id) || [])
        .filter(id => processed.has(id))
        .reduce((acc, id) => Math.max(acc, (layerMap.get(id) ?? 0) + 1), 0);
      layerMap.set(remaining.id, maxPrev);
      queue.push(remaining.id);
      processQueue();
    }
  } else {
    const groupOrder = new Map<string, number>();
    for (const n of nodes) {
      const key = n.group || '__default__';
      if (!groupOrder.has(key)) groupOrder.set(key, groupOrder.size);
      layerMap.set(n.id, groupOrder.get(key)!);
    }
  }

  // Group nodes by layer, preserving input order (with same-group neighbors adjacent)
  const layers = new Map<number, FlowNodeInput[]>();
  for (const n of nodes) {
    const layer = layerMap.get(n.id) ?? 0;
    const list = layers.get(layer) || [];
    list.push(n);
    layers.set(layer, list);
  }
  const sortedLayerKeys = [...layers.keys()].sort((a, b) => a - b);
  const tiers = sortedLayerKeys.map(key => layers.get(key)!);
  const pad = 10;
  const compact = metrics?.compact;
  const art = metrics?.illustrationSize;
  const minWidth = compact ? 100 : art ? Math.max(120, art + 24) : 180;
  const gap = compact ? 12 : 18;
  const available = Math.max(180, Math.floor(metrics?.available || 1040) - pad * 2);
  const rank = new Map(tiers.flatMap((list, i) => list.map(n => [n.id, i] as const)));
  const bands = tiers.map(() => [] as number[]);
  const outside: number[] = [];
  edges.forEach((edge, i) => {
    const a = rank.get(edge.from)!;
    if (rank.get(edge.to) === a + 1) bands[a].push(i);
    else outside.push(i);
  });

  // A label owns a slot BETWEEN tiers. Its wrapped height is measured by
  // the browser with the same font and width used for the actual text.
  const labelHeight = (i: number) => edges[i].label ? metrics?.labelHeights.get(i) || 22 : 0;
  const lrGaps = bands.map(band => Math.max(44, ...band.map(i =>
    edges[i].label ? Math.min(182, 64 + Array.from(edges[i].label!).length * 11) : 0)));
  const connectors = lrGaps.slice(0, -1).reduce((a, b) => a + b, 0);
  const fitsAcross = tiers.length * minWidth + connectors <= available;
  const lr = preferredDirection === 'TB' ? false
    : (preferredDirection === 'LR' && (metrics?.forceDirection || !metrics)) || fitsAcross;
  const direction = lr ? 'LR' : 'TB';
  const backWidth = outside.length ? outside.length * 28 + (outside.some(i => edges[i].label) ? 132 : 0) : 0;
  const bodyWidth = Math.max(160, available - backWidth);
  const nodeWidth = lr ? Math.max(minWidth, Math.min(compact ? 156 : 238, Math.floor((available - connectors) / tiers.length))) : 0;
  const sizes = tiers.map((tier, layer) => {
    const width = lr ? nodeWidth : Math.max(compact ? 96 : tier.length === 2 ? 128 : 155, Math.min(compact ? 184 : tier.length === 1 ? 500 : 336,
      Math.floor((bodyWidth - gap * (tier.length - 1)) / tier.length)));
    const heights = tier.map(n => metrics?.nodeHeights.get(n.id) || (art
      ? art + 24 + (n.role ? 22 : 0) + (n.group ? 22 : 0) : n.role ? 86 : 56));
    const sum = heights.reduce((total, h) => total + h, 0) + gap * (tier.length - 1);
    const labels = bands[layer];
    const bandHeight = labels.reduce((total, i) => total + labelHeight(i) + 14, 0);
    return {
      width, heights, sum,
      depth: lr ? width : Math.max(...heights),
      breadth: lr ? Math.max(sum, bandHeight) : Math.max(tier.length * (width + gap) - gap, labels.length * (compact ? 96 : 110)),
      clearance: lr ? lrGaps[layer] : Math.max(42, ...labels.map(i => labelHeight(i) + 34)),
    };
  });
  const breadth = Math.max(...sizes.map(s => s.breadth));
  const alignArt = art && lr && tiers.every(tier => tier.length === 1);
  const positioned = new Map<string, LaidOutFlowNode>();
  const bandCenters: number[] = [];
  let cursor = pad;
  tiers.forEach((tier, layer) => {
    const { width, heights, sum, depth, clearance } = sizes[layer];
    const span = lr ? sum : (width + gap) * tier.length - gap;
    let offset = alignArt ? pad : pad + (breadth - span) / 2;
    tier.forEach((node, order) => {
      const height = heights[order];
      const x = lr ? cursor : offset;
      const y = lr ? offset : cursor + (depth - height) / 2;
      positioned.set(node.id, { ...node, x, y, width, height, layer, order });
      offset += (lr ? height : width) + gap;
    });
    cursor += depth;
    bandCenters.push(cursor + clearance / 2);
    if (layer < tiers.length - 1) cursor += clearance;
  });
  const laidOut = nodes.map(n => positioned.get(n.id)!);
  // Group names travel inside each node. A spanning rectangle can otherwise
  // enclose unrelated nodes or obscure labels when a group spans tiers.
  const groups = laidOut.flatMap(n => n.group ? [{ name: n.group, x: n.x, y: n.y, width: n.width, height: n.height }] : []);
  const cross = (n: LaidOutFlowNode) => lr ? n.y + (art || n.height) / 2 : n.x + n.width / 2;
  const middle = (i: number) => (cross(positioned.get(edges[i].from)!) + cross(positioned.get(edges[i].to)!)) / 2;
  const lanes = new Map<number, number>();
  bands.forEach(band => {
    band.sort((i, j) => middle(i) - middle(j));
    if (compact || (art && lr)) {
      // Follow the visual centre of each pair. Move labels only if two
      // neighbouring lanes would overlap, keeping parallel runs parallel.
      const widths = band.map(i => lr ? labelHeight(i) + 14 : 96);
      let stop = pad + breadth;
      const upper: number[] = [];
      for (let j = band.length - 1; j >= 0; j--) {
        upper[j] = stop - widths[j] / 2;
        stop -= widths[j];
      }
      let start = pad;
      band.forEach((i, j) => {
        const lane = Math.min(upper[j], Math.max(start + widths[j] / 2, middle(i)));
        start = lane + widths[j] / 2;
        lanes.set(i, lane);
      });
      return;
    }
    let offset = pad + (breadth - band.reduce((acc, i) => acc + labelHeight(i) + 14, 0)) / 2;
    band.forEach((i, j) => {
      const size = labelHeight(i) + 14;
      lanes.set(i, lr ? offset + size / 2 : pad + (j + .5) * breadth / band.length);
      offset += size;
    });
  });
  // Work in depth/breadth coordinates so horizontal and vertical flows use
  // identical routing. Skips and feedback take an exterior lane.
  const xy = (u: number, v: number) => (lr ? [u, v] : [v, u]).join(' ');
  const artInset = lr && art ? Math.max(0, (nodeWidth - art) / 2 - 8) : 0;
  let outer = pad + breadth;
  const routed = edges.map((edge, i) => {
    const a = positioned.get(edge.from)!;
    const b = positioned.get(edge.to)!;
    const id = edge.from + '->' + edge.to + '#' + i;
    let u: number, v: number, path: string, labelWidth: number;
    if (lanes.has(i)) {
      u = bandCenters[a.layer];
      v = lanes.get(i)!;
      labelWidth = lr ? sizes[a.layer].clearance - 16 : Math.min(compact ? 88 : 310, Math.floor(breadth / bands[a.layer].length) - 12);
      const inset = compact && lr ? Math.max(0, (a.width - 94) / 2) : artInset;
      const start = lr ? a.x + a.width - inset : a.y + a.height + (art ? 7 : 0);
      const end = lr ? b.x + inset : b.y;
      // A single short caption floats above a bowed line. Wrapped captions
      // and forks keep their measured lane between tiers.
      if (art && lr && bands[a.layer].length === 1 && Math.abs(cross(a) - cross(b)) <= 12 && labelHeight(i) <= 26) {
        const reach = (end - start) / 3;
        path = 'M ' + xy(start, cross(a)) + ' C ' + xy(start + reach, v + 13)
          + ' ' + xy(end - reach, v + 10) + ' ' + xy(end, cross(b));
        return { ...edge, id, path, labelX: u, labelY: v - 10, labelWidth, floated: true };
      }
      if (compact && lr && !edge.label && cross(a) === cross(b)) v -= 5;
      const left = (start + artInset + u) / 2, right = (end - artInset + u) / 2;
      const split = (n: LaidOutFlowNode, neighbours: string[]) => (compact || art) && neighbours.length > 1
        ? Math.max(-16, Math.min(16, (v - cross(n)) * .5)) : 0;
      const out = cross(a) + split(a, outgoing.get(a.id)!);
      const into = cross(b) + split(b, incoming.get(b.id)!);
      const finish = artInset ? end - artInset : end - (compact && edge.status === 'pending' ? 11 : 3);
      path = 'M ' + xy(start, out) + (artInset ? ' L ' + xy(start + artInset, out) : '')
        + ' C ' + xy(left, out) + ' ' + xy(left, v) + ' ' + xy(u, v)
        + ' C ' + xy(right, v) + ' ' + xy(right, into) + ' ' + xy(finish, into)
        + (artInset ? ' L ' + xy(end, into) : '');
    } else {
      const lane = lr ? labelHeight(i) + 24 : edge.label ? 158 : 28;
      v = outer + lane / 2;
      outer += lane;
      const start = (lr ? a.x + a.width : a.y + a.height) + 9;
      const end = (lr ? b.x : b.y) - 9;
      u = (start + end) / 2;
      labelWidth = lr ? Math.min(260, Math.max(100, cursor - 20)) : 136;
      const origin = art && !lr ? start - 2 : start - 9 - artInset;
      path = 'M ' + xy(origin, cross(a)) + ' L ' + xy(start, cross(a)) + ' L ' + xy(start, v)
        + ' L ' + xy(end, v) + ' L ' + xy(end, cross(b)) + ' L ' + xy(end + 6 + artInset, cross(b));
    }
    return { ...edge, id, path, labelX: lr ? u : v, labelY: lr ? v : u, labelWidth };
  });
  return {
    direction,
    width: Math.ceil((lr ? cursor : outer) + pad),
    height: Math.ceil((lr ? outer : cursor) + pad),
    nodes: laidOut, edges: routed, groups,
  };
}
