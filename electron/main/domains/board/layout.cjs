'use strict';

const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual: equal } = require('node:util');
const { fail, identifier } = require('./errors.cjs');
const { normalizeRef, refKey } = require('./source-text.cjs');
const { freePosition, indexCards, placeTurns } = require('./history.cjs');

function id(value) {
  if (identifier(value).length > 128) fail('range');
  return value;
}

function list(value) {
  if (!Array.isArray(value)) fail('range');
  if (value.length > 4096) fail('limit');
  return value;
}

function string(value, max = 1024) {
  if (typeof value !== 'string') fail('range');
  if (value.length > max) fail('limit');
  return value;
}

function position(value) {
  if (!Number.isFinite(value) || Math.abs(value) > 1e9) fail('range');
  return value;
}

function content({ kind, text, model, materials, attachments, recipientId, parentId, includeHistory }) {
  return { kind, text, model, materials, attachments, recipientId, parentId, includeHistory };
}

function references(card) {
  return [card.source, ...card.materials, ...card.attachments, ...(card.versions || [])].filter(Boolean);
}

function unavailable(ref) {
  const { roomId, sourceId, versionId } = ref;
  return { roomId, sourceId, versionId, title: '来源不可用', kind: 'answer', status: 'unavailable', excerpt: '' };
}

