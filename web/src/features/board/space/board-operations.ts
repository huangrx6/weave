import type { BoardCard, BoardDocument, BoardGroup, BoardLink, BoardSnapshot, BoardView, SourceSummary } from './board-contract.ts';
import { materialOrigins, uniqueMaterials } from './materials.ts';
import { CARD_HEIGHT, CARD_WIDTH, placeCard, worldPoint, type Point, type Size } from '../layout/board-layout.ts';

export const newId = () => crypto.randomUUID();
export const visibleCards = (doc: BoardDocument) => doc.cards.filter(c => !c.hidden);
export const titleOf = (text: string, fallback: string) =>
  Array.from(text.trim().split('\n')[0].replace(/^#+\s*/, '')).slice(0, 42).join('') || fallback;

export function patchCard(doc: BoardDocument, id: string, patch: Partial<BoardCard>): BoardDocument {
  return { ...doc, cards: doc.cards.map(c => c.id === id ? { ...c, ...patch } : c) };
}

export function regroup(doc: BoardDocument, ids: string[], group?: BoardGroup): BoardDocument {
  const groups = doc.groups.map(g => ({ ...g, cardIds: g.cardIds.filter(id => !ids.includes(id)) }))
    .filter(g => g.cardIds.length);
  if (group) groups.push(group);
  return { ...doc, groups };
}

export function removePlacement(doc: BoardDocument, ids: string[]) {
  const cards = doc.cards.map(c => ids.includes(c.id) ? { ...c, hidden: true } : c);
  return regroup({ ...doc, cards, view: { ...doc.view, selected: [] } }, ids);
}

export function atCenter(view: BoardView, size: Size) {
  const p = worldPoint(view, { x: size.width / 2, y: size.height / 2 });
  return { x: p.x - CARD_WIDTH / 2, y: p.y - CARD_HEIGHT / 2 };
}

export function addDraft(doc: BoardDocument, fallback: Point, model: string, materials: SourceSummary[] = [],
  kind: 'draft' | 'note' = 'draft', text = '', attachments: SourceSummary[] = [], drop?: Point) {
  const origins = materialOrigins(doc.cards);
  const ids = materials.map(origins).filter((id): id is string => !!id);
  const card: BoardCard = {
    id: newId(), kind, text, title: titleOf(text, kind === 'draft' ? '新问题' : '新笔记'),
    parentId: ids[0], recipientId: materials[0]?.threadId || materials[0]?.memberId,
    model, materials: uniqueMaterials(materials), attachments, ...placeCard(doc, ids, fallback, drop),
  };
  return { ...doc, cards: [...doc.cards, card], view: { ...doc.view, selected: [card.id] } };
}

// Merge only the fields edited since the last acknowledgment. In particular, camera changes
// cannot resurrect a hidden card or roll back generation. A conflicting edit keeps its own copy.
const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const changed = <T extends object>(a: T, b: T) =>
  (Object.keys(b) as (keyof T)[]).filter(k => !equal(a[k], b[k]));

function mergeRows<T extends { id: string }>(base: T[], local: T[], remote: T[]) {
  if (equal(base, local)) return remote;
  const before = new Map(base.map(r => [r.id, r]));
  const updates = new Map(local.map(r => [r.id, r]));
  const result = remote.filter(r => !before.has(r.id) || updates.has(r.id)).map(r => {
    const b = before.get(r.id), l = updates.get(r.id);
    if (!b || !l) return r;
    const patch = Object.fromEntries(changed(b, l).map(k => [k, l[k]]));
    return { ...r, ...patch };
  });
  return [...result, ...local.filter(l => !before.has(l.id) && !remote.some(r => r.id === l.id))];
}

const versionKey = ({roomId, sourceId, versionId}: SourceSummary) => JSON.stringify([roomId, sourceId, versionId]);

// A grant applies to the version, including all its excerpts. The host may
// redact a source in place or remove its refs from a draft marked for review.
export function revokedVersions(base: BoardDocument, remote: BoardSnapshot) {
  const denied = new Set<string>();
  const previous = new Map(base.cards.map(c => [c.id, c]));
  for (const card of remote.cards) {
    const inputs = [...card.materials, ...card.attachments];
    for (const ref of [card.source, ...inputs, ...(card.versions ?? [])]) {
      if (ref?.status === 'unavailable') denied.add(versionKey(ref));
    }
    const old = previous.get(card.id);
    if (!old || !card.needsReview || card.kind !== 'draft'
      || (old.needsReview && !remote.changes?.some(c => c.kind === 'invalidate'))) continue;
    const kept = new Set(inputs.map(versionKey));
    for (const ref of [...old.materials, ...old.attachments]) {
      if (!kept.has(versionKey(ref))) denied.add(versionKey(ref));
    }
  }
  return denied;
}

function removeRevokedInputs(card: BoardCard, denied: Set<string>): BoardCard {
  if (!denied.size) return card;
  const allowed = (ref: SourceSummary) => !denied.has(versionKey(ref));
  if (card.source && !allowed(card.source)) {
    const { id, kind, x, y, pinned, hidden } = card;
    const { roomId, sourceId, versionId } = card.source;
    return { id, kind, x, y, pinned, hidden, invalidated: true, text: '', title: '来源不可用', model: '',
      materials: [], attachments: [], source: { roomId, sourceId, versionId, title: '来源不可用', kind: 'answer',
        status: 'unavailable', excerpt: '' } };
  }
  const materials = card.materials.filter(allowed), attachments = card.attachments.filter(allowed);
  const versions = card.versions?.filter(allowed);
  if (materials.length === card.materials.length && attachments.length === card.attachments.length
    && versions?.length === card.versions?.length) return card;
  return { ...card, materials, attachments, versions };
}

export function mergeBoard(base: BoardDocument, local: BoardDocument, remote: BoardSnapshot): BoardDocument {
  if (remote.readOnly) return { ...remote, view: local.view };
  const denied = revokedVersions(base, remote);
  // Apply revocations to both sides of the diff, before the conflict test.
  // Otherwise a concurrent keystroke can recreate a copy of a revoked grant.
  const clean = (cards: BoardCard[]) => denied.size ? cards.map(c => removeRevokedInputs(c, denied)) : cards;
  const original = clean(base.cards), edited = clean(local.cards);
  const cards = mergeRows(original, edited, remote.cards);
  const next: BoardDocument = {
    history: remote.history, cards, groups: mergeRows(base.groups, local.groups, remote.groups),
    links: mergeRows(base.links, local.links, remote.links), view: local.view,
  };
  if (cards === remote.cards) return next;
  const previous = new Map(original.map(c => [c.id, c]));
  const saved = new Map(remote.cards.map(c => [c.id, c]));
  for (const c of edited) {
    const b = previous.get(c.id), r = saved.get(c.id);
    if (r?.invalidated || r?.source?.status === 'unavailable') {
      // Only placement edits are still allowed on a redacted card.
      const index = cards.findIndex(card => card.id === c.id);
      const { x, y, pinned, hidden } = cards[index];
      cards[index] = { ...r, x, y, pinned, hidden };
      continue;
    }
    if (!b || !r || (c.kind !== 'note' && c.kind !== 'draft')) continue;
    const content = ['text', 'materials', 'attachments', 'model', 'kind', 'recipientId', 'parentId', 'includeHistory'] as const;
    if (!content.some(k => !equal(c[k], b[k])) || !content.some(k => !equal(b[k], r[k]) && !equal(c[k], r[k]))) continue;
    cards[cards.findIndex(x => x.id === c.id)] = r;
    const id = newId();
    const copy: BoardCard = { ...c, id, ...placeCard(next, [c.id], c), title: c.title + ' · 冲突副本',
      renamed: true, conflictOf: c.id, source: undefined, versions: undefined, requestId: undefined, pinned: false };
    cards.push(copy);
    next.view = { ...next.view, selected: next.view.selected.map(value => value === c.id ? id : value) };
  }
  return next;
}

export function editsSince(base: BoardSnapshot, doc: BoardDocument) {
  if (base.readOnly) return;
  const existing = new Map(base.cards.map(c => [c.id, c]));
  const cards = doc.cards.filter(c => !equal(existing.get(c.id), c));
  const groups = equal(base.groups, doc.groups) ? undefined : doc.groups;
  const links = equal(base.links, doc.links) ? undefined : doc.links;
  const view = equal(base.view, doc.view) ? undefined : doc.view;
  if (!cards.length && !groups && !links && !view) return;
  return { roomId: base.roomId, boardId: base.boardId, operationId: newId(), revision: base.revision,
    cards: cards.length ? cards : undefined, groups, links, view };
}

// Undo stores structural deltas. Never restore a historical snapshot containing stale text,
// requests, note versions or runtime state.
export function inverseEdit(before: BoardDocument, after: BoardDocument) {
  const previous = new Map(before.cards.map(c => [c.id, c]));
  const changes = new Map<string, { old?: BoardCard; after: BoardCard }>();
  for (const card of after.cards) {
    const old = previous.get(card.id);
    if (card !== old) changes.set(card.id, { old, after: card });
  }
  return (current: BoardDocument): BoardDocument => {
    const cards = current.cards.map(c => {
      const pair = changes.get(c.id);
      if (!pair) return c;
      const { old, after: a } = pair;
      if (!old) return c.kind === 'source' ? { ...c, hidden: true } : c;
      const result = { ...c };
      for (const key of ['x', 'y', 'hidden', 'pinned', 'hiddenInputs'] as const) {
        if (!equal(old[key], a[key]) && equal(c[key], a[key])) Object.assign(result, { [key]: old[key] });
      }
      if (c.kind === 'draft' && old.kind === 'draft' && equal(a.materials, c.materials) && equal(a.includeHistory, c.includeHistory)) {
        result.materials = old.materials;
        if (old.includeHistory) result.includeHistory = old.includeHistory;
        else delete result.includeHistory;
      }
      return result;
    });
    const groups: BoardGroup[] = mergeRows(after.groups, before.groups, current.groups);
    const links: BoardLink[] = mergeRows(after.links, before.links, current.links);
    return { ...current, cards, groups, links };
  };
}
