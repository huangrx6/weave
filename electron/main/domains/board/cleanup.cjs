'use strict';

const { fail, identifier } = require('./errors.cjs');
const { digest } = require('./materials.cjs');
const { normalizeRef } = require('./sources.cjs');
const { boardIdFor } = require('./store.cjs');
const { refFor } = require('./requests.cjs');

function createCleanup({ store, sources, layout, requests, executor, notify }) {
  const { db } = store;
  const running = new Map();

  function scopeFor(roomId) {
    return { roomId, boardId: boardIdFor(roomId), revision: store.current.get(roomId)?.revision ?? 0 };
  }

  function collect(ref) {
    const scope = scopeFor(ref.roomId);
    const refs = store.affected(ref);
    const handoffs = [];
    const cards = new Set();
    const affected = [];
    for (const item of refs) {
      if (item.sourceId.startsWith('handoff:')) {
        handoffs.push(item.versionId);
        continue;
      }
      for (const id of layout.dependencies(scope, item)) cards.add(id);
      if (item.sourceId.startsWith('board:')) {
        const rows = db.prepare(`SELECT * FROM weave_board_requests WHERE room_id=? AND payload_json IS NOT NULL
          AND (? IS NULL OR version_id=?)`).all(ref.roomId, item.versionId ?? null, item.versionId ?? null);
        for (const row of rows) if (refFor(row).sourceId === item.sourceId) affected.push(row);
      }
    }
    return { scope, refs, cards: [...cards], handoffs, affected };
  }

  function impact(ref) {
    const { cards, handoffs, affected, refs } = collect(ref);
    const quotes = refs.reduce((count, item) => count + db.prepare(`SELECT count(*) AS n FROM weave_board_source_quotes
      WHERE room_id=? AND source_id=? AND (? IS NULL OR version_id=?)`)
      .get(ref.roomId, item.sourceId, item.versionId ?? null, item.versionId ?? null).n, 0);
    return { cards, handoffs, quotes, requests: affected.map(row => ({
      requestId: row.request_id, purpose: row.purpose, targetId: row.target_id, versionId: row.version_id,
    })), warning: '已发送的内容无法从接收方撤回。' };
  }

  function review(scope, input) {
    const ref = normalizeRef(input, scope.roomId);
    if (!ref.sourceId.startsWith('board:') || ref.ranges || ref.part) fail('forbidden', ref.sourceId);
    sources.summary(ref, scope.actor);
    const affected = impact(ref);
    return { ...affected, impactId: digest([scope.actor, ref, scope.revision, sources.revision(scope.roomId), affected]) };
  }

  function removeLocal(scope, input) {
    if (input.revision !== scope.revision || input.cards || input.groups || input.links || input.view || input.remove) {
      fail('conflict');
    }
    const { ref, impactId, removeDerivedPlacements } = input.deleteSource;
    const reviewed = review(scope, ref);
    if (reviewed.impactId !== impactId || typeof removeDerivedPlacements !== 'boolean') fail('conflict');
    invalidate(normalizeRef(ref, scope.roomId));
    if (removeDerivedPlacements) {
      // Keep unrelated material, including the user's unfinished question.
      const ids = reviewed.cards.filter(id => layout.getCard(scope, id)?.invalidated);
      const revision = scope.revision + 1;
      layout.edit({ ...scope, revision }, { revision, remove: { cards: ids } }, revision);
    }
  }

  function enqueue(scope, requestId) {
    db.prepare('INSERT OR IGNORE INTO weave_board_cleanup VALUES (?,?,?)').run(scope.roomId, scope.boardId, requestId);
  }

  // Called by the source owner, never by an untrusted IPC publisher. Commit
  // denial and remove all derivative copies before asking Durable to purge.
  function invalidate(ref) {
    const { scope, refs, affected, handoffs } = collect(ref);
    const { roomId } = scope;
    for (const item of refs) {
      if (!item.sourceId.startsWith('handoff:')) {
        layout.invalidate(scope, item, scope.revision + 1);
        sources.invalidate(item);
      }
      db.prepare(`DELETE FROM weave_board_dependencies WHERE room_id=? AND owner_id=?
        AND (? IS NULL OR version_id=?)`).run(roomId, item.sourceId, item.versionId ?? null, item.versionId ?? null);
    }
    for (const row of affected) {
      enqueue(scope, row.request_id);
      db.prepare(`UPDATE weave_board_requests SET payload_json=NULL, state='unavailable', visible_text='', seq=seq+1
        WHERE room_id=? AND request_id=?`).run(roomId, row.request_id);
    }
    for (const id of handoffs) {
      db.prepare('DELETE FROM weave_board_handoffs WHERE room_id=? AND handoff_id=?').run(roomId, id);
    }
    if (store.current.get(roomId)) store.bump(scope, { kind: 'invalidate' });
  }

  function purgeOne(input) {
    const key = JSON.stringify(input);
    if (!running.has(key)) {
      const task = Promise.resolve().then(async () => {
        if (await executor?.purge(input) !== true) return;
        db.prepare('DELETE FROM weave_board_cleanup WHERE room_id=? AND board_id=? AND request_id=?')
          .run(input.roomId, input.boardId, input.requestId);
      }).catch(() => { /* the outbox remains unreadable and retryable */ }).finally(() => running.delete(key));
      running.set(key, task);
    }
    return running.get(key);
  }

  async function retryCleanup() {
    const rows = db.prepare('SELECT room_id AS roomId,board_id AS boardId,request_id AS requestId FROM weave_board_cleanup');
    await Promise.all(rows.all().map(purgeOne));
    return { pending: rows.all().length };
  }

  function flush(roomId, kind) {
    requests.forget(roomId);
    notify({ roomId, boardId: boardIdFor(roomId), kind });
    return retryCleanup();
  }

  function revoke(ref) {
    identifier(ref.roomId, 'scope');
    identifier(ref.sourceId);
    store.transaction(() => invalidate(ref));
    return flush(ref.roomId, 'invalidate');
  }

  function clearRoom(roomId) {
    const scope = scopeFor(roomId);
    store.transaction(() => {
      for (const row of db.prepare('SELECT request_id FROM weave_board_requests WHERE room_id=? AND payload_json IS NOT NULL').all(roomId)) {
        enqueue(scope, row.request_id);
      }
      sources.clearRoom(roomId);
      layout.purge(scope);
      db.prepare('DELETE FROM weave_boards WHERE room_id=?').run(roomId);
    });
    return flush(roomId, 'deleted');
  }

  return { impact, review, removeLocal, invalidate, revoke, clearRoom, retryCleanup, flush };
}

module.exports = { createCleanup };
