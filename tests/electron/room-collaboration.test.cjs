'use strict';

const { chatDurable } = require('./helpers/chat-durable.cjs');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const { mentions } = require('../../electron/main/domains/temporary-chat/room-collaboration.cjs');
const { answerFormat } = require('../../electron/main/runtime/collaboration.cjs');

const review = '补一条正式规则「同一天未取消的预约最多两场，已取消的不占名额」。刚才的哪些判断需要改？给我一句能直接贴进评审的最终结论。不要用工具。';

test('one room answer is different from one sentence per speaker or a quoted example', () => {
  for (const text of [review, '只要一句话。', '请用一句话总结。', '给我１句结论，不用工具。', 'Reply in one sentence.',
    '更正，每人每天最多两场。最后只给我一句结论。', '每人每周有五次机会，能再试吗？只用一句话回答。']) {
    assert.equal(answerFormat(text), 'sentence', text);
  }
  for (const text of ['每人一句话', '每位成员，给我一句结论。', '先讨论再定稿，给我一句话', '每条最多两句话',
    '不要只给我一句话', '示例“给我一句话”', '> 给我一句话', '示例\n~~~\n给我一句话\n~~~', '给我一句话，再写三条建议',
    'Each of you, reply in one sentence.', '你们互相认识一下', '每人每天最多说一次，给我一句话', '每人各写一句。只给我一句话']) {
    assert.equal(answerFormat(text), undefined, text);
  }
});

test('room @ addresses require unambiguous public prose and never broadcast', () => {
  const people = ['作者', '核对', '核对数据', '同名', '同名', 'QA', '汇总'].map((name, id) => ({ name, id }));
  const parse = text => mentions(text, people, people[0]).map(m => m.name);
  assert.deepEqual(parse('@同名 @作者 @所有人 abc@QA.org @qa-team @外人'), []);
  assert.deepEqual(parse('请 @核对数据，@核对数据 ＠qa @汇总'), ['核对数据', 'QA']);
  assert.deepEqual(parse('> @核对\n`@核对` [@QA](url) “@核对”\n~~~js\n@QA\n~~~'), []);
});

