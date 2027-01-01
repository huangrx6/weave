'use strict';

const { chatDurable } = require('./helpers/chat-durable.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { jointDelivery, conflictingAnswers } = require('../../electron/main/runtime/collaboration.cjs');
const { planDelivery } = require('../../electron/main/domains/temporary-chat/room-delivery.cjs');
const { parallelDecisions } = require('../../electron/main/domains/temporary-chat/room-collaboration.cjs');

const review = '你们一起独立核对，限两场，取消不占名额，已约两场再取消一场，还能约几场？只给我一句结论。不要用工具。';
const debate = '你们先讨论刚才的条件，最后用一句话总结。';

test('joint delivery requires collective intent, text-only material and no explicit roster', () => {
  assert.deepEqual(jointDelivery(review), { mode: 'review', format: 'sentence' });
  assert.deepEqual(jointDelivery(debate), { mode: 'discuss', format: 'sentence' });
  assert.deepEqual(jointDelivery('你们先讨论刚才的条件，最后用一句话总结。不要建任务。'), { mode: 'discuss', format: 'sentence' });
  assert.deepEqual(jointDelivery('请大家分别验证这组数据，只给我一份最终结论。'), { mode: 'review', format: 'single' });
  for (const text of ['请给我一句结论', '你们一起讨论', '大家一起检查，每人一句话', '你们一起核对，只请作者回答，给我一句结论',
    '你们一起核对 @作者，给我一句结论', '你们一起复核，分别回答，只给我一份结论', '你们先讨论，不要总结', '“' + review + '”',
    '> ' + debate, '示例\n~~~\n' + review + '\n~~~', '你们先讨论再总结，但是只让作者发言', '你们先讨论再总结。' + '甲'.repeat(2000)]) {
    assert.equal(jointDelivery(text), undefined, text);
  }
  for (const [candidates, hasImages, textFiles] of [[[], false], [[1, 2], true], [[1, 2], false, [{name:'a'}]]]) {
    const group = { candidates, replies: [] };
    planDelivery({ group, text: review, hasImages }, { entry: { data: { textFiles } } });
    assert.equal(group.delivery, undefined);
  }
});

test('compare explicit answers of the same kind, never numbers in prose or missing evidence', () => {
  assert.equal(conflictingAnswers(['yes','YES','no']), true);
  assert.equal(conflictingAnswers(['count=0','count=1']), true);
  assert.equal(conflictingAnswers([null, {}, ['yes'], 'no','no', 'count=1', 'count=01', 'count=2 次', 'yes!']), false);
});

test('checks start together, settle in arbitrary order and share a cancellable lifetime', async () => {
  const group = { replies: [] };
  const events = [];
  const entry = { turn: { group, requestId: 'round' }, send: row => events.push(row) };
  const start = [];
  const requests = [{ id: 'a' }, { id: 'b' }].map(member => ({ ...member, ...Promise.withResolvers() }));
  const pending = parallelDecisions(entry, requests, 'review', (member, signal) => {
    assert.equal(signal, group.selection.signal);
    start.push(member.id);
    return member.promise;
  });
  assert.deepEqual(start, ['a', 'b']);
  requests[1].resolve('second');
  await requests[1].promise;
  assert.deepEqual(events.map(row => row.peerIds), [['a', 'b'], ['a']]);
  requests[0].resolve('first');
  assert.deepEqual((await pending).map(row => row.value), ['first', 'second']);
  assert.equal(group.selection, undefined);
  const interrupted = parallelDecisions(entry, requests, 'review', (_, signal) =>
    new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })));
  group.selection.abort();
  await assert.rejects(interrupted, /停止/);
  assert.equal(group.selection, undefined);
});