// The caller owns the transaction, room authorization, operation id and board revision.
// Store only canonical refs; display labels and excerpts are re-authorized on each read.
function createBoardLayout({ db, resolveRef, summarize, publishNote }) {
  function load({ boardId }, kind) {
    const rows = db.prepare(`SELECT item_id,revision,data_json FROM weave_board_items
      WHERE board_id=? AND kind=? ORDER BY rowid`).all(boardId, kind);
    return new Map(rows.map(row => [row.item_id, row.data_json === null
      ? { id: row.item_id, revision: row.revision, deleted: true }
      : { ...JSON.parse(row.data_json), revision: row.revision }]));
  }

  function getCard({ boardId }, cardId) {
    const row = db.prepare(`SELECT revision,data_json FROM weave_board_items
      WHERE board_id=? AND kind='cards' AND item_id=?`).get(boardId, id(cardId));
    return row && { ...JSON.parse(row.data_json), revision: row.revision };
  }

  function put({ boardId }, kind, item, revision) {
    const { revision: previous, ...data } = item;
    db.prepare(`INSERT INTO weave_board_items(board_id,kind,item_id,revision,data_json)
      VALUES(?,?,?,?,?) ON CONFLICT(board_id,kind,item_id) DO UPDATE SET
      revision=excluded.revision,data_json=excluded.data_json`)
      .run(boardId, kind, item.id, revision, item.deleted ? null : JSON.stringify(data));
  }

  function viewRow({ boardId, windowId }) {
    return db.prepare('SELECT revision,view_json FROM weave_board_views WHERE board_id=? AND window_id=?')
      .get(boardId, identifier(windowId));
  }

  function snapshot(scope) {
    const cache = new Map();
    function summary(ref) {
      const key = refKey(ref);
      if (!cache.has(key)) {
        try { cache.set(key, summarize(scope, ref) || unavailable(ref)); }
        catch { cache.set(key, unavailable(ref)); }
      }
      return cache.get(key);
    }
    const cards = [...load(scope, 'cards').values()].map(card => {
      const source = card.invalidated ? unavailable(card.source) : card.source && summary(card.source);
      const materials = card.materials.map(summary), attachments = card.attachments.map(summary);
      if (source?.status === 'unavailable' || [...materials, ...attachments].some(item => item.status === 'unavailable')) {
        const { id, kind, x, y, revision, hidden, pinned } = card;
        return { id, kind, x, y, revision, hidden, pinned, title: '来源不可用', text: '', model: '',
          materials: [], attachments: [], invalidated: true, ...(card.source && { source: unavailable(card.source) }) };
      }
      return { ...card, materials, attachments, ...(source && { source }),
        ...(card.kind === 'source' && !card.renamed && { title: source.title }),
        ...(card.versions && { versions: card.versions.map(summary) }) };
    });
    const visible = new Set(cards.filter(c => !c.hidden).map(c => c.id));
    const view = JSON.parse(viewRow(scope)?.view_json || 'null')
      || { x: 0, y: 0, zoom: 1, selected: [], direction: 'down' };
    view.selected = view.selected.filter(item => visible.has(item));
    const active = kind => [...load(scope, kind).values()].filter(item => !item.deleted);
    return { cards, groups: active('groups'), links: active('links'), view };
  }

  function normalizeCard(scope, input, old) {
    const raw = { ...old, ...input };
    const { kind } = raw;
    const cardId = id(raw.id);
    if (!['source', 'note', 'draft', 'answer'].includes(kind)) fail('range', cardId);
    if (old?.invalidated) {
      // The placement is still movable/removable. Never accept a restored body or ref.
      if (input.text || input.materials?.length || input.attachments?.length) fail('invalidated', cardId);
      return { ...old, hidden: raw.hidden === true, pinned: raw.pinned === true,
        x: position(raw.x), y: position(raw.y) };
    }
    if (old) {
      for (const ref of [old.source, ...old.materials, ...old.attachments].filter(Boolean)) {
        if (summarize(scope, ref)?.status === 'unavailable') fail('forbidden', cardId);
      }
    }
    if (old && old.kind !== kind && !(old.kind === 'draft' && kind === 'note')) fail('conflict', cardId);
    if (kind === 'answer' && !old) fail('forbidden', cardId);
    const normalize = ref => normalizeRef(ref, scope.roomId);
    const read = ref => resolveRef(scope, normalize(ref));
    const included = new Set();
    const inputs = refs => list(refs).map(normalize).filter(ref => {
      const key = refKey(ref);
      if (included.has(key)) return false;
      included.add(key);
      return true;
    }).map(ref => kind === 'answer' ? ref : resolveRef(scope, ref));
    const card = {
      id: cardId, kind, x: position(raw.x ?? 0), y: position(raw.y ?? 0),
      title: string(raw.title ?? ''), text: string(raw.text ?? '', 4 * 1024 * 1024),
      model: string(raw.model ?? ''), materials: inputs(raw.materials ?? []), attachments: inputs(raw.attachments ?? []),
      hidden: raw.hidden === true, pinned: raw.pinned === true, renamed: raw.renamed === true,
    };
    if (old?.pinned && card.pinned && (old.x !== card.x || old.y !== card.y)) fail('conflict', card.id);
    if (old?.conflictOf) card.conflictOf = old.conflictOf;
    if (!old && raw.conflictOf && ['draft', 'note'].includes(kind)) card.conflictOf = id(raw.conflictOf);
    if (old?.needsReview) card.needsReview = true;
    if (kind === 'draft') {
      if (raw.recipientId) card.recipientId = identifier(raw.recipientId);
      if (raw.parentId) {
        if (raw.parentId === card.id || !getCard(scope, raw.parentId)?.source) fail('range', card.id);
        card.parentId = id(raw.parentId);
      }
      if (raw.includeHistory) {
        const refs = new Set(card.materials.map(ref => ref.sourceId));
        card.includeHistory = [...new Set(list(raw.includeHistory).filter(key => refs.has(key)))];
      }
    }
    if (kind === 'source') {
      // A renderer may move a turn but may not turn it into another
      // conversation, overwrite its attempt list or rebind its lineage.
      if (old?.source?.sourceId.startsWith('team:')) {
        if (!equal(normalize(raw.source), old.source)) fail('conflict', cardId);
        card.source = old.source;
        if (old.versions) card.versions = old.versions;
      } else card.source = read(raw.source);
      if (card.materials.length || card.attachments.length || card.text || card.model) fail('range', card.id);
      if (!card.renamed) card.title = '';
    } else if (kind === 'answer') {
      if (!equal(content(card), content(old))) fail('conflict', card.id);
      card.source = normalize(raw.source);
      if (!old.versions.some(ref => equal(ref, card.source))) fail('version', card.id);
      card.versions = old.versions;
      card.requestId = old.requestId;
    } else if (old?.source) {
      card.source = old.source;
    }
    if (raw.hiddenInputs) {
      const keys = new Set(card.materials.map(refKey));
      card.hiddenInputs = [...new Set(list(raw.hiddenInputs).filter(key => keys.has(key)))];
    }
    return card;
  }

  // Cards are deltas. Groups and links default to full lists, with explicit patch mode
  // for single-object changes. Tombstones prevent stale replacements reviving a deletion.
  function edit(scope, input, revision) {
    if (!Number.isSafeInteger(input.revision) || input.revision < 0 || input.revision > scope.revision) fail('conflict');
    const cards = load(scope, 'cards');
    const placements = new Map();
    const aliases = new Map(), copies = new Map();
    const locate = value => aliases.get(value) || id(value);
    for (const card of cards.values()) {
      if (card.source && !card.invalidated) placements.set(refKey(card.source), card.id);
    }
    const seen = new Set();
    const changes = [...list(input.cards ?? []), ...list(input.remove?.cards ?? []).map(id => ({ id, hidden: true }))];
    for (const raw of changes) {
      const key = id(raw?.id);
      if (seen.has(key)) fail('conflict', key);
      seen.add(key);
      const old = cards.get(key);
      const card = normalizeCard(scope, raw, old);
      if (old && equal({ ...card, revision: old.revision }, old)) continue;
      const outdated = old && (old.revision > input.revision ||
        (raw.expectedRevision !== undefined && raw.expectedRevision !== old.revision));
      if (outdated) {
        if (!['draft', 'note'].includes(card.kind) || equal(content(card), content(old))) fail('conflict', key);
        card.id = randomUUID();
        card.conflictOf = key;
        card.pinned = false;
        card.x += 48;
        card.y += 48;
        card.renamed = true;
        card.title += ' · 冲突副本';
        delete card.source;
        copies.set(key, card.id);
      }
      if (card.kind === 'note' && (!old || outdated || !equal(content(card), content(old)))) {
        if (card.text.trim()) card.source = publishNote(scope, card);
        else delete card.source;
      }
      if (!outdated && old?.source && !old.invalidated) placements.delete(refKey(old.source));
      if (card.source && !card.invalidated) {
        const owner = placements.get(refKey(card.source));
        if (owner) {
          if (old) fail('conflict', key);
          aliases.set(key, owner);
          const existing = cards.get(owner);
          if (existing.hidden && !card.hidden) {
            if (existing.revision > input.revision) fail('conflict', owner);
            const restored = { ...existing, hidden: false, revision };
            put(scope, 'cards', restored, revision);
            cards.set(owner, restored);
          }
          continue;
        }
        placements.set(refKey(card.source), card.id);
      }
      put(scope, 'cards', card, revision);
      cards.set(card.id, { ...card, revision });
    }
    for (const kind of ['groups', 'links']) {
      const items = load(scope, kind);
      const changed = new Map();
      for (const raw of list(input[kind] ?? [])) {
        const key = id(raw?.id);
        if (changed.has(key)) fail('conflict', key);
        const title = string(raw.title ?? '');
        if (kind === 'groups') {
          const cardIds = [...new Set(list(raw.cardIds).map(locate))];
          if (!cardIds.length) fail('range', key);
          changed.set(key, { id: key, title, cardIds, collapsed: raw.collapsed === true });
        } else {
          const from = locate(raw.from), to = locate(raw.to);
          if (!cards.has(from) || !cards.has(to) || from === to) fail('range', key);
          changed.set(key, { id: key, from, to, title });
        }
      }
      const remove = new Set(list(input.remove?.[kind] ?? []).map(id));
      for (const [key, item] of items) {
        if (item.deleted || changed.has(key)) continue;
        if (input[kind] && !input.patch) remove.add(key);
        else if (kind === 'groups') {
          const cardIds = item.cardIds.filter(cardId => !cards.get(cardId)?.hidden);
          if (!cardIds.length) remove.add(key);
          else if (cardIds.length !== item.cardIds.length) changed.set(key, { ...item, cardIds });
        }
      }
      for (const key of remove) {
        if (changed.has(key)) fail('conflict', key);
        if (items.has(key)) changed.set(key, { id: key, deleted: true });
      }
      for (const [key, item] of changed) {
        const old = items.get(key);
        if (old && equal({ ...item, revision: old.revision }, old)) continue;
        if (old?.revision > input.revision) fail('conflict', key);
        put(scope, kind, item, revision);
        items.set(key, item);
      }
      if (kind === 'groups') {
        const grouped = new Set();
        for (const item of items.values()) {
          for (const key of item.cardIds ?? []) {
            if (!cards.has(key) || cards.get(key).hidden || grouped.has(key)) fail('conflict', key);
            grouped.add(key);
          }
        }
      }
    }
    if (input.view) {
      const { x, y, zoom, direction, selected } = input.view;
      if (viewRow(scope)?.revision > input.revision) fail('conflict');
      if (!(position(zoom) > 0 && zoom <= 100) || !['down', 'right'].includes(direction)) fail('range');
      const selection = new Set(list(selected).map(key => copies.get(key) || locate(key)));
      const view = { x: position(x), y: position(y), zoom, direction,
        selected: [...selection].filter(key => cards.has(key) && !cards.get(key).hidden) };
      db.prepare(`INSERT INTO weave_board_views(board_id,window_id,revision,view_json) VALUES(?,?,?,?)
        ON CONFLICT(board_id,window_id) DO UPDATE SET revision=excluded.revision,view_json=excluded.view_json`)
        .run(scope.boardId, scope.windowId, revision, JSON.stringify(view));
    }
  }

  function continueAnswer(scope, { targetId, requestId, source }, revision) {
    const card = getCard(scope, targetId);
    if (card?.kind !== 'answer' || card.hidden || card.invalidated) fail('conflict', targetId);
    const ref = normalizeRef(source, scope.roomId);
    put(scope, 'cards', { ...card, source: ref,
      versions: [...(card.versions || []), ref], requestId }, revision);
  }

  function synchronize(scope, records, edges) {
    const saved = [];
    placeTurns(load(scope, 'cards'), records, edges, card => {
      put(scope, 'cards', card, scope.revision + 1);
      saved.push(card.id);
    });
    return saved;
  }

  function explain(scope, { targetId, requestId, source, plan }, revision) {
    const cards = load(scope, 'cards');
    const placed = indexCards(cards);
    const old = placed.get(source.sourceId) || cards.get(id(targetId));
    if (old && (old.source?.sourceId !== source.sourceId || old.invalidated)) fail('conflict', targetId);
    if (old?.source.versionId === source.versionId) return;
    const { x, y } = old || freePosition(cards, placed.get(plan.anchor.sourceId));
    const titles = { plain: '通俗解释', diagram: '图解', simulation: '交互演示', example: '举例' };
    const sourceRef = normalizeRef(source, scope.roomId);
    const card = {
      id: old?.id ?? targetId, kind: 'answer', x, y, hidden: false, pinned: !!old?.pinned,
      title: titles[plan.mode] || '讲解', text: plan.text, model: plan.model, requestId,
      source: sourceRef, versions: [...(old?.versions || []), sourceRef],
      materials: plan.materials, attachments: plan.attachments,
    };
    put(scope, 'cards', card, revision);
    return card.id;
  }

  function matches(ref, target) {
    return ref.sourceId === target.sourceId && (!target.versionId || ref.versionId === target.versionId);
  }

  function dependencies(scope, ref) {
    return [...load(scope, 'cards').values()].filter(card => !card.invalidated &&
      references(card).some(input => matches(input, ref))).map(card => card.id);
  }

  function invalidate(scope, ref, revision) {
    for (const key of dependencies(scope, ref)) {
      const card = getCard(scope, key);
      const keep = input => !matches(input, ref);
      if (card.kind === 'draft') {
        put(scope, 'cards', { ...card, materials: card.materials.filter(keep), attachments: card.attachments.filter(keep),
          hiddenInputs: [], needsReview: true }, revision);
      } else if (card.source && keep(card.source) && [...card.materials, ...card.attachments].every(keep) && card.versions) {
        put(scope, 'cards', { ...card, versions: card.versions.filter(keep) }, revision);
      } else {
        const { id, x, y, pinned, hidden, kind } = card;
        const { roomId, sourceId, versionId } = card.source || ref;
        put(scope, 'cards', { id, x, y, pinned, hidden, kind, invalidated: true, source: { roomId, sourceId, versionId },
          text: '', title: '', model: '', materials: [], attachments: [] }, revision);
      }
    }
  }

  function purge({ boardId }) {
    db.prepare('DELETE FROM weave_board_views WHERE board_id=?').run(boardId);
    db.prepare('DELETE FROM weave_board_items WHERE board_id=?').run(boardId);
  }

  return { snapshot, getCard, edit, continueAnswer, synchronize, explain, dependencies, invalidate, purge };
}

module.exports = { createBoardLayout };
