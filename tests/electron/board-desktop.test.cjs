'use strict';
require('./helpers/isolated-studio-data.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const team = require('../../electron/main/domains/team/index.cjs');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { createDesktopBoards } = require('../../electron/main/domains/board/index.cjs');

const owner = { actor: 'owner', windowId: 'desktop' };

function setup(t, roomId) {
  const studio = getStudioDatabase();
  const { db } = studio;
  const cwd = process.env.PI_STUDIO_USER_DATA;
  studio.upsertWorkspace({ cwd });
  const member = roomId + '-member';
  function add(id, parent) {
    db.prepare(`INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,
      internal_substate,kind,created_at,updated_at,parent_thread_id,engine_id)
      VALUES (?,?,(SELECT coalesce(max(seq_no),0)+1 FROM weave_team_threads),?,'','ready','answered',?,1,1,?,'pi-studio')`)
      .run(id, cwd, id, parent ? 'worker' : 'orchestrator', parent);
    if (!parent) db.prepare('INSERT INTO weave_team_collaboration_rooms(root_thread_id,created_at) VALUES (?,1)').run(id);
  }
  add(roomId, null);
  add(member, roomId);
  const insert = db.prepare(`INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at)
    VALUES (?,?,?,?,?,?,1,?)`);
  function answer(id, n, payload = {}, threadId = member) {
    const userEventId = id + '-question';
    insert.run(userEventId, threadId, 2*n, 'user_message', '问题 ' + id, '{}', 2*n);
    insert.run(id, threadId, 2*n+1, 'agent_turn', '答复 ' + id, JSON.stringify({ userEventId, ...payload }), 2*n+1);
  }
  let emit;
  const host = createDesktopBoards(db, { ...team, onTeamStateChanged(fn) { emit = fn; return () => {}; } }, {});
  const client = () => host.prepare('open', { roomId }).client(owner);
  t.after(async () => { await host.close(); closeStudioDatabase(); });
  function event(id, thread, turnNo, kind, content, payload) {
    insert.run(id, thread, turnNo, kind, content, JSON.stringify(payload), turnNo);
  }
  return { db, studio, member, add, event, answer, client, emit, host };
}

test('a single-agent workspace uses the same question history and parent links', async t => {
  const roomId = 'single';
  const { db, add, answer, host } = setup(t, 'another-project');
  add(roomId, null);
  db.prepare("UPDATE weave_team_threads SET kind='standalone' WHERE id=?").run(roomId);
  answer('solo-first', 1, {}, roomId);
  answer('solo-next', 2, { parentAnswerEventId: 'solo-first' }, roomId);
  const doc = await host.prepare('open', { roomId }).client(owner).open({ roomId });
  assert.equal(doc.cards.length, 2);
  assert.ok(doc.cards.every(c => c.source.asker === '你' && c.source.threadId === roomId));
  const cardId = id => doc.cards.find(c => c.source.eventId === id).id;
  assert.deepEqual(doc.history, [{ from: cardId('solo-first'), to: cardId('solo-next'), evidence: 'parent' }]);
});

test('a queued turn, incremental output and retry retain one manually placed card', async t => {
  const roomId = 'retry';
  const { db, member, client, emit, event } = setup(t, roomId);
  event('question', member, 1, 'user_message', '余弦', {});
  const original = await client().open({ roomId });
  assert.equal(original.cards[0].source.status, 'queued');
  const { id } = original.cards[0];
  const scope = { roomId, boardId: original.boardId };
  await client().edit({ ...scope, revision: original.revision, operationId: 'move',
    cards: [{ id, x: 480, y: 300 }] });
  event('first', member, 2, 'agent_turn', '部分', { userEventId: 'question', streaming: true });
  emit({ id: member });
  const active = await client().open({ roomId });
  assert.equal(active.cards[0].source.status, 'running');
  assert.equal(active.cards[0].id, id);
  assert.equal(active.cards.length, 1);
  db.prepare("UPDATE weave_team_thread_events SET content='部分回答' WHERE id='first'").run();
  emit({ id: member, streaming: true });
  const streaming = await client().changes(active);
  assert.equal(streaming.cards[0].source.excerpt, '部分回答');
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_board_sources WHERE room_id=?').get(roomId).n, 1);
  db.prepare("UPDATE weave_team_thread_events SET payload_json=? WHERE id='first'")
    .run(JSON.stringify({ userEventId: 'question', error: true }));
  emit({ id: member });
  assert.equal((await client().open({ roomId })).cards[0].source.status, 'failed');
  event('retry', member, 3, 'agent_turn', '新的回答', { userEventId: 'question' });
  emit({ id: member });
  const retried = await client().open({ roomId });
  assert.equal(retried.cards.length, 1);
  assert.equal(retried.cards[0].id, id);
  assert.equal(retried.cards[0].x, 480);
  assert.equal(retried.cards[0].y, 300);
  assert.equal(retried.cards[0].source.excerpt, '新的回答');
  assert.deepEqual(retried.cards[0].versions.map(v => v.status), ['failed','complete']);
  emit({ id: member });
  assert.equal(await client().changes(retried), null);
});

test('dispatch and return reuse the lead question and never join private exchanges by time', async t => {
  const roomId = 'team';
  const { db, member, add, event, answer, client, emit } = setup(t, roomId);
  add('designer', roomId);
  answer('private', 1, {}, member);
  answer('goal', 2, {}, roomId);
  event('plan', roomId, 6, 'plan_proposal', '用两种方法讲解', {
    answerEventId: 'goal', nodes: [{ key: 'slide', title: '滑梯' }, { key: 'circle', title: '单位圆' }],
  });
  for (const [i, target] of [member, 'designer'].entries()) {
    const id = 'task-' + i;
    const reply = 'answer-' + i;
    db.prepare(`INSERT INTO weave_team_room_tasks
      (id,root_thread_id,plan_event_id,member_thread_id,position,status,answer_event_id,created_at,updated_at)
      VALUES (?,?, 'plan',?,?,'done',?,7,9)`).run(id, roomId, target, i, reply);
    event('request-' + i, target, 7, 'user_message', '请解释', { roomTaskId: id, roomAssignment: {} });
    event(reply, target, 8, 'agent_turn', '解释', { roomTaskId: id, userEventId: 'request-' + i });
  }
  const actual = await client().open({ roomId });
  const goal = actual.cards.find(card => card.source.eventId === 'goal');
  assert.equal(actual.cards.length, 4);
  assert.equal(actual.history.length, 2);
  assert.ok(actual.history.every(edge => edge.from === goal.id && edge.evidence === 'task'));
  assert.equal(actual.cards.filter(c => c.source.asker === '项目经理').length, 2);
  event('summary', roomId, 9, 'agent_turn', '汇总回答', { userEventId: 'goal-question', roomSummaryPlanId: 'plan' });
  emit({ id: roomId });
  const summary = await client().open({ roomId });
  assert.equal(summary.cards.length, 4);
  assert.deepEqual(summary.history, actual.history);
  assert.equal(summary.cards.find(c => c.id === goal.id).source.excerpt, '汇总回答');
  answer('ask-designer', 8, { parentAnswerEventId: 'answer-1' }, 'designer');
  emit({ id: 'designer' });
  const next = await client().open({ roomId });
  assert.equal(next.cards.at(-1).source.asker, '你');
  assert.equal(next.cards.at(-1).source.memberId, 'designer');
  assert.ok(next.history.some(edge => edge.evidence === 'parent' && edge.to === next.cards.at(-1).id));
});

test('a peer notice gets a real sender and origin across streaming updates without promoting unrelated notices', async t => {
  const { getThread, appendPeerQuestion } = require('../../electron/main/domains/team/team-thread-store.cjs');
  const roomId = 'peer-room';
  const { member, add, answer, client, event, emit, db } = setup(t, roomId);
  add('peer-designer', roomId);
  add('other-room', null);
  answer('sender', 1, { streaming: true });
  event('private-notice', 'peer-designer', 1, 'system_notice', '内部通知', {});
  const sender = getThread(member);
  const args = { targetThreadId: 'peer-designer', question: '请解释单位圆', fromThreadId: roomId };
  assert.throws(() => appendPeerQuestion(sender, 'sender', { ...args, targetThreadId: 'other-room' }), /工作空间/);
  add('legacy-sender', null);
  add('legacy-target', null);
  db.prepare("DELETE FROM weave_team_collaboration_rooms WHERE root_thread_id IN ('legacy-sender','legacy-target')").run();
  assert.throws(() => appendPeerQuestion(getThread('legacy-sender'), null, { ...args, targetThreadId: 'legacy-target' }), /工作空间/);
  assert.throws(() => appendPeerQuestion(sender, 'private-notice', args), /来源/);
  const { event: question } = appendPeerQuestion(sender, 'sender', args);
  assert.equal(question.payload.fromThreadId, member);
  const initial = await client().open({ roomId });
  const [source, peer] = initial.cards;
  assert.equal(initial.cards.length, 2);
  assert.equal(peer.source.asker, source.source.author);
  assert.equal(peer.source.question, args.question);
  assert.equal(peer.source.status, 'queued');
  assert.deepEqual(initial.history, [{ from: source.id, to: peer.id, evidence: 'parent' }]);
  db.prepare("UPDATE weave_team_thread_events SET content='继续回答' WHERE id='sender'").run();
  emit({ id: member });
  assert.deepEqual((await client().open({ roomId })).history, initial.history);
  event('peer-answer', 'peer-designer', 5, 'agent_turn', '单位圆的半径为一', { userEventId: question.id });
  emit({ id: 'peer-designer' });
  const complete = await client().open({ roomId });
  assert.equal(complete.cards.length, 2);
  assert.equal(complete.cards.find(card => card.id === peer.id).source.excerpt, '单位圆的半径为一');
  assert.deepEqual(complete.history, initial.history);
});

test('a board follow-up keeps its draft position and parent independently from frozen inputs', async t => {
  const roomId = 'branch';
  const { member, studio, answer, client, host, event, emit } = setup(t, roomId);
  answer('branch-first', 1);
  answer('chain', 2, { parentAnswerEventId: 'branch-first' });
  answer('other', 3, {}, roomId);
  const doc = await client().open({ roomId });
  const scope = { roomId, boardId: doc.boardId };
  const [first, chain, other] = doc.cards;
  const target = { roomId, recipientId: member, kind: 'message' };
  const text = '继续讲';
  for (const [i, materials] of [[], [first.source, other.source]].entries()) {
    const id = 'draft-' + i;
    const input = { ...scope, text, target, materials, followUp: { draftId: id, parentId: first.id } };
    const saved = await client().edit({ ...scope, revision: (await client().open(scope)).revision, operationId: 'new-' + i,
      cards: [{ id, kind: 'draft', x: 128, y: 900 + i * 452, parentId: first.id, text, recipientId: member,
        materials, includeHistory: materials.map(item => item.sourceId) }] });
    assert.equal(saved.cards.at(-1).recipientId, member);
    assert.deepEqual(saved.cards.at(-1).includeHistory, materials.map(item => item.sourceId));
    const preview = await client().previewFollowUp(input);
    const draft = await client().prepareHandoff({ ...input, operationId: 'prepare-' + i, previewDigest: preview.digest });
    const record = host.service.bindMessage(owner, { ...scope, recipientId: member,
      handoffId: draft.handoffId, digest: draft.digest });
    assert.equal(record().state, 'draft');
    const q = 'posted-' + i;
    studio.transaction(() => {
      record(q, text);
      event(q, member, 10 + 2*i, 'user_message', text, { boardCardId: id, boardParentId: first.id });
    });
    event('reply-' + i, member, 11 + 2*i, 'agent_turn', '明白', { userEventId: q, contextAnswerIds: [] });
    emit({ id: member });
    const sent = await client().open(scope);
    assert.equal(sent.cards.length, 4 + i);
    assert.equal(sent.cards.at(-1).id, id);
    assert.equal(sent.cards.at(-1).kind, 'source');
    assert.equal(sent.cards.at(-1).x, 128);
    assert.deepEqual(sent.history.filter(edge => edge.to === id), [
      { from: first.id, to: id, evidence: 'parent' },
      ...(i ? [{ from: other.id, to: id, evidence: 'handoff' }] : []),
    ]);
    assert.ok(sent.history.every(edge => edge.from !== chain.id));
  }
});

test('desktop projection places all turns, indexes only explicit edges and invalidates withdrawn history', async t => {
  const roomId = 'projection';
  const { db, member, answer, client, emit } = setup(t, roomId);
  answer('a', 1, { finalContent: '可见答案', thinking: '内部推理', steps: ['命令输出'] });
  answer('b', 2, { parentAnswerEventId: 'a' });
  answer('c', 3, { parentAnswerEventId: 'b', contextAnswerIds: [] });
  answer('d', 4, { streaming: true });
  answer('e', 5, { hasAnswer: false });
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_board_sources WHERE room_id=?').get(roomId).n, 0);
  const initial = await client().open({ roomId });
  assert.deepEqual(initial.cards.map(card => card.source.status), ['complete','complete','complete','running','unknown']);
  assert.equal(initial.cards[0].source.asker, '你');
  assert.equal(initial.cards[0].source.question, '问题 a');
  assert.equal(initial.cards[0].source.threadId, member);
  assert.deepEqual(initial.history, [{ from: initial.cards[0].id, to: initial.cards[1].id, evidence: 'parent' }]);
  const scope = { roomId, boardId: initial.boardId };
  const page = await client().sources(scope);
  assert.equal(page.partial, false);
  assert.equal(page.total, 5);
  assert.doesNotMatch(JSON.stringify(page), /内部推理|命令输出/);
  const source = eventId => client().sourceForEvent({ roomId, threadId: member, eventId });
  const a = await source('a');
  const content = await client().readSource({ ...scope, ref: a });
  assert.deepEqual(content.blocks.map(block => block.text), ['问题 a', '可见答案']);
  const incoming = async ref => client().neighbors({ ...scope, ref, direction: 'in' });
  assert.equal((await incoming(await source('b'))).items[0].source.sourceId, a.sourceId);
  assert.equal((await incoming(await source('c'))).total, 0);
  await assert.rejects(client().sourceForEvent({ roomId, threadId: roomId, eventId: 'a' }), { code: 'invalidated' });
  emit({ id: member });
  assert.equal((await client().open({ roomId })).sourceRevision, initial.sourceRevision);
  answer('f', 6, { contextAnswerIds: ['a', 'c'] });
  emit({ id: member });
  assert.equal((await incoming(await source('f'))).total, 2);
  db.prepare("DELETE FROM weave_team_thread_events WHERE id='a'").run();
  emit({ id: member });
  await assert.rejects(client().readSource({ ...scope, ref: a }), { code: 'invalidated' });
  db.prepare('DELETE FROM weave_team_collaboration_rooms WHERE root_thread_id=?').run(roomId);
  emit({ id: roomId, deleted: true });
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_board_sources WHERE room_id=?').get(roomId).n, 0);
  await assert.rejects(client().open({ roomId }), { code: 'scope' });
});

test('a message receipt commits with the selected room, recipient, text and message ID exactly once', async t => {
  const roomId = 'receipt';
  const { member, studio, answer, client, host, emit } = setup(t, roomId);
  answer('receipt-answer', 1);
  const { boardId } = await client().open({ roomId });
  const ref = await client().sourceForEvent({ roomId, threadId: member, eventId: 'receipt-answer' });
  const input = { roomId, boardId, operationId: 'send', materials: [ref],
    target: { roomId, recipientId: roomId, kind: 'message' }, text: '请核对' };
  await assert.rejects(client().prepareHandoff({ ...input, target: { ...input.target, recipientId: 'projection' } }),
    { code: 'forbidden' });
  const draft = await client().prepareHandoff(input);
  const binding = { boardId, roomId, handoffId: draft.handoffId, digest: draft.digest, recipientId: roomId };
  const commit = (id, text, recipientId = roomId) => studio.transaction(() =>
    host.service.bindMessage(owner, { ...binding, recipientId })(id, text));
  const resolve = () => client().resolveHandoff(binding);
  const content = draft.items[0].text;
  assert.throws(() => commit('wrong', content, member), { code: 'conflict' });
  assert.throws(() => commit('wrong', '另一条无关消息'), { code: 'conflict' });
  assert.equal((await resolve()).state, 'draft');
  commit('recipient-question', '追加说明\n' + content);
  assert.throws(() => commit('duplicate', content), { code: 'conflict' });
  assert.deepEqual((await resolve()).receipt, { messageId: 'recipient-question' });
  answer('recipient', 2, {}, roomId);
  emit({ id: roomId });
  const reply = await client().sourceForEvent({ roomId, threadId: roomId, eventId: 'recipient' });
  const links = await client().neighbors({ roomId, boardId, ref: reply, direction: 'in' });
  assert.equal(links.total, 1);
  assert.equal(links.items[0].source.sourceId, ref.sourceId);
  assert.equal(links.items[0].relation, '画板交接');
});