test('parallel fact checks and visible discussion each yield one durable conclusion', async t => {
  const { service, db, faux, fauxAssistantMessage, fauxThinking, fauxText } = await chatDurable(t, { groupOnly: true });
  const { chatGroupCreate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const memberIds = ['编辑', '研究', '测试'].map(name => saveChatBot({ name, description: name + '职责', instructions: name + '私有偏好' }));
  const { id, group } = await chatGroupCreate({ memberIds, settings: { roomReadOnly: false } });
  const send = (req, watch = () => {}) => service.temporaryPrompt(1, req, watch);
  const input = (text, extra) => ({ id, text, requestId: randomUUID(), groupRevision: group.revision, discussion: true, ...extra });
  const history = async req => (await service.temporaryRead(id)).messages.filter(row => row.chatRequestId === req.requestId);
  const contexts = [];
  function responses(...texts) {
    contexts.length = 0;
    faux.setResponses(texts.map(text => request => {
      contexts.push(JSON.stringify(request));
      return fauxAssistantMessage([fauxThinking('内部推理'), fauxText(text)]);
    }));
  }

  responses('旧答错误');
  await send(input('原始约束是上限两场', {discussion:undefined, recipientIds:[memberIds[0]]}));
  responses('PASS', 'CHECK 有效一场', 'CHECK 余量为一', '可再约一场。@编辑');
  const req = input(review);
  const events = [];
  await send(req, event => events.push(event));
  assert.equal(contexts.length, 4);
  for (const check of contexts.slice(0,3)) {
    assert.match(check, /原始约束是上限两场/);
    assert.doesNotMatch(check, /旧答错误|内部推理|私有偏好|有效一场|余量为一/);
  }
  assert.match(contexts[3], /有效一场/);
  assert.match(contexts[3], /余量为一/);
  assert.match(contexts[3], /研究私有偏好/);
  assert.doesNotMatch(contexts[3], /内部推理|编辑私有偏好/);
  assert.deepEqual(events.filter(e=>e.reviewing).map(e => e.peerIds.length), [3,2,1]);
  const saved = await history(req);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].chatSpeaker.summary, true);
  assert.equal(saved[1].chatSpeaker.work, undefined);
  assert.doesNotMatch(JSON.stringify([events,saved]), /有效一场|余量为一|内部推理/);
  const ledger = db.db.prepare("SELECT * FROM weave_request_events WHERE conversation_id = ? AND request_id LIKE 'discussion:review:%'").all('temp:' + id);
  assert.equal(ledger.length, 3);
  assert.doesNotMatch(JSON.stringify(ledger), /有效一场|余量为一|内部推理/);
  await service.shutdownTemporaryChats();
  await send(req);
  assert.deepEqual(await history(req), saved);
  assert.equal(contexts.length, 4);

  responses('REPLY', 'REPLY', 'REPLY', '@测试 复核一下', '已核对，@研究 请看', '无误。', '名额还有一个。@研究');
  const publicRound = input(debate);
  await send(publicRound);
  assert.equal(contexts.length, 7);
  assert.doesNotMatch(contexts.join(''), /有效一场|余量为一/);
  assert.match(contexts.at(-1), /讨论结束/);
  const posts = (await history(publicRound)).slice(1).map(m => m.chatSpeaker);
  assert.deepEqual(posts.map(m => m.name), ['编辑','测试','研究','编辑']);
  assert.deepEqual(posts.map(m => m.replyToIndex), [undefined,0,1,undefined]);
  assert.equal(posts.at(-1).replyIndex, 3);
  assert.equal(posts.filter(m => m.summary).length, 1);
  assert.ok(posts.every(m => !m.work));
  responses('CHECK 当前规则', 'CHECK 上限两场', 'PASS', '可再约一场');
  await send(input('你们一起核对上面的规则，只给我一句话'));
  assert.match(contexts[0], /限两场/);
  assert.match(contexts[0], /先讨论刚才的条件/);
  assert.doesNotMatch(contexts[0], /已核对，@研究|名额还有一个/);

  responses('REPLY', 'REPLY', 'REPLY', '@测试 核数字，@研究 核原文', '数字相符。', '原文确认。', '可以再约一次。');
  const pair = input(debate);
  await send(pair);
  const linked = (await history(pair)).slice(1).map(row => row.chatSpeaker);
  assert.deepEqual(linked.map(row => row.name), ['编辑', '测试', '研究', '编辑']);
  assert.deepEqual(linked.map(row => row.replyToIndex), [undefined, 0, 0, undefined]);
  assert.match(contexts[5], /本轮第 1 条成员发言/);

  responses('CHECK [count=0] 已约两场没有余量', 'CHECK [count=1] 取消后还剩一次', 'PASS', '取消不占名额，还能约一场。');
  const conflict = input(review);
  await send(conflict);
  assert.match(contexts.at(-1), /独立核对出现分歧/);
  assert.match(contexts.at(-1), /取消后还剩一次/);
  const disputed = await history(conflict);
  assert.equal(disputed[1].chatSpeaker.disagreement, true);
  assert.doesNotMatch(JSON.stringify(disputed), /count=|取消后还剩一次|已约两场没有余量/);
  responses('CHECK [yes] 只有单方核实', 'PASS', 'PASS', '暂时无法确认。');
  const single = input(review);
  await send(single);
  assert.doesNotMatch(contexts.at(-1), /只有单方核实|独立核对出现分歧/);
  assert.equal((await history(single))[1].chatSpeaker.disagreement, undefined);

  responses('CHECK api_key=private-example', 'CHECK <think>隐藏</think>', 'PASS', '无法确认');
  const fallback = input(review);
  const notices = [];
  await send(fallback, e => { if (e.type === 'discussionNotice') notices.push(e.message); });
  assert.equal(notices.length, 1);
  assert.doesNotMatch(contexts.at(-1)+JSON.stringify(notices), /private-example|隐藏/);
  assert.equal((await history(fallback)).length, 2);
  assert.equal((await history(fallback))[1].chatSpeaker.summary, undefined);

  responses('REPLY', 'PASS', 'REPLY', '第一点', '补充一点', '结论');
  const fewer = input(debate);
  await send(fewer);
  assert.deepEqual((await history(fewer)).slice(1).map(row => row.chatSpeaker.name), ['编辑', '测试', '编辑']);
  responses('PASS', 'REPLY', 'PASS', '只有个人意见。');
  const alone = input(debate);
  await send(alone);
  assert.equal(contexts.length, 4);
  assert.equal((await history(alone))[1].chatSpeaker.name, '研究');
  assert.equal((await history(alone))[1].chatSpeaker.summary, undefined);

  responses('CHECK 不应发出');
  const stop = input(review);
  let stopping;
  await assert.rejects(send(stop, e => { if (e.reviewing) stopping = service.stopTemporary(1, id); }), /停止|取消/);
  await stopping;
  assert.equal(contexts.length, 0);
  assert.deepEqual(await history(stop), []);
});

