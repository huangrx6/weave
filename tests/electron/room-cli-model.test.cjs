'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { chatDurable } = require('./helpers/chat-durable.cjs');

test('a fixed CLI belongs to one room and runs through its Durable speaker sessions', async t => {
  const { service, db, modelRef, faux, fauxAssistantMessage } = await chatDurable(t, { groupOnly: true });
  const team = require('../../electron/main/domains/team/index.cjs');
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { chatGroupCreate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const { roomCliModels } = require('../../electron/main/domains/temporary-chat/room-cli-model.cjs');
  const first = saveChatBot({ name: '编辑', instructions: 'EDITOR_ONLY', description: '编辑文字' });
  const second = saveChatBot({ name: '校对', instructions: 'CHECKER_ONLY', description: '核对内容' });
  const memberIds = [first, second];
  const ref = 'cli:codex/demo';
  const fixed = { modelMode: 'fixed' };
  const choice = { modelRef: ref, settings: fixed, thinkingLevel: 'high' };
  const calls = [];
  let enabled = true;
  const source = {
    models: [{ id: ref, model: 'demo', provider: 'cli:codex', providerName: 'Codex CLI', name: 'Demo',
      thinkingLevels: ['low', 'high'], defaultThinkingLevel: 'low' }],
    assertCurrent() { assert.ok(enabled); },
    async run(model, effort, input, signal) {
      calls.push({ model, effort, input, signal });
      return { text: 'Reply ' + calls.length, usage: { output: 7 } };
    },
  };
  t.mock.method(team, 'roomCliSource', async id => enabled && id === 'codex' ? source : undefined);
  assert.deepEqual(await roomCliModels('codex'), source.models);
  assert.equal((await service.temporaryModel(choice)).modelRef, ref);
  const { id, group } = await chatGroupCreate({ memberIds, ...choice });
  const preview = await service.temporaryModel({ chatId: id });
  assert.equal(preview.modelRef, ref);
  assert.equal(preview.effectiveThinkingLevel, 'high');
  assert.equal(preview.supportsImages, false);
  await assert.rejects(service.temporaryModel({ chatId: id, ...choice, thinkingLevel: 'max' }), /思考强度/);
  const send = (extra = {}) => service.temporaryPrompt(1, { id, requestId: randomUUID(), groupRevision: group.revision,
    recipientIds: memberIds, text: '第一题', ...extra }, () => {});
  await assert.rejects(send({ images: [{ mimeType: 'image/png', data: 'aGVsbG8=' }] }), /不支持图片/);
  await send();
  assert.deepEqual(calls.map(c => [c.model, c.effort]), [['demo', 'high'], ['demo', 'high']]);
  assert.match(calls[0].input, /EDITOR_ONLY/);
  assert.doesNotMatch(calls[0].input, /CHECKER_ONLY/);
  assert.match(calls[1].input, /CHECKER_ONLY/);
  assert.match(calls[1].input, /Reply 1/);
  assert.doesNotMatch(calls[1].input, /EDITOR_ONLY/);
  await service.shutdownTemporaryChats();
  const record = await service.temporaryRead(id);
  assert.equal(record.modelRef, ref);
  assert.deepEqual(record.messages.slice(1).map(row => row.provider), ['cli:codex', 'cli:codex']);
  const events = () => db.db.prepare(`SELECT * FROM weave_request_events
    WHERE conversation_public_id=? ORDER BY rowid`).all('temp:' + id);
  assert.deepEqual(events().map(row => [row.provider_id, row.model_id, row.status, row.output_tokens,
    JSON.parse(row.chat_receipt_json).speaker]), [
    ['cli:codex', 'demo', 'done', 7, '编辑'], ['cli:codex', 'demo', 'done', 7, '校对'],
  ]);
  await send({ recipientIds: [first], noTools: true, settings: { ...fixed, roomReadOnly: false } });
  assert.equal(calls.length, 3);
  enabled = false;
  await assert.rejects(send(), /CLI 或模型不可用/);
  assert.equal(calls.length, 3);
  await service.temporarySetSettings({ id, settings: { modelMode: 'follow', roomReadOnly: false } });
  faux.setResponses([fauxAssistantMessage('切回成员')]);
  await send({ recipientIds: memberIds.slice(0, 1), settings: { modelMode: 'follow', roomReadOnly: false }, modelRef });
  assert.equal(db.getTemporaryChat(id).modelRef, modelRef);
  assert.equal(calls.length, 3);
  assert.equal(events().length, 4);
  const { readConversationMetricsSummary } = require('../../electron/main/domains/usage/request-events.cjs');
  const projectRuntime = { liveSessionSnapshot() { throw new Error('cross-store lookup'); } };
  const stats = readConversationMetricsSummary({ conversationId: 'temp:' + id }, { database: db, metricsRuntime: projectRuntime });
  assert.equal(stats.steps, 4);
  assert.equal(stats.outputTokens, events().reduce((total, row) => total + row.output_tokens, 0));
  assert.equal(stats.running, false);
  assert.equal(stats.costIncomplete, true);
  assert.equal(readConversationMetricsSummary({ conversationId: 'temp:other' }, { database: db }).hasData, false);
});

test('CLI failures and cancellations each settle one content-free Pi request', async () => {
  const { bindCliModel } = require('../../electron/main/runtime/cli-model.cjs');
  const { createMetricsRuntime } = require('../../electron/main/domains/usage/index.cjs');
  const events = [];
  const { telemetry } = createMetricsRuntime({ onRequestCompleted: event => events.push(event) });
  const controller = new AbortController();
  let calls = 0;
  const { model, models } = await bindCliModel({
    assertCurrent() {},
    async run() {
      if (++calls === 2) controller.abort();
      throw Error('PRIVATE_TRANSPORT');
    },
  }, { id: 'cli:claude-code/vendor/chat', model: 'vendor/chat', provider: 'cli:claude-code', providerName: 'Claude Code' });
  await telemetry.startSpan({ name: 'pi.durable.phase', attributes: { 'conversation.id': 7 } }, async span => {
    for (const expected of ['error', 'aborted']) {
      const result = await models.completeSimple(model, { messages: [{ role: 'user', content: 'PRIVATE_TEXT' }] },
        { telemetry: span, signal: controller.signal });
      assert.equal(result.stopReason, expected);
    }
  });
  assert.deepEqual(events.map(row => [row.modelId, row.status, row.stopReason, row.usageIncomplete]), [
    ['vendor/chat', 'failed', 'error', true], ['vendor/chat', 'done', 'aborted', true],
  ]);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_/);
});

