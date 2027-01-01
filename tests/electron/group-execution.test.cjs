'use strict';

const { chatDurable } = require('./helpers/chat-durable.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const test = require('node:test');

test('room execution isolates models, prompts and read-only tool rounds per speaker', async t => {
  const durable = await import('@earendil-works/pi-durable');
  const { fauxProvider, fauxToolCall } = await import('@earendil-works/pi-ai/providers/faux');
  const calls = [];
  const extension = durable.defineExtension({
    name: 'coding-tools',
    tools: ['read', 'write'].map(name => durable.defineTool({
      name, description: name, replay: 'safe',
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
      async execute() {
        calls.push(name);
        return { output: [{ type: 'text', text: 'INTERNAL_TOOL_RESULT' }] };
      },
    })),
  });
  const { service, models, faux, modelRef, fauxAssistantMessage, db } = await chatDurable(t, { extensions: [extension] });
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { chatGroupCreate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const { subscribeConfirmations, resolveConfirmation } = require('../../electron/main/domains/permissions/index.cjs');
  const { setWindow } = require('../../electron/main/core/state.cjs');
  const { prepareGroupExecution } = require('../../electron/main/domains/temporary-chat/group-execution.cjs');
  const { identity } = require('../../electron/main/domains/temporary-chat/group-turn.cjs');
  const { chats } = require('../../electron/main/domains/temporary-chat/chat-sessions.cjs');
  const other = fauxProvider({ provider: 'other', api: 'other-faux', tokensPerSecond: 10_000,
    models: [{ id: 'review', reasoning: true, input: ['text'] }] });
  models.setProvider(other.provider);
  const first = saveChatBot({ name: '编辑', description: '初稿', instructions: 'PRIVATE_EDITOR' });
  const second = saveChatBot({ name: '校对', description: '核对', instructions: 'PRIVATE_CHECKER',
    model: 'other/review', thinkingLevel: 'high' });
  const memberIds = [first, second];
  const { id, group } = await chatGroupCreate({ memberIds });
  assert.equal(db.getTemporaryChat(id).settings.roomReadOnly, true);
  const { selectPermissionProfile, DEFAULT_PERMISSION_PROFILE_IDS } = require('../../electron/main/core/app-settings.cjs');
  selectPermissionProfile({ scope: 'room', id: DEFAULT_PERMISSION_PROFILE_IDS.full });
  const events = [];
  const payload = extra => ({ id, requestId: randomUUID(), groupRevision: group.revision, text: '请核对', ...extra });
  const send = input => service.temporaryPrompt(17, input, event => events.push(event));
  const settingsForRoom = () => {
    const { runtime, conversation } = chats.get(id);
    return runtime.harness.snapshot(durable.AgentDoc, conversation.id, runtime.context);
  };
  const offered = ({ context }) => context.messages.flatMap(message => message.toolsAdded?.map(tool => tool.name) || []);
  const requests = [];
  const answer = text => (context, options, _, model) => {
    requests.push({ context, reasoning: options.reasoning, continuation: options.disableContinuation,
      cache: options.cacheRetention, provider: model.provider });
    return fauxAssistantMessage(text);
  };

  await t.test('follow switches models and reasoning under one Durable ID, with independent tool-free selection', async () => {
    const before = db.getTemporaryChat(id).durableId;
    faux.setResponses([answer('2'), answer('1'), answer('编辑完成')]);
    other.setResponses([answer('校对完成')]);
    const input = payload({ discussion: true, settings: { modelMode: 'follow' } });
    await send(input);
    assert.deepEqual(requests.map(row => row.provider), [faux.provider.id, 'other', faux.provider.id, faux.provider.id]);
    assert.equal(requests[1].reasoning, 'high');
    assert.equal(requests[3].reasoning, undefined);
    assert.ok(requests.every(row => row.continuation && row.cache === 'none' && !offered(row).length));
    assert.doesNotMatch(JSON.stringify([requests[0], requests[2]]), /PRIVATE_/);
    assert.match(JSON.stringify(requests[1]), /PRIVATE_CHECKER/);
    assert.doesNotMatch(JSON.stringify(requests[3]), /PRIVATE_CHECKER/);
    assert.match(JSON.stringify(requests[3]), /校对完成/);
    assert.equal(db.getTemporaryChat(id).durableId, before);
    assert.notEqual((await settingsForRoom()).compaction?.enabled, false);
    await service.shutdownTemporaryChats();
    const saved = await service.temporaryRead(id);
    assert.deepEqual(saved.messages.slice(1).map(row => row.provider), ['other', faux.provider.id]);
    await send(input);
    assert.equal(requests.length, 4);
    assert.doesNotMatch(JSON.stringify(saved), /PRIVATE_/);
  });

  await t.test('incompatible or deleted models fail before selection or first submission, fixed mode still works', async () => {
    const count = requests.length;
    const images = [{ mimeType: 'image/png', data: 'aGVsbG8=' }];
    await assert.rejects(send(payload({ discussion: true, images })), /校对.*不支持图片/);
    const stale = saveChatBot({ name: '失效', description: '失效模型', model: 'missing/model' });
    const room = await chatGroupCreate({ memberIds: [first, stale] });
    const input = payload({ id: room.id, recipientIds: [first, stale] });
    await assert.rejects(send(input), /失效.*模型/);
    assert.equal((await service.temporaryRead(room.id)).messages.length, 0);
    assert.equal(requests.length, count);
    faux.setResponses([answer('可用'), answer('已切换')]);
    await send({ ...input, modelRef, settings: { modelMode: 'fixed' } });
    assert.deepEqual(requests.slice(-2).map(row => row.provider), [faux.provider.id, faux.provider.id]);
  });

  await t.test('without a room default each explicit model works, and private execution data stays out of identity', async () => {
    const speaker = { id: first, name: '编辑' };
    const single = { speakers: [speaker], recipients: [speaker], index: 0, singleRecipient: true };
    const profiles = new Map([[first, { model: 'other/review', memory: 'PRIVATE_PREFERENCE',
      harnessInstructions: 'ONLY_THIS_PROMPT' }]]);
    const execution = await prepareGroupExecution({ db, room: { models }, group: single, follow: true, profiles,
      requireTextHistory: async () => {} });
    assert.equal(execution.router.model.provider, 'other');
    single.harnessInstructions = execution.speakers.get(first).harnessInstructions;
    single.capabilityContext = 'PRIVATE_CAPABILITY';
    assert.match(identity(single), /ONLY_THIS_PROMPT/);
    assert.match(identity(single), /PRIVATE_CAPABILITY/);
    assert.doesNotMatch(identity(single), /PRIVATE_PREFERENCE/);
    await assert.rejects(prepareGroupExecution({ db, room: { models }, group: { ...single, singleRecipient: false },
      follow: true, profiles }), /点名/);
  });

  const confirmations = [];
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false,
      send(channel, data) { if (channel === 'pi:confirm-request') confirmations.push(data); } }),
  });
  setWindow(win);
  t.after(() => { win.emit('closed'); setWindow(undefined); });
  let approve = true, stopOnRequest;
  t.after(subscribeConfirmations(event => {
    if (event.type !== 'requested') return;
    if (stopOnRequest) return stopOnRequest();
    resolveConfirmation(event.confirmation.id, { accepted: approve });
  }));
  const settings = { modelMode: 'follow', roomReadOnly: true };
  const toolTurn = () => payload({ recipientIds: [first], settings });
  const read = context => {
    requests.push({ context });
    return fauxAssistantMessage([fauxToolCall('read', { path: 'INTERNAL_ARGUMENT.txt' })], { stopReason: 'toolUse' });
  };
  const hidden = /INTERNAL_ARGUMENT|INTERNAL_TOOL_RESULT|toolCall|toolResult/;
  const recentReceipts = () => db.db.prepare(`
    SELECT chat_receipt_json FROM weave_request_events
    WHERE conversation_public_id = ? AND source_kind = 'temporary' ORDER BY rowid DESC LIMIT 2
  `).all('temp:' + id).map(row => JSON.parse(row.chat_receipt_json));

  await t.test('only the active speaker sees approved tool protocol, retry and later questions never replay tools', async () => {
    events.length = 0;
    const input = payload({ recipientIds: [first] });
    faux.setResponses([read, answer('对外结论')]);
    await send(input);
    assert.deepEqual(offered(requests.at(-2)), ['read']);
    assert.equal(confirmations.length, 1);
    assert.deepEqual(confirmations[0].rememberScopes, ['once']);
    assert.equal(confirmations[0].owner.key, 'temporary:' + id);
    const [answerReceipt, callReceipt] = recentReceipts();
    assert.deepEqual(callReceipt.approvals, [{ tool: 'read', decision: '本次批准' }]);
    assert.deepEqual(answerReceipt.approvals, []);
    assert.doesNotMatch(JSON.stringify(callReceipt), hidden);
    assert.deepEqual(calls, ['read']);
    assert.equal((await settingsForRoom()).compaction.enabled, false);
    assert.match(JSON.stringify(requests.at(-1)), /INTERNAL_TOOL_RESULT/);
    assert.doesNotMatch(JSON.stringify(events), hidden);
    await service.shutdownTemporaryChats();
    const saved = (await service.temporaryRead(id)).messages.filter(row => row.chatRequestId === input.requestId);
    assert.equal(saved.length, 2);
    assert.doesNotMatch(JSON.stringify(saved), hidden);
    await send(input);
    assert.deepEqual(calls, ['read']);
    assert.equal(confirmations.length, 1);
    other.setResponses([answer('后续校对')]);
    await send(payload({ recipientIds: [second], settings: { modelMode: 'follow', roomReadOnly: false } }));
    assert.match(JSON.stringify(requests.at(-1)), /对外结论/);
    assert.deepEqual(offered(requests.at(-1)), []);
    assert.equal((await settingsForRoom()).compaction.enabled, false);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /toolsRemoved|本轮允许的只读工具/);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), hidden);
    assert.doesNotMatch(JSON.stringify(events), hidden);
  });

  await t.test('denial, multi-member turns and one-turn tool suppression do not reuse a prior grant', async () => {
    approve = false;
    faux.setResponses([read, answer('未获准')]);
    await send(toolTurn());
    assert.equal(confirmations.length, 2);
    assert.deepEqual(recentReceipts()[1].approvals, [{ tool: 'read', decision: '未批准' }]);
    assert.deepEqual(calls, ['read']);
    assert.doesNotMatch(JSON.stringify(requests.at(-2)), hidden);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /INTERNAL_TOOL_RESULT/);
    faux.setResponses([answer('多人编辑'), answer('本轮禁用')]);
    other.setResponses([answer('多人核对')]);
    await send(payload({ recipientIds: memberIds, settings }));
    await send({ ...toolTurn(), noTools: true });
    assert.ok(requests.slice(-3).every(row => !offered(row).length));
    assert.doesNotMatch(JSON.stringify(requests.slice(-3)), hidden);
    faux.setResponses([answer('只看原文'), answer('再次核实')]);
    await send({ ...toolTurn(), text: '请看这个例子。不要用任何工具。' });
    assert.deepEqual(offered(requests.at(-1)), []);
    await send({ ...toolTurn(), text: '核实资料。示例「不要用任何工具」。' });
    assert.deepEqual(offered(requests.at(-1)), ['read']);
  });

  await t.test('stopping during approval drops the pending grant and never replays the call', async () => {
    const input = toolTurn();
    let stopped;
    stopOnRequest = () => { stopped = service.stopTemporary(17, id); };
    faux.setResponses([read]);
    await assert.rejects(send(input), /已停止|尚未完成/);
    stopOnRequest = undefined;
    assert.ok(stopped);
    await stopped;
    const pending = confirmations.at(-1);
    assert.equal(resolveConfirmation(pending.id, { accepted: true }).resolved, false);
    await service.shutdownTemporaryChats();
    await assert.rejects(send(input), /已停止|尚未完成/);
    assert.equal(confirmations.at(-1), pending);
    assert.deepEqual(calls, ['read']);
    assert.doesNotMatch(JSON.stringify((await service.temporaryRead(id)).messages), hidden);
  });

  await t.test('only the volunteering peer gets its own confirmed read and the requester receives a public report', async () => {
    events.length = 0;
    approve = true;
    const input = payload({ discussion: true, settings, text: '合作查阅材料并给出结论' });
    faux.setResponses([answer('1'), answer('@校对 请核实资料'), answer('REPLY'), answer('结论')]);
    other.setResponses([answer('WORK 查阅资料'), read, answer('核实完毕')]);
    await send(input);
    assert.deepEqual(calls, ['read', 'read']);
    assert.match(confirmations.at(-1).title, /校对/);
    assert.deepEqual(offered(requests.at(-4)), ['read']);
    assert.deepEqual(offered(requests.at(-1)), []);
    assert.doesNotMatch(JSON.stringify(requests.slice(-2)), hidden);
    assert.match(JSON.stringify(requests.at(-1)), /核实完毕/);
    assert.doesNotMatch(JSON.stringify(events), hidden);
    await send(input);
    assert.equal(calls.length, 2);

    faux.setResponses([answer('WORK 1 核实资料'), answer('本轮未查阅'), answer('0')]);
    await send({ ...input, noTools: true, requestId: randomUUID() });
    assert.ok(requests.slice(-3).every(row => !offered(row).length));
    faux.setResponses([answer('WORK 1 核实资料'), answer('仅文字核实'), answer('0')]);
    await send({ ...input, text: '核实资料，不要使用任何工具。', requestId: randomUUID() });
    assert.ok(requests.slice(-3).every(row => !offered(row).length));
  });
});
