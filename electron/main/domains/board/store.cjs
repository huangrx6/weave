'use strict';

const { fail, identifier } = require('./errors.cjs');
const { digest } = require('./materials.cjs');

function boardIdFor(roomId) {
  return 'board:' + digest(['workspace', identifier(roomId, 'scope')]);
}

function createStore({ db, resolveRoom }) {
  const current = db.prepare('SELECT board_id, revision FROM weave_boards WHERE room_id=?');

  // Team supplies the authoritative room and current visitor access. No path,
  // active member, renderer permission flag or standalone thread can substitute.
  function scopeFor(input, context, action = 'read') {
    const roomId = identifier(input?.roomId, 'scope');
    const actor = identifier(context?.actor, 'forbidden');
    const windowId = identifier(context?.windowId, 'forbidden');
    const room = resolveRoom?.({ roomId, actor });
    if (!room || room.roomId !== roomId || room.deleted) fail('scope');
    const readOnly = !!(room.readOnly || room.archived);
    if (action === 'write' && readOnly) fail('forbidden');
    const row = current.get(roomId);
    const boardId = row?.board_id ?? boardIdFor(roomId);
    if ((action !== 'open' || input.boardId !== undefined) && boardId !== input.boardId) fail('scope');
    return { roomId, boardId, revision: row?.revision ?? 0, actor, windowId, readOnly };
  }

  function transaction(callback) {
    db.exec('SAVEPOINT board_write');
    try {
      const result = callback();
      db.exec('RELEASE board_write');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO board_write; RELEASE board_write');
      throw error;
    }
  }

  function ensure(scope) {
    db.prepare('INSERT OR IGNORE INTO weave_boards(room_id,board_id) VALUES (?,?)').run(scope.roomId, scope.boardId);
  }

  // Store only invalidation keys, never an old renderable copy of a card.
  function bump({ roomId }, change) {
    const { revision } = db.prepare('UPDATE weave_boards SET revision=revision+1 WHERE room_id=? RETURNING revision').get(roomId);
    db.prepare('INSERT INTO weave_board_changes VALUES (?,?,?)').run(roomId, revision, JSON.stringify(change));
    db.prepare('DELETE FROM weave_board_changes WHERE room_id=? AND revision<=?').run(roomId, revision - 128);
    return revision;
  }

  function changes(scope, since) {
    if (!Number.isSafeInteger(since) || since < 0 || since > scope.revision || scope.revision - since > 128) return null;
    const rows = db.prepare('SELECT change_json FROM weave_board_changes WHERE room_id=? AND revision>? ORDER BY revision')
      .all(scope.roomId, since);
    return rows.length === scope.revision - since ? rows.map(row => JSON.parse(row.change_json)) : null;
  }

  function operation(scope, input, kind, perform) {
    const operationId = identifier(input.operationId);
    const hash = digest([scope.actor, kind, input]);
    const prior = db.prepare('SELECT * FROM weave_board_operations WHERE room_id=? AND operation_id=?')
      .get(scope.roomId, operationId);
    if (prior) {
      if (prior.digest !== hash) fail('conflict', operationId);
      return prior.result_id;
    }
    ensure(scope);
    const resultId = perform() ?? null;
    db.prepare('INSERT INTO weave_board_operations VALUES (?,?,?,?)').run(scope.roomId, operationId, hash, resultId);
    return resultId;
  }

  function remember({ roomId }, ownerId, versionId, plan, predecessor) {
    const add = db.prepare('INSERT INTO weave_board_dependencies VALUES (?,?,?,?,?,?,?)');
    const inputs = [...plan.materials, ...plan.attachments];
    if (predecessor) inputs.push({ ...predecessor, part: 'answer' });
    inputs.forEach((ref, i) => {
      add.run(roomId, ownerId, versionId, i, ref.sourceId, ref.versionId, JSON.stringify(ref));
    });
  }

  // Follow only selected inputs. A historical relation grants no permission and
  // contributes no content. UNION handles diamonds without revisiting ancestors.
  function origins({ roomId, sourceId, versionId }) {
    return db.prepare(`WITH RECURSIVE origins(id, version) AS (
        SELECT ?, ? UNION
        SELECT input_source, input_version FROM weave_board_dependencies AS d JOIN origins
          ON d.room_id=? AND d.owner_id=origins.id AND d.version_id=origins.version
      ) SELECT id AS sourceId, version AS versionId FROM origins WHERE id NOT GLOB 'board:*'`)
      .all(sourceId, versionId, roomId);
  }

  function affected({ roomId, sourceId, versionId }) {
    return db.prepare(`WITH RECURSIVE affected(id, version) AS (
        SELECT ?, ? UNION
        SELECT owner_id, version_id FROM weave_board_dependencies AS d JOIN affected
          ON d.room_id=? AND d.input_source=affected.id
          AND (affected.version IS NULL OR affected.version=d.input_version)
      ) SELECT id AS sourceId, version AS versionId FROM affected`)
      .all(sourceId, versionId ?? null, roomId)
      .map(row => ({ roomId, sourceId: row.sourceId, ...(row.versionId && { versionId: row.versionId }) }));
  }

  return { db, current, scopeFor, transaction, ensure, bump, changes, operation, remember, origins, affected };
}

module.exports = { boardIdFor, createStore };