test('equivalent requests preserve review, discussion and single-output constraints in both spaces', () => {
  const { request } = require('../../electron/main/domains/team/team-collaboration.cjs');
  const { allowFinal, noTools, noAssignment } = require('../../electron/main/runtime/collaboration.cjs');
  const cases = [
    ['你们帮我核对一下，只给我一个结论。', { mode: 'review', format: 'single' }],
    ['麻烦大家一起帮我核对，只给我一句话。不要用任何工具。', { mode: 'review', format: 'sentence' }],
    ['大家先讨论一下差别，最后用一句话总结。', { mode: 'discuss', format: 'sentence' }],
    ['大家先讨论区别，最后给我一句结论。', { mode: 'discuss', format: 'sentence' }],
    ['先锁定六件，再发出四件，给我一句结论。', { format: 'sentence' }],
    ['给我一句结论。不要用任何工具。', { format: 'sentence' }],
    ['大家先讨论，然后把代码改好，最后给我一句结论。', undefined],
    ['大家先讨论，接下来直接提交修改，最后给我一句结论。', undefined],
    ['你们先讨论再修改代码，最后给我结论。', undefined],
    ['你们先讨论，别让小李参与，最后用一句话总结。', undefined],
    ['每人一句。', undefined],
  ];
  for (const [text, expected] of cases) {
    const group = { candidates: [{id:'a'}, {id:'b'}], replies: [] };
    planDelivery({ group, text }, { entry: { data: {} } });
    assert.deepEqual(group.delivery, expected?.mode ? expected : undefined, text);
    assert.equal(group.finalAnswer, expected?.mode === 'discuss' ? undefined : expected?.format, text);
    const question = { content:text, payload:{} };
    assert.deepEqual(request({ includeInput:true, question, questions:[question], payload:{} }), expected, text);
  }
  assert.equal(allowFinal('先锁定六件，再发出四件，给我一句结论。'), true);
  for (const text of ['先由甲回复，再由乙核查', '先审阅，再让经理回答', '大家先讨论，然后把代码改好，最后给我一句结论。']) {
    assert.equal(allowFinal(text), false, text);
  }
  assert.equal(noTools('请不要使用任何工具。'), true);
  assert.equal(noTools('用 read 核对，不要使用其他工具。'), false);
  assert.equal(noTools('大家不使用工具。'), true);
  assert.equal(noTools('引用「不使用工具」。'), false);
  for (const text of ['不用分工了', '这次只讨论方案，不要给任何人派任务。', '大家先别派单了']) {
    assert.equal(noAssignment(text), true, text);
  }
  for (const text of ['我说的“不要分工”是什么意思？','> 别建任务', '讨论后分工', '不是不分工','示例『不用分工了』']) {
    assert.equal(noAssignment(text), false, text);
  }
});
