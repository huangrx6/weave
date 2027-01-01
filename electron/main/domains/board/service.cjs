'use strict';

const { randomUUID } = require('node:crypto');
const { fail, identifier } = require('./errors.cjs');
const { createStore, boardIdFor } = require('./store.cjs');
const { createBoardSources, normalizeRef } = require('./sources.cjs');
const { createBoardLayout } = require('./layout.cjs');
const { createRequests, refFor } = require('./requests.cjs');
const { historyOf } = require('./history.cjs');
const { createHandoffs } = require('./handoffs.cjs');
const { createCleanup } = require('./cleanup.cjs');

// The only renderer-facing methods are on client(). Publishing, recovery,
// permission changes, deletion and receipts belong to trusted owner ports.
function createBoardService(options) {
  const { db, executor, resolveRoom } = options;
  const store = createStore({ db, resolveRoom });
  const listeners = new Set();

  function canWrite({ roomId, actor }) {
    const room = resolveRoom?.({ roomId, actor });
    return room?.roomId === roomId && !room.readOnly && !room.archived && !room.deleted;
  }

  function authorizeLocal({ roomId, sourceId, versionId, actor, purpose }) {
    // Recheck every original grant, including upstream grants of derived answers.
    // Their *text* is never added to the outgoing payload.
    try {
      for (const origin of store.origins({ roomId, sourceId, versionId })) {
        sources.summary({ ...origin, roomId }, actor, purpose);
      }
      return true;
    } catch { return false; }
  }

  const sources = createBoardSources({ ...options, authorizeLocal, canWrite });
  function notify(event, ref) {
    for (const subscription of listeners) {
      const { roomId, boardId, context, send } = subscription;
      if (event.roomId !== roomId || event.boardId !== boardId) continue;
      let visible = false;
      try {
        store.scopeFor(event, context);
        visible = !ref || authorizeLocal({ ...ref, actor: context.actor, purpose: 'read' });
      } catch { /* still clear this window's previous view */ }
      try { send(visible ? event : { roomId, boardId, kind: 'invalidate' }); }
      catch { listeners.delete(subscription); }
    }
  }

  function publishNote(scope, card) {
    const sourceId = 'board:note:' + card.id;
    const versionId = randomUUID();
    store.remember(scope, sourceId, versionId, card);
    return sources.publishLocal({ roomId: scope.roomId, sourceId, versionId, kind: 'note',
      title: card.title || '笔记', blocks: [{ id: 'note', role: 'text', text: card.text }] });
  }

  const layout = createBoardLayout({
    db, publishNote,
    resolveRef: (scope, ref) => sources.retain(ref, scope.actor).ref,
    summarize: (scope, ref) => requests.summary(scope, ref),
  });
  const requests = createRequests({ store, executor, sources, layout, notify, authorizeLocal });
  const handoffs = createHandoffs({ ...options, store, sources, layout });
  const cleanup = createCleanup({ store, sources, layout, requests, executor, notify });
  const edges = db.prepare(`SELECT from_id AS "from", to_id AS "to", evidence
    FROM weave_board_source_edges WHERE room_id=?
    ORDER BY CASE evidence WHEN 'parent' THEN 0 WHEN 'task' THEN 1 ELSE 2 END,revision`);

  function snapshot(scope) {
    const { roomId, boardId, revision, readOnly } = scope;
    const doc = layout.snapshot(scope);
    return { roomId, boardId, revision, readOnly, sourceRevision: sources.revision(roomId), ...doc,
      history: historyOf(doc.cards, edges.all(roomId)), explanations: requests.explanations(scope) };
  }

  function client({ actor, windowId }) {
    const context = { actor, windowId };
    const access = (input, action) => store.scopeFor(input, context, action);

    function update(input, action, apply) {
      const scope = access(input, action);
      const result = store.transaction(() => apply(scope));
      if (scope.revision !== (store.current.get(scope.roomId)?.revision ?? 0)) {
        notify({ roomId: scope.roomId, boardId: scope.boardId });
      }
      return result;
    }

    async function request(action, input) {
      const scope = access(input, action === 'inspect' ? 'read' : 'write');
      if (action === 'submit') await requests.submit(input, context);
      else await requests[action](scope, input);
      const current = access(input);
      return { ...snapshot(current), request: requests.describe(current, input) };
    }

    return {
      async open(input) { return snapshot(access(input, 'open')); },
      async changes(input) {
        const scope = access(input);
        if (input.revision === scope.revision && input.sourceRevision === sources.revision(scope.roomId)) return null;
        const changes = store.changes(scope, input.revision);
        return { ...snapshot(scope), changes, reset: changes === null };
      },
      async sources(input) { return sources.sources(input, access(input).actor); },
      async sourceForEvent(input) { return sources.sourceForEvent(input, access(input, 'open').actor); },
      async neighbors(input) { return sources.neighbors(input, access(input).actor); },
      async readSource(input) {
        const scope = access(input);
        const body = requests.readSource(scope, normalizeRef(input.ref, scope.roomId));
        if (input.includeImpact && !scope.readOnly) body.impact = cleanup.review(scope, input.ref);
        return body;
      },
      async edit(input) {
        if (input.deleteSource) {
          const scope = access(input, 'write');
          store.transaction(() => store.operation(scope, input, 'delete', () => cleanup.removeLocal(scope, input)));
          void cleanup.flush(scope.roomId, 'invalidate');
          return snapshot(access(input));
        }
        update(input, 'write', scope => store.operation(scope, input, 'edit', () => {
          layout.edit(scope, input, scope.revision + 1);
          store.bump(scope, { kind: 'edit', cards: input.cards?.map(card => card.id) ?? [],
            groups: !!input.groups, links: !!input.links, view: !!input.view });
        }));
        return snapshot(access(input));
      },
      preview: input => requests.preview(input, context),
      submit: input => request('submit', input),
      inspect: input => request('inspect', input),
      stop: input => request('stop', input),
      async previewFollowUp(input) { return handoffs.preview(access(input, 'write'), input); },
      async prepareHandoff(input) { return update(input, 'write', scope => handoffs.prepare(scope, input)); },
      async resolveHandoff(input) { return update(input, 'read', scope => handoffs.resolve(scope, input)); },
      subscribe(input, send) {
        const { roomId, boardId } = access(input);
        const subscription = { roomId, boardId, context, send };
        listeners.add(subscription);
        return () => listeners.delete(subscription);
      },
    };
  }

  function changed(roomId) {
    notify({ roomId, boardId: boardIdFor(roomId), kind: 'sources' });
  }

  return {
    client,
    // Index only new public records. A batch of unrelated messages must not
    // invalidate open previews, rearrange cards or re-emit an unchanged page.
    synchronize(roomId, { records, relations }, threadId) {
      const previous = db.prepare(`SELECT source_id,version_id,summary_json FROM weave_board_sources
        WHERE room_id=? AND thread_id IS NOT NULL AND (? IS NULL OR thread_id=?) ORDER BY revision`)
        .all(roomId, threadId ?? null, threadId ?? null);
      const seen = new Map(previous.map(row => [row.source_id, row]));
      const present = new Map(records.map(record => [record.sourceId, record]));
      const consumed = new Set(records.filter(r => r.userEventId && r.userEventId !== r.eventId)
        .map(r => 'team:' + r.userEventId));
      let invalidated = false;
      const before = sources.revision(roomId);
      const beforeBoard = store.current.get(roomId)?.revision ?? 0;
      store.transaction(() => {
        for (const [sourceId, old] of seen) {
          const record = present.get(sourceId);
          if (record?.versionId === old.version_id) continue;
          const { status } = JSON.parse(old.summary_json);
          if (status === 'queued' && consumed.has(sourceId) || status === 'running' && record) {
            sources.replaceProgress({ roomId, sourceId, versionId: old.version_id }, record);
            continue;
          }
          if (record) continue;
          cleanup.invalidate({ roomId, sourceId });
          invalidated = true;
        }
        for (const record of records) sources.publishTeam(record, seen.get(record.sourceId));
        const scope = { roomId, boardId: boardIdFor(roomId), revision: store.current.get(roomId)?.revision ?? 0 };
        const ref = eventId => {
          const sourceId = 'team:' + eventId;
          const versionId = present.get(sourceId)?.versionId || (threadId && db.prepare(`SELECT version_id
            FROM weave_board_sources WHERE room_id=? AND source_id=? ORDER BY revision DESC LIMIT 1`).get(roomId, sourceId)?.version_id);
          return versionId && { roomId, sourceId, versionId };
        };
        if (!threadId) {
          db.prepare(`INSERT INTO weave_board_source_state(room_id,revision,partial) VALUES (?,1,0)
            ON CONFLICT(room_id) DO UPDATE SET partial=0, revision=revision+1 WHERE partial=1`).run(roomId);
        }
        // A draft grants no history edge. Only the committed recipient message
        // or approved batch can connect its answers to frozen material ranges.
        const byMessage = new Map(), byBatch = new Map();
        for (const row of db.prepare(`SELECT handoff_id,receipt_json FROM weave_board_handoffs
          WHERE room_id=? AND receipt_json IS NOT NULL`).iterate(roomId)) {
          const { messageId, batchId } = JSON.parse(row.receipt_json);
          if (messageId) byMessage.set(messageId, row.handoff_id);
          if (batchId) byBatch.set(batchId, row.handoff_id);
        }
        if (byMessage.size || byBatch.size) {
          const inputs = db.prepare(`SELECT position,ref_json FROM weave_board_dependencies
            WHERE room_id=? AND owner_id=? ORDER BY position`);
          for (const record of records) {
            const id = byMessage.get(record.userEventId) || byBatch.get(record.batchId);
            if (!id) continue;
            for (const item of inputs.iterate(roomId, 'handoff:' + id)) {
              sources.link({ from: JSON.parse(item.ref_json), to: record, evidence: 'handoff',
                relation: '画板交接', id: id + ':' + item.position });
            }
          }
        }
        for (const [source, target, evidence, relation] of relations) {
          const from = ref(source), to = ref(target);
          if (from && to) sources.link({ from, to, evidence, relation, id: target });
        }
        for (const record of records) {
          if (!record.parentId) continue;
          const parent = layout.getCard(scope, record.parentId);
          if (!parent?.source || parent.invalidated) continue;
          sources.link({ from: parent.source, to: record, evidence: 'parent', relation: '画板追问', id: record.eventId });
        }
        // Backfill previous releases lazily, even if all current public
        // answers were already indexed. Preserve positions, drafts and zoom.
        if (records.length) store.ensure(scope);
        const saved = records.length ? layout.synchronize(scope, records, edges.all(roomId)) : [];
        if (!threadId) {
          for (const row of db.prepare(`SELECT * FROM weave_board_requests r WHERE room_id=?
            AND purpose='explanation' AND payload_json IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM weave_board_requests newer WHERE newer.room_id=r.room_id AND newer.purpose=r.purpose
                AND newer.target_id=r.target_id AND newer.attempt>r.attempt) ORDER BY rowid`).all(roomId)) {
            if (layout.getCard(scope, row.target_id)) continue;
            const key = layout.explain(scope, { targetId: row.target_id, requestId: row.request_id,
              source: refFor(row), plan: JSON.parse(row.payload_json) }, scope.revision + 1);
            if (key) saved.push(key);
          }
        }
        if (saved.length) store.bump(scope, { kind: 'history', cards: saved });
      });
      if (invalidated) void cleanup.flush(roomId, 'invalidate');
      else if (before !== sources.revision(roomId) || beforeBoard !== (store.current.get(roomId)?.revision ?? 0)) changed(roomId);
    },
    bindMessage(context, input) {
      const { roomId, recipientId, handoffId, digest } = input;
      return (messageId, content) => {
        const scope = store.scopeFor(input, context, 'write');
        const current = handoffs.resolve(scope, { handoffId }, false);
        if (current.digest !== digest || current.target.kind !== 'message' || current.target.recipientId !== recipientId) {
          fail('conflict', handoffId);
        }
        if (current.followUp && !current.receipt) {
          const draft = layout.getCard(scope, current.followUp.draftId);
          if (draft?.kind !== 'draft' || draft.hidden || draft.invalidated || draft.needsReview ||
              draft.revision !== current.followUp.draftRevision ||
              draft.text.trim() !== current.text || (draft.recipientId && draft.recipientId !== recipientId) ||
              draft.parentId !== current.followUp.parentId) fail('conflict', handoffId);
        }
        if (messageId === undefined) return current;
        const receipt = { roomId, recipientId, handoffId, digest, state: 'sent', kind: 'message', messageId };
        const submitted = content?.replace(/\s+/g, ' ').trim();
        if (!submitted || (current.followUp ? current.text !== content :
          current.items.some(item => !submitted.includes(item.text.replace(/\s+/g, ' ').trim())))) fail('conflict', handoffId);
        const committed = handoffs.resolve(scope, { handoffId }, true, receipt);
        if (committed.receipt?.messageId !== messageId) fail('conflict', handoffId);
        // The visual origin survives deselecting all materials. Return it only
        // to the receiving thread for navigation, never as model history.
        if (!current.receipt && current.followUp?.parentId) {
          const parent = layout.getCard(scope, current.followUp.parentId);
          if (parent?.kind === 'source' && parent.source && !parent.invalidated) {
            const origin = sources.summary(parent.source, scope.actor);
            if (origin.threadId === recipientId) return { ...committed, boardParentAnswerId: origin.eventId };
          }
        }
        return committed;
      };
    },
    // Trusted Team port only. The receipt is written synchronously in the
    // same SQLite transaction that creates the approved plan's workers.
    bindDelivery(context, input) {
      const { roomId, handoffId, digest } = input;
      return (batchId, dispatched = false) => {
        const scope = store.scopeFor(input, context, 'write');
        const target = { roomId, recipientId: roomId, kind: 'batch' };
        const receipt = dispatched ? { ...target, handoffId, digest, state: 'dispatched', batchId } : undefined;
        const current = handoffs.resolve(scope, { handoffId }, true, receipt);
        if (current.digest !== digest || current.target.kind !== target.kind || current.target.recipientId !== roomId ||
            (current.state === 'sent' && current.receipt.batchId !== batchId)) fail('conflict', handoffId);
        return current;
      };
    },
    publish(record) {
      const ref = sources.publish(record);
      changed(ref.roomId);
      return ref;
    },
    link(edge) {
      const added = sources.link(edge);
      if (added) changed(edge.from.roomId);
      return added;
    },
    rebuild(roomId, records, settings) {
      identifier(roomId, 'scope');
      const revision = store.transaction(() => {
        if (!settings?.partial) {
          for (const sourceId of sources.missing(roomId, records)) cleanup.invalidate({ roomId, sourceId });
        }
        return sources.rebuild(roomId, records, settings);
      });
      void cleanup.flush(roomId, 'invalidate');
      return revision;
    },
    accessChanged(roomId) {
      requests.forget(roomId);
      store.transaction(() => {
        sources.advance(identifier(roomId, 'scope'));
        if (store.current.get(roomId)) store.bump({ roomId }, { kind: 'access' });
      });
      notify({ roomId, boardId: boardIdFor(roomId), kind: 'invalidate' });
    },
    impact: cleanup.impact,
    revoke: cleanup.revoke,
    clearRoom: cleanup.clearRoom,
    retryCleanup: cleanup.retryCleanup,
    async recover() {
      await requests.recover();
      return cleanup.retryCleanup();
    },
  };
}

module.exports = { createBoardService };
