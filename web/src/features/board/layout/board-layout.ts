import { createRouter } from './board-routing.ts';
import type { BoardDocument, BoardView } from '../space/board-contract.ts';
import { materialOrigins } from '../space/materials.ts';

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Rect = Point & Size;
type Camera = Pick<BoardView, 'x' | 'y' | 'zoom'>;

// World coordinates are independent of zoom, streaming text and content height.
export const CARD_WIDTH = 400;
export const CARD_HEIGHT = 380;
const gutterX = 48;
const gutterY = 72;
const clampZoom = (zoom: number) => Math.min(2, Math.max(0.1, zoom));

export function cardRect({x, y}: Point): Rect {
  return {x, y, width: CARD_WIDTH, height: CARD_HEIGHT};
}

export function bounds(rects: readonly Rect[]): Rect {
  if (!rects.length) return {x: 0, y: 0, width: 0, height: 0};
  const x = Math.min(...rects.map(r => r.x));
  const y = Math.min(...rects.map(r => r.y));
  return {
    x, y, width: Math.max(...rects.map(r => r.x + r.width)) - x,
    height: Math.max(...rects.map(r => r.y + r.height)) - y,
  };
}

export function worldPoint(view: Camera, screen: Point): Point {
  return {x: (screen.x - view.x) / view.zoom, y: (screen.y - view.y) / view.zoom};
}

export function zoomAt<T extends Camera>(view: T, value: number, screen: Point): T {
  const zoom = clampZoom(value);
  const p = worldPoint(view, screen);
  return {...view, zoom, x: screen.x - p.x * zoom, y: screen.y - p.y * zoom};
}

export function fitView(rects: readonly Rect[], size: Size, maxZoom = 1): Camera {
  const box = bounds(rects);
  const zoom = clampZoom(Math.min(maxZoom,
    (size.width - 48) / Math.max(1, box.width), (size.height - 48) / Math.max(1, box.height)));
  return {
    zoom, x: size.width / 2 - (box.x + box.width / 2) * zoom,
    y: size.height / 2 - (box.y + box.height / 2) * zoom,
  };
}

export function inView(rect: Rect, view: Camera, size: Size, overscan = 96) {
  const x = view.x + rect.x * view.zoom;
  const y = view.y + rect.y * view.zoom;
  return x < size.width + overscan && y < size.height + overscan &&
    x + rect.width * view.zoom > -overscan && y + rect.height * view.zoom > -overscan;
}

export type BoardEdge = {
  from: string; to: string; kind: 'history' | 'input' | 'draft'; path: string; distant: boolean;
};

function groupsOnBoard(doc: BoardDocument) {
  if (!doc.groups.length) return [];
  const active = new Map(doc.cards.filter(c => !c.hidden).map(c => [c.id, c]));
  return doc.groups.flatMap(group => {
    const members = group.cardIds.flatMap(id => active.get(id) ?? []);
    if (!members.length) return [];
    const {x, y, width, height} = bounds(members.map(cardRect));
    const frame = {x: x - 16, y: y - 48, width: width + 32, height: height + 64};
    const folded = {...cardRect(members[0]), height: 84};
    if (folded.y > y) folded.y += CARD_HEIGHT - folded.height;
    return [{group, members, frame, folded}];
  });
}

// Density affects the drawn rectangle only. The full footprint stays reserved
// for insertion, and an active editor is never replaced by an overview label.
export function layoutBoard(doc: BoardDocument, active?: string, heights?: ReadonlyMap<string, number>, choosing = false) {
  const positions = new Map<string, Rect>();
  const frames = new Map<string, Rect>();
  const owner = new Map<string, string>();
  for (const card of doc.cards) {
    if (card.hidden) continue;
    const rect = cardRect(card);
    if (doc.view.zoom < .45 && active !== card.id) {
      rect.width = choosing ? Math.min(CARD_WIDTH, 148 / doc.view.zoom) : 148 / doc.view.zoom;
      rect.height = 32 / doc.view.zoom;
    } else if (card.id !== active) {
      rect.width = 364;
      rect.height = heights?.get(card.id) ?? 304;
    }
    positions.set(card.id, rect);
    owner.set(card.id, card.id);
  }
  for (const {group, members, frame, folded} of groupsOnBoard(doc)) {
    if (!group.collapsed) {
      frames.set(group.id, frame);
      continue;
    }
    for (const {id} of members) {
      positions.delete(id);
      owner.set(id, group.id);
    }
    positions.set(group.id, folded);
  }

  const connector = createRouter([...positions.values()]);
  const edges = new Map<string, BoardEdge>();
  const readable = doc.cards.filter(c => !c.hidden && !c.invalidated && c.source?.status !== 'unavailable');
  const ids = new Set(readable.map(c => c.id));
  const origin = materialOrigins(readable, true);
  function connect(start: string | undefined, end: string, kind: BoardEdge['kind']) {
    if (!start || !ids.has(start) || !ids.has(end)) return;
    const from = owner.get(start), to = owner.get(end);
    if (!from || !to || from === to) return;
    // A reply can reference its parent and be its task's return value at
    // the same time. Render one line with the original direction.
    const key = JSON.stringify(from < to ? [from, to] : [to, from]);
    if (edges.has(key)) return;
    const a = positions.get(from)!, b = positions.get(to)!;
    const distant = Math.abs(a.x - b.x) > (CARD_WIDTH + gutterX) * 1.5 ||
      Math.abs(a.y - b.y) > (CARD_HEIGHT + gutterY) * 1.5;
    edges.set(key, { from, to, kind, distant, path: connector(a, b) });
  }
  for (const row of doc.history ?? []) connect(row.from, row.to, 'history');
  for (const card of readable) {
    for (const material of card.materials) {
      if (material.status !== 'unavailable') {
        connect(origin(material), card.id, card.kind === 'draft' ? 'draft' : 'input');
      }
    }
  }
  return {positions, frames, owner, edges: [...edges.values()]};
}

