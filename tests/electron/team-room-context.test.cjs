'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { nativeThread } = require('./helpers/team-thread-runtime.cjs');

test('new native research cards carry approved fields only and keep previous answers available to explicit follow-ups', async t => {
  const { cwd, models, team, providerId, modelId } = await nativeThread(t);
  const worker = team.saveTeamBot({ name: '架构师', engineId: 'pi-studio', model: providerId + '/' + modelId });
  const { id } = await team.createAndStartThread(cwd, { title: '分析', memberBotIds: [worker.id], isolation: 'workspace' });
  const [member] = team.listChildThreads(id);
  const requests = [];
  const replies = [
    '上次私聊内容',
    ['成员草稿', '```pi-result', JSON.stringify({ key: 'scan', summary: '已定位', data: { entry: '注册入口', note: '未指定的字段' } }), '```'].join('\n'),
    '本次复核结论', '补充结论', '原问题补充',
  ];
  const stream = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (selected, input, options) => stream(selected, input, {
    ...options, apiKey: 'test-key',
    fetch: async (url, init) => {
      requests.push(JSON.stringify((await new Request(url, init).json()).messages));
      const choice = { index: 0, delta: { content: replies.shift() }, finish_reason: 'stop' };
      return new Response('data: ' + JSON.stringify({ choices: [choice] }) + '\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } });
    },
  }));
  const ask = async input => {
    team.sendThreadMessage(member.id, { requestId: crypto.randomUUID(), ...input });
    await team.waitForTeamExecutionsForTest();
  };
  await ask({ content: '原私聊问题' });
  assert.equal(team.getThread(member.id).lastError, '');
  const original = team.listThreadEvents(member.id).find(e => e.kind === 'agent_turn');
  team.approveThreadPlan(id, team.editRoomPlan(id).id, { autoAdvance: false, nodesOverride: [
    { key: 'scan', title: '定位', botPresetId: worker.id, writePaths: [] },
    { key: 'review', title: '复核', botPresetId: worker.id, writePaths: [], dependsOnKeys: ['scan'], inputKeys: ['scan.entry'] },
  ] });
  await team.waitForTeamExecutionsForTest();
  assert.equal(requests.length, 3, team.getThread(member.id).lastError);
  assert.doesNotMatch(requests[1], /原私聊问题|上次私聊内容/);
  assert.match(requests[2], /注册入口/);
  assert.doesNotMatch(requests[2], /原私聊问题|成员草稿|未指定的字段|纯净无历史提问/);
  await ask({ content: '接着说' });
  assert.match(requests[3], /本次复核结论/);
  assert.doesNotMatch(requests[3], /原私聊问题|成员草稿|未指定的字段/);
  await ask({ content: '回到原问题', from: { roundId: original.payload.userEventId, answerEventId: original.id } });
  assert.match(requests[4], /上次私聊内容/);
  assert.doesNotMatch(requests[4], /本次复核结论/);
});
