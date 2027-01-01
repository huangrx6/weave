'use strict';

require('./helpers/isolated-studio-data.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/team-thread-runtime.cjs');
const { isToolOnly, cleanTeamText, guardTeamRun, INVALID_TOOL_MESSAGE } =
  require('../../electron/main/domains/team/team-output.cjs');

const fake = '<tool_calls:6124c78e><tool_call:6124c78e>read<arg_key:6124c78e>path</arg_key:6124c78e>' +
  '<arg_value:6124c78e>fake.cjs</arg_value:6124c78e></tool_call:6124c78e></tool_calls:6124c78e>';
const text = text => ({ type: 'text', text });
const assistant = (...content) => ({ role: 'assistant', content });

test('literal tool calls in final assistant output are not answers, cited examples remain intact', () => {
  for (const value of [fake, fake.slice(0, 18), fake.slice(0, -20), fake.replaceAll(':6124c78e', ''),
    'Checking now\n' + fake, '<tool_call>{"name":"read"}</tool_call>']) {
    assert.equal(isToolOnly(value), true);
    assert.doesNotMatch(cleanTeamText(value), /tool_call|fake\.cjs/);
  }
  for (const value of ['讨论 tool_calls 字段', '示例 `' + fake + '`', '```xml\n' + fake + '\n```',
    '~~~xml\n' + fake + '\n~~~', '<tool_calls> 这个标签是什么意思？', '这个标签叫 <tool_calls>', '4 < 5']) {
    assert.equal(isToolOnly(value), false);
    assert.equal(cleanTeamText(value), value);
  }
  assert.equal(cleanTeamText(fake + '证据完整'), '证据完整');
});

test('live, terminal and summary-only responses share validation, excluding native tools and user inputs', async () => {
  const real = { type: 'toolCall', id: 'abc', name: 'read', arguments: { path: 'file' } };
  const question = { role: 'user', content: fake };
  const rows = value => [question, assistant(text('Checking now'), real), assistant(text(value))];
  const run = guardTeamRun(async ({ onTranscriptUpdate }) => {
    for (let i = 1; i <= fake.length; i++) onTranscriptUpdate(rows(fake.slice(0, i)));
    return { status: 'completed', transcript: rows(fake), summary: 'Checking now' };
  });
  await assert.rejects(run({ onTranscriptUpdate: transcript => {
    assert.equal(transcript[0], question);
    assert.equal(transcript[1].content[1], real);
    assert.equal(transcript[2].content[0].text, '');
  } }), { code: 'INVALID_TOOL_OUTPUT' });
  await assert.rejects(guardTeamRun(async () => ({ summary: fake }))({}), { code: 'INVALID_TOOL_OUTPUT' });
  const split = assistant(text(fake.slice(0, 6)), text(fake.slice(6, 115)), text(fake.slice(115)));
  await assert.rejects(guardTeamRun(async ({ onTranscriptUpdate }) => {
    onTranscriptUpdate([split]);
    return { transcript: [split] };
  })({ onTranscriptUpdate: ([row]) => assert.ok(row.content.every(block => !block.text)) }),
  { code: 'INVALID_TOOL_OUTPUT' });
  const cli = { ...assistant(text('Checking now'), { ...text(fake), id: 'final' }), finalMessageId: 'final' };
  await assert.rejects(guardTeamRun(async () => ({ transcript: [cli] }))({}), { code: 'INVALID_TOOL_OUTPUT' });
  const published = guardTeamRun(async () => ({ transcript: rows(fake), summary: fake }), () => ({ summary: '已正式交接' }));
  assert.equal((await published({})).transcript.at(-1).content[0].text, '已正式交接');
  const completed = await guardTeamRun(async () => ({
    transcript: [...rows(fake), assistant(text('已完成报告'))], summary: fake + '\n已完成报告',
  }))({});
  assert.doesNotMatch(JSON.stringify(completed.transcript.slice(1)), /6124c78e/);
  assert.equal(completed.summary.trim(), '已完成报告');
  assert.equal((await guardTeamRun(async () => ({ status: 'stopped', transcript: rows(fake) }))({})).status, 'stopped');
});

test('old progress + real tools + fake final text is projected as blocked without rewriting journal or board', t => {
  const { cwd, db, cleanup } = fixture();
  t.after(cleanup);
  const store = require('../../electron/main/domains/team/team-thread-store.cjs');
  const root = store.createThread(cwd, { room: true, kind: 'orchestrator' });
  const member = store.createThread(cwd, { kind: 'worker', parentThreadId: root.id, displayState: 'ready' });
  store.updateThread(member.id, { resultEnvelope: { key: 'check', summary: fake } });
  assert.equal(store.getThread(member.id).displayState, 'ready');
  assert.equal(store.getThread(member.id).resultEnvelope, null);
  const progress = 'Checking now';
  const tool = { kind: 'tool', id: 'abc', name: 'read', status: 'completed' };
  const content = progress + '\n\n' + fake;
  const question = store.appendThreadEvent(member.id, { kind: 'user_message', content: '询问 ' + fake, resolved: true });
  const { id } = store.appendThreadEvent(member.id, { kind: 'agent_turn', content, resolved: true,
    payload: { userEventId: question.id, hasAnswer: true, steps: [{ kind: 'text', text: progress }, tool, { kind: 'text', text: fake }] } });
  store.appendThreadEvent(root.id, { kind: 'child_receipt', content: '核查已完成 · ' + fake,
    resolved: true, payload: { childTitle: '核查', failed: false, blackboardKey: 'check' } });
  const [receipt] = store.listThreadEvents(root.id);
  const turn = store.getThreadEvent(id);
  assert.equal(turn.payload.invalidToolOutput, true);
  assert.equal(turn.payload.hasAnswer, false);
  assert.deepEqual(turn.payload.steps[1], tool);
  assert.equal(turn.content, INVALID_TOOL_MESSAGE);
  assert.equal(receipt.payload.failed, true);
  assert.equal(receipt.payload.blackboardKey, '');
  assert.match(receipt.content, /受阻/);
  assert.doesNotMatch(JSON.stringify([turn, receipt]), /6124c78e/);
  const port = require('../../electron/main/domains/team/team-board-sources.cjs').createBoardSourcePort(db.db);
  const [record] = port.project(root.id).records;
  assert.equal(record.status, 'failed');
  assert.equal(record.blocks[0].text, question.content);
  assert.equal(record.blocks[1].text, INVALID_TOOL_MESSAGE);
  store.updateThreadEvent(id, { payload: { userFlag: true } });
  assert.equal(db.db.prepare('SELECT content FROM weave_team_thread_events WHERE id=?').get(id).content, content);
  assert.throws(() => store.upsertBlackboardEntry(root.id, { key: 'check', summary: fake }),
    { code: 'INVALID_TOOL_OUTPUT' });
  store.upsertBlackboardEntry(root.id, { key: 'check', summary: '原结果' });
  db.db.prepare('UPDATE weave_team_thread_blackboard SET summary=? WHERE root_thread_id=?').run(fake, root.id);
  assert.deepEqual(store.listBlackboardEntries(root.id), []);
  assert.equal(store.getBlackboardEntry(root.id, 'check'), null);
});
