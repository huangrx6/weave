const assert = require('node:assert/strict');
const test = require('node:test');
const { nativeThread } = require('./helpers/team-thread-runtime.cjs');

test('a live thread steer is admitted once, respects a memory opt-out and stays off sibling turns', { timeout: 20000 }, async t => {
  const { cwd, models, team } = await nativeThread(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const requests = [];
  const fetch = async (url, init) => {
    requests.push(JSON.stringify((await new Request(url, init).json()).messages));
    if (requests.length === 1) {
      started.resolve();
      await release.promise;
    }
    const chunk = { choices: [{ index: 0, delta: { content: 'ANSWER_' + requests.length }, finish_reason: 'stop' }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  };
  const stream = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (model, input, options) =>
    stream(model, input, { ...options, apiKey: 'test-key', fetch }));
  const { id } = await team.createAndStartThread(cwd, {
    title: 'INITIAL', isolation: 'workspace', engineId: 'pi-studio',
  });
  const { teamMemory } = require('../../electron/main/domains/team/team-memory.cjs');
  teamMemory({ threadId: id, action: 'save', text: '启动时参考 MEMORY_MARKER' });
  team.sendThreadMessage(id, { content: 'INITIAL 启动' });
  await started.promise;
  const answer = team.listThreadEvents(id).find(e => e.kind === 'agent_turn');
  const note = { content: 'EXTRA_CONSTRAINT', requestId: 'live-steer', steerAnswerEventId: answer.id, skipProjectMemory: true };
  try {
    assert.throws(() => team.sendThreadMessage(id, { ...note, steerAnswerEventId: 'unrelated' }), /已暂停或结束/);
    const accepted = await team.sendThreadMessage(id, note);
    assert.equal(accepted.mode, 'steered');
    assert.equal(accepted.event.payload.skipProjectMemory, true);
    assert.equal(accepted.event.payload.steeredIntoAnswerEventId, answer.id);
    assert.equal((await team.sendThreadMessage(id, note)).event.id, accepted.event.id);
  } finally {
    release.resolve();
  }
  await team.waitForTeamExecutionsForTest();
  assert.match(requests[0], /MEMORY_MARKER/);
  assert.match(requests[1] || '', /EXTRA_CONSTRAINT/);
  assert.doesNotMatch(requests[1], /MEMORY_MARKER/);
  const events = team.listThreadEvents(id);
  assert.equal(events.filter(e => e.kind === 'agent_turn').length, 1);
  assert.equal(events.filter(e => e.kind === 'user_message').length, 2);
  assert.equal(events.find(e => e.id === answer.id).content, 'ANSWER_2');
  assert.throws(() => team.sendThreadMessage(id, { ...note, requestId: 'late' }), /已暂停或结束/);
  await team.sendThreadMessage(id, { content: 'CONTINUE 启动' });
  await team.waitForTeamExecutionsForTest();
  assert.match(requests[2], /MEMORY_MARKER/);
  const next = team.listThreadEvents(id).filter(e => e.kind === 'agent_turn').at(-1);
  assert.equal(next.payload.parentAnswerEventId, answer.id);
  assert.equal(next.payload.userEventIds, undefined);
  await team.sendThreadMessage(id, {
    content: 'FORK', requestId: 'after-steer',
    from: { roundId: answer.payload.userEventId, answerEventId: answer.id },
  });
  await team.waitForTeamExecutionsForTest();
  assert.match(requests.at(-1), /EXTRA_CONSTRAINT/);
  assert.match(requests.at(-1), /ANSWER_2/);
  assert.doesNotMatch(requests.at(-1), /CONTINUE/);
  assert.doesNotMatch(requests.at(-1), /MEMORY_MARKER/);
});
