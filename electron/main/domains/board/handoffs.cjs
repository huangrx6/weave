'use strict';

const { randomUUID } = require('node:crypto');
const { fail, identifier } = require('./errors.cjs');
const { digest, resolveItems, selections } = require('./materials.cjs');

// This port has no send/dispatch method. Only a confirmed Team-side operation
// bound to the validated handoff and content digest can produce a receipt.
function createHandoffs({ store, sources, layout, authorizeHandoff, lookupHandoff }) {
  const { db } = store;
  const get = db.prepare('SELECT * FROM weave_board_handoffs WHERE room_id=? AND handoff_id=?');

  function readPlan(scope, input) {
    const plan = { text: input.text ?? '', ...selections(scope.roomId, input) };
    if (input.followUp !== undefined) {
      const draftId = identifier(input.followUp?.draftId);
      const parentId = input.followUp.parentId;
      if (parentId === draftId || input.target?.kind !== 'message' || typeof plan.text !== 'string') fail('range', draftId);
      plan.text = plan.text.trim();
      // The persisted card holds the user's direct selections. The preview
      // also contains the expanded ancestry. Bind both to the same edit.
      const card = layout.getCard(scope, draftId);
      if (card?.kind !== 'draft' || card.hidden || card.invalidated || card.needsReview ||
          card.text.trim() !== plan.text || (card.recipientId && card.recipientId !== input.target.recipientId) ||
          card.parentId !== parentId) fail('conflict', draftId);
      plan.followUp = { draftId, draftRevision: card.revision, ...(parentId !== undefined && { parentId: identifier(parentId) }) };
    }
    return plan;
  }

  function payload(scope, target, plan) {
    if (target?.roomId !== scope.roomId) fail('scope');
    if (!['message', 'batch'].includes(target.kind)) fail('range');
    const recipientId = identifier(target.recipientId);
    const destination = { roomId: scope.roomId, kind: target.kind, recipientId };
    if (typeof plan.text !== 'string' || plan.text.length > 100_000) fail('range');
    if (plan.followUp) {
      // A blank board question is deliberately a zero-history turn. Check
      // recipient access even though it has no source grants to iterate.
      if (authorizeHandoff?.({ actor: scope.actor, target: destination, followUp: true }) !== true) fail('model', recipientId);
    } else if (!plan.materials.length && !plan.attachments.length) fail('range');
    const { items, issues, attachments } = resolveItems(sources, scope, plan, 'handoff');
    if (issues.length) fail(issues[0].code, issues[0].itemId);
    // Team images go through the typed message-attachment port. A board
    // reference here must not be reduced to empty text without warning.
    if (plan.followUp && attachments.length) fail('model', items.find(item => item.mimeType)?.ref.sourceId);
    for (const { ref } of items) {
      const grants = [ref];
      if (ref.sourceId.startsWith('board:')) {
        for (const origin of store.origins(ref)) grants.push({ roomId: scope.roomId, ...origin });
      }
      for (const grant of grants) {
        if (authorizeHandoff?.({ actor: scope.actor, target: destination, ref: grant }) !== true) fail('forbidden', ref.sourceId);
      }
    }
    const draft = { target: destination, text: plan.text, items, ...(plan.followUp && { followUp: plan.followUp }) };
    return { draft, digest: digest([draft, attachments.map(digest)]) };
  }

  function preview(scope, input) {
    const plan = readPlan(scope, input);
    if (!plan.followUp) fail('range');
    const { draft, digest } = payload(scope, input.target, plan);
    return { ...draft, digest };
  }

  function prepare(scope, input) {
    const handoffId = store.operation(scope, input, 'handoff', () => {
      const plan = readPlan(scope, input);
      const result = payload(scope, input.target, plan);
      if (plan.followUp) {
        if (!plan.text) fail('range', plan.followUp.draftId);
        if (input.previewDigest !== result.digest) fail('version', plan.followUp.draftId);
      }
      const id = randomUUID();
      for (const { ref } of result.draft.items) if (ref.ranges || ref.part) sources.retain(ref, scope.actor);
      db.prepare('INSERT INTO weave_board_handoffs VALUES (?,?,?,?,?,NULL)')
        .run(scope.roomId, id, JSON.stringify(result.draft.target), JSON.stringify(plan), result.digest);
      store.remember(scope, 'handoff:' + id, id, plan);
      store.bump(scope, { kind: 'handoff', handoffId: id });
      return id;
    });
    return resolve(scope, { handoffId }, false);
  }

  function resolve(scope, { handoffId }, lookup = true, dispatchReceipt) {
    const row = get.get(scope.roomId, identifier(handoffId));
    if (!row) fail('invalidated', handoffId);
    const target = JSON.parse(row.target_json);
    const { draft, digest: fingerprint } = payload(scope, target, JSON.parse(row.payload_json));
    if (fingerprint !== row.digest) fail('version', handoffId);
    const result = { ...draft, handoffId, digest: fingerprint, state: 'draft' };
    if (row.receipt_json) return { ...result, state: 'sent', receipt: JSON.parse(row.receipt_json) };
    if (!lookup || scope.readOnly) return result;
    const receipt = dispatchReceipt ?? lookupHandoff?.({ handoffId, target, actor: scope.actor, digest: fingerprint });
    if (!receipt) return result;
    if (receipt.handoffId !== handoffId || receipt.roomId !== scope.roomId || receipt.recipientId !== target.recipientId ||
        receipt.kind !== target.kind || receipt.digest !== fingerprint) fail('conflict', handoffId);
    const key = target.kind === 'message' ? 'messageId' : 'batchId';
    if (receipt.state !== (target.kind === 'message' ? 'sent' : 'dispatched')) return result;
    const confirmed = { [key]: identifier(receipt[key]) };
    // Two previews of the same editable card can have different request IDs,
    // even different recipients. Only the first committed message owns it.
    if (draft.followUp && db.prepare(`SELECT 1 FROM weave_board_handoffs
      WHERE room_id=? AND receipt_json IS NOT NULL
        AND json_extract(payload_json,'$.followUp.draftId')=? LIMIT 1`)
      .get(scope.roomId, draft.followUp.draftId)) fail('conflict', draft.followUp.draftId);
    db.prepare('UPDATE weave_board_handoffs SET receipt_json=? WHERE room_id=? AND handoff_id=?')
      .run(JSON.stringify(confirmed), scope.roomId, handoffId);
    store.bump(scope, { kind: 'receipt', handoffId });
    return { ...result, state: 'sent', receipt: confirmed };
  }

  return { preview, prepare, resolve };
}

module.exports = { createHandoffs };
