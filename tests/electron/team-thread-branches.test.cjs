const assert = require('node:assert/strict');
const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const test = require('node:test');
const { fixture, nativeThread } = require('./helpers/team-thread-runtime.cjs');

test('native thread branching forks the selected settled answer and keeps the old path intact', { timeout: 20000 }, async t => {
  const { cwd, db, models, team, chat, context, harness, providerId, modelId } = await nativeThread(t);
  const { conversationOwner, threadBinding } = require('../../electron/main/core/conversation-owner.cjs');
  const issuingAnswers = [];
  const requests = [];
  const fetch = async (url, init) => {
    const { messages } = await new Request(url, init).json();
    const session = db.listConversations().find(row => threadBinding(row.id)?.answerEventId);
    issuingAnswers.push(session && threadBinding(session.id).answerEventId);
    requests.push(JSON.stringify(messages));
    const content = ['ANSWER_A', 'SIBLING_B', 'ANSWER_C', 'DESCENDANT_D', 'SIBLING_E', 'FRESH_F', 'CONTINUED_G'][requests.length - 1];
    const chunk = { choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  };
  const stream = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (model, input, options) => (
    stream(model, input, { ...options, apiKey: 'test-key', fetch })
  ));

  const secondary = t.mock.method(models, 'completeSimple', async () => {
    throw new Error('Unexpected secondary request');
  });

  const { id } = await team.createAndStartThread(cwd, {
    prompt: 'QUESTION_A', isolation: 'workspace', engineId: 'pi-studio',
  });
  async function reply() {
    await team.waitForTeamExecutionsForTest();
    const answer = team.listThreadEvents(id).filter(e => e.kind === 'agent_turn').at(-1);
    assert.equal(answer.payload.continuation, 'exact', answer.content);
    assert.ok(answer.payload.userEventId);
    return { roundId: answer.payload.userEventId, answerEventId: answer.id };
  }
  const a = await reply();
  assert.equal(team.getThreadEvent(a.answerEventId).payload.model, providerId + '/' + modelId);
  const original = team.getThread(id).durableConversationId;
  assert.equal(issuingAnswers[0], a.answerEventId);
  assert.equal(threadBinding(original).answerEventId, undefined);
  assert.equal(conversationOwner(db.getConversation(original).id).key, 'thread:' + id);
  team.sendThreadMessage(id, { content: 'QUESTION_B' });
  const b = await reply();
  assert.equal(team.getThreadEvent(b.answerEventId).payload.parentAnswerEventId, a.answerEventId);
  // v52 events can still recover their exact source by Durable request id.
  db.db.prepare("UPDATE weave_team_thread_events SET payload_json = json_remove(payload_json, '$.userEventId', '$.continuation') WHERE id = ?").run(a.answerEventId);
  assert.equal(team.listThreadEvents(id).find(e => e.id === a.answerEventId).payload.continuation, 'exact');
  const branch = { from: a, requestId: 'branch-c', content: 'QUESTION_C', focus: '角度弧线' };
  team.setSubagentActiveCounterForTest(() => 32);
  const message = team.sendThreadMessage(id, branch);
  assert.equal(team.getThread(id).displayState, 'pending');
  assert.throws(() => team.sendThreadMessage(id, { content: 'clobber queued fork' }), /等待/);
  assert.equal(team.sendThreadMessage(id, branch).event.id, message.event.id);
  assert.throws(() => team.sendThreadMessage(id, { ...branch, requestId: 'concurrent' }), /等待/);
  assert.throws(() => team.sendThreadMessage(id, { ...branch, content: 'changed' }), /其他消息/);
  team.setSubagentActiveCounterForTest(null);
  await team.pumpThreadQueue();
  const c = await reply();
  assert.equal(team.getThreadEvent(c.answerEventId).payload.parentAnswerEventId, a.answerEventId);
  const fork = team.getThread(id).durableConversationId;
  assert.notEqual(fork, original);
  assert.equal(db.getConversation(fork).archived, true);
  assert.equal(issuingAnswers[2], c.answerEventId);
  assert.equal(conversationOwner(fork).key, 'thread:' + id);
  assert.equal(conversationOwner(original), undefined);
  assert.match(requests[2], /ANSWER_A/);
  assert.match(requests[2], /角度弧线/);
  assert.doesNotMatch(requests[2], /SIBLING_B|QUESTION_B/);
  assert.match(requests[2], /QUESTION_C/);
  const oldSession = await harness.conversation(Number(db.getConversation(original).id), context);
  const oldHistory = JSON.stringify((await oldSession.context(context)).messages);
  assert.match(oldHistory, /SIBLING_B/);
  assert.doesNotMatch(oldHistory, /QUESTION_C/);

  team.sendThreadMessage(id, { content: 'QUESTION_D' });
  const d = await reply();
  assert.equal(team.getThreadEvent(d.answerEventId).payload.parentAnswerEventId, c.answerEventId);
  assert.match(requests[3], /ANSWER_C/);
  assert.doesNotMatch(requests[3], /SIBLING_B|QUESTION_B/);
  assert.equal(team.getThread(id).durableConversationId, fork);
  // An interrupted first attempt must not reuse the current branch on retry.
  const forkCall = t.mock.method(chat, 'forkManagedAnswer', async () => { throw new Error('fork interrupted'); });
  team.sendThreadMessage(id, { from: b, requestId: 'branch-e', content: 'QUESTION_E' });
  await team.waitForTeamExecutionsForTest();
  const failed = team.listThreadEvents(id).at(-1);
  assert.equal(failed.payload.error, true);
  assert.equal(failed.payload.continuation, 'blocked');
  assert.equal(requests.length, 4);
  forkCall.mock.restore();
  team.dispatchThread(id);
  const e = await reply();
  assert.equal(e.roundId, failed.payload.userEventId);
  assert.notEqual(e.answerEventId, failed.id);
  assert.match(requests[4], /SIBLING_B/);
  assert.doesNotMatch(requests[4], /ANSWER_C|DESCENDANT_D|QUESTION_C|QUESTION_D/);
  assert.equal(team.sendThreadMessage(id, branch).event.id, message.event.id);
  assert.equal(team.listThreadEvents(id).filter(e => e.kind === 'user_message').length, 5);
  assert.equal(requests.length, 5);

  team.sendThreadMessage(id, { content: 'NEW_QUESTION_F', requestId: 'native-reset', contextAnswerIds: [] });
  const f = await reply();
  // Existing databases may still point to a sibling that settled last.
  team.updateThread(id, { durableConversationId: original, engineSessionId: original });
  team.sendThreadMessage(id, { content: 'NEXT_QUESTION_G' });
  const g = await reply();
  assert.equal(team.getThreadEvent(g.answerEventId).payload.parentAnswerEventId, f.answerEventId);
  assert.notEqual(team.getThread(id).durableConversationId, original);
  assert.match(requests[6], /NEW_QUESTION_F[\s\S]*FRESH_F[\s\S]*NEXT_QUESTION_G/);
  assert.doesNotMatch(requests[6], /ANSWER_A|QUESTION_A|SIBLING_B|SIBLING_E/);
  assert.equal(secondary.mock.callCount(), 0);
  assert.ok(requests.every(body => !/:::card|:::board/.test(body)), 'No drawing protocol enters execution');
});

