'use strict';

const { chatDurable } = require('./helpers/chat-durable.cjs');
const { invitation, invitesDuet } = require('../../electron/main/domains/temporary-chat/room-address.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');

test('the local shortcut only handles stand-alone collective invitations', () => {
  for (const text of ['你们好啊', '大家早！', '你们好呀 👋', '哈喽，各位！', 'Hello, everyone!', '请全员打个招呼']) {
    assert.equal(invitation(text), 'greeting', text);
  }
  for (const text of ['互相打个招呼', '你们相互问好', '大家互相打声招呼吧']) {
    assert.equal(invitation(text), 'peerGreeting', text);
  }
  for (const text of ['请全员自我介绍', '你们互相认识一下', '你们互相认识一下，了解一下各自的职责。', '大家各自用一句话介绍自己吧']) {
    assert.equal(invitation(text), 'introductions', text);
  }
  for (const text of ['每人都说说', '请大家分别发表意见', '全员回复一下']) {
    assert.equal(invitation(text), 'everyone', text);
  }
  for (const text of ['请翻译“你们好”', '大家好，不用回答', '你们好啊，谁能帮我？', '你们好，只让编辑说说', '你们好像理解错了',
    '你好', '大家都说这有问题', '每人都说说，除了编辑', '不要全员问好', '你们好啊，其他人不用回复', '大家好，请用一句话回答这个问题']) {
    assert.equal(invitation(text), undefined, text);
  }
});

