import test from 'node:test';
import assert from 'node:assert/strict';
import { branchLineageForEvent, contextMessage, projectRounds, replyTarget, roundContext } from '../../web/src/features/team/thread-rounds.ts';
import { layoutRoundTree } from '../../web/src/features/team/round-layout.ts';

function round(i, parent, streaming = false) {
  const parentAnswerEventId = parent ? 'a' + parent : null;
  return [
    { id: 'q' + i, kind: 'user_message', payload: { parentAnswerEventId }, content: 'question' },
    { id: 'a' + i, kind: 'agent_turn', payload: { userEventId: 'q' + i, parentAnswerEventId, streaming },
      content: 'answer', resolved: !streaming },
  ];
}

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

test('asymmetric branches, unrelated roots and a growing parent never overlap in either orientation', () => {
  const rounds = [round(1),round(2,1),round(3,1),round(4,2),round(5,3),round(6,3),round(7)].flat();
  const tree = projectRounds(rounds);
  for (const direction of ['down','right']) {
    for (const h of [105,900,2400]) {
      const diagram = layoutRoundTree(tree.rounds, new Map([['q1',h],['q2',201],['q3',627],['q6',311]]), 500, direction);
      assert.equal(diagram.links.length, 5);
      assert.equal(diagram.links.find(e => e.to === 'q6').from, 'q3');
      const nodes = [...diagram.positions.values()];
      for (const [index, box] of nodes.entries()) {
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= diagram.width && box.y + box.height <= diagram.height);
        for (const b of nodes.slice(index + 1)) assert.ok(box.x + box.width < b.x || b.x + b.width < box.x ||
          box.y + box.height < b.y || b.y + b.height < box.y);
      }
    }
  }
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
