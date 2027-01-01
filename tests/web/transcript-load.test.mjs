import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTranscriptWindow } from '../../web/src/features/conversation/transcript/transcript-load.ts';

const message = (sourceIndex) => ({ role: 'user', sourceIndex, timestamp: sourceIndex + 1, content: [] });

test('窗口只取最近一页，并保留补页游标', async () => {
  const calls = [];
  const loaded = await loadTranscriptWindow(async (payload) => {
    calls.push(payload);
    return { messages: [message(600), message(601)], page: { hasOlder: true, nextCursor: 'older' }, messageStart: 600 };
  }, 'demo');
  assert.deepEqual(calls, [{ id: 'demo', turnLimit: 8 }]);
  assert.deepEqual(loaded.messages.map((item) => item.sourceIndex), [600, 601]);
  assert.equal(loaded.page.hasOlder, true);
  assert.equal(loaded.page.nextCursor, 'older');
  assert.equal(loaded.messageStart, 600);
});

test('回读保留消息顺序和服务端起点，缺少分页信息时使用首条消息的位置', async () => {
  const messages = [message(7), message(8)];
  const first = await loadTranscriptWindow(async () => ({ messages, messageStart: 0 }), 'a');
  assert.equal(first.messageStart, 0);
  assert.strictEqual(first.messages, messages);
  assert.deepEqual(first.page, { hasOlder: false });
  const second = await loadTranscriptWindow(async () => ({ messages }), 'b');
  assert.equal(second.messageStart, 7);
  const empty = await loadTranscriptWindow(async () => ({ messages: [] }), 'c');
  assert.equal(empty.messageStart, 0);
});

test('会话不存在时只请求一次，读取错误交给调用方处理', async () => {
  let count = 0;
  assert.equal(await loadTranscriptWindow(async () => { count++; }, 'missing'), undefined);
  assert.equal(count, 1);
  await assert.rejects(loadTranscriptWindow(async () => { throw new Error('unavailable'); }, 'error'), /unavailable/);
});