test('external CLI engines support unified isolated branching, custom context subsets, zero-history turns, and explicit quotes', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  t.after(async () => {
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  const calls = [];
  team.setThreadExecutorForTest(async ({ prompt, task }) => {
    calls.push({ prompt, resetSession: Boolean(task.resetSession), engineSessionId: task.engineSessionId });
    return {
      status: 'completed',
      summary: 'full original reply ' + calls.length,
      engineSessionId: 'cli-sess-' + calls.length,
    };
  });
  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'original prompt' });
  await team.waitForTeamExecutionsForTest();
  const [question, answer] = team.listThreadEvents(id);
  assert.equal(answer.payload.continuation, 'branch');
  const anchor = { roundId: question.id, answerEventId: answer.id };
  const input = { requestId: 'quote-a', content: 'discuss' };
  assert.throws(() => team.sendThreadMessage(id, { ...input, quoted: { ...anchor, roundId: answer.id } }), /不匹配/);
  assert.throws(() => team.sendThreadMessage(id, { ...input, from: anchor, quoted: anchor }), /选择/);
  const other = team.createThread(cwd, { title: 'different thread' });
  assert.throws(() => team.sendThreadMessage(other.id, { ...input, quoted: anchor }), /当前线程/);
  assert.equal(team.listThreadEvents(id).length, 2);

  // Round 2 on main path
  team.sendThreadMessage(id, { content: 'ARCH_ONLY_QUESTION' });
  await team.waitForTeamExecutionsForTest();
  const second = team.listThreadEvents(id).at(-1);

  // Gate still blocks messages with explicit context
  const gate = team.postThreadEscalation(id, { question: 'pick a path' });
  assert.throws(() => team.sendThreadMessage(id, { ...input, quoted: anchor }), /确认/);
  team.updateThreadEvent(gate.id, { resolved: true });

  // Explicit quote still works
  const result = team.sendThreadMessage(id, { ...input, quoted: anchor });
  assert.equal(result.event.payload.parentAnswerEventId, second.id);
  assert.deepEqual(result.event.payload.quoted, anchor);
  await team.waitForTeamExecutionsForTest();
  assert.match(calls[2].prompt, /引用原文[\s\S]*original prompt[\s\S]*full original reply 1/);
  assert.equal(team.listThreadEvents(id).at(-1).payload.userEventId, result.event.id);
  const third = team.listThreadEvents(id).at(-1);

  // Unified isolated branch from Round 1: must reset CLI session and EXCLUDE Round 2 (ARCH_ONLY_QUESTION)
  const branched = team.sendThreadMessage(id, { requestId: 'branch-r1', from: anchor, content: 'branch off round 1' });
  assert.equal(branched.event.payload.parentAnswerEventId, answer.id);
  await team.waitForTeamExecutionsForTest();
  const branchCall = calls.at(-1);
  assert.equal(branchCall.resetSession, true);
  assert.equal(branchCall.engineSessionId, '');
  assert.match(branchCall.prompt, /original prompt[\s\S]*full original reply 1/);
  assert.doesNotMatch(branchCall.prompt, /ARCH_ONLY_QUESTION|full original reply 2/);

  // Custom non-contiguous context: select Round 1 + Round 3, strictly excluding Round 2
  team.sendThreadMessage(id, {
    requestId: 'custom-1-3',
    contextAnswerIds: [answer.id, third.id],
    content: 'combine 1 and 3 only',
  });
  await team.waitForTeamExecutionsForTest();
  const customCall = calls.at(-1);
  assert.equal(customCall.resetSession, true);
  assert.match(customCall.prompt, /original prompt/);
  assert.match(customCall.prompt, /full original reply 3/);
  assert.doesNotMatch(customCall.prompt, /ARCH_ONLY_QUESTION|full original reply 2/);

  // A custom history is a boundary, not an invitation to expand the last
  // selected turn back through its structural parent.
  const custom = team.listThreadEvents(id).at(-1);
  team.sendThreadMessage(id, { content: 'continue selected history' });
  await team.waitForTeamExecutionsForTest();
  assert.match(calls.at(-1).prompt, /full original reply 1[\s\S]*full original reply 3[\s\S]*combine 1 and 3 only/);
  assert.doesNotMatch(calls.at(-1).prompt, /ARCH_ONLY_QUESTION|full original reply 2/);
  team.sendThreadMessage(id, {
    requestId: 'branch-custom', content: 'branch from selection',
    from: { roundId: custom.payload.userEventId, answerEventId: custom.id },
  });
  await team.waitForTeamExecutionsForTest();
  assert.match(calls.at(-1).prompt, /full original reply 1[\s\S]*full original reply 3[\s\S]*combine 1 and 3 only/);
  assert.doesNotMatch(calls.at(-1).prompt, /ARCH_ONLY_QUESTION|full original reply 2|continue selected history/);

  // Excluding the first turn must also omit the title derived from its prompt.
  team.sendThreadMessage(id, { requestId: 'just-second', contextAnswerIds: [second.id], content: 'only second' });
  await team.waitForTeamExecutionsForTest();
  assert.match(calls.at(-1).prompt, /ARCH_ONLY_QUESTION/);
  assert.doesNotMatch(calls.at(-1).prompt, /original prompt|full original reply 1/);

  // Zero-history pure prompt: contextAnswerIds = [] excludes ALL prior turns AND thread.description
  const zeroMsg = team.sendThreadMessage(id, {
    requestId: 'zero-ctx',
    contextAnswerIds: [],
    content: 'brand new isolated question',
  });
  assert.equal(zeroMsg.event.payload.parentAnswerEventId, null);
  await team.waitForTeamExecutionsForTest();
  const zeroCall = calls.at(-1);
  assert.equal(zeroCall.resetSession, true);
  assert.equal(zeroCall.engineSessionId, '');
  assert.match(zeroCall.prompt, /纯净无历史提问/);
  assert.match(zeroCall.prompt, /brand new isolated question/);
  assert.doesNotMatch(zeroCall.prompt, /original prompt|ARCH_ONLY_QUESTION|full original reply/);

  // Idempotent duplicate request survives DB close/reopen
  closeStudioDatabase();
  assert.equal(team.sendThreadMessage(id, { ...input, quoted: anchor }).event.id, result.event.id);
  assert.equal(calls.length, 9);
});

