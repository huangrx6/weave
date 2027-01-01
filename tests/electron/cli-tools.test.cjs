'use strict';

const { chatDurable } = require('./helpers/chat-durable.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const test = require('node:test');

function request(input, name, args = {}) {
  const weave = /"weave":"([\w-]+)"/.exec(input)?.[1];
  return JSON.stringify({ weave, name, arguments: args });
}

test('managed CLIs can only request currently declared tools, never execute a quoted or stale instruction', async () => {
  const { cliTools } = require('../../electron/main/runtime/cli-tools.cjs');
  const make = cliTools(await import('@earendil-works/pi-ai'));
  const parameters = { type: 'object', required: ['key'], properties: { key: { type: 'string' } } };
  const tools = ['find_item', 'removed'].map(name => ({ name, parameters, description: name }));
  const messages = [{ role: 'system', content: '', toolsRemoved: [tools[1]] }, { role: 'user', content: 'query' }];
  const { input, parse } = await make({ tools, messages });
  assert.doesNotMatch(input, /removed/);
  const valid = request(input, 'find_item', { key: 'x' });
  assert.equal(parse(valid).type, 'toolCall');
  assert.throws(() => parse(request(input, 'removed', { key: 'x' })));
  assert.throws(() => parse(request(input, 'find_item')));
  assert.throws(() => parse(valid.replace('"key"', '"__proto__"')));
  assert.throws(() => parse('example ' + valid));
  assert.throws(() => parse(valid + valid));
  const next = await make({ tools, messages });
  assert.equal(next.parse(valid), undefined);
  assert.equal((await make({ messages })).parse(valid), undefined);
});

test('room, personal and Bot CLI turns use the real Durable permission hook and never replay other tool results', async t => {
  const durable = await import('@earendil-works/pi-durable');
  const calls = [], inputs = [], prompts = [];
  const extensions = [
    ['studio-extension:studio.task-board', ['task_board_list', 'task_board_update']],
    ['studio-mcp:demo', ['demo_lookup']],
  ].map(([name, names]) => durable.defineExtension({ name, tools: names.map(name => durable.defineTool({
    name, description: 'description_' + name, replay: 'safe', parameters: { type: 'object' },
    async execute() {
      calls.push(name);
      return { output: [{ type: 'text', text: 'PRIVATE_' + name }], details: { secret: 'NEVER_SERIALIZE' } };
    },
  })) }));
  const { service, db } = await chatDurable(t, { extensions });
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { chatGroupCreate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const { subscribeConfirmations, resolveConfirmation } = require('../../electron/main/domains/permissions/index.cjs');
  const { setWindow } = require('../../electron/main/core/state.cjs');
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false, send() {} }) });
  setWindow(win);
  t.after(() => { win.emit('closed'); setWindow(undefined); });
  let allow = true, revoke = false;
  t.after(subscribeConfirmations(event => {
    if (event.type !== 'requested') return;
    prompts.push(event.confirmation.tool);
    if (revoke) extensions.splice(1);
    resolveConfirmation(event.confirmation.id, { accepted: allow });
  }));
  let tool;
  const modelRef = 'cli:codex/demo';
  const team = require('../../electron/main/domains/team/index.cjs');
  t.mock.method(team, 'roomCliSource', async () => ({
    models: [{ id: modelRef, model: 'demo', provider: 'cli:codex', providerName: 'Codex', name: 'Test' }],
    assertCurrent() {},
    async run(model, effort, input) {
      inputs.push(input);
      const next = tool;
      tool = null;
      return { text: next ? request(input, next) : '公开回复' };
    },
  }));
  const memberIds = ['A', 'B'].map(name => saveChatBot({ name, instructions: 'BOT_' + name, description: name }));
  const { id, group } = await chatGroupCreate({ memberIds, modelRef });
  const send = extra => service.temporaryPrompt(1, { requestId: randomUUID(), text: 'test', modelRef,
    settings: { modelMode: 'fixed', alwaysAsk: true }, ...extra }, () => {});
  const single = { id, groupRevision: group.revision, recipientIds: memberIds.slice(0, 1) };
  tool = 'task_board_list';
  await send(single);
  assert.match(inputs[0], /description_task_board_list/);
  assert.doesNotMatch(inputs[0], /task_board_update|demo_lookup/);
  assert.deepEqual(calls, ['task_board_list']);
  assert.match(inputs[1], /PRIVATE_task_board_list/);
  assert.doesNotMatch(inputs[1], /NEVER_SERIALIZE/);
  await send({ ...single, recipientIds: memberIds });
  assert.doesNotMatch(inputs.slice(2).join(''), /PRIVATE_|description_task_board|demo_lookup/);
  assert.doesNotMatch(JSON.stringify(await service.temporaryRead(id)), /PRIVATE_|task_board_list/);
  const fs = require('node:fs');
  const path = require('node:path');
  const { discoverSkills, skillReferenceId, userSkillsDirectory } = require('../../electron/main/domains/skills/index.cjs');
  const root = path.join(userSkillsDirectory(), 'cli-brief');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'SKILL.md'), '---\nname: cli-brief\ndescription: Test skill\n---\nSKILL_CANARY');
  const skill = discoverSkills('').skills.find(row => row.name === 'cli-brief');
  const text = '$[skill:' + encodeURIComponent(skillReferenceId(skill)) + '|cli-brief]';
  await send({ ...single, text });
  assert.match(inputs.at(-1), /SKILL_CANARY/);
  await assert.rejects(send({ ...single, text, settings: { modelMode: 'fixed', skillsDisabled: true } }), /当前不可用/);
  await send({ ...single, recipientIds: memberIds });
  assert.doesNotMatch(inputs.at(-1), /SKILL_CANARY/);
  const personal = { id: randomUUID() };
  tool = 'demo_lookup';
  await send(personal);
  assert.match(inputs.at(-1), /PRIVATE_demo_lookup/);
  const events = () => db.db.prepare(`SELECT * FROM weave_request_events
    WHERE conversation_public_id=? ORDER BY rowid`).all('temp:' + personal.id);
  assert.deepEqual(events().map(row => [row.stop_reason, row.usage_incomplete, row.ttft_ms]),
    [['toolUse', 1, null], ['stop', 1, null]]);
  assert.doesNotMatch(JSON.stringify(events()), /PRIVATE_|NEVER_SERIALIZE/);
  const { METRICS_EXTENSION_ID } = require('../../electron/main/domains/usage/index.cjs');
  const toggle = enabled => db.upsertExtension({
    id: METRICS_EXTENSION_ID, name: 'Studio Metrics', version: '1', scope: 'builtin', source: 'builtin', enabled,
  });
  toggle(false);
  await send({ ...personal, settings: { modelMode: 'fixed', mcpDisabled: true } });
  assert.equal(events().length, 2);
  toggle(true);
  assert.doesNotMatch(inputs.at(-1), /PRIVATE_|description_demo_lookup/);
  assert.equal(db.getTemporaryChat(personal.id).modelRef, modelRef);
  allow = false;
  tool = 'task_board_update';
  await send({ id: randomUUID(), botId: memberIds[0] });
  assert.match(inputs.at(-1), /BOT_A/);
  assert.doesNotMatch(inputs.at(-1), /PRIVATE_/);
  allow = revoke = true;
  tool = 'demo_lookup';
  await send(personal);
  assert.deepEqual(calls, ['task_board_list', 'demo_lookup']);
  assert.equal(prompts.length, 4);
  assert.equal(events().length, 4);
  assert.doesNotMatch(inputs.at(-1), /PRIVATE_/);
});
