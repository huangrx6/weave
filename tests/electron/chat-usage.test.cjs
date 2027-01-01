'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chatDurable } = require('./helpers/chat-durable.cjs');

test('chat usage follows real Durable calls and counts auxiliary requests separately', async t => {
  const { service, db, faux, modelRef, fauxAssistantMessage } = await chatDurable(t);
  const { METRICS_EXTENSION_ID } = require('../../electron/main/domains/usage/index.cjs');
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { chatGroupCreate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const { saveConversationTitleSettings } = require('../../electron/main/core/app-settings.cjs');
  const memberIds = ['编辑', '复核'].map(name => saveChatBot({ name, description: name + '周报' }));
  const { id, group } = await chatGroupCreate({ title: '审核周报', memberIds });
  const personal = { id: 'personal', botId: memberIds[0] };
  const ordinary = { id: 'ordinary' };
  const team = { id, groupRevision: group.revision };
  const auto = { ...team, discussion: true };
  const prompt = attrs => ({ requestId: randomUUID(), modelRef, text: '本周有多少条建议？', ...attrs });
  const run = payload => service.temporaryPrompt(1, payload, () => {});
  const responses = (...output) => faux.setResponses(output.map(text => () => fauxAssistantMessage(text)));
  const toggle = enabled => db.upsertExtension({
    id: METRICS_EXTENSION_ID, name: 'Studio Metrics', version: '1', scope: 'builtin', source: 'builtin', enabled,
  });
  const ledger = () => db.db.prepare('SELECT * FROM weave_request_events ORDER BY rowid').all();
  const count = () => db.usageTotals().requests;
  const rowsFor = attrs => ledger().filter(row => row.conversation_public_id === 'temp:' + attrs.id);
  const answers = attrs => rowsFor(attrs).filter(row => row.request_id.startsWith('chat:'));
  const snapshots = () => db.listRequestTraces('temp:' + id, { summary: false });

  await t.test('ordinary, Bot, all members, addressed and automatic turns have matching tokens and no project attribution', async () => {
    responses('一条', '两条', '三条', '三条正确', '继续', '2', '确认四条', '0');
    const payloads = [ordinary, personal, team, { ...team, recipientIds: [memberIds[1]] }, auto].map(prompt);
    for (const payload of payloads) await run(payload);
    assert.equal(faux.state.callCount, 8);
    assert.equal(ledger().length, 8);
    assert.equal(count(), 8);
    assert.doesNotMatch(JSON.stringify(ledger()), /本周有多少条建议/);
    const selectors = rowsFor(team).filter(r => r.request_id.startsWith('discussion:'));
    assert.equal(selectors.length, 2);
    assert.deepEqual(snapshots().map(s => s.requestId).sort(), selectors.map(row => row.request_id).sort());
    assert.equal(snapshots().filter(s => JSON.stringify(s.messages).includes('确认四条')).length, 1);
    for (const chat of [ordinary, personal, team]) {
      const saved = await service.temporaryRead(chat.id);
      const replies = saved.messages.filter(message => message.role === 'assistant');
      const events = answers(chat);
      assert.equal(events.length, chat === team ? 4 : 1);
      assert.equal(events.length, replies.length);
      for (const [i, event] of events.entries()) {
        assert.equal(event.conversation_id, 'temp:' + chat.id);
        assert.equal(event.workspace, '');
        assert.equal(event.source_kind, 'temporary');
        assert.equal(event.status, 'done');
        assert.equal(event.usage_incomplete, 0);
        const receipt = JSON.parse(event.chat_receipt_json);
        const expected = chat === ordinary ? '普通聊天' : chat === personal ? '编辑' : ['编辑', '复核', '复核', '复核'][i];
        assert.deepEqual(receipt, { speaker: expected, skills: [], approvals: [] });
        const { input, output, cacheRead, cacheWrite } = replies[i].usage;
        assert.deepEqual([event.input_tokens, event.output_tokens, event.cache_read_tokens, event.cache_write_tokens],
          [input, output, cacheRead, cacheWrite]);
      }
    }
    await service.shutdownTemporaryChats();
    for (const payload of payloads) await run(payload);
    assert.equal(ledger().length, 8);
    assert.equal(count(), 8);
    assert.equal(faux.state.callCount, 8);
  });

  await t.test('turning collection off and on in the open runtime skips both dimensions and preserves existing rows', async () => {
    const previous = ledger();
    const priorTraces = snapshots();
    const total = count();
    toggle(false);
    responses('不计入普通聊天', '不计入个人助手', '1', '不计入群聊', '0');
    for (const chat of [ordinary, personal, auto]) await run(prompt(chat));
    assert.deepEqual(ledger(), previous);
    assert.deepEqual(snapshots(), priorTraces);
    assert.equal(count(), total);
    toggle(true);
    responses('2', '重新统计', '0');
    await run(prompt(auto));
    assert.equal(ledger().length, previous.length + 3);
    assert.equal(count(), total + 3);
  });

  await t.test('a second speaker starting while disabled stays out even when collection resumes before the reply ends', async () => {
    const before = count();
    faux.setResponses([
      () => { toggle(false); return fauxAssistantMessage('第一条'); },
      () => { toggle(true); return fauxAssistantMessage('第二条'); },
    ]);
    await run(prompt(team));
    assert.equal(count(), before);
    responses('恢复后计入');
    await run(prompt(ordinary));
    assert.equal(count(), before + 1);
  });

  await t.test('automatic titles are attributed to the new chat, independently of the reply', async () => {
    const named = { id: 'new-title' };
    saveConversationTitleSettings({ enabled: true, modelRef });
    responses('本周统计', '本周统计');
    await run(prompt(named));
    for (let i = 0; i < 80 && rowsFor(named).length < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(rowsFor(named).map(r => r.source_kind).sort(), ['temporary', 'title']);
    assert.equal(rowsFor(named).length, 2);
  });
});

test('an opt-out during selection suppresses settlement and missing provider counts do not imply zero usage', async t => {
  const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const { METRICS_EXTENSION_ID } = require('../../electron/main/domains/usage/index.cjs');
  const { startAuxiliaryUsage } = require('../../electron/main/domains/temporary-chat/chat-usage.cjs');
  const db = getStudioDatabase();
  t.after(closeStudioDatabase);
  const start = () => startAuxiliaryUsage(db, 'discussion', { provider: 'local', id: 'example' }, 'discussion');
  const toggle = enabled => db.upsertExtension({
    id: METRICS_EXTENSION_ID, name: 'Studio Metrics', version: '1', scope: 'builtin', source: 'builtin', enabled,
  });
  const reply = { stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const before = db.usageTotals().requests;
  const missingSettings = { getExtension() { throw new Error('unavailable'); } };
  const unavailable = startAuxiliaryUsage(missingSettings, 'discussion', { provider: 'local', id: 'example' }, 'discussion');
  assert.doesNotThrow(() => unavailable(reply, true));
  const first = start();
  toggle(false);
  first(reply, true);
  const second = start();
  toggle(true);
  second(reply, true);
  assert.equal(db.usageTotals().requests, before);
  start()(reply, true);
  assert.equal(db.usageTotals().requests, before + 1);
  assert.equal(db.db.prepare('SELECT usage_incomplete FROM weave_request_events WHERE conversation_id=?').get('temp:discussion').usage_incomplete, 1);
});
