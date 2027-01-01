'use strict';

const { fail, identifier } = require('./errors.cjs');
const { sourceComments } = require('../../core/db/board-v1.cjs');
const {
  normalizeRef, canonicalRef, refKey, publicBlocks, selectBlocks, blocksHash, digest, excerpt, fileMetadata, readFileVersion,
} = require('./source-text.cjs');

const externalKinds = ['answer', 'summary', 'report', 'handoff', 'file', 'tool', 'image'];
const localKinds = ['note', 'answer', 'explanation'];
const states = ['complete', 'running', 'queued', 'failed', 'unknown', 'stopping', 'stopped', 'paused'];
const metadata = 'room_id,source_id,version_id,thread_id,event_id,task_id,batch_id,summary_json,revision,updated_at';
const whereVersion = 'room_id=? AND source_id=? AND version_id=?';

function ids({ roomId, sourceId, versionId }) {
  return [roomId, sourceId, versionId];
}

function identity(row) {
  return { roomId: row.room_id, sourceId: row.source_id, versionId: row.version_id };
}

function locator(row) {
  return { threadId: row.thread_id, eventId: row.event_id, taskId: row.task_id, batchId: row.batch_id };
}

function describe(record, blocks, file) {
  const { sourceId, kind, status = 'complete', turn } = record;
  if (!states.includes(status) || typeof record.title !== 'string') fail('invalidated', sourceId);
  const summary = { kind, status, title: record.title, excerpt: excerpt(record.excerpt ?? blocks?.at(-1)?.text ?? ''), ...file };
  for (const key of ['author', 'batch', 'task', 'asker', 'question']) if (typeof record[key] === 'string') summary[key] = record[key];
  for (const key of ['memberId', 'batchId', 'threadId', 'userEventId', 'eventId']) if (record[key]) summary[key] = identifier(record[key]);
  if (Number.isSafeInteger(turn) && turn > 0) summary.turn = turn;
  if (record.pinned === true) summary.pinned = true;
  return summary;
}

// Cursors fix both the query and its index revision. They carry no authority:
// membership and each hit are checked again even for a historical page.
function pagination({ cursor, limit }, filter, state, max) {
  const key = digest(JSON.stringify(filter));
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) fail('range');
  const size = Math.min(max, limit ?? max);
  let revision = state.revision, after;
  if (cursor !== undefined) {
    if (typeof cursor !== 'string' || cursor.length > 4096) fail('range');
    let decoded;
    try { decoded = JSON.parse(Buffer.from(cursor, 'base64url')); } catch { fail('range'); }
    if (decoded?.key !== key || !Number.isSafeInteger(decoded.revision) || decoded.revision < 0 ||
        decoded.revision > revision || !Number.isSafeInteger(decoded.time) || typeof decoded.id !== 'string') fail('range');
    revision = decoded.revision;
    after = decoded;
  }
  function page(rows) {
    rows.sort((a, b) => b.time - a.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const remaining = after ? rows.filter(row => row.time < after.time || (row.time === after.time && row.id > after.id)) : rows;
    const items = remaining.slice(0, size).map(row => row.item);
    const result = { items, total: rows.length, sourceRevision: revision, partial: Boolean(state.partial) };
    if (remaining.length > size) {
      const { time, id } = remaining[size - 1];
      result.next = Buffer.from(JSON.stringify({ key, revision, time, id })).toString('base64url');
    }
    return result;
  }
  return { revision, page };
}

