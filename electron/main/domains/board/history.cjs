'use strict';

const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual: equal } = require('node:util');
const { normalizeRef } = require('./source-text.cjs');

// Match the renderer's occupied cell. Only new turns participate in placement,
// never translate an existing branch when its sibling finishes or is retried.
const dx = 448, dy = 452;
function freePosition(cards, parent, child) {
  const anchor = parent || child;
  const y = anchor ? anchor.y + (parent ? dy : -dy) : 0;
  const x = anchor?.x ?? 0;
  const occupied = [];
  for (const card of cards.values()) {
    if (!card.hidden && Math.abs(card.y - y) < dy) occupied.push(card.x);
  }
  // Independent conversations extend to the right. New branches are placed
  // as close as possible on either side of their actual point of origin.
  if (!anchor) return { x: occupied.reduce((n, p) => Math.max(n, p + dx), x), y };
  const unavailable = new Set();
  for (const p of occupied) {
    const d = (p - x) / dx;
    unavailable.add(Math.floor(d));
    unavailable.add(Math.ceil(d));
  }
  let offset = 0;
  while (unavailable.has(offset)) offset = offset > 0 ? -offset : 1 - offset;
  return { x: x + dx * offset, y };
}

function indexCards(cards) {
  const placements = new Map();
  for (const card of cards.values()) {
    if (card.invalidated || !card.source) continue;
    for (const ref of [card.source, ...(card.versions || [])]) {
      if (ref.status === 'unavailable') continue;
      if (!placements.has(ref.sourceId) || !card.hidden) placements.set(ref.sourceId, card);
    }
  }
  return placements;
}

// A retry and the manager's summary can produce several agent_turn events for
// a single question. Preserve each immutable reference, but own one position.
function placeTurns(cards, records, edges, save) {
  const placements = indexCards(cards);
  const parents = new Map(), children = new Map();
  for (const edge of edges) {
    if (!parents.has(edge.to)) parents.set(edge.to, edge.from);
    if (!children.has(edge.from)) children.set(edge.from, edge.to);
  }
  const rounds = new Map();
  for (const record of records) {
    const key = record.userEventId || record.eventId;
    if (!rounds.has(key)) rounds.set(key, []);
    rounds.get(key).push(record);
  }
  const ordered = [...rounds.values()].sort((a, b) => a[0].updatedAt - b[0].updatedAt);
  for (const attempts of ordered) {
    const current = attempts.at(-1);
    const { sourceId, draftId, parentId, userEventId } = current;
    const draft = draftId && cards.get(draftId);
    const previous = attempts.map(a => placements.get(a.sourceId)).filter(Boolean);
    const queued = userEventId && placements.get('team:' + userEventId);
    const old = (draft?.kind === 'draft' && draft) || previous.find(c => !c.hidden) || queued || previous[0];
    const parent = cards.get(parentId) || placements.get(parents.get(sourceId)) ||
      placements.get(parents.get(attempts[0].sourceId));
    const point = old || freePosition(cards, parent, placements.get(children.get(sourceId)));
    const card = {
      id: old?.id ?? randomUUID(), kind: 'source', x: point.x, y: point.y,
      title: old?.renamed ? old.title : '', text: '', model: '', materials: [], attachments: [],
      hidden: false, pinned: !!old?.pinned, renamed: !!old?.renamed,
      source: normalizeRef(current),
      ...(attempts.length > 1 && { versions: attempts.map(a => normalizeRef(a)) }),
    };
    const { revision, ...existing } = old || {};
    if (!equal(card, existing)) save(card);
    cards.set(card.id, card);
    for (const attempt of attempts) placements.set(attempt.sourceId, card);
    // Pre-existing layouts may have individually placed multiple attempts.
    for (const item of previous) {
      if (item.id !== card.id && !item.hidden) save({ ...item, hidden: true });
    }
  }
}

// Render from owner evidence and frozen inputs, not a second set of editable
// layout links. A parent also included as material still gets just one edge.
function historyOf(cards, edges) {
  const visible = cards.filter(card => !card.hidden && !card.invalidated);
  const placements = indexCards(visible);
  const result = new Map();
  function add(from, to, evidence) {
    if (!from || !to || from.id === to.id) return;
    if (evidence === 'summary' && result.has(JSON.stringify([to.id, from.id]))) return;
    const key = JSON.stringify([from.id, to.id]);
    if (!result.has(key)) result.set(key, { from: from.id, to: to.id, evidence });
  }
  for (const { from, to, evidence } of edges) add(placements.get(from), placements.get(to), evidence);
  for (const card of visible) {
    if (card.kind !== 'answer') continue;
    card.materials.forEach((ref, i) => add(placements.get(ref.sourceId), card,
      !i && card.source?.kind === 'explanation' ? 'parent' : 'reference'));
  }
  return [...result.values()];
}

module.exports = { freePosition, indexCards, placeTurns, historyOf };
