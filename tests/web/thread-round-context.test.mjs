import test from 'node:test';
import assert from 'node:assert/strict';
import { boardContinuation, branchLineageForEvent, contextMessage, projectRounds, replyTarget, roundContext } from '../../web/src/features/team/thread-rounds.ts';

function round(i, parent, streaming = false) {
  const parentAnswerEventId = parent ? 'a' + parent : null;
  return [
    { id: 'q' + i, kind: 'user_message', payload: { parentAnswerEventId }, content: 'question' },
    { id: 'a' + i, kind: 'agent_turn', payload: { userEventId: 'q' + i, parentAnswerEventId, streaming },
      content: 'answer', resolved: !streaming },
  ];
}

test('a board follow-up links only to a non-adjacent question of the same thread without changing history', () => {
  const events = [...round(1), ...round(2, 1), ...round(3)].map(e => ({ ...e, threadId: 'member' }));
  const question = events[4];
  Object.assign(question.payload, { boardParentAnswerId: 'a1', contextAnswerIds: [] });
  const transcript = projectRounds(events);
  assert.deepEqual(boardContinuation(transcript, question), { id: 'q1', number: 1 });
  assert.deepEqual(transcript.byId.get('q3').contextAnswerIds, []);
  for (const id of ['a2', 'deleted', 'a3']) {
    question.payload.boardParentAnswerId = id;
    assert.equal(boardContinuation(transcript, question), undefined);
  }
  question.payload.boardParentAnswerId = 'a1';
  assert.equal(boardContinuation(transcript, { ...question, threadId: 'other' }), undefined);
});

test('manual context and empty history never send a steer or an unselected branch anchor', () => {
  const tree = projectRounds([...round(1), ...round(2, 1), ...round(3, 1, true)]);
  const live = replyTarget(tree, 'a3', true);
  const branch = replyTarget(tree, 'q2', true);
  const context = roundContext(tree, 'a3', null);
  assert.deepEqual(context.ids, ['a1', 'a3']);
  assert.deepEqual(contextMessage(context, live), { steerAnswerEventId: 'a3' });
  assert.deepEqual(contextMessage(roundContext(tree, 'a3', ['a3','a2']), live), { contextAnswerIds: ['a2','a3'] });
  assert.deepEqual(contextMessage(roundContext(tree, 'q2', []), branch), { contextAnswerIds: [] });
  assert.deepEqual(contextMessage(roundContext(tree, 'q2', ['a2']), branch), {
    contextAnswerIds: ['a2'], from: { roundId: 'q2', answerEventId: 'a2' },
  });
  assert.throws(() => contextMessage(roundContext(tree, '', ['deleted']), branch));
});

test('the manual limit does not turn a long native branch into a partial replay', () => {
  const tree = projectRounds(Array.from({length: 30}, (_, i) => round(i+1, i)).flat());
  const full = roundContext(tree, 'q30', null);
  assert.equal(full.ids.length, 30);
  assert.deepEqual(contextMessage(full, replyTarget(tree, '', false)), {});
  assert.throws(() => contextMessage(roundContext(tree, 'q30', full.ids), replyTarget(tree, 'q30', false)));
});

test('following up on a custom selection preserves omissions and cross-branch history', () => {
  const custom = round(5, 3);
  custom[0].payload.contextAnswerIds = ['a1', 'a3', 'a4'];
  const view = projectRounds([...round(1), ...round(2, 1), ...round(3, 2), ...round(4, 1),
    ...custom, ...round(6, 5)]);
  assert.deepEqual(roundContext(view, 'a6', null).ids, ['a1', 'a3', 'a4', 'a5', 'a6']);
  assert.deepEqual(branchLineageForEvent(view, 'a6').lineageRounds.map(r => r.id), ['q1','q3','q4','q5','q6']);
  assert.equal(view.byId.get('a5').parentId, 'q3');
  custom[1].payload.contextAnswerIds = [];
  const reset = projectRounds(view.rounds.flatMap(r => r.events));
  assert.deepEqual(roundContext(reset, 'a6', null).ids, ['a5', 'a6']);
});

test('an unavailable selection cannot silently send to a remaining active sibling', () => {
  const stopped = round(3, 1);
  stopped[1].payload.stopped = true;
  const view = projectRounds([...round(1), ...round(2, 1, true), ...stopped]);
  for (const [id, running] of [['a3', true], ['deleted', true], ['a2', false]]) {
    const reply = replyTarget(view, id, running);
    assert.equal(reply.steer, undefined);
    assert.equal(reply.needsSelection, true);
    assert.throws(() => contextMessage(roundContext(view, id, null), reply));
    assert.deepEqual(contextMessage(roundContext(view, id, []), reply), { contextAnswerIds: [] });
  }
});