test('default follow-up stays on the newest zero-history branch when its older sibling finishes last', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const release = Promise.withResolvers();
  const calls = [];
  t.after(async () => {
    release.resolve();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  team.setThreadExecutorForTest(async ({ prompt, task }) => {
    calls.push({ prompt, session: task.engineSessionId });
    if (prompt.includes('FIRST_PRIVATE_GOAL') && calls.length <= 2) {
      await release.promise;
      return { status: 'completed', summary: 'OLD_BRANCH_RESULT', engineSessionId: 'older-cli' };
    }
    return { status: 'completed', summary: 'NEW_BRANCH_RESULT', engineSessionId: 'newer-cli' };
  });
  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'FIRST_PRIVATE_GOAL' });
  team.sendThreadMessage(id, { content: 'FRESH_START', requestId: 'newest', contextAnswerIds: [] });
  const newest = team.listThreadEvents(id).filter(event => event.kind === 'agent_turn').at(-1);
  for (let i = 0; i < 100 && !team.getThreadEvent(newest.id).resolved; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(team.getThreadEvent(newest.id).content, 'NEW_BRANCH_RESULT');
  assert.equal(team.getThread(id).displayState, 'running');
  release.resolve();
  await team.waitForTeamExecutionsForTest();
  assert.equal(team.getThread(id).engineSessionId, 'newer-cli');
  const follow = team.sendThreadMessage(id, { content: 'CONTINUE_NEWEST' });
  assert.equal(follow.event.payload.parentAnswerEventId, newest.id);
  await team.waitForTeamExecutionsForTest();
  assert.equal(calls.at(-1).session, 'newer-cli');
  assert.match(calls.at(-1).prompt, /FRESH_START[\s\S]*NEW_BRANCH_RESULT[\s\S]*CONTINUE_NEWEST/);
  assert.doesNotMatch(calls.at(-1).prompt, /FIRST_PRIVATE_GOAL|OLD_BRANCH_RESULT/);
});

