'use strict';

require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { chooseNext, OPEN } = require('../../electron/main/domains/temporary-chat/discussion-router.cjs');

test.after(() => closeStudioDatabase());

function answer(text, overrides) {
  return {
    role: 'assistant', stopReason: 'stop',
    content: [{ type: 'thinking', thinking: '0' }, { type: 'text', text }],
    usage: { input: 48, output: 3, cacheRead: 11, cacheWrite: 0 },
    ...overrides,
  };
}

function options(completeSimple) {
  return {
    chatId: randomUUID(),
    models: { completeSimple },
    model: { id: 'weekly', provider: 'test', api: 'faux', reasoning: true, maxTokens: 256 },
    members: [
      { id: 'a', name: '编辑', description: '润色文字', instructions: 'private-a' },
      { id: 'b', name: '核对', description: '核对数字', personality: 'private-b' },
    ],
    question: '收到 24 条意见，已采纳 16 条。请先核对剩余数量。',
    attachments: ['周报.txt', { name: 'other', text: 'private-attachment' }],
    quote: { speakerName: '小林', text: '进展', requestId: 'private-request' },
    history: [{ name: '我', text: '上周的周报', thoughts: 'private-thoughts' }],
    replies: [],
  };
}

function ledger({ chatId }) {
  return getStudioDatabase().db.prepare('SELECT * FROM weave_request_events WHERE conversation_id = ?')
    .all('temp:' + chatId);
}

test('casual selection is confined to the first ordinary text turn', async () => {
  const input = { ...options(), question: '今天排了半小时的队……', attachments: [], quote: undefined };
  for (const [token, chat] of [['CHAT', 'casual'], ['PLAY', 'playful']]) {
    const models = { completeSimple: async () => answer(token + ' 2') };
    assert.deepEqual(await chooseNext({ ...input, models }), { id: 'b', chat });
    for (const change of [{ finalAnswer: 'sentence' }, { attachments: ['报告.txt'] },
      { replies: [{ name: '编辑', text: '啊？' }] }, { peer: 'mention' }, { question: '你们每人分别说一句' }]) {
      await assert.rejects(chooseNext({ ...input, models, ...change }), /无法自动选择/);
    }
  }
  for (const invalid of ['CHAT 3', 'CHAT 1 WORK', 'CHAT 1\n2', 'PLAY 3', 'PLAY 1 CHAT 2']) {
    await assert.rejects(chooseNext({ ...input, models: { completeSimple: async () => answer(invalid) } }), /无法自动选择/);
  }
});

test('each selection owns only its redacted input, even alongside old and pruned calls', async () => {
  const { readRequestEventDetail, queryRequestEventsPage } = require('../../electron/main/domains/usage/request-events.cjs');
  const db = getStudioDatabase();
  const request = options(async () => answer('2', { provider: 'private-provider-output' }));
  request.history.push({ name: '读者', text: 'Authorization: Bearer private-example' });
  const conversationId = 'temp:' + request.chatId;
  db.createTemporaryChat({ id: request.chatId, durableId: 711, title: '周报', titleSource: 'group', modelRef: 'test',
    thinkingLevel: 'default', hasImages: false, group: { revision: 1, members: request.members } });
  const read = id => readRequestEventDetail({ requestId: id, includeTrace: true }, { database: db });
  const withTrace = () => queryRequestEventsPage({ conversationId, hasTraceOnly: true }, { database: db }).items;
  assert.equal(await chooseNext(request), 'b');
  assert.equal(await chooseNext({ ...request, question: '第二轮核对' }), 'b');
  const [first, second] = ledger(request);
  assert.equal(withTrace().length, 2);
  const { trace, event } = read(first.request_id);
  assert.equal(event.hasTrace, true);
  assert.equal(trace.requestId, first.request_id);
  assert.equal(trace.conversationId, conversationId);
  assert.equal(first.durable_task_id, '');
  assert.deepEqual(trace.model, { provider: 'test', modelId: 'weekly' });
  assert.deepEqual(trace.messages.map(m => m.role), ['system', 'user']);
  assert.match(trace.messages[0].content[0].text, /发言人/);
  assert.equal(JSON.parse(trace.messages[1].content[0].text).question, request.question);
  assert.doesNotMatch(JSON.stringify(trace), /private-|第二轮核对/);
  assert.match(JSON.stringify(read(second.request_id).trace), /第二轮核对/);
  assert.doesNotMatch(JSON.stringify(ledger(request)), /第二轮核对/);

  // Old selectors had no binding, while new ones may outlive their snapshots.
  db.db.prepare("UPDATE weave_request_events SET trace_request_id = '' WHERE request_id = ?").run(first.request_id);
  assert.equal(read(first.request_id).traceUnavailableReason, 'not_captured');
  assert.equal(read(first.request_id).trace, undefined);
  db.db.prepare('DELETE FROM weave_conversation_request_traces WHERE request_id = ?').run(second.request_id);
  assert.equal(read(second.request_id).traceUnavailableReason, 'pruned');
  assert.equal(read(second.request_id).trace, undefined);
  assert.equal(withTrace().length, 0);
  db.deleteTemporaryChat(request.chatId);
  assert.deepEqual(db.listRequestTraces(conversationId), []);
  assert.equal(ledger(request).length, 2);
});