test('CLI prompts project only room text, including the independent selector instructions', async () => {
  const { cliTools } = require('../../electron/main/runtime/cli-tools.cjs');
  const { input: prompt } = await cliTools(await import('@earendil-works/pi-ai'))({ systemPrompt: '选人', messages: [
    { role: 'system', content: '系统指令', toolsAdded: ['SECRET'] },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'SECRET' }, { type: 'text', text: '公开回答' }] },
    { role: 'toolResult', content: 'SECRET' },
    { role: 'user', content: '问题' },
  ] });
  assert.match(prompt, /选人.*系统指令.*公开回答.*问题/s);
  assert.doesNotMatch(prompt, /SECRET/);
});

test('Claude room selection forwards the exact gateway ID or leaves model selection to the CLI',
  { skip: process.platform === 'win32' }, async t => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { roomCliSource, saveTeamSettings } = require('../../electron/main/domains/team/index.cjs');
    const { resolveRoomCli } = require('../../electron/main/domains/temporary-chat/room-cli-model.cjs');
    const dir = fs.mkdtempSync(path.join(process.env.PI_STUDIO_USER_DATA, 'claude-'));
    const prev = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = dir;
    t.after(() => {
      if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = prev;
      saveTeamSettings({ engines: { 'claude-code': { enabled: false, binaryOverride: '' } } });
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const file = path.join(dir, 'claude');
    fs.writeFileSync(file, `#!/bin/sh
if [ "$1" = "--version" ]; then echo '1.0.0'; exit; fi
cat >/dev/null
case " $* " in
  *" --model vendor/chat "*) result=explicit;;
  *" --model "*) exit 1;;
  *) result=implicit;;
esac
printf '{"type":"result","subtype":"success","result":"%s"}\\n' "$result"
`, { mode: 0o700 });
    saveTeamSettings({ engines: { 'claude-code': { enabled: true, binaryOverride: file } } });
    async function select(env, id) {
      fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ env: {
        ANTHROPIC_BASE_URL: 'https://PRIVATE.invalid', ANTHROPIC_AUTH_TOKEN: 'PRIVATE', ...env } }));
      const source = await roomCliSource('claude-code', true);
      const ref = 'cli:claude-code/' + id;
      assert.deepEqual(source.models.map(m => m.id), [ref]);
      assert.doesNotMatch(JSON.stringify(source.models), /PRIVATE/);
      const binding = await resolveRoomCli(ref);
      return (await source.run(binding.model.id, 'default', 'input', AbortSignal.timeout(10000))).text;
    }
    assert.equal(await select({ ANTHROPIC_MODEL: 'vendor/chat' }, 'vendor/chat'), 'explicit');
    assert.equal(await select({}, '@default'), 'implicit');
    await assert.rejects(resolveRoomCli('cli:claude-code/vendor/chat'), /不可用/);
  });