test('a failed independent turn cannot inherit the preceding CLI session on follow-up or retry', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const calls = [];
  t.after(async () => {
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  team.setThreadExecutorForTest(async ({ prompt, task }) => {
    calls.push({ prompt, session: task.engineSessionId, reset: task.resetSession });
    if (calls.length === 2) throw new Error('independent engine unavailable');
    return { status: 'completed', summary: 'done', engineSessionId: 'cli-' + calls.length };
  });
  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'EARLIER_GOAL' });
  await team.waitForTeamExecutionsForTest();
  const fresh = team.sendThreadMessage(id, { content: 'FRESH_ONLY', requestId: 'fresh-error', contextAnswerIds: [] });
  await team.waitForTeamExecutionsForTest();
  const failed = team.listThreadEvents(id).at(-1);
  assert.equal(failed.payload.error, true);

  team.sendThreadMessage(id, { content: 'CONTINUE_AFTER_ERROR' });
  await team.waitForTeamExecutionsForTest();
  assert.equal(calls[2].session, '');
  assert.equal(calls[2].reset, true);
  assert.match(calls[2].prompt, /FRESH_ONLY[\s\S]*CONTINUE_AFTER_ERROR/);
  assert.doesNotMatch(calls[2].prompt, /EARLIER_GOAL/);

  team.dispatchThread(id, { userEventId: fresh.event.id });
  await team.waitForTeamExecutionsForTest();
  assert.equal(calls[3].session, '');
  assert.match(calls[3].prompt, /FRESH_ONLY/);
  assert.doesNotMatch(calls[3].prompt, /EARLIER_GOAL|CONTINUE_AFTER_ERROR/);
});

test('deleting a thread round cascade-deletes its downstream subtree and preserves thread usage statistics', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  t.after(async () => {
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  let count = 0;
  team.setThreadExecutorForTest(async () => ({
    status: 'completed',
    summary: 'reply-' + (++count),
    tokens: 500,
    costUsd: 0.01,
  }));
  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'q1' });
  await team.waitForTeamExecutionsForTest();
  const a1 = team.listThreadEvents(id).find(e => e.kind === 'agent_turn');

  team.sendThreadMessage(id, { content: 'q2' });
  await team.waitForTeamExecutionsForTest();
  const eventsAfter2 = team.listThreadEvents(id);
  const q2 = eventsAfter2.filter(e => e.kind === 'user_message').at(-1);
  const a2 = eventsAfter2.filter(e => e.kind === 'agent_turn').at(-1);

  team.sendThreadMessage(id, { content: 'q3' });
  await team.waitForTeamExecutionsForTest();
  const eventsAfter3 = team.listThreadEvents(id);
  const q3 = eventsAfter3.filter(e => e.kind === 'user_message').at(-1);
  const a3Before = eventsAfter3.filter(e => e.kind === 'agent_turn').at(-1);
  assert.equal(a3Before.payload.parentAnswerEventId, a2.id);

  const threadBefore = team.getThread(id);
  assert.equal(threadBefore.totalTokens, 1500);
  assert.equal(threadBefore.totalCostUsd, 0.03);

  // Delete middle round (q2 + a2) -> cascade-deletes descendant q3 + a3 as well!
  const deleted = team.deleteThreadRound(id, { roundId: q2.id, answerEventId: a2.id });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.deletedCount, 2);
  assert.equal(deleted.descendantCount, 1);
  assert.ok(deleted.deletedEventIds.includes(q2.id));
  assert.ok(deleted.deletedEventIds.includes(a2.id));
  assert.ok(deleted.deletedEventIds.includes(q3.id));
  assert.ok(deleted.deletedEventIds.includes(a3Before.id));

  // Only ancestor round (q1 + a1) remains, and usage totals are 100% preserved!
  const remaining = team.listThreadEvents(id);
  assert.equal(remaining.some(e => [q2.id, a2.id, q3.id, a3Before.id].includes(e.id)), false);
  assert.equal(remaining.some(e => e.id === a1.id), true);
  const threadAfter = team.getThread(id);
  assert.equal(threadAfter.totalTokens, 1500);
  assert.equal(threadAfter.totalCostUsd, 0.03);
});

test('queued steering retains every user event on its single answer and never steals the running answer', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const release = Promise.withResolvers();
  const prompts = [];
  const displayed = [];
  t.after(async () => {
    release.resolve();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  team.setThreadExecutorForTest(async ({ prompt, task }) => {
    prompts.push(prompt);
    displayed.push(task.displayText);
    await release.promise;
    return { status: 'completed', summary: 'response' };
  });
  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'first' });
  const [initial, running] = team.listThreadEvents(id);
  const one = team.sendThreadMessage(id, { content: 'steer A', requestId: 'fallback', steerAnswerEventId: running.id });
  assert.equal(one.mode, 'queued_steer');
  assert.equal(one.event.payload.queuedAfterAnswerEventId, running.id);
  const two = team.sendThreadMessage(id, { content: 'steer B' });
  release.resolve();
  await team.waitForTeamExecutionsForTest();
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0], /steer A|steer B/);
  assert.match(prompts[1], /steer A[\s\S]*steer B/);
  assert.deepEqual(displayed, ['first', 'steer A\n\nsteer B']);
  assert.deepEqual(prompts[1].match(/steer [AB]/g), ['steer A', 'steer B']);
  const [a, b] = team.listThreadEvents(id).filter(event => event.kind === 'agent_turn');
  assert.equal(a.id, running.id);
  assert.equal(a.payload.userEventId, initial.id);
  assert.deepEqual(b.payload.userEventIds, [one.event.id, two.event.id]);
  assert.equal(b.payload.userEventId, two.event.id);
  assert.equal(b.payload.parentAnswerEventId, a.id);
});