test('trace opt-out and snapshot failure leave room selection and billing intact', async t => {
  const db = getStudioDatabase();
  const toggle = enabled => db.upsertExtension({
    id: 'builtin:studio-request-trace', name: 'Studio 模型请求轨迹', version: '1',
    scope: 'builtin', source: 'builtin', enabled,
  });
  t.after(() => toggle(true));
  let calls = 0;
  const request = options(async () => {
    calls++;
    if (calls === 1) toggle(false);
    if (calls === 2) toggle(true);
    return answer('1');
  });
  db.createTemporaryChat({ id: request.chatId, durableId: 712, title: '周报', titleSource: 'group', modelRef: 'test',
    thinkingLevel: 'default', hasImages: false, group: { revision: 1, members: request.members } });
  const save = t.mock.method(db, 'saveRequestTrace', () => { throw new Error('unavailable'); });
  for (let i = 0; i < 3; i++) assert.equal(await chooseNext(request), 'a');
  assert.equal(save.mock.callCount(), 1);
  assert.equal(calls, 3);
  assert.equal(ledger(request).length, 3);
  assert.deepEqual(db.listRequestTraces('temp:' + request.chatId), []);
});

test('the router uses the selected model and only projected public metadata, recording one chat request', async () => {
  const calls = [];
  const request = options(async (...args) => { calls.push(args); return answer(' 2\n'); });
  assert.equal(await chooseNext(request), 'b');
  assert.equal(calls.length, 1);
  const [[model, context, settings]] = calls;
  assert.equal(model, request.model);
  assert.equal(settings.maxRetries, 0);
  assert.equal(settings.maxTokens, 256);
  assert.equal(settings.disableContinuation, true);
  assert.equal(settings.cacheRetention, 'none');
  assert.equal(settings.sessionId, 'temporary:' + request.chatId);
  assert.equal(context.tools, undefined);
  assert.equal(context.messages.length, 1);
  const data = JSON.parse(context.messages[0].content);
  assert.deepEqual(data.candidates[1], { number: 2, name: '核对', description: '核对数字' });
  assert.deepEqual(data.filenames, ['周报.txt']);
  assert.deepEqual(data.quote, { name: '小林', text: '进展' });
  assert.doesNotMatch(JSON.stringify(context), /private-|requestId/);
  const records = ledger(request);
  assert.equal(records.length, 1);
  const [event] = records;
  assert.equal(event.source_kind, 'temporary');
  assert.equal(event.status, 'done');
  assert.equal(event.workspace, '');
  assert.equal(event.input_tokens, 48);
  assert.equal(event.output_tokens, 3);
  assert.equal(event.cache_read_tokens, 11);
  assert.doesNotMatch(JSON.stringify(event), /核对|周报|private-/);
});

test('a single first candidate is automatic, the last remaining speaker after an answer is optional', async () => {
  const calls = [];
  const request = options(async (_, context) => { calls.push(context); return answer('0'); });
  request.members.pop();
  assert.equal(await chooseNext(request), 'a');
  assert.equal(calls.length, 0);
  request.replies = [{ name: '核对', text: '剩余 8 条', reasoning: 'private' }];
  assert.equal(await chooseNext(request), null);
  assert.deepEqual(JSON.parse(calls[0].messages[0].content).replies, [{ name: '核对', text: '剩余 8 条' }]);
  assert.equal(await chooseNext({ ...request, members: [] }), null);
  assert.equal(calls.length, 1);
  assert.equal(ledger(request).length, 1);
});

test('a selector cannot summon the whole room for narrowed, excerpted or already answered questions', async () => {
  const prompts = [];
  const request = options(async (_, context) => {
    prompts.push(context.systemPrompt);
    return answer('ALL');
  });
  const cases = [{ question: '各位，只让编辑回答' }, { question: '请大家不用回答' },
    { question: '你们好啊，编辑一个人回复就好' }, { question: '大家早，１ 位回答即可' },
    { question: '请各位仅 由编辑发言' }, { question: 'Hello everyone, just one person please.' },
    { question: '大家好' + '长'.repeat(1800) }, { question: '' }, { question: '核对一下' },
    { question: '请所有人回答', replies: [{ name: '甲', text: '好' }] }];
  for (const input of cases) {
    await assert.rejects(chooseNext({ ...request, ...input }), /无法自动选择/);
  }
  assert.equal(prompts.length, cases.length);
  for (const prompt of prompts) assert.doesNotMatch(prompt, /ALL/);
  assert.ok(ledger(request).every(row => row.status === 'failed'));
});

