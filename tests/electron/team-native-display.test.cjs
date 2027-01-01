'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { nativeThread } = require('./helpers/team-thread-runtime.cjs');

test('native team display and transcript retain the question while Durable executes the full prompt', async t => {
  const { cwd, db, models, team, chat, harness, context, providerId, modelId } = await nativeThread(t);
  const { executePiStudioAdapter } = require('../../electron/main/domains/team/engines/adapters/pi-studio-adapter.cjs');
  const requests = [];
  // A one-chunk provider can finish before the asynchronous watch polls.
  // Deliver a deterministic update while the model request is in flight.
  let emit;
  t.mock.method(chat, 'subscribeConversation', async (_id, _owner, notify) => { emit = notify; });
  const stream = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (model, input, options) => stream(model, input, {
    ...options, apiKey: 'test-key',
    fetch: async (url, init) => {
      const { messages } = await new Request(url, init).json();
      requests.push(messages);
      emit({ type: 'assistant.updated', payload: { message: { role: 'assistant', content: [{ type: 'text', text: '已' }] } } });
      const chunk = { choices: [{ index: 0, delta: { content: '已处理' }, finish_reason: 'stop' }] };
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
  }));
  const thread = team.createThread(cwd, { title: '检查', engineId: 'pi-studio', isolation: 'workspace' });
  const displayText = '请解释 [本轮补充指令] 的含义';
  const prompt = '[工作空间上下文]\n仅检查文档\n\n' + displayText;
  const live = [];
  const result = await executePiStudioAdapter({
    task: { ...thread, displayText }, bot: { engineId: 'pi-studio', engineModel: providerId + '/' + modelId },
    run: { id: 'display-test' }, worktreeInfo: { cwd }, prompt, signal: new AbortController().signal,
    onTranscriptUpdate: messages => live.push(messages),
  });
  assert.deepEqual(requests[0].find(message => message.role === 'user').content, [{ type: 'text', text: prompt }]);
  assert.equal(result.transcript[0].content[0].text, displayText);
  assert.ok(live.length > 0);
  for (const messages of live) assert.equal(messages[0].content[0].text, displayText);
  const conversation = await harness.conversation(Number(db.getConversation(result.conversationId).id), context);
  const history = await chat.fullDisplayMessages(conversation);
  assert.equal(history.find(message => message.role === 'user').content[0].text, displayText);
});