test('independent thread branches run concurrently and stopping one branch never stops its sibling', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const gates = new Map();
  const seenPrompts = [];
  const extras = [];
  t.after(async () => {
    for (const g of gates.values()) g.resolve();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });

  const permissions = new Map();
  team.setThreadExecutorForTest(async ({ prompt, signal, onSteerReady, onPermissionRequest }) => {
    seenPrompts.push(prompt);
    const label = prompt.includes('BRANCH_X') ? 'X' : prompt.includes('BRANCH_Y') ? 'Y' : 'ROOT';
    if (label === 'ROOT') {
      return { status: 'completed', summary: 'ROOT_REPLY', tokens: 100, costUsd: 0.001 };
    }
    const gate = Promise.withResolvers();
    gates.set(label, gate);
    permissions.set(label, onPermissionRequest);
    if (label === 'X') onSteerReady(({ text, images }) => extras.push({ label, text, images }));
    const onAbort = () => gate.resolve();
    signal.addEventListener('abort', onAbort, { once: true });
    await gate.promise;
    signal.removeEventListener('abort', onAbort);
    if (signal.aborted) {
      return { status: 'stopped', summary: '' };
    }
    return { status: 'completed', summary: `DONE_${label}`, tokens: 200, costUsd: 0.002 };
  });

  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'ROOT_Q' });
  await team.waitForTeamExecutionsForTest();
  const rootQ = team.listThreadEvents(id).find(e => e.kind === 'user_message');
  const rootA = team.listThreadEvents(id).find(e => e.kind === 'agent_turn');

  // Launch Branch X from rootA while nothing is running.
  team.sendThreadMessage(id, {
    content: 'BRANCH_X',
    from: { roundId: rootQ.id, answerEventId: rootA.id },
    requestId: 'req-x',
  });
  // Immediately launch independent Branch Y (zero-context) while Branch X is STILL running!
  team.sendThreadMessage(id, {
    content: 'BRANCH_Y',
    contextAnswerIds: [],
    requestId: 'req-y',
  });

  for (let i = 0; i < 60 && (!gates.has('X') || !gates.has('Y')); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(gates.has('X') && gates.has('Y'), 'both independent branches should execute concurrently');

  const turnsDuring = team.listThreadEvents(id).filter(e => e.kind === 'agent_turn');
  const turnX = turnsDuring.find(e => e.payload.parentAnswerEventId === rootA.id && e.payload.streaming);
  const turnY = turnsDuring.find(e => e.payload.parentAnswerEventId === null && e.payload.streaming);
  assert.ok(turnX && turnY && turnX.id !== turnY.id);

  const image = require('node:fs').readFileSync(require.resolve('../../assets/icon.png'), 'base64');
  const { readEventImages } = require('../../electron/main/domains/team/team-thread-images.cjs');
  const note = { content: 'for X', requestId: 'x-extra', steerAnswerEventId: turnX.id };
  assert.throws(() => team.sendThreadMessage(id, { ...note, images: [{ dataUrl: 'invalid' }] }), /PNG/);
  assert.equal(extras.length, 0);
  const accepted = await team.sendThreadMessage(id, {
    ...note, images: [{ dataUrl: 'data:image/png;base64,' + image, alt: '应用图标' }],
  });
  assert.deepEqual(extras, [{ label: 'X', text: 'for X',
    images: [{ type: 'image', data: image, mimeType: 'image/png', name: '应用图标' }],
  }]);
  assert.deepEqual(readEventImages(accepted.event.id), extras[0].images);
  assert.equal(accepted.event.payload.imageAssets[0].ownerEventId, accepted.event.id);
  assert.throws(() => team.sendThreadMessage(id, {
    content: 'for Y', requestId: 'y-extra', steerAnswerEventId: turnY.id,
  }), /暂时无法接收插话/);
  assert.ok(!team.listThreadEvents(id).some(event => event.content === 'for Y'));

  // A late permission request belongs to X even after Y has started.
  const waitingX = permissions.get('X')({ title: 'Confirm X' });
  const permissionX = team.listThreadEvents(id).find(ev => ev.kind === 'permission_request');
  assert.equal(permissionX.payload.answerEventId, turnX.id);
  assert.equal(permissionX.turnNo, turnX.turnNo);
  assert.throws(() => team.deleteThreadRound(id, { answerEventId: turnX.id }), /停止/);
  assert.throws(() => team.postThreadEscalation(id, { question: 'Unscoped' }), /所属的分支/);

  // Stop ONLY Branch X; Branch Y must stay running!
  await team.stopThread(id, { answerEventId: turnX.id });
  assert.equal((await waitingX).allowed, false);
  assert.equal(team.getThreadEvent(permissionX.id).resolved, true);
  assert.equal(team.getThreadEvent(turnX.id).payload.stopped, true);
  assert.equal(team.getThreadEvent(turnY.id).payload.streaming, true);
  assert.equal(team.getThread(id).displayState, 'running');

  const waitingY = permissions.get('Y')({ title: 'Confirm Y' });
  const permissionY = team.listThreadEvents(id).find(ev => ev.kind === 'permission_request' && !ev.resolved);
  assert.equal(permissionY.payload.answerEventId, turnY.id);
  assert.equal(permissionY.turnNo, turnY.turnNo);
  team.deleteThreadRound(id, { answerEventId: turnX.id });
  assert.equal(team.getThreadEvent(permissionX.id), null);
  assert.equal(team.getThreadEvent(permissionY.id).resolved, false);
  assert.equal(team.getThread(id).internalSubstate, 'awaiting_permission');
  team.resolveThreadPermission(id, permissionY.id, 'allow_once');
  assert.equal((await waitingY).allowed, true);

  // Let Branch Y finish cleanly.
  gates.get('Y').resolve();
  await team.waitForTeamExecutionsForTest();

  const settledY = team.getThreadEvent(turnY.id);
  assert.equal(settledY.content, 'DONE_Y');
  assert.equal(settledY.payload.stopped, false);
  assert.equal(settledY.payload.hasAnswer, true);
  assert.equal(team.getThread(id).displayState, 'ready');
});