// Synchronous main-process port. Only a trusted owner publishes the summary,
// locator and visible-content hash. The renderer never supplies blocks or grants.
function createBoardSources({ db, authorizeSource, authorizeLocal, canWrite, readSource: readOwner }) {
  const statements = new Map();
  function statement(sql) {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  }
  function atomic(task) {
    db.exec('SAVEPOINT board_sources');
    try {
      const result = task();
      db.exec('RELEASE board_sources');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO board_sources; RELEASE board_sources');
      throw error;
    }
  }
  function state(roomId) {
    return statement('SELECT revision, partial FROM weave_board_source_state WHERE room_id=?').get(roomId)
      ?? { revision: 0, partial: 1 };
  }
  function revision(roomId) { return state(roomId).revision; }
  function advance(roomId) {
    return statement(`INSERT INTO weave_board_source_state VALUES (?,1,1)
      ON CONFLICT(room_id) DO UPDATE SET revision=revision+1 RETURNING revision`).get(roomId).revision;
  }
  function find(ref) {
    return statement(`SELECT ${metadata} FROM weave_board_sources WHERE ${whereVersion}`).get(...ids(ref));
  }
  function latest({ roomId, sourceId }) {
    return statement(`SELECT ${metadata} FROM weave_board_sources WHERE room_id=? AND source_id=?
      AND eligible=1 ORDER BY revision DESC LIMIT 1`).get(roomId, sourceId);
  }
  function revoked(ref) {
    return statement(`SELECT 1 FROM weave_board_source_revoked
      WHERE room_id=? AND source_id=? AND version_id IN ('',?)`).get(...ids(ref));
  }
  function publish(record, local = false, refresh = false) {
    const ref = normalizeRef(record);
    const { roomId, sourceId } = ref;
    if (local !== sourceId.startsWith('board:') || sourceId.startsWith('handoff:')
      || !(local ? localKinds : externalKinds).includes(record.kind)) {
      fail('forbidden', sourceId);
    }
    if (ref.ranges || ref.part || record.truncated || revoked(ref)) fail('invalidated', sourceId);
    const file = fileMetadata(record);
    const blocks = local || record.blocks ? publicBlocks(record.blocks, sourceId) : undefined;
    const hash = !file && blocks ? blocksHash(blocks) : record.contentHash;
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)
      || (record.contentHash && record.contentHash !== hash)) fail('version', sourceId);
    const summary = describe(record, blocks, file);
    const origin = record.locator ?? {};
    if (origin.roomId !== undefined && origin.roomId !== roomId) fail('scope', sourceId);
    const location = [origin.threadId, origin.eventId, origin.taskId, origin.batchId ?? record.batchId]
      .map(value => value == null ? null : identifier(value));
    const existing = statement(`SELECT content_hash, summary_json, thread_id, event_id, task_id, batch_id
      FROM weave_board_sources WHERE ${whereVersion}`).get(...ids(ref));
    if (existing) {
      if (existing.content_hash !== hash || (!refresh && existing.summary_json !== JSON.stringify(summary))
        || Object.values(locator(existing)).some((value, i) => value !== location[i])) fail('version', sourceId);
      if (refresh && existing.summary_json !== JSON.stringify(summary)) {
        statement(`UPDATE weave_board_sources SET summary_json=?,revision=? WHERE ${whereVersion}`)
          .run(JSON.stringify(summary), advance(roomId), ...ids(ref));
      }
      return ref;
    }
    const time = record.updatedAt ?? Date.now();
    if (!Number.isSafeInteger(time)) fail('range', sourceId);
    return atomic(() => {
      statement(`INSERT INTO weave_board_sources
        (room_id,source_id,version_id,revision,updated_at,eligible,thread_id,event_id,task_id,batch_id,
         summary_json,content_hash,blocks_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(...ids(ref), advance(roomId), time, record.latest === false ? 0 : 1, ...location,
          JSON.stringify(summary), hash, local ? JSON.stringify(blocks) : null);
      return ref;
    });
  }

  // The latest token changes the public content hash, not the number of
  // turns. Do not accumulate one historical version per stream update.
  function replaceProgress({ roomId, sourceId, versionId }, next) {
    // A sender may ask another member while its turn is still streaming.
    // Only the sender is refreshed on the next token, so carry across its
    // outgoing historical edges. A frozen material grant must never move.
    if (next) statement(`UPDATE OR IGNORE weave_board_source_edges
      SET from_version=?,from_ref=? WHERE room_id=? AND from_id=? AND from_version=?
        AND evidence IN ('parent','task')`).run(next.versionId, refKey(next), roomId, sourceId, versionId);
    remove(roomId, sourceId, versionId);
    advance(roomId);
  }

  function access(row, actor, purpose) {
    const input = { ...identity(row), locator: locator(row), actor, purpose };
    const authorize = row.source_id.startsWith('board:') ? authorizeLocal : authorizeSource;
    try { return authorize?.(input) === true; } catch { return false; }
  }
  function checked(ref, actor, purpose) {
    const row = find(ref);
    if (!row) fail(!revoked(ref) && latest(ref) ? 'version' : 'invalidated', ref.sourceId);
    if (!access(row, actor, 'read') || (purpose !== 'read' && !access(row, actor, purpose))) fail('forbidden', ref.sourceId);
    return row;
  }
  function actions(row, actor, status, writable) {
    return writable && status === 'complete' && access(row, actor, 'request') ? ['read', 'request'] : ['read'];
  }
  function summaryFor(row, ref, actor, purpose) {
    const result = { ...ref, ...JSON.parse(row.summary_json) };
    if (purpose === 'read') {
      result.actions = actions(row, actor, result.status, canWrite?.({ roomId: ref.roomId, actor }) === true);
    }
    const current = latest(ref);
    if (current && current.version_id !== ref.versionId && access(current, actor, purpose)) {
      result.latestVersionId = current.version_id;
    }
    if (ref.ranges || ref.part) {
      const saved = statement(`SELECT quote FROM weave_board_source_quotes WHERE ${whereVersion} AND ref_key=?`)
        .get(...ids(ref), refKey(ref));
      result.excerpt = excerpt(saved?.quote ?? '');
    }
    return result;
  }
  function summary(input, actor, purpose = 'read') {
    const ref = normalizeRef(input);
    return summaryFor(checked(ref, actor, purpose), ref, actor, purpose);
  }

  // Navigation starts with a Team event, before the board is opened. Only the
  // exact, current answer for this event may become a material reference.
  function sourceForEvent({ roomId, threadId, eventId }, actor) {
    const matches = statement(`SELECT DISTINCT source_id FROM weave_board_sources
      WHERE room_id=? AND thread_id=? AND event_id=? AND eligible=1`)
      .all(roomId, identifier(threadId), identifier(eventId));
    const answers = [];
    for (const { source_id: sourceId } of matches) {
      const row = latest({ roomId, sourceId });
      if (row.thread_id === threadId && row.event_id === eventId && JSON.parse(row.summary_json).kind === 'answer'
          && access(row, actor, 'read')) answers.push(identity(row));
    }
    if (answers.length !== 1) fail('invalidated', eventId);
    return answers[0];
  }
  function load(row, actor, purpose, info) {
    const ref = identity(row);
    const { sourceId } = ref;
    const stored = statement(`SELECT blocks_json,content_hash FROM weave_board_sources WHERE ${whereVersion}`).get(...ids(ref));
    if (stored.blocks_json !== null) return { blocks: JSON.parse(stored.blocks_json) };
    let body;
    try { body = readOwner?.({ ...ref, locator: locator(row), actor, purpose }); }
    catch { fail('invalidated', sourceId); }
    if (!body || body.truncated) fail('invalidated', sourceId);
    if (body.roomId !== ref.roomId || body.sourceId !== sourceId) fail('scope', sourceId);
    for (const [field, value] of Object.entries(locator(row))) {
      if (body.locator?.[field] !== undefined && body.locator[field] !== value) fail('scope', sourceId);
    }
    if (body.versionId !== ref.versionId || (body.status && body.status !== info.status)) fail('version', sourceId);
    if (info.mimeType) return readFileVersion(body, info, stored.content_hash);
    const blocks = publicBlocks(body.blocks, sourceId);
    if (blocksHash(blocks) !== stored.content_hash) fail('version', sourceId);
    return { blocks };
  }
  function resolve(input, actor, purpose = 'request', full = false) {
    const ref = normalizeRef(input);
    const row = checked(ref, actor, purpose);
    const info = summaryFor(row, ref, actor, purpose);
    const { blocks, attachment } = load(row, actor, purpose, info);
    const selected = selectBlocks(blocks, ref, info.status, purpose);
    const text = selected.map(block => block.text).join('\n');
    if (!attachment && !text.trim() && (purpose !== 'read' || ref.ranges)) fail('range', ref.sourceId);
    const canonical = canonicalRef(ref);
    if (ref.ranges || ref.part) info.excerpt = excerpt(text);
    return { ref: canonical, summary: { ...info, ...canonical }, text, blocks: full ? blocks : selected, ...(attachment && { attachment }) };
  }
  function retain(input, actor) {
    const resolved = resolve(input, actor, 'read');
    const { ref, text } = resolved;
    if (ref.ranges || ref.part) {
      statement('INSERT OR IGNORE INTO weave_board_source_quotes VALUES (?,?,?,?,?)').run(...ids(ref), refKey(ref), text);
    }
    return resolved;
  }
  function readSource({ roomId, ref }, actor) {
    // Reader offsets address the whole visible version. Sending always goes
    // through resolve() above and receives only the requested slices.
    const result = resolve(normalizeRef(ref, roomId), actor, 'read', true);
    const references = new Map();
    const explicit = statement(`SELECT from_ref FROM weave_board_source_edges
      WHERE room_id=? AND to_id=? AND to_version=? AND evidence='reference' ORDER BY revision`);
    for (const { from_ref } of explicit.iterate(...ids(result.ref))) {
      const origin = JSON.parse(from_ref);
      const row = find(origin);
      if (row && access(row, actor, 'read')) references.set(from_ref, summaryFor(row, origin, actor, 'read'));
      if (references.size === 6) break;
    }
    return { ...result.summary, blocks: result.blocks, references: [...references.values()] };
  }

  function sources(input, actor) {
    const { roomId, memberId, batchId, kind } = input;
    if (input.query !== undefined && typeof input.query !== 'string') fail('range');
    for (const id of [memberId, batchId, kind]) if (id !== undefined) identifier(id);
    const query = (input.query ?? '').trim().toLowerCase();
    const paging = pagination(input, [roomId, memberId, batchId, kind, query], state(roomId), 50);
    const members = new Map(), batches = new Map(), matches = [];
    // No blocks_json or per-member transcript fetch. Only authorize public
    // metadata at the cursor's high-water mark, including facet counts.
    const rows = statement(`SELECT * FROM (SELECT ${metadata},
      row_number() OVER (PARTITION BY source_id ORDER BY revision DESC) AS rank
      FROM weave_board_sources WHERE room_id=? AND revision<=? AND eligible=1) WHERE rank=1`);
    for (const row of rows.iterate(roomId, paging.revision)) {
      if (!access(row, actor, 'read')) continue;
      const item = { ...identity(row), ...JSON.parse(row.summary_json) };
      if (item.memberId) members.set(item.memberId, { id: item.memberId, name: item.author ?? '成员' });
      if (item.batchId) batches.set(item.batchId, { id: item.batchId, name: item.batch ?? '批次' });
      if ((memberId && memberId !== item.memberId) || (batchId && batchId !== item.batchId) || (kind && kind !== item.kind)) continue;
      const fields = [item.title, item.excerpt, item.author, item.batch, item.task, item.turn && `第 ${item.turn} 轮`];
      if (query && !fields.some(field => field?.toLowerCase().includes(query))) continue;
      matches.push({ time: row.updated_at, id: row.source_id, item: { row, item } });
    }
    const result = paging.page(matches);
    const writable = canWrite?.({ roomId, actor }) === true;
    const items = result.items.map(({ row, item }) => ({ ...item, actions: actions(row, actor, item.status, writable) }));
    return { ...result, items, members: [...members.values()], batches: [...batches.values()] };
  }

  // Only explicit owner records may establish history. Inferred graph parents,
  // time adjacency and manually named layout links have no representation here.
  function link({ from, to, relation, evidence, id }) {
    const source = normalizeRef(from);
    const target = normalizeRef(to, source.roomId);
    if (!['parent', 'reference', 'task', 'handoff', 'summary'].includes(evidence)
      || typeof relation !== 'string' || !relation.trim() || !id) return false;
    if (target.ranges || target.part || !find(source) || !find(target)) return false;
    const args = [...ids(source), target.sourceId, target.versionId, evidence, identifier(id)];
    const previous = statement(`SELECT relation,from_ref FROM weave_board_source_edges WHERE room_id=? AND from_id=?
      AND from_version=? AND to_id=? AND to_version=? AND evidence=? AND evidence_id=?`).get(...args);
    if (previous) {
      if (previous.relation !== relation || previous.from_ref !== refKey(source)) fail('version', source.sourceId);
      return false;
    }
    return atomic(() => {
      statement(`INSERT INTO weave_board_source_edges
        (room_id,from_id,from_version,to_id,to_version,evidence,evidence_id,from_ref,relation,revision)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(...args, refKey(source), relation, advance(source.roomId));
      return true;
    });
  }

  function neighbors(input, actor) {
    const { roomId, direction } = input;
    const ref = normalizeRef(input.ref, roomId);
    checked(ref, actor, 'read');
    if (direction !== 'in' && direction !== 'out') fail('range');
    const inward = direction === 'in';
    const paging = pagination(input, [roomId, direction, ref], state(roomId), 6);
    const rows = new Map();
    function add(from, to, relation, group, priority) {
      if (!inward && (ref.ranges || ref.part) && refKey(from) !== refKey(ref)) return;
      const other = inward ? from : to;
      const row = find(other);
      if (!row || row.revision > paging.revision || !access(row, actor, 'read')) return;
      const id = digest(refKey(other));
      const previous = rows.get(id);
      if (previous) {
        if (!previous.item.relation.split(' · ').includes(relation)) previous.item.relation += ' · ' + relation;
        return;
      }
      const source = summaryFor(row, other, actor, 'read');
      rows.set(id, { time: priority ?? row.revision, id, item: { source, relation, group } });
    }

    // Frozen materials already have a reverse index. Do not save a second,
    // independently editable copy of those arrows in the history edge table.
    const dependency = inward ? 'owner_id=? AND version_id=?' : 'input_source=? AND input_version=?';
    const inputs = statement(`SELECT owner_id, version_id, position, ref_json FROM weave_board_dependencies
      WHERE room_id=? AND ${dependency} AND owner_id GLOB 'board:*' ORDER BY position`);
    for (const row of inputs.iterate(...ids(ref))) {
      const from = normalizeRef(JSON.parse(row.ref_json), roomId);
      const to = { roomId, sourceId: row.owner_id, versionId: row.version_id };
      if (inward) add(from, to, from.ranges ? '摘自原文' : '本次引用', 'input', Number.MAX_SAFE_INTEGER - row.position);
      else add(from, to, '后续引用', 'usage');
    }
    const endpoint = inward ? 'to_id=? AND to_version=?' : 'from_id=? AND from_version=?';
    const history = statement(`SELECT from_ref,to_id,to_version,relation FROM weave_board_source_edges
      WHERE room_id=? AND ${endpoint} AND revision<=? ORDER BY revision`);
    for (const row of history.iterate(...ids(ref), paging.revision)) {
      add(JSON.parse(row.from_ref), { roomId, sourceId: row.to_id, versionId: row.to_version }, row.relation, 'history');
    }
    return paging.page([...rows.values()]);
  }

  function remove(roomId, sourceId, versionId = '') {
    for (const table of ['weave_board_source_quotes', 'weave_board_sources']) {
      statement(`DELETE FROM ${table} WHERE room_id=? AND source_id=? AND (?='' OR version_id=?)`)
        .run(roomId, sourceId, versionId, versionId);
    }
    for (const side of ['from', 'to']) {
      statement(`DELETE FROM weave_board_source_edges WHERE room_id=? AND ${side}_id=? AND (?='' OR ${side}_version=?)`)
        .run(roomId, sourceId, versionId, versionId);
    }
  }
  function invalidate({ roomId, sourceId, versionId }) {
    identifier(roomId, 'scope');
    identifier(sourceId);
    if (versionId !== undefined) identifier(versionId, 'version');
    return atomic(() => {
      const result = statement('INSERT OR IGNORE INTO weave_board_source_revoked VALUES (?,?,?)')
        .run(roomId, sourceId, versionId ?? '');
      if (!result.changes) return revision(roomId);
      remove(roomId, sourceId, versionId);
      return advance(roomId);
    });
  }
  function clearRoom(roomId) {
    atomic(() => {
      for (const table of Object.keys(sourceComments)) statement(`DELETE FROM ${table} WHERE room_id=?`).run(roomId);
    });
  }

  function missing(roomId, records) {
    const seen = new Set(records.map(record => normalizeRef(record, roomId).sourceId));
    const previous = statement(`SELECT DISTINCT source_id FROM weave_board_sources
      WHERE room_id=? AND source_id NOT GLOB 'board:*'`).all(roomId);
    return previous.map(row => row.source_id).filter(sourceId => !seen.has(sourceId));
  }

  // Full rebuilds replace the external search projection, retaining immutable
  // old versions for still-present sources and leaving board-owned data alone.
  function rebuild(roomId, records, { partial = false, edges = [] } = {}) {
    return atomic(() => {
      for (const record of records) {
        if (record.roomId !== roomId) fail('scope');
        publish(record);
      }
      if (!partial) {
        for (const sourceId of missing(roomId, records)) remove(roomId, sourceId);
        statement('DELETE FROM weave_board_source_edges WHERE room_id=?').run(roomId);
      }
      for (const edge of edges) {
        if (edge.from.roomId !== roomId) fail('scope');
        link(edge);
      }
      const updated = advance(roomId);
      statement('UPDATE weave_board_source_state SET partial=? WHERE room_id=?').run(partial ? 1 : 0, roomId);
      return updated;
    });
  }

  return {
    publish: record => publish(record), publishLocal: record => publish(record, true),
    publishTeam(record, previous) {
      if (previous?.version_id === record.versionId && previous.summary_json === JSON.stringify(describe(record, record.blocks))) return;
      publish(record, false, true);
    },
    replaceProgress,
    link, revision, advance, missing, rebuild, sources, neighbors, summary, sourceForEvent, readSource, resolve, retain, invalidate, clearRoom,
  };
}

module.exports = { createBoardSources, normalizeRef, canonicalRef, refKey, blocksHash };