test('room engine catalog excludes disabled and arbitrary engines, private options and unsafe project flags',
  { skip: process.platform === 'win32' }, async t => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { roomCliSource, saveTeamSettings } = require('../../electron/main/domains/team/index.cjs');
    const { roomCliModels } = require('../../electron/main/domains/temporary-chat/room-cli-model.cjs');
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = process.env.PI_STUDIO_USER_DATA;
    t.after(() => {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
    });
    const file = path.join(process.env.PI_STUDIO_USER_DATA, 'room-test-cli');
    fs.writeFileSync(file, `#!/bin/sh
case "$1" in
  --version) echo '1.0.0';;
  debug) echo '{"models":[{"slug":"one","private":"PRIVATE","supported_reasoning_levels":["low","high"]},{"slug":"hidden","visibility":"hide"}]}';;
  exec)
    case "$*" in
      *PRIVATE*|*dangerously*|*resume*) exit 1;;
    esac
    case "$*" in
      *--ephemeral*--model*one*read-only*) ;;
      *) exit 1;;
    esac
    case "$(cat)" in
      PRIVATE) ;;
      NATIVE) echo '{"type":"item.started","item":{"type":"command_execution"}}';;
      *) exit 1;;
    esac
    echo '{"type":"item.completed","item":{"type":"agent_message","phase":"commentary","text":"PRIVATE"}}'
    echo '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"answer"}}'
    echo '{"type":"turn.completed","usage":{"input_tokens":8,"output_tokens":2}}';;
esac
`, { mode: 0o700 });
    t.after(() => fs.rmSync(file, { force: true }));
    const settings = enabled => saveTeamSettings({ engines: { codex: { enabled, binaryOverride: file,
      defaultPermissionMode: 'full_auto', extraArgs: 'PRIVATE' } } });
    await assert.rejects(roomCliModels('custom-cli'), /无法读取/);
    settings(false);
    assert.deepEqual(await roomCliModels('codex'), []);
    settings(true);
    const source = await roomCliSource('codex');
    const one = source.models.find(row => row.id === 'cli:codex/one');
    assert.deepEqual(one.thinkingLevels, ['low', 'high']);
    assert.doesNotMatch(JSON.stringify(source.models), /PRIVATE|hidden|room-test-cli/);
    const result = await source.run('one', 'low', 'PRIVATE', AbortSignal.timeout(10000));
    assert.equal(result.text, 'answer');
    assert.equal(result.usage.totalTokens, 10);
    await assert.rejects(source.run('one', 'low', 'NATIVE', AbortSignal.timeout(10000)), /运行失败/);
    settings(false);
    assert.throws(() => source.assertCurrent(), /已变化/);
  });