test('collective room invitations keep ordinary Durable attribution, stop and usage semantics', async t => {
  const { service, db, faux, fauxAssistantMessage, fauxText } = await chatDurable(t, { groupOnly: true });
  const { chatGroupCreate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const { saveChatBot, deleteChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const names = ['编辑', '核对', '读者', '运营', '开发', '设计'];
  const memberIds = names.map(name => saveChatBot({ name, description: name + '工作', instructions: name + '私有要求' }));
  const { id, group } = await chatGroupCreate({ title: '打招呼', memberIds, settings: { roomReadOnly: false } });
  const contexts = [];
  const events = [];
  const ask = (text, extra) => ({ id, groupRevision: group.revision, requestId: randomUUID(), discussion: true, text, ...extra });
  const send = (input, watch) => service.temporaryPrompt(1, input, event => { events.push(event); watch?.(event); });
  const history = async input => (await service.temporaryRead(id)).messages.filter(row => row.chatRequestId === input.requestId);
  const ledger = () => db.db.prepare('SELECT request_id FROM weave_request_events WHERE conversation_public_id=?').all('temp:' + id);
  function responses(...texts) {
    contexts.length = 0;
    events.length = 0;
    faux.setResponses(texts.map(text => request => {
      contexts.push(JSON.stringify(request));
      return fauxAssistantMessage([fauxText(text)]);
    }));
  }

  await t.test('two invited improvisers keep the story and speak once each without a further decision', async () => {
    const members = names.slice(0, 2).map(name => ({ name }));
    const text = '换个话题，你俩即兴演一下刚才那杯咖啡和冰块，咖啡先开口，冰块接一句就好。';
    assert.equal(invitesDuet(text, [...members, { name: '观众' }]), false);
    for (const other of ['你俩不要对戏，每人一句', '你俩即兴演个故事，核对先说，编辑接一句',
      '你俩核对需求，每人一句', '你俩看看这句「即兴对戏，一人一句」', text + '然后提交报告。']) {
      assert.equal(invitesDuet(other, members), false, other);
    }
    const pairIds = memberIds.slice(0, 2);
    const room = await chatGroupCreate({ memberIds: pairIds, settings: { roomReadOnly: false } });
    const say = text => send(ask(text, { id: room.id, groupRevision: room.group.revision }));
    responses('CHAT 2', '这家店的字好难认。', '你怎么画歪了？', '我正在融化。');
    await say('今天喝了杯咖啡。');
    await say(text);
    assert.equal(contexts.length, 4);
    assert.match(contexts[2], /这家店的字好难认/);
    assert.match(contexts[3], /你怎么画歪了/);
    assert.doesNotMatch(contexts[3], /编辑私有要求/);
    const pair = (await service.temporaryRead(room.id)).messages.slice(-2).map(row => row.chatSpeaker);
    assert.deepEqual(pair.map(bot => bot.id), pairIds);
    assert.equal(pair[1].replyToIndex, 0);
    assert.ok(pair.every(bot => !bot.work));
  });

  const greeting = ask('你们好啊');
  const answers = names.map(name => name + '向大家问好');
  await t.test('all six answer once with their own instructions, no router or duplicate generation', async () => {
    responses(...answers);
    await Promise.all([send(greeting), send(greeting)]);
    assert.equal(contexts.length, 6);
    assert.equal(events.some(row => row.type === 'choosing'), false);
    assert.deepEqual(events.filter(row => row.type === 'speaker').map(row => [row.speaker.id, row.total]), memberIds.map(id => [id, 6]));
    for (const [index, context] of contexts.entries()) {
      assert.ok(context.includes(names[index] + '私有要求'));
      assert.equal(names.some((name, i) => i !== index && context.includes(name + '私有要求')), false);
      if (index) assert.ok(context.includes(answers[index - 1]));
    }
    assert.equal(ledger().length, 6);
    assert.ok(ledger().every(row => row.request_id.startsWith('chat:')));
  });

  await t.test('reopen and replay all answers, quote and name only the last speaker even for a collective greeting', async () => {
    await service.shutdownTemporaryChats();
    const saved = await history(greeting);
    assert.deepEqual(saved[0].chatRecipients.map(bot => bot.id), memberIds);
    assert.deepEqual(saved.slice(1).map(row => row.chatSpeaker.id), memberIds);
    responses('只回复一次');
    await send(greeting);
    assert.deepEqual(events.filter(event => event.type === 'message').map(row => row.message), saved);
    assert.equal(contexts.length, 0);
    const speakerId = memberIds.at(-1);
    const input = ask('大家好', { discussion: undefined, recipientIds: [speakerId],
      chatQuote: { requestId: greeting.requestId, speakerId, text: answers.at(-1) } });
    await send(input);
    assert.equal(contexts.length, 1);
    assert.deepEqual((await history(input))[0].chatRecipients.map(bot => bot.id), [speakerId]);
    assert.equal(ledger().length, 7);
  });

  await t.test('a more complex invitation can be recognized on the first decision only', async () => {
    responses('ALL', ...answers);
    const input = ask('针对这两种方案，请房间里的每位同伴各提一个风险。');
    await send(input);
    assert.equal(events.filter(row => row.type === 'choosing').length, 1);
    assert.deepEqual((await history(input))[0].chatRecipients.map(bot => bot.id), memberIds);
    assert.equal(ledger().filter(row => row.request_id.startsWith('discussion:')).length, 1);
    assert.equal(ledger().length, 14);
  });

  await t.test('a narrowed question still reaches the best match only', async () => {
    responses('2', '我来核对', '0');
    const input = ask('大家好，只请核对回答，数字准确吗？');
    await send(input);
    assert.equal(contexts.length, 3);
    assert.deepEqual((await history(input))[0].chatRecipients.map(bot => bot.id), [memberIds[1]]);
  });

  await t.test('stopping a greeting never resumes the rest of the room on a duplicate transport request', async () => {
    responses(...answers);
    const input = ask('大家早！');
    let stopping;
    await assert.rejects(send(input, event => {
      if (event.type === 'speaker' && event.index === 2) stopping = service.stopTemporary(1, id);
    }), /已停止/);
    assert.ok(stopping);
    await stopping;
    assert.ok(contexts.length <= 2);
    const calls = faux.state.callCount;
    await service.shutdownTemporaryChats();
    const saved = await history(input);
    assert.equal(saved[0].chatDiscussionStopped, true);
    assert.deepEqual(saved[0].chatRecipients.map(bot => bot.id), memberIds.slice(0, 2));
    assert.equal(saved[1].content[0].text, answers[0]);
    await assert.rejects(send(input), /已停止/);
    assert.equal(faux.state.callCount, calls);
    assert.deepEqual(await history(input), saved);
  });

  await t.test('unavailable members are skipped and historical attribution is preserved', async () => {
    deleteChatBot(memberIds[1], 1, true);
    responses(...answers.slice(1));
    await assert.rejects(send(ask('你们互相认识一下')), /成员已变更/);
    const input = ask('你们互相认识一下', { groupRevision: (await service.temporaryRead(id)).group.revision });
    await send(input);
    assert.equal(contexts.length, 5);
    assert.deepEqual((await history(input))[0].chatRecipients.map(bot => bot.id), memberIds.filter((_, i) => i !== 1));
    assert.deepEqual((await history(greeting))[0].chatRecipients.map(bot => bot.id), memberIds);
  });
});