test('parallel plan and human prompts stay with the issuing answer on completion and deletion', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const hold = Promise.withResolvers();
  t.after(async () => {
    hold.resolve();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  team.setThreadExecutorForTest(async () => {
    await hold.promise;
    return { status: 'completed', summary: '待确认' };
  });
  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: '第一轮' });
  team.sendThreadMessage(id, { content: '独立提问', contextAnswerIds: [], requestId: 'independent' });
  const [first, second] = team.listThreadEvents(id).filter(e => e.kind === 'agent_turn');
  const plan = team.proposeThreadPlan(id, { nodes: [{ key: 'review', title: '复核' }] }, first.id);
  const question = team.postThreadEscalation(id, { question: '是否继续？' }, second.id);
  assert.equal(plan.payload.answerEventId, first.id);
  assert.equal(plan.turnNo, first.turnNo);
  assert.equal(question.payload.answerEventId, second.id);
  assert.equal(question.turnNo, second.turnNo);
  hold.resolve();
  await team.waitForTeamExecutionsForTest();
  assert.throws(() => team.postThreadEscalation(id, { question: '过期提问' }, first.id), /已经结束/);
  team.deleteThreadRound(id, { answerEventId: first.id });
  assert.equal(team.getThreadEvent(plan.id), null);
  assert.equal(team.getThreadEvent(question.id).resolved, false);
  assert.equal(team.getThread(id).internalSubstate, 'awaiting_answer');
  team.deleteThreadRound(id, { answerEventId: second.id });
  assert.equal(team.getThreadEvent(question.id), null);
  assert.equal(team.getThread(id).displayState, 'ready');
});