test('long material keeps both ends, credentials are withheld, and recent history has a bound', async () => {
  let data;
  const request = options(async (_, context) => {
    data = JSON.parse(context.messages[0].content);
    return answer('1');
  });
  request.question = '第一行' + '中间'.repeat(15000) + '最后一句';
  request.history = Array.from({ length: 10 }, (_, n) => ({ name: '读者', text: '第' + n + '周' }));
  request.history.push({ name: '读者', text: 'Authorization: Bearer private-example' });
  assert.equal(await chooseNext(request), 'a');
  assert.match(data.question, /^第一行.*最后一句$/u);
  assert.ok(data.question.length < 2000);
  assert.equal(data.recent.length, 4);
  assert.doesNotMatch(JSON.stringify(data), /private-|第1周/);
  await assert.rejects(chooseNext({ ...request, question: 'api_key=private-example' }), /无法自动选择/);
  assert.equal(ledger(request).length, 1);
});

test('rejects premature stop, invalid numbers, partial answers, mixed protocol and provider errors', async () => {
  const invalid = [
    answer('0'), answer('3'), answer('1 2'), answer('1. 编辑'), answer('01'), answer(1), answer('1', { stopReason: 'length' }),
    answer('1', { errorMessage: 'private-error' }), answer('1', { stopReason: 'toolUse' }),
    answer('1', { content: [{ type: 'text', text: '1' }, { type: 'toolCall' }] }),
    answer('<think>private-trace</think>2'),
  ];
  const request = options(async () => {
    if (invalid.length) return invalid.shift();
    throw new Error('private-provider-error');
  });
  const attempts = invalid.length + 1;
  for (let i = 0; i < attempts; i++) await assert.rejects(chooseNext(request), /^Error: 无法自动选择回复人$/u);
  const records = ledger(request);
  assert.equal(records.length, attempts);
  assert.ok(records.every(row => row.status === 'failed'));
  assert.doesNotMatch(JSON.stringify(records), /private-/);
});

test('room decisions reserve output for mandatory reasoning without changing the speaker model', async () => {
  const calls = [];
  const request = options(async (_, __, settings) => {
    calls.push(settings);
    return settings.maxTokens > 512 ? answer('WORK 复核边界') : answer('', { stopReason: 'length' });
  });
  request.model = { ...request.model, maxTokens: 8192, thinkingLevelMap: { off: null, low: 'low' } };
  request.peer = 'mention';
  request.members = [request.members[1]];
  request.replies = [{ name: '编辑', text: '@核对 请复核边界。' }];
  assert.deepEqual(await chooseNext(request), { id: 'b', title: '复核边界' });
  assert.equal(calls[0].reasoning, 'low');
  assert.equal(calls[0].maxTokens, 2048);
  assert.equal(request.model.maxTokens, 8192);
  request.model = { ...request.model, maxTokens: 512 };
  await assert.rejects(chooseNext(request), { code: 'DECISION_TRUNCATED' });
  assert.equal(calls.length, 2);
  assert.deepEqual(ledger(request).map(row => row.status), ['done', 'failed']);
});

test('peer review marks only the linked public excerpts, even when another member spoke last', async () => {
  const request = options(async (_, context) => {
    const data = JSON.parse(context.messages[0].content);
    assert.deepEqual(data.replies, [
      { name: '编辑', text: '剩余 9 条', yourPost: true },
      { name: '核对', text: '', response: true },
      { name: '读者', text: '标题不错' },
    ]);
    assert.doesNotMatch(JSON.stringify(data), /private/);
    return answer('PASS');
  });
  request.members = [request.members[0]];
  request.replies = [
    { name: '编辑', text: '剩余 9 条' },
    { name: '核对', text: 'Authorization: Bearer private-example' },
    { name: '读者', text: '标题不错', yourPost: true, response: true },
  ];
  request.exchange = { original: 0, response: 1, secret: 'private' };
  request.peer = 'return';
  assert.equal(await chooseNext(request), null);
});

test('peer acceptance survives a missing or unsuitable label but never mixes decisions', async () => {
  const answers = ['WORK', 'WORK：核对边界', 'WORK 检查 seconds >= 60', 'WORK api_key=private-example',
    'WORK ' + '冗长'.repeat(25), 'REPLY。', 'PASS', 'WORK 核对 PASS', 'WORK 核对\nREPLY'];
  const request = options(async () => answer(answers.shift()));
  request.peer = 'mention';
  request.members = [request.members[1]];
  for (const title of ['协作任务', '核对边界', '协作任务', '协作任务', '协作任务']) {
    assert.deepEqual(await chooseNext(request), { id: 'b', title });
  }
  assert.deepEqual(await chooseNext(request), { id: 'b' });
  assert.equal(await chooseNext(request), null);
  for (let i = 0; i < 2; i++) await assert.rejects(chooseNext(request), /无法自动选择/);
  assert.doesNotMatch(JSON.stringify(ledger(request)), /private-example/);
});

