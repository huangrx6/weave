'use strict';

const { chatDurable } = require('./helpers/chat-durable.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');

test('one group turn cannot cross model sources even when both advertise the same model', async t => {
  const fixture = await chatDurable(t);
  const { service, models, faux, fauxAssistantMessage, fauxText } = fixture;
  const { chatGroupCreate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { createModels } = await import('@earendil-works/pi-ai');
  const { fauxProvider } = await import('@earendil-works/pi-ai/providers/faux');
  const replacement = createModels();
  const other = fauxProvider({ api: faux.api, provider: faux.provider.id, tokensPerSecond: 10000,
    models: [{ id: 'faux-1', input: ['text', 'image'] }] });
  replacement.setProvider(other.provider);
  const switchSource = () => fixture.replaceModels(replacement);
  const members = ['编辑', '核对'].map(name => saveChatBot({ name, description: name + '工作', instructions: name + '要求' }));
  const response = text => fauxAssistantMessage([fauxText(text)]);
  const changed = /房间模型配置已变化，请确认模型后重新发送/;
  async function groupChat() {
    fixture.replaceModels(models);
    const { id, group } = await chatGroupCreate({ title: '核对周报', memberIds: members });
    const events = [];
    const send = (watch, options = { discussion: true }) => service.temporaryPrompt(1, {
      id, requestId: randomUUID(), groupRevision: group.revision, text: '本周工作', ...options,
    }, event => { events.push(event); watch?.(event); });
    return { id, send, events };
  }

  await t.test('a stale invalid selection cannot fall back to the first speaker', async () => {
    const { send, events } = await groupChat();
    faux.setResponses([() => { switchSource(); return response('invalid'); }]);
    await assert.rejects(send(), changed);
    assert.equal(events.some(event => ['speaker', 'discussionNotice'].includes(event.type)), false);
    assert.equal(other.state.callCount, 0);
  });

  await t.test('the first answer survives without exposing it to another selection request', async () => {
    const { id, send, events } = await groupChat();
    const before = faux.state.callCount;
    faux.setResponses([response('2'), () => { switchSource(); return response('已核对'); }, response('0')]);
    await assert.rejects(send(), changed);
    assert.equal(faux.state.callCount, before + 2);
    assert.equal(other.state.callCount, 0);
    assert.equal(events.some(event => event.type === 'discussionNotice'), false);
    assert.match(JSON.stringify((await service.temporaryRead(id)).messages), /已核对/);
  });

  await t.test('an all-room greeting checks the source before the next speaker without selecting anyone', async () => {
    const { id, send, events } = await groupChat();
    const before = faux.state.callCount;
    faux.setResponses([() => { switchSource(); return response('你好呀'); }, response('不应发出')]);
    await assert.rejects(send(undefined, { discussion: true, text: '你们好啊' }), changed);
    assert.equal(faux.state.callCount, before + 1);
    assert.equal(other.state.callCount, 0);
    assert.equal(events.some(event => event.type === 'choosing'), false);
    assert.deepEqual((await service.temporaryRead(id)).messages[0].chatRecipients.map(bot => bot.id), [members[0]]);
  });

  await t.test('replacement in the same catalog is detected before the next named speaker', async () => {
    const { send } = await groupChat();
    faux.setResponses([response('编辑完成')]);
    try {
      await assert.rejects(send(event => {
        if (event.type === 'speaker' && event.index === 2) models.setProvider(other.provider);
      }, { recipientIds: members }), changed);
      assert.equal(other.state.callCount, 0);
    } finally {
      models.setProvider(faux.provider);
    }
  });

  await t.test('a source change during credential lookup blocks selection and actual Durable dispatch', async () => {
    const getAuth = models.getAuth;
    try {
      for (const switchAt of [1, 2]) {
        const { send, events } = await groupChat();
        const before = faux.state.callCount;
        let lookups = 0;
        models.getAuth = async (...args) => {
          const result = await getAuth.apply(models, args);
          if (++lookups === switchAt) switchSource();
          return result;
        };
        faux.setResponses([response('1'), response('不应发出')]);
        await assert.rejects(send(), changed);
        assert.equal(faux.state.callCount, before + switchAt - 1);
        assert.equal(other.state.callCount, 0);
        assert.equal(events.some(event => event.type === 'discussionNotice'), false);
      }
    } finally {
      models.getAuth = getAuth;
    }
  });

  await t.test('a change between admission and dispatch stops this turn but the user can resend', async () => {
    const { send } = await groupChat();
    const before = faux.state.callCount;
    faux.setResponses([response('1'), response('不应发出')]);
    await assert.rejects(send(event => { if (event.type === 'speaker') switchSource(); }), changed);
    assert.equal(faux.state.callCount, before + 1);
    assert.equal(other.state.callCount, 0);
    other.setResponses([response('2'), response('新来源'), response('0')]);
    await send();
    assert.equal(other.state.callCount, 3);
  });

  await t.test('a parallel personal chat can use the replacement while the old group is choosing', async () => {
    const { send } = await groupChat();
    const choosing = Promise.withResolvers();
    const resume = Promise.withResolvers();
    faux.setResponses([async () => {
      choosing.resolve();
      await resume.promise;
      return response('1');
    }]);
    const pending = assert.rejects(send(), changed);
    await choosing.promise;
    try {
      switchSource();
      const id = randomUUID();
      other.setResponses([response('并行对话')]);
      await service.temporaryPrompt(1, { id, requestId: randomUUID(), text: '问候' }, () => {});
      assert.match(JSON.stringify((await service.temporaryRead(id)).messages), /并行对话/);
    } finally {
      resume.resolve();
      await pending;
    }
  });

  await t.test('a committed endpoint change is visible before runtime publication, unrelated metadata is ignored', async () => {
    const { send } = await groupChat();
    const id = faux.provider.id;
    fixture.db.upsertProvider({ id, baseUrl: 'https://first.invalid' });
    faux.setResponses([() => {
      fixture.db.upsertProvider({ id, name: '新显示名' });
      return response('1');
    }, response('正常回答'), response('0')]);
    await send();
    faux.setResponses([() => {
      fixture.db.upsertProvider({ id, baseUrl: 'https://second.invalid' });
      return response('1');
    }]);
    await assert.rejects(send(), changed);
  });
});
