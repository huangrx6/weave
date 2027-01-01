'use strict';

const { randomUUID } = require('node:crypto');
const { fail, identifier, BoardError } = require('./errors.cjs');
const { selections, explanationPlan, resolvePlan, digest } = require('./materials.cjs');
const { boardIdFor } = require('./store.cjs');

const terminal = new Set(['complete', 'paused', 'stopped', 'failed', 'unavailable']);
const states = new Set(['queued', 'running', 'stopping', 'unknown', 'complete', 'stopped', 'failed']);

function sourceIdFor(purpose, targetId) {
  return 'board:' + purpose + ':' + digest(targetId);
}

function identity(row) {
  return { roomId: row.room_id, boardId: boardIdFor(row.room_id), requestId: row.request_id,
    targetId: row.target_id, versionId: row.version_id };
}

function refFor(row) {
  return { roomId: row.room_id, sourceId: sourceIdFor(row.purpose, row.target_id), versionId: row.version_id };
}

function blocks(plan, text) {
  return [
    { id: 'question', role: 'question', text: plan.text },
    { id: 'answer', role: 'answer', text },
  ];
}

function summaryOf(row) {
  const plan = JSON.parse(row.payload_json);
  return { ...refFor(row), kind: plan.purpose === 'explanation' ? 'explanation' : 'answer',
    title: Array.from(plan.text.trim().split('\n')[0]).slice(0, 60).join(''), author: plan.model,
    status: row.state, excerpt: row.visible_text.slice(0, 120).toWellFormed() };
}