test('stopping and timing out unblock even if the provider ignores cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let settings;
  const request = options((_, __, opts) => { settings = opts; return new Promise(() => {}); });
  const controller = new AbortController();
  const stopped = chooseNext({ ...request, signal: controller.signal });
  controller.abort();
  await assert.rejects(stopped, /已停止/);
  assert.equal(settings.signal.aborted, true);
  await assert.rejects(chooseNext({ ...request, signal: controller.signal }), /已停止/);
  assert.equal(ledger(request).length, 1);
  const timed = chooseNext(request);
  assert.equal(settings.signal.aborted, false);
  t.mock.timers.tick(settings.timeoutMs);
  await assert.rejects(timed, /无法自动选择/);
  assert.equal(settings.signal.aborted, true);
  assert.deepEqual(ledger(request).map(row => row.stop_reason), ['aborted', 'aborted']);
});

test('explicit collaboration asks peers directly, respecting restrictions and filtering', async () => {
  const { invitation, invitesCollaboration } = require('../../electron/main/domains/temporary-chat/room-address.cjs');
  const request = options(async () => answer('OPEN'));
  for (const question of ['你们一起帮我做个上线前检查。只看这段材料，每条回复最多三句。', '请大家一起核对，不用工具', '全组分工核对']) {
    assert.equal(await chooseNext({ ...request, question }), OPEN);
  }
  assert.equal(ledger(request).length, 0);
  assert.equal(invitation('你们一起互相认识一下'), 'introductions');
  for (const text of ['你们一起核对，只请编辑回答', '文档里写着“大家一起核对”', '大家一起讨论 @编辑',
    '你们一起分析，先由核对发言', '你们好啊', '你们一起检查，only one person should reply']) {
    assert.equal(invitesCollaboration(text), false, text);
  }
  await assert.rejects(chooseNext({ ...request, question: '你们一起核对 api_key=private-example' }), /无法自动选择/);
  assert.equal(await chooseNext({ ...request, question: '请大家根据各自专长讨论' }), OPEN);
  assert.equal(ledger(request).length, 1);
});

test('a final answer can only be assigned once to one initial candidate', async () => {
  const request = options(async () => answer('FINAL 2'));
  assert.deepEqual(await chooseNext(request), { id: 'b', final: true });
  assert.equal(await chooseNext({ ...request, question: '每人一句话，分别给出结论' }), 'b');
  assert.equal(await chooseNext({ ...request, question: '先讨论再定稿' }), 'b');
  await assert.rejects(chooseNext({ ...request, replies: [{ name: '编辑', text: '已交付' }] }), { code: 'DECISION_INVALID' });
  await assert.rejects(chooseNext({ ...request, peer: 'open' }), { code: 'DECISION_INVALID' });
  for (const invalid of ['FINAL 3', 'FINAL 1 2', 'FINAL 2\nOPEN', 'WORK 1 FINAL 2']) {
    await assert.rejects(chooseNext(options(async () => answer(invalid))), { code: 'DECISION_INVALID' });
  }
});

test('one complete formatted peer decision is accepted, never a guessed instruction from prose', async () => {
  const inputs = ['**REPLY**', '`PASS`', '"REPLY"', '```text\nWORK 核对原文\n```',
    'REPLY 因为有新问题', '判断：REPLY', '**REPLY** 或 **PASS**', '```\nPASS\nREPLY\n```',
    'WORK 核对原文\nPASS', '**WORK 另行核对**'];
  const request = options(async (_, context) => {
    const data = JSON.parse(context.messages[0].content);
    assert.deepEqual(data.previousWork, ['核对原文']);
    return answer(inputs.shift());
  });
  request.members = [request.members[1]];
  request.previousWork = ['核对原文', 'api_key=private-example'];
  request.peer = 'mention';
  assert.deepEqual(await chooseNext(request), { id: 'b' });
  assert.equal(await chooseNext(request), null);
  assert.deepEqual(await chooseNext(request), { id: 'b' });
  assert.deepEqual(await chooseNext(request), { id: 'b', title: '核对原文' });
  for (let i = 0; i < 5; i++) await assert.rejects(chooseNext(request), { code: 'DECISION_INVALID' });
  await assert.rejects(chooseNext({ ...request, peer: 'return' }), { code: 'DECISION_INVALID' });
  assert.equal(inputs.length, 0);
});