test('only conversations outside workspaces auto-name, even after greetings or default titles', async t => {
  const { cwd, db, cleanup } = fixture();
  const providerId = 'opencode-go';
  const modelId = 'deepseek-v4.1-flash';
  const api = 'openai-completions';
  db.upsertProvider({ id: providerId, name: 'OpenCode Go', baseUrl: 'https://provider.invalid/v1', api, enabled: true });
  db.upsertModel({ providerId, modelId, name: modelId, api, reasoning: false, enabled: true, source: 'custom' });
  require('../../electron/main/core/app-settings.cjs').saveConversationTitleSettings({
    enabled: true,
    modelRef: `${providerId}/${modelId}`,
  });

  const { getStudioModelsRuntime, closeStudioModelsRuntime } = require('../../electron/main/domains/models/studio-models.cjs');
  const { models } = await getStudioModelsRuntime();
  const titlePrompts = [];
  t.mock.method(models, 'completeSimple', async (_model, input) => {
    const q = String(input.messages?.[0]?.content || '');
    titlePrompts.push(q);
    if (q.includes('整体架构')) {
      return { content: [{ type: 'text', text: '梳理项目整体架构' }] };
    }
    return { content: [{ type: 'text', text: '优化画板长文本与权限审批' }] };
  });

  const team = require('../../electron/main/domains/team/index.cjs');
  t.after(async () => {
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    closeStudioModelsRuntime();
    await cleanup();
  });
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: 'ok' }));

  const waitFor = async (cond) => {
    for (let i = 0; i < 80 && !cond(); i += 1) await new Promise(r => setTimeout(r, 15));
    assert.ok(cond());
  };

  // A single-person room can start from a prompt. Its local fallback stays unchanged.
  const longPrompt = '帮我系统性地梳理并优化画板长文本展示体验，以及待处理侧边栏在很多选项和超长标题时的弹窗交互设计细节，要求不截断关键信息';
  const t1 = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: longPrompt });
  assert.ok([...t1.title].length <= 24, `expected temporary title <= 24 chars, got: ${t1.title}`);
  assert.equal(t1.roomId, t1.id);
  await team.waitForTeamExecutionsForTest();
  assert.equal(team.getThread(t1.id).title, t1.title);

  const t2 = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: '你好啊' });
  await team.waitForTeamExecutionsForTest();
  team.sendThreadMessage(t2.id, { content: '本项目的整体架构帮我看一下' });
  await team.waitForTeamExecutionsForTest();
  assert.equal(team.getThread(t2.id).title, '你好啊');

  // Both current and historical default room titles are manual.
  for (const title of [undefined, '新工作间']) {
    const draft = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', title });
    assert.equal(draft.title, title ?? '新工作空间');
    team.sendThreadMessage(draft.id, { content: '帮我梳理整体架构' });
    await team.waitForTeamExecutionsForTest();
    assert.equal(team.getThread(draft.id).title, draft.title);
  }

  // A role name can happen to match the default title of an untitled room.
  const role = team.saveTeamBot({ name: '新工作空间', engineId: 'codex' });
  const lead = team.saveTeamBot({ name: '经理', engineId: 'codex' });
  const room = await team.createAndStartThread(cwd, { botPresetId: lead.id, memberBotIds: [role.id], isolation: 'workspace' });
  const [member] = team.listChildThreads(room.id);
  team.sendThreadMessage(member.id, { content: '帮我梳理整体架构' });
  await team.waitForTeamExecutionsForTest();
  assert.equal(team.getThread(room.id).title, '新工作空间');
  assert.equal(team.getThread(member.id).title, role.name);
  team.sendThreadMessage(room.id, { content: '继续梳理整体架构' });
  await team.waitForTeamExecutionsForTest();
  assert.equal(team.getThread(room.id).title, '新工作空间');
  assert.deepEqual(titlePrompts, []);

  const solo = team.createThread(cwd, { title: '你好啊', engineId: 'codex', isolation: 'workspace' });
  team.sendThreadMessage(solo.id, { content: '本项目的整体架构帮我看一下' });
  await waitFor(() => team.getThread(solo.id)?.title === '梳理项目整体架构');
  await team.waitForTeamExecutionsForTest();
  assert.equal(titlePrompts.length, 1);
});

test('room members keep role names, workspaces only allow manual titles and other conversations respect edit locks', async t => {
  const { cwd, team, models, providerId, modelId } = await nativeThread(t);
  const { handleTeamThreadUpdate } = require('../../electron/main/domains/team/ipc.cjs');
  const { runGroupJob } = require('../../electron/main/domains/team/team-group-state.cjs');
  const { roomBoard } = require('../../electron/main/domains/team/team-room-board.cjs');
  require('../../electron/main/core/app-settings.cjs').saveConversationTitleSettings({
    enabled: false, modelRef: `${providerId}/${modelId}`,
  });
  const prompts = [];
  let onRequest;
  t.mock.method(models, 'completeSimple', async (_model, input) => {
    prompts.push(JSON.parse(input.messages[0].content).question);
    onRequest?.();
    return { content: [{ type: 'text', text: '梳理菜单交互' }] };
  });
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: '完成' }));
  t.after(() => team.setThreadExecutorForTest(null));
  const role = team.saveTeamBot({ name: '设计', engineId: 'codex' });
  const room = await team.createAndStartThread(cwd, { title: '优化', engineId: 'codex', isolation: 'workspace' });
  const [member, sibling] = team.addRoomMembers(room.id, [{ botPresetId: role.id }, { engineId: 'opencode' }]);
  assert.throws(() => handleTeamThreadUpdate(member.id, { title: '体验' }), /使用 Bot 名称/);
  await assert.rejects(team.regenerateThreadTitle(member.id), /使用 Bot 名称/);
  assert.equal(team.getThread(member.id).title, member.title);
  assert.deepEqual(prompts, []);
  const plan = team.editRoomPlan(room.id);
  team.approveThreadPlan(room.id, plan.id, { autoAdvance: false, nodesOverride: [
    { title: '核对菜单', botPresetId: role.id, writePaths: [] },
  ] });
  await team.waitForTeamExecutionsForTest();
  const before = roomBoard(room.id);
  assert.equal(before.tasks[0].memberId, member.id);
  assert.equal(before.tasks[0].title, '核对菜单');
  const assignment = team.listThreadEvents(member.id);
  await assert.rejects(team.regenerateThreadTitle(member.id), /使用 Bot 名称/);
  assert.deepEqual(prompts, []);
  assert.equal(team.getThread(member.id).title, member.title);
  assert.deepEqual(team.listThreadEvents(member.id), assignment);
  assert.deepEqual(roomBoard(room.id).tasks, before.tasks);
  assert.equal(team.getThread(room.id).title, '优化');
  assert.equal(team.getThread(sibling.id).title, sibling.title);
  assert.equal(team.getTeamBot(role.id).name, '设计');
  await assert.rejects(team.regenerateThreadTitle(room.id), /仅支持手动重命名/);
  assert.deepEqual(prompts, []);
  handleTeamThreadUpdate(room.id, { title: '手动改名' });
  assert.equal(team.getThread(room.id).title, '手动改名');

  const solo = team.createThread(cwd, { title: '菜单设计' });
  assert.deepEqual(await team.regenerateThreadTitle(solo.id), { ok: true, title: '梳理菜单交互' });
  onRequest = () => handleTeamThreadUpdate(solo.id, { title: '手动改名' });
  assert.equal((await team.regenerateThreadTitle(solo.id)).ok, false);
  assert.equal(team.getThread(solo.id).title, '手动改名');

  const root = team.createThread(cwd, { kind: 'orchestrator', title: '旧计划' });
  team.appendThreadEvent(root.id, { kind: 'user_message', content: '计划', payload: { launchMode: 'plan' }, resolved: true });
  const old = team.createThread(cwd, { kind: 'worker', parentThreadId: root.id, title: '原名', description: '旧分工原文' });
  assert.ok(old.groupReview);
  assert.equal(handleTeamThreadUpdate(old.id, { title: '旧成员' }).title, '旧成员');
  onRequest = undefined;
  assert.equal((await team.regenerateThreadTitle(old.id)).ok, true);
  assert.equal(prompts.at(-1), '旧分工原文');
  assert.equal(team.getThread(old.id).description, '旧分工原文');
  await runGroupJob(root.id, 'merge', async () => {
    await assert.rejects(team.regenerateThreadTitle(old.id), /正在合入/);
    assert.throws(() => handleTeamThreadUpdate(old.id, { title: '禁止改动' }), /正在合入/);
  });
  onRequest = () => team.updateThread(root.id, { displayState: 'settled', internalSubstate: 'merged' });
  await assert.rejects(team.regenerateThreadTitle(old.id), /已合入/);
  assert.equal(team.getThread(old.id).title, '梳理菜单交互');
});