test('room members address each other, resolve work and keep each contribution across restart', async t => {
  const { service, faux, fauxAssistantMessage, fauxThinking, fauxText } = await chatDurable(t, { groupOnly: true });
  const { chatGroupCreate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const memberIds = ['作者', '核对', '读者'].map(name => saveChatBot({ name, description: name + '职责', instructions: name + '私有要求' }));
  const { id, group } = await chatGroupCreate({ memberIds, settings: { roomReadOnly: false } });
  const send = (input, watch = () => {}) => service.temporaryPrompt(1, input, watch);
  const input = (text, extra) => ({ id, text, requestId: randomUUID(), groupRevision: group.revision, discussion: true, ...extra });
  const contexts = [];
  function responses(...texts) {
    contexts.length = 0;
    faux.setResponses(texts.map(text => request => {
      contexts.push(JSON.stringify(request));
      return fauxAssistantMessage([fauxThinking('不公开'), fauxText(text)]);
    }));
  }
  const direct = { discussion: undefined, recipientIds: [memberIds[0]] };
  const question = input('一起核实 2+3，再给出结论。', direct);
  const history = async req => (await service.temporaryRead(id)).messages.filter(row => row.chatRequestId === req.requestId);
  responses('@核对 请计算合计', 'WORK 计算合计', '合计5', 'REPLY', '结论是5，感谢 @核对');
  await send(question);
  assert.equal(contexts.length, 5);
  assert.doesNotMatch(contexts[1] + contexts[3], /私有要求|不公开/);
  assert.match(contexts[2], /核对私有要求/);
  assert.doesNotMatch(contexts[2], /作者私有要求/);
  assert.match(contexts[4], /合计5/);
  const saved = await history(question);
  assert.deepEqual(saved.slice(1).map(row => row.chatSpeaker.name), ['作者', '核对', '作者']);
  assert.deepEqual(saved[2].chatSpeaker.work, { title: '计算合计', from: '作者' });
  assert.equal(saved[3].chatSpeaker.replyIndex, 2);
  assert.deepEqual(saved.slice(1).map(row => row.chatSpeaker.replyToIndex), [undefined, 0, 1]);
  assert.doesNotMatch(JSON.stringify(saved), /REPLY|WORK|不公开/);
  await service.shutdownTemporaryChats();
  assert.deepEqual(await history(question), saved);
  const replay = [];
  await send(question, row => { if (row.type === 'message') replay.push(row.message); });
  assert.deepEqual(replay, saved);
  assert.equal(contexts.length, 5);
  const quote = { requestId: question.requestId, text: '结论是5', speakerId: memberIds[0] };
  await assert.rejects(send(input('请解释', { ...direct, chatQuote: quote })), /原文/);
  responses('2加3');
  await send(input('请解释', { ...direct, chatQuote: { ...quote, replyIndex: 2 } }));

  responses('@读者 你好！@核对 你做什么？', '@作者 你好！', '@读者 你好！');
  const intro = input('你们互相认识一下');
  await send(intro);
  const greetings = (await history(intro))[0].chatRecipients;
  assert.deepEqual(greetings.map(item => item.name), ['作者', '读者', '核对']);
  assert.deepEqual(greetings.map(item => item.replyToIndex), [undefined, 0, 0]);
  assert.ok(greetings.every(item => !item.work));
  assert.equal(contexts.length, 3);
  assert.match(contexts[0], /同伴的准确点名方式/);
  assert.match(contexts[1], /接住前一位/);
  for (const context of contexts) assert.doesNotMatch(context, /独立复算|最小反例|主动 @ 一到两位/);

  responses('@读者，早！', '@作者 早！', '早呀！');
  const mutual = input('互相打个招呼');
  await send(mutual);
  assert.equal(contexts.length, 3);
  assert.match(contexts[0], /直接用 @名字/);
  assert.match(contexts[1], /这次回应/);
  assert.match(contexts[1], /@读者，早！/);
  assert.doesNotMatch(contexts[1], /合计5|@核对 你做什么/);
  assert.ok((await history(mutual))[0].chatRecipients.every(member => !member.work));

  responses('早！', '早呀！', '早上好！');
  await send(input('大家早上好'));
  assert.equal(contexts.length, 3);
  for (const context of contexts) {
    assert.match(context, /简短回应一句/);
    assert.match(context, /大家早上好/);
    assert.doesNotMatch(context, /独立复算|准确点名方式|主动 @ 一到两位|合计5|@读者，早！/);
  }

  responses('CHAT 2', '啊？就差一个人！');
  const casual = input('最后一盒被前面的人买走了……');
  await send(casual);
  assert.equal(contexts.length, 2);
  assert.match(contexts[1], /核对私有要求/);
  assert.doesNotMatch(contexts[1], /独立复算|最小反例|主动 @ 一到两位|作者私有要求/);
  assert.equal((await history(casual))[1].chatSpeaker.name, '核对');

  responses('PLAY 2', '@作者 你猜是谁？', 'REPLY', '该不会是你哥吧？');
  const callback = input('他一转身我才认出来。');
  await send(callback);
  assert.equal(contexts.length, 4);
  assert.ok(!contexts[0].includes(memberIds[1]));
  assert.match(contexts[1], /就差一个人/);
  assert.match(contexts[1], /上一句是你说的/);
  assert.match(contexts[1], /跟对方一起玩/);
  assert.match(contexts[3], /跟对方一起玩/);
  assert.match(contexts[3], /你猜是谁/);
  assert.doesNotMatch(contexts[3], /核对私有要求|独立复算|上一句是你说的/);
  const spoken = (await history(callback)).slice(1).map(row => row.chatSpeaker);
  assert.deepEqual(spoken.map(row => row.name), ['核对', '作者']);
  assert.equal(spoken[1].replyToIndex, 0);
  assert.ok(spoken.every(row => !row.work));

  responses('CHAT 2', '等了这么久，确实挺失落的。');
  await send(input('说真的，今天其实挺难受的。'));
  assert.equal(contexts.length, 2);
  assert.doesNotMatch(contexts[1], /跟对方一起玩|上一句是你说的/);
  assert.match(contexts[1], /别为了活跃气氛硬开玩笑/);

  for (const decision of ['2', 'WORK 2 评审', 'OPEN']) {
    responses(decision, '不建议上线。@读者 请补充');
    const final = input(review);
    const progress = [];
    await send(final, event => progress.push(event));
    const rows = await history(final);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].chatSpeaker.name, decision === 'OPEN' ? '作者' : '核对');
    assert.equal(rows[1].chatSpeaker.work, undefined);
    assert.equal(contexts.length, 2);
    assert.match(contexts[1], /全文只写一句话/);
    assert.match(contexts[1], /合计5/);
    assert.deepEqual(progress.filter(event => event.type === 'speaker').map(event => event.total), [1]);
    assert.equal(progress.filter(event => event.type === 'choosing').length, 1);
  }
  responses('FINAL 2', '应按有效数量判断。@作者');
  const unified = input('请把前面的结果合成一份评审稿。');
  await send(unified);
  assert.equal(contexts.length, 2);
  assert.equal((await history(unified))[1].chatSpeaker.name, '核对');
  assert.match(contexts[1], /唯一答复/);
  assert.doesNotMatch(contexts[1], /全文只写一句话/);

  responses('2', '可以。@作者 再确认一下。');
  const onePost = input('更正，每人每天最多两场。只给我一份最终结论。');
  await send(onePost);
  assert.equal(contexts.length, 2);
  assert.equal((await history(onePost)).length, 2);
  assert.match(contexts[1], /唯一答复/);
  assert.doesNotMatch(contexts[1], /全文只写一句话/);

  for (const text of ['只讨论，不要分工。这条规则怎么样？', '这次只讨论方案，不要给任何人派任务。']) {
    responses('WORK 1 核对方案', '@核对 这条边界合理吗？', 'WORK 核对边界', '合理。');
    const chatOnly = input(text);
    await send(chatOnly);
    const chatPosts = (await history(chatOnly)).slice(1).map(row => row.chatSpeaker);
    assert.deepEqual(chatPosts.map(row => row.name), ['作者', '核对']);
    assert.equal(chatPosts[1].replyToIndex, 0);
    assert.ok(chatPosts.every(row => !row.work));
    assert.equal(contexts.length, 4);
  }

  responses('一句话。@读者');
  await send(input('请用一句话总结', direct));
  assert.equal(contexts.length, 1);
  responses('第一位', '第二位');
  await send(input('请用一句话总结', { discussion: undefined, recipientIds: memberIds.slice(0, 2) }));
  assert.equal(contexts.length, 2);

  responses('@核对 请复核边界', 'WORK 核对60秒边界', '@作者 60 秒属于分钟档。', '比较条件应包含等号。谢谢 @核对');
  const report = input('找同伴核对原文后给出修改结论', direct);
  await send(report);
  assert.equal(contexts.length, 4);
  assert.match(contexts[3], /60 秒属于分钟档/);
  assert.match(contexts[3], /保留本轮已经确认的修正/);
  const sequence = (await history(report)).slice(1).map(row => row.chatSpeaker);
  assert.deepEqual(sequence.map(item => item.name), ['作者', '核对', '作者']);
  assert.deepEqual(sequence.filter(item => item.work).map(item => item.work.from), ['作者']);

  responses('1', '@核对 你觉得有歧义吗？', 'REPLY', '@作者 你指的是哪一段？', 'REPLY', '第二段 @核对');
  const back = input('一起讨论文案');
  await send(back);
  assert.deepEqual((await history(back)).slice(1).map(m => m.chatSpeaker.id), [memberIds[0], memberIds[1], memberIds[0]]);
  assert.equal(contexts.length, 6);
  assert.match(contexts[4], /yourPost/);
  assert.match(contexts[5], /更正原答案/);
  assert.match(contexts[5], /保留本轮已经确认的修正/);
  assert.ok((await history(back))[0].chatRecipients.every(member => !member.work));

  responses('@核对 包含边界吗？', 'REPLY', '@作者 原文写的是含当日。', 'PASS');
  const settled = input('讨论日期，清楚了就停', direct);
  await send(settled);
  assert.equal(contexts.length, 4);
  assert.equal((await history(settled)).length, 3);

  responses('@核对 请核对日期。@读者 看一下语气。', 'WORK 核对日期', 'REPLY',
    '原文包含当日。', '语气合适。', 'REPLY', '应包含当日。');
  const intervening = input('请找同伴核对后给出结论', direct);
  await send(intervening);
  const thread = (await history(intervening)).slice(1).map(row => row.chatSpeaker);
  assert.deepEqual(thread.map(row => row.name), ['作者', '核对', '读者', '作者']);
  assert.deepEqual(thread.map(row => row.replyToIndex), [undefined, 0, 0, 1]);
  assert.match(contexts[6], /本轮第 2 条成员发言，来自.{1,4}核对/);
  assert.equal(thread.at(-1).work, undefined);

  responses('@核对 @读者 两位分别核对日期。', 'WORK 核对日期', 'WORK 核对日期',
    '日期无误。', '包含当日。', 'REPLY', '当日有效。');
  const duplicate = input('请同伴从不同角度核对日期', direct);
  await send(duplicate);
  const byName = (await history(duplicate)).slice(1).map(row => row.chatSpeaker);
  assert.deepEqual(byName.map(row => row.name), ['作者', '核对', '读者', '作者']);
  assert.deepEqual(byName.map(row => row.replyToIndex), [undefined, 0, 0, 1]);
  assert.equal(byName.filter(row => row.work).length, 1);

  responses('@核对 请核对数字。@读者 请读原文。', 'WORK 核算', 'REPLY',
    '@作者 数字无误。', '@核对 原文还有限定范围吗？', 'REPLY', '只统计已完成的项目。', '应按完成量计算。');
  const lateQuestion = input('核对数字和原文后再给我最终判断', direct);
  await send(lateQuestion);
  const sequenceWithFollowup = (await history(lateQuestion)).slice(1).map(row => row.chatSpeaker);
  assert.deepEqual(sequenceWithFollowup.map(row => row.name), ['作者', '核对', '读者', '核对', '作者']);
  assert.equal(sequenceWithFollowup.at(-1).replyToIndex, 1);
  assert.match(contexts.at(-1), /只统计已完成的项目/);

  responses('WORK 列要点', 'WORK 核数字', 'PASS', '先列要点，@核对 请核数字', '已核对');
  const open = input('你们一起合作分析，分别列要点、核数字');
  const events = [];
  await send(open, event => events.push(event));
  assert.deepEqual(events.find(event => event.peerIds).peerIds, memberIds);
  assert.deepEqual(events.filter(event => event.peerIds).map(event => event.peerIds.length), [3, 2, 1]);
  assert.deepEqual(events.filter(event => event.type === 'speaker').map(event => event.waitingIds), [[memberIds[1]], []]);
  assert.deepEqual((await history(open))[0].chatRecipients.map(member => member.work.title), ['列要点', '核数字']);
  assert.match(contexts[0], /核对职责/);
  assert.match(contexts[1], /作者职责/);
  assert.doesNotMatch(contexts.slice(0, 3).join(''), /私有要求|不公开/);
  assert.match(contexts[3], /核数字/);
  assert.match(contexts[4], /先列要点/);
  assert.match(contexts[4], /在你认领后提到了你/);
  assert.equal(contexts.length, 5);
  assert.equal((await history(open))[2].chatSpeaker.work.from, undefined);

  responses('WORK 写说明', 'WORK 核数字', 'WORK 读说明', '@读者 请看看歧义。', '数字无误。', '第二句有歧义。');
  const delayed = input('大家一起检查说明和数据');
  await send(delayed);
  const posts = (await history(delayed)).slice(1).map(row => row.chatSpeaker);
  assert.deepEqual(posts.map(row => row.replyToIndex), [undefined, undefined, 0]);
  assert.equal(posts[2].work.from, undefined);

  responses('WORK 核对边界', 'WORK 设计用例', 'PASS', '取大于五。', '@作者 边界包括五，修正一下。',
    'WORK 核对边界', '改为大于等于五。');
  const revision = input('大家一起核对边界和设计用例');
  await send(revision);
  const reviewed = (await history(revision))[0].chatRecipients;
  assert.deepEqual(reviewed.map(row => row.name), ['作者', '核对', '作者']);
  assert.deepEqual(reviewed.map(row => row.work?.title), ['核对边界', '设计用例', undefined]);
  assert.match(contexts[5], /previousWork/);
  assert.match(contexts[6], /更正原答案/);
  assert.equal(contexts.length, 7);

  responses('WORK 核对边界', 'WORK 设计用例', 'PASS', '取大于等于五。', '@作者 请再写一份变更说明，谢谢。',
    'WORK 撰写变更说明', '已补充变更说明。', 'PASS');
  const extra = input('你们一起检查并视情况补充文档');
  await send(extra);
  assert.deepEqual((await history(extra))[3].chatSpeaker.work, { title: '撰写变更说明', from: '核对' });

  responses('@核对 请核对原文', 'WORK 核对原文', '已核实，感谢 @读者', 'PASS', 'REPLY', '最终结论');
  const thanks = input('合作核对后给出结论', direct);
  await send(thanks);
  assert.deepEqual((await history(thanks)).slice(1).map(row => row.chatSpeaker.name), ['作者', '核对', '作者']);

  responses('WORK 1 写短评', '@核对 感谢此前帮助！', '0');
  const pass = input('协作写短评');
  await send(pass);
  assert.equal((await history(pass)).length, 2);
  assert.equal((await history(pass))[1].chatSpeaker.work.title, '写短评');

  responses('感谢 @核对！');
  const acknowledgement = input('请回应一下', direct);
  await send(acknowledgement);
  assert.equal(contexts.length, 1);

  responses('谢谢 @核对！还剩几条？', 'REPLY', '还有两条。');
  const followup = input('请再确认数量', direct);
  await send(followup);
  assert.equal((await history(followup)).length, 3);

  responses('@核对 请检查');
  await send(input('只请作者回答', direct));
  assert.equal(contexts.length, 1);
  responses('@核对 请检查');
  const stop = input('一起检查', direct);
  let stopping;
  await assert.rejects(send(stop, event => {
    if (event.type === 'choosing') stopping = service.stopTemporary(1, id);
  }), /已停止/);
  await stopping;
  assert.equal((await history(stop))[0].chatDiscussionStopped, true);
  await assert.rejects(send(stop), /已停止/);
  assert.equal(contexts.length, 1);
});
