'use strict';

const { chatDurable } = require('./helpers/chat-durable.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');

test('on-demand group discussion uses the original Durable group and only admitted speakers', async t => {
  const { service, db, faux, fauxAssistantMessage, fauxThinking, fauxText } = await chatDurable(t, { groupOnly: true });
  const { chatGroupCreate, chatGroupUpdate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const members = ['编辑', '核对', '读者', '运营'].map(name =>
    saveChatBot({ name, description: name + '工作', instructions: name + '私有要求' }));
  const [editor, checker, reader, fourth] = members;
  const { id, group } = await chatGroupCreate({ title: '核对周报', memberIds: members, settings: { roomReadOnly: false } });
  const contexts = [];
  const events = [];
  const ask = (text, input) => ({ id, requestId: randomUUID(), groupRevision: group.revision, discussion: true, text, ...input });
  const send = (payload, watch) => service.temporaryPrompt(1, payload, event => { events.push(event); watch?.(event); });
  const history = async question => (await service.temporaryRead(id)).messages.filter(row => row.chatRequestId === question.requestId);
  const responses = (...texts) => {
    contexts.length = 0;
    events.length = 0;
    faux.setResponses(texts.map(text => request => {
      contexts.push(JSON.stringify(request));
      return fauxAssistantMessage([fauxThinking('不公开的草稿'), fauxText(text)]);
    }));
  };

  await t.test('invalid mode combinations, plugins and stale membership never reach a model', async () => {
    for (const invalid of [{ discussion: 'true' }, { groupRevision: undefined }, { groupRevision: -1 },
      { recipientIds: [] }, { recipientIds: [reader] }, { botId: editor }, { mountedPlugins: ['tools'] }]) {
      await assert.rejects(send(ask('不能发送', invalid)), /房间|成员/);
    }
    assert.equal(faux.state.callCount, 0);
  });

  const first = ask('请核对数字', { textFiles: [{ name: '数字.txt', text: '附件内的原文' }] });
  await t.test('early finish after the best match with no spurious unfinished speakers or private selection input', async () => {
    responses('2', '确认数字相符', '0', '不应再回复');
    const pending = send(first);
    assert.throws(() => chatGroupUpdate({ id, revision: 1, memberIds: [editor, reader] }), /停止/);
    await Promise.all([pending, send(first)]);
    assert.equal(contexts.length, 3);
    assert.match(contexts[0], /数字.txt/);
    assert.match(contexts[1], /核对私有要求/);
    assert.match(contexts[1], /附件内的原文/);
    assert.match(contexts[2], /确认数字相符/);
    for (const index of [0, 2]) assert.doesNotMatch(contexts[index], /附件内的原文|私有要求|不公开的草稿/);
    assert.deepEqual(events.filter(row => row.type === 'choosing').map(row => row.index), [1, 2]);
    assert.deepEqual(events.filter(row => row.type === 'speaker').map(row => row.speaker.id), [checker]);
    const saved = await history(first);
    assert.equal(saved.length, 2);
    const decisions = db.db.prepare(`SELECT conversation_title, workspace FROM weave_request_events
      WHERE conversation_public_id=? AND request_id LIKE 'discussion:%'`).all('temp:' + id);
    assert.equal(decisions.length, 2);
    assert.ok(decisions.every(row => row.conversation_title === '核对周报' && !row.workspace));
    assert.equal(saved[0].chatDiscussion, true);
    assert.deepEqual(saved[0].chatRecipients.map(member => member.id), [checker]);
    assert.doesNotMatch(JSON.stringify(saved), /candidates|不公开的草稿|私有要求/);
  });

  const several = ask('请几位从不同角度补充');
  const expected = [reader, editor, fourth];
  await t.test('select after each answer from remaining candidates and cap discussion at three participants', async () => {
    responses('3', '阅读感受', '1', '编辑建议', '2', '运营建议', '额外请求');
    await send(several);
    assert.equal(contexts.length, 6);
    assert.match(contexts[0], /确认数字相符/);
    assert.doesNotMatch(contexts[0], /附件内的原文|私有要求|不公开的草稿/);
    assert.match(contexts[2], /阅读感受/);
    assert.match(contexts[3], /阅读感受/);
    assert.doesNotMatch(contexts[3], /读者私有要求/);
    assert.match(contexts[4], /编辑建议/);
    assert.deepEqual(events.filter(row => row.type === 'speaker').map(row => row.speaker.id), expected);
    assert.deepEqual((await history(several))[0].chatRecipients.map(row => row.id), expected);
  });

  await t.test('restart, retry, quote the second reply and reject a misattributed quote', async () => {
    await service.shutdownTemporaryChats();
    const saved = await history(several);
    assert.deepEqual(saved.slice(1).map(row => row.chatSpeaker.id), expected);
    const calls = faux.state.callCount;
    events.length = 0;
    await send(several);
    assert.equal(faux.state.callCount, calls);
    assert.deepEqual(events.filter(row => row.type === 'message').map(row => row.message), saved);
    const quote = { requestId: several.requestId, text: '编辑建议', speakerId: editor };
    const reply = ask('再精简', { discussion: undefined, chatQuote: quote, recipientIds: [checker] });
    await assert.rejects(send({ ...reply, chatQuote: { ...quote, speakerId: reader } }), /原文/);
    responses('好');
    await send(reply);
    assert.equal(contexts.length, 1);
    assert.equal((await history(reply))[0].chatQuote.speakerName, '编辑');
    assert.equal((await history(reply))[0].chatDiscussion, undefined);
  });

  await t.test('invalid decision before or after an answer degrades to a single public answer', async () => {
    for (const [input, expectedId] of [[['不合法', '首位回答'], editor], [['2', '已有回答', '99'], checker]]) {
      responses(...input, '不应调用');
      const payload = ask('简单问题');
      await send(payload);
      assert.equal(contexts.length, input.length);
      const saved = await history(payload);
      assert.equal(saved.length, 2);
      assert.equal(saved[1].chatSpeaker.id, expectedId);
      assert.equal(events.filter(event => event.type === 'discussionNotice').length, 1);
      assert.equal(saved[1].content[0].text, input[1]);
    }
  });

  await t.test('a failed second speaker survives a restart, without retrying selection or admitting a third', async () => {
    const payload = ask('需要校对');
    responses('1', '初稿', '1', '', '不能继续');
    await assert.rejects(send(payload), /核对 尚未完成回复/);
    assert.equal(contexts.length, 4);
    await service.shutdownTemporaryChats();
    const saved = await history(payload);
    assert.deepEqual(saved[0].chatRecipients.map(row => row.id), [editor, checker]);
    assert.match(saved.at(-1).errorMessage, /正文/);
    events.length = 0;
    await assert.rejects(send(payload), /核对 尚未完成回复/);
    assert.deepEqual(events.filter(row => row.type === 'message').map(row => row.message), saved);
    assert.equal(contexts.length, 4);
  });

  await t.test('stop while choosing never admits an unselected member and keeps existing replies', async () => {
    for (const index of [1, 2, 3]) {
      responses('2', '保留的回答', '1', '保留的第二条回答', '不应调用');
      const payload = ask('什么时候停止');
      let stopping;
      await assert.rejects(send(payload, event => {
        if (event.type === 'choosing' && event.index === index) stopping = service.stopTemporary(1, id);
      }), /已取消|已停止/);
      assert.ok(stopping);
      await stopping;
      assert.equal(contexts.length, 2 * (index - 1));
      const saved = await history(payload);
      assert.equal(saved.length, index === 1 ? 0 : index);
      const stops = events.filter(event => event.type === 'discussionStopped');
      if (index === 1) {
        assert.deepEqual(stops, []);
        continue;
      }
      assert.deepEqual(stops, [{ type: 'discussionStopped', requestId: payload.requestId }]);
      assert.equal(saved[0].chatDiscussionStopped, true);
      assert.deepEqual(saved[0].chatRecipients.map(row => row.id), [checker, editor].slice(0, index - 1));

      // Later questions must not see marker text, lose prior answers or
      // inherit the stop flag. A duplicate request must not restart selection.
      const later = ask('再问一次');
      responses('1', '顺利回答', '0');
      await send(later);
      assert.doesNotMatch(contexts.join(''), /studio\.group-stopped|chatDiscussionStopped/);
      assert.match(contexts[1], /保留的回答/);
      await service.shutdownTemporaryChats();
      assert.deepEqual(await history(payload), saved);
      assert.equal((await history(later))[0].chatDiscussionStopped, undefined);
      events.length = 0;
      const calls = faux.state.callCount;
      await assert.rejects(send(payload), /本轮已停止/);
      assert.deepEqual(events.filter(event => event.type === 'message').map(event => event.message), saved);
      assert.equal(faux.state.callCount, calls);
    }
  });
});