test('stopped and failed nodes remain citable in context and replay their execution scene snapshot', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const store = require('../../electron/main/domains/team/team-thread-store.cjs');
  t.after(async () => {
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });

  const prompts = [];
  let attempt = 0;
  team.setThreadExecutorForTest(async ({ prompt }) => {
    prompts.push(prompt);
    attempt += 1;
    if (attempt === 1) {
      return {
        status: 'stopped',
        summary: '',
        transcript: [
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'Need to patch visibility.py and run pytest next.' },
              { type: 'toolCall', id: 'tc1', name: 'edit', arguments: { path: 'services/access/visibility.py' }, status: 'completed' },
              { type: 'toolCall', id: 'tc2', name: 'bash', arguments: { command: 'pytest -q tests/test_visibility.py' }, status: 'failed', output: 'AssertionError: tenant mismatch' },
            ],
          },
          { role: 'toolResult', toolCallId: 'tc1', toolName: 'edit', content: [{ type: 'text', text: 'edited' }] },
          { role: 'toolResult', toolCallId: 'tc2', toolName: 'bash', isError: true, content: [{ type: 'text', text: 'AssertionError: tenant mismatch' }] },
        ],
      };
    }
    return { status: 'completed', summary: '基于现场定位到 tenant mismatch 根因。' };
  });

  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: '请修复可见范围并跑测试' });
  await team.waitForTeamExecutionsForTest();
  const [q1, stoppedTurn] = store.listThreadEvents(id);
  assert.equal(stoppedTurn.payload.stopped, true);
  assert.equal(stoppedTurn.payload.hasAnswer, false);

  // Follow-up citing the stopped turn via both `from` and explicit `contextAnswerIds` must succeed.
  team.sendThreadMessage(id, {
    requestId: 'followup-stopped-1',
    from: { roundId: q1.id, answerEventId: stoppedTurn.id },
    contextAnswerIds: [stoppedTurn.id],
    content: '刚刚停在哪个测试失败上了？',
  });
  await team.waitForTeamExecutionsForTest();
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /节点状态：已手动停止/);
  assert.match(prompts[1], /visibility\.py/);
  assert.match(prompts[1], /AssertionError: tenant mismatch/);
  assert.match(prompts[1], /刚刚停在哪个测试失败上了/);
});

test('a human choice during the last tool call resumes only after the issuing run settles', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const asked = Promise.withResolvers();
  const release = Promise.withResolvers();
  const prompts = [];
  t.after(async () => {
    release.resolve();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  team.setThreadExecutorForTest(async ({ prompt, thread, run }) => {
    prompts.push(prompt);
    if (prompts.length === 1) {
      asked.resolve(team.postThreadEscalation(thread.id, { question: '哪条路径？', options: ['A', 'B'] }, run.id));
      await release.promise;
    }
    return { status: 'completed', summary: 'REPLY' };
  });
  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'check' });
  const gate = await asked.promise;
  const running = team.listThreadEvents(id).find(e => e.kind === 'agent_turn');
  assert.equal(gate.payload.answerEventId, running.id);
  team.replyThreadEscalation(id, gate.id, { reply: '明确选择 B' });
  assert.equal(prompts.length, 1);
  assert.throws(() => team.replyThreadEscalation(id, gate.id, { reply: 'A' }), /未找到/);
  release.resolve();
  await team.waitForTeamExecutionsForTest();
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /明确选择 B/);
  const next = team.listThreadEvents(id).filter(e => e.kind === 'agent_turn').at(-1);
  assert.equal(next.payload.parentAnswerEventId, running.id);
});