function createRequests({ store, executor, sources, layout, notify, authorizeLocal }) {
  const { db } = store;
  const previews = new Map();
  const checking = new Map();
  const byRequest = db.prepare('SELECT * FROM weave_board_requests WHERE room_id=? AND request_id=?');
  const byVersion = db.prepare('SELECT * FROM weave_board_requests WHERE room_id=? AND version_id=?');
  const latest = db.prepare(`SELECT * FROM weave_board_requests WHERE room_id=? AND purpose=? AND target_id=?
    ORDER BY attempt DESC LIMIT 1`);

  function assertTarget(scope, plan) {
    const previous = latest.get(scope.roomId, plan.purpose, plan.targetId);
    if (previous && !terminal.has(previous.state)) fail(previous.state === 'unknown' ? 'unknown' : 'conflict', plan.targetId);
    if (plan.resumeFrom && (previous?.request_id !== plan.resumeFrom || previous.state !== 'paused')) {
      fail('conflict', plan.targetId);
    }
    if (plan.purpose === 'explanation') {
      if (previous && (!previous.payload_json || JSON.parse(previous.payload_json).mode !== plan.mode || digest(JSON.parse(previous.payload_json).anchor) !== digest(plan.anchor) ||
          layout.getCard(scope, plan.targetId)?.revision > plan.revision)) {
        fail('conflict', plan.targetId);
      }
    } else {
      // Previously paused board-only questions may continue. A draft can
      // become an answer only through its recipient's Team conversation.
      const card = layout.getCard(scope, plan.targetId);
      if (!plan.resumeFrom || !card || card.hidden || card.invalidated || card.kind !== 'answer' ||
          card.source?.versionId !== previous.version_id ||
          card.revision > plan.revision || plan.text !== card.text ||
          digest(selections(scope.roomId, card)) !== digest({ materials: plan.materials, attachments: plan.attachments })) {
        fail('conflict', plan.targetId);
      }
    }
    return (previous?.attempt ?? 0) + 1;
  }

  async function modelFor(roomId, model) {
    try { return await executor?.resolveModel({ roomId, model }); } catch { return null; }
  }

  // A continuation gets a fresh execution, never a replay of the aborted call.
  // Recover its exact inputs from the host and bind both preview and submit to
  // this predecessor. Ordinary retries still start at the beginning.
  function requestPlan(scope, input) {
    if (input.resumeFrom === undefined) return explanationPlan(scope, input);
    if (['purpose', 'model', 'text', 'mode', 'anchor', 'extras', 'materials', 'attachments', 'resumeText'].some(k => Object.hasOwn(input, k))) {
      fail('conflict', input.targetId);
    }
    const row = find(scope, { targetId: input.targetId, requestId: input.resumeFrom });
    if (row.state !== 'paused') fail('conflict', row.request_id);
    const { revision } = input;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision > scope.revision) fail('conflict', input.targetId);
    // Reuse the exact persisted instructions even across a prompt change.
    const previous = JSON.parse(row.payload_json);
    delete previous.pauseRequested;
    delete previous.resumeLength;
    return { ...previous, revision, resumeFrom: row.request_id };
  }

  function resolve(scope, plan, config) {
    const attempt = assertTarget(scope, plan);
    let predecessor, resumeText;
    if (plan.resumeFrom) {
      const row = find(scope, { targetId: plan.targetId, requestId: plan.resumeFrom });
      predecessor = refFor(row);
      if (!authorizeLocal({ ...predecessor, actor: scope.actor, purpose: 'request' })) fail('forbidden', row.request_id);
      resumeText = sources.readSource({ roomId: scope.roomId, ref: predecessor }, scope.actor)
        .blocks.find(block => block.role === 'answer')?.text;
      if (typeof resumeText !== 'string') fail('invalidated', row.request_id);
    }
    return { attempt, predecessor, ...resolvePlan(sources, scope, plan, config, resumeText) };
  }

  async function preview(input, context) {
    const initial = store.scopeFor(input, context, 'write');
    const plan = requestPlan(initial, input);
    const config = await modelFor(initial.roomId, plan.model);
    const scope = store.scopeFor(input, context, 'write');
    const { attempt, preview, fingerprint } = resolve(scope, plan, config);
    if (preview.issue) return { ...preview, previewId: '' };
    const previewId = randomUUID();
    if (previews.size >= 256) previews.delete(previews.keys().next().value);
    previews.set(previewId, { roomId: scope.roomId, actor: scope.actor, windowId: scope.windowId,
      attempt, fingerprint, expires: Date.now() + 15 * 60_000 });
    return { ...preview, previewId };
  }

  function forget(roomId) {
    for (const [id, record] of previews) if (record.roomId === roomId) previews.delete(id);
  }

  function find(scope, input) {
    const row = byRequest.get(scope.roomId, identifier(input.requestId));
    if (!row || row.target_id !== input.targetId || (input.versionId && input.versionId !== row.version_id)) fail('scope');
    if (!row.payload_json) fail('invalidated', input.requestId);
    if (!authorizeLocal({ ...refFor(row), actor: scope.actor, purpose: 'read' })) fail('forbidden', input.requestId);
    return row;
  }

  function pending(scope, ref) {
    if (!ref.sourceId.startsWith('board:')) return;
    const row = byVersion.get(scope.roomId, ref.versionId);
    if (!row || terminal.has(row.state) || refFor(row).sourceId !== ref.sourceId) return;
    if (!authorizeLocal({ ...ref, actor: scope.actor, purpose: 'read' })) fail('forbidden', ref.sourceId);
    if (ref.ranges || ref.part) fail('range', ref.sourceId);
    return row;
  }

  function summary(scope, ref) {
    const row = pending(scope, ref);
    return row ? summaryOf(row) : sources.summary(ref, scope.actor);
  }

  function readSource(scope, ref) {
    const row = pending(scope, ref);
    if (!row) return sources.readSource({ roomId: scope.roomId, ref }, scope.actor);
    return { ...summaryOf(row), blocks: blocks(JSON.parse(row.payload_json), row.visible_text) };
  }

  function describe(scope, input) {
    const row = find(scope, input);
    const plan = JSON.parse(row.payload_json);
    delete plan.pauseRequested;
    delete plan.resumeLength;
    const text = terminal.has(row.state)
      ? readSource(scope, refFor(row)).blocks.find(block => block.id === 'answer')?.text : row.visible_text;
    return { ...identity(row), state: row.state, seq: row.seq, attempt: row.attempt, purpose: row.purpose,
      source: refFor(row), text, plan, ...(row.state === 'unknown' && { issue: new BoardError('unknown').message }) };
  }

  function explanations(scope) {
    // An erased attempt still supersedes its predecessors. Never offer to
    // continue an older pause just because a newer result was removed.
    const rows = db.prepare(`SELECT r.*, NOT EXISTS (
        SELECT 1 FROM weave_board_requests newer WHERE newer.room_id=r.room_id AND newer.purpose=r.purpose
          AND newer.target_id=r.target_id AND newer.attempt>r.attempt
      ) AS latest FROM weave_board_requests r WHERE r.room_id=? AND r.purpose='explanation'
      AND r.payload_json IS NOT NULL ORDER BY r.rowid`).all(scope.roomId);
    return rows.filter(row => authorizeLocal({ ...refFor(row), actor: scope.actor, purpose: 'read' }))
      .map(row => {
        const { anchor, mode } = JSON.parse(row.payload_json);
        return { ...identity(row), seq: row.seq, state: row.state, attempt: row.attempt, latest: !!row.latest,
          anchor, mode, source: refFor(row) };
      });
  }

  // A user stop and a recovery observation also have UI sequence numbers.
  // Keep those distinct from the sequence of the execution stream.
  function project(row, state, text, executionSeq, pause = false) {
    const event = { ...identity(row), seq: row.seq + 1, state };
    store.transaction(() => {
      // Persist the intent before aborting. Only a confirmed abort may turn
      // into a paused version, even after the process has restarted.
      if (pause) db.prepare(`UPDATE weave_board_requests SET payload_json=json_set(payload_json,'$.pauseRequested',1)
        WHERE room_id=? AND request_id=?`).run(row.room_id, row.request_id);
      if (terminal.has(state)) {
        const plan = JSON.parse(row.payload_json);
        sources.publishLocal({ ...summaryOf({ ...row, state, visible_text: text }),
          blocks: blocks(plan, text), latest: plan.mode !== 'iui' && latest.get(row.room_id, row.purpose, row.target_id).version_id === row.version_id });
      }
      db.prepare(`UPDATE weave_board_requests SET state=?, seq=?, execution_seq=?, visible_text=?
        WHERE room_id=? AND request_id=?`).run(state, event.seq, executionSeq, terminal.has(state) ? '' : text,
        row.room_id, row.request_id);
      store.bump(event, { kind: 'request', requestId: row.request_id, targetId: row.target_id });
    });
    if (text.startsWith(row.visible_text)) event.delta = text.slice(row.visible_text.length);
    else event.text = text;
    notify(event, refFor(row));
  }

  // Durable supplies only this attempt's output. The UI sees the retained
  // prefix followed by that output, including after inspecting a stream gap.
  function stream(row) {
    const id = identity(row);
    const { resumeLength = 0 } = JSON.parse(row.payload_json);
    return {
      input: { ...id, seq: row.execution_seq, text: row.visible_text.slice(resumeLength), state: row.state },
      receive: event => apply(id, event, false, resumeLength),
      observe: event => apply(id, event, true, resumeLength),
    };
  }

  function apply(id, event, snapshot, resumeLength) {
    const row = byRequest.get(id.roomId, id.requestId);
    if (!row || row.version_id !== id.versionId || terminal.has(row.state) || !event) return;
    if (Object.keys(id).some(key => event[key] !== undefined && event[key] !== id[key])) return;
    if (!states.has(event.state) || !Number.isSafeInteger(event.seq) || event.seq <= row.execution_seq) return;
    if (event.seq !== row.execution_seq + 1 && (!snapshot || typeof event.text !== 'string')) {
      if (!snapshot) void check(row);
      return;
    }
    let state = event.state;
    if (row.state === 'stopping' && ['queued', 'running'].includes(state)) state = 'stopping';
    if (row.state === 'running' && state === 'queued') return;
    const partial = ['unknown', 'failed', 'stopped'].includes(state) && !event.text;
    let text = typeof event.text === 'string' && !partial ? row.visible_text.slice(0, resumeLength) + event.text : row.visible_text +
      (typeof event.delta === 'string' ? event.delta : '');
    if (state === 'stopped' && JSON.parse(row.payload_json).pauseRequested) {
      if (row.visible_text.startsWith(text)) text = row.visible_text;
      state = 'paused';
    }
    project(row, state, text, event.seq);
  }

  function uncertain(id) {
    const row = byRequest.get(id.roomId, id.requestId);
    if (row && row.version_id === id.versionId && !terminal.has(row.state) && row.state !== 'unknown') {
      project(row, 'unknown', row.visible_text, row.execution_seq);
    }
  }

  function check(row) {
    const id = identity(row);
    if (!checking.has(id.versionId)) {
      const task = Promise.resolve().then(async () => {
        const { input, receive, observe } = stream(row);
        const snapshot = await executor?.inspect(input, receive);
        if (snapshot) observe(snapshot);
        else uncertain(id);
      }).catch(() => uncertain(id)).finally(() => checking.delete(id.versionId));
      checking.set(id.versionId, task);
    }
    return checking.get(id.versionId);
  }

  async function submit(input, context) {
    const scope = store.scopeFor(input, context, 'write');
    const plan = requestPlan(scope, input);
    const requestId = identifier(input.requestId);
    const previewId = identifier(input.previewId);
    const hash = digest([scope.actor, previewId, plan]);
    function replay() {
      const row = byRequest.get(scope.roomId, requestId);
      if (!row) return false;
      if (row.digest !== hash) fail('conflict', requestId);
      return true;
    }
    if (replay()) return;
    const config = await modelFor(scope.roomId, plan.model);
    const dispatch = store.transaction(() => {
      const current = store.scopeFor(input, context, 'write');
      if (replay()) return;
      if (db.prepare('SELECT 1 FROM weave_board_cleanup WHERE room_id=? AND board_id=? AND request_id=?')
        .get(scope.roomId, scope.boardId, requestId)) fail('unknown', requestId);
      const ticket = previews.get(previewId);
      if (!ticket || ticket.actor !== current.actor || ticket.windowId !== current.windowId ||
          ticket.roomId !== scope.roomId || ticket.expires < Date.now()) fail('version', previewId);
      const { attempt, predecessor, preview, fingerprint, attachments } = resolve(current, plan, config);
      if (preview.issue) fail(preview.issues[0].code, preview.issues[0].itemId);
      if (ticket.attempt !== attempt || fingerprint !== ticket.fingerprint) fail('version', plan.targetId);
      if (preview.overlaps.length && input.confirmOverlap !== true) fail('range', plan.targetId);
      const versionId = randomUUID();
      const source = { roomId: scope.roomId, sourceId: sourceIdFor(plan.purpose, plan.targetId), versionId };
      store.ensure(current);
      for (const ref of [...plan.materials, ...plan.attachments]) if (ref.ranges || ref.part) sources.retain(ref, current.actor);
      // Deleting the paused version must also revoke its continuations.
      store.remember(current, source.sourceId, versionId, plan, predecessor);
      const prefix = preview.resumeText ?? '';
      const stored = prefix ? { ...plan, resumeLength: prefix.length } : plan;
      db.prepare(`INSERT INTO weave_board_requests
        (room_id,request_id,target_id,version_id,purpose,attempt,digest,preview_id,payload_json,state,visible_text)
        VALUES (?,?,?,?,?,?,?,?,?,'queued',?)`).run(current.roomId, requestId, plan.targetId, versionId, plan.purpose,
        attempt, hash, previewId, JSON.stringify(stored), prefix);
      const revision = store.bump(current, { kind: 'submit', targetId: plan.targetId, requestId });
      if (plan.purpose === 'question') layout.continueAnswer(current, { targetId: plan.targetId, requestId, source }, revision);
      // Inline diagrams belong to the immutable source version. They have
      // request history but no placement and are not standalone materials.
      else if (plan.mode !== 'iui') layout.explain(current, { targetId: plan.targetId, requestId, source, plan }, revision);
      return { ...identity(byRequest.get(current.roomId, requestId)), model: plan.model,
        configurationId: config.configurationId, system: preview.system, prompt: preview.prompt, attachments };
    });
    if (!dispatch) return;
    previews.delete(previewId);
    // Commit the intent first. Even an exception from start cannot prove that a
    // provider hasn't received the call. Recovery only inspects this request.
    const row = byRequest.get(scope.roomId, requestId);
    const { receive, observe } = stream(row);
    const id = identity(row);
    try {
      const done = executor.start(dispatch, receive);
      Promise.resolve(done).then(observe).catch(() => uncertain(id));
    } catch { uncertain(id); }
    notify({ roomId: scope.roomId, boardId: scope.boardId });
  }

  async function inspect(scope, input) {
    const row = find(scope, input);
    if (!terminal.has(row.state)) await check(row);
  }

  async function stop(scope, input) {
    const row = find(scope, input);
    if (terminal.has(row.state) || row.state === 'stopping') return;
    if (input.pause !== undefined && typeof input.pause !== 'boolean') fail('range', row.request_id);
    if (input.pause === true && row.state === 'unknown') fail('unknown', row.request_id);
    project(row, 'stopping', row.visible_text, row.execution_seq, input.pause === true);
    const attempt = stream(row);
    try { attempt.observe(await executor.stop(attempt.input)); }
    catch { await check(row); }
  }

  async function recover() {
    const rows = db.prepare(`SELECT * FROM weave_board_requests WHERE state IN ('queued','running','stopping','unknown')`).all();
    for (const row of rows) await check(row);
  }

  return { summary, readSource, preview, submit, inspect, stop, describe, explanations, recover, forget };
}

module.exports = { createRequests, refFor };