// Collapse only the direct, unbranched conversation before this turn. Leave
// dispatch points, pending work, existing groups and all siblings in place.
export function foldableHistory(doc: BoardDocument, id: string) {
  const parent = new Map<string, string>();
  const children = new Map<string, Set<string>>();
  const excluded = new Set(doc.groups.flatMap(g => g.cardIds));
  for (const row of doc.history ?? []) {
    if (row.evidence !== 'parent' && row.evidence !== 'task') continue;
    const existing = parent.get(row.to);
    if (existing && existing !== row.from) excluded.add(row.to);
    parent.set(row.to, row.from);
    const next = children.get(row.from) ?? new Set<string>();
    next.add(row.to);
    children.set(row.from, next);
  }
  const cards = new Map(doc.cards.map(c => [c.id, c]));
  const folded: string[] = [];
  const seen = new Set([id]);
  for (let prev = parent.get(id); prev; prev = parent.get(prev)) {
    if (seen.has(prev)) return [];
    const c = cards.get(prev);
    if (!c || c.hidden || c.invalidated || c.pinned || c.source?.status !== 'complete' ||
        excluded.has(prev) || children.get(prev)?.size !== 1) break;
    folded.push(prev);
    seen.add(prev);
  }
  return folded.length > 1 ? folded : [];
}

// A nearest free top-left corner is either at the desired x or flush with
// a blocker. Sweep the forbidden y intervals there instead of stepping over
// a potentially enormous sparse workspace. Reserve group bounds even folded.
function nearestFree(wanted: Point, occupied: Rect[], downstream?: BoardView['direction']): Point {
  const blockers = occupied.map(r => ({
    left: r.x - CARD_WIDTH - gutterX, right: r.x + r.width + gutterX,
    top: r.y - CARD_HEIGHT - gutterY, bottom: r.y + r.height + gutterY,
  })).sort((a, b) => a.top - b.top);
  const columns = new Set([wanted.x, ...blockers.flatMap(b => [b.right, b.left])]);
  let best = wanted;
  let distance = Infinity;
  for (const x of columns) {
    const dx = (x - wanted.x) ** 2;
    if (dx >= distance || (downstream === 'right' && x < wanted.x)) continue;
    let y = wanted.y;
    let top = Infinity;
    let bottom = -Infinity;
    for (const b of blockers) {
      if (x <= b.left || x >= b.right) continue;
      if (b.top >= wanted.y && bottom <= wanted.y) break;
      if (b.top >= bottom) top = b.top;
      bottom = Math.max(bottom, b.bottom);
      if (top < wanted.y && wanted.y < bottom) {
        y = downstream !== 'down' && wanted.y - top < bottom - wanted.y ? top : bottom;
      }
    }
    const d = dx + (y - wanted.y) ** 2;
    if (d < distance) {
      best = {x, y};
      distance = d;
    }
  }
  return best;
}

export function placeCard(doc: BoardDocument, fromIds: readonly string[], fallback: Point, preferred?: Point): Point {
  const cards = doc.cards.filter(c => !c.hidden);
  const occupied = cards.map(cardRect);
  const ids = new Set(fromIds);
  const parents: Rect[] = [];
  for (const {group, members, frame, folded} of groupsOnBoard(doc)) {
    occupied.push(frame);
    if (!group.collapsed) continue;
    if (ids.has(group.id) || members.some(c => ids.has(c.id))) parents.push(folded);
    for (const member of members) ids.delete(member.id);
  }
  for (const card of cards) if (ids.has(card.id)) parents.push(cardRect(card));
  if (preferred || !parents.length) return nearestFree(preferred ?? fallback, occupied);
  const box = bounds(parents);
  const wanted = doc.view.direction === 'down'
    ? {x: box.x + (box.width - CARD_WIDTH) / 2, y: box.y + box.height + gutterY}
    : {x: box.x + box.width + gutterX, y: box.y + (box.height - CARD_HEIGHT) / 2};
  return nearestFree(wanted, occupied, doc.view.direction);
}

// Only merge overlapping titles on screen. Never change the graph, its owner
// map, the directory or the material list when zooming across a threshold.
export function overviewTitles(positions: ReadonlyMap<string, Rect>, priority: ReadonlySet<string>, choosing = false) {
  const titles = new Map<string, string[]>();
  if (choosing) {
    // Every eligible turn gets a separate focusable checkbox. A cluster can't
    // represent the user's intention to reference one of its hidden members.
    for (const id of positions.keys()) titles.set(id, [id]);
    return titles;
  }
  const order = [...positions.keys()].sort((a, b) => Number(priority.has(b)) - Number(priority.has(a)));
  for (const id of order) {
    const r = positions.get(id)!;
    let bucket: string[] | undefined;
    for (const [other, ids] of titles) {
      const b = positions.get(other)!;
      if (r.x < b.x + b.width && b.x < r.x + r.width && r.y < b.y + b.height && b.y < r.y + r.height) {
        bucket = ids;
        break;
      }
    }
    if (bucket) bucket.push(id);
    else titles.set(id, [id]);
  }
  return titles;
}
