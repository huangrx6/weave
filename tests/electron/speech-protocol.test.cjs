'use strict';

require('./helpers/isolated-studio-data.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { networkService } = require('../../electron/main/domains/network/index.cjs');
const { suggestCapabilities } = require('../../electron/main/core/settings/model-capabilities.cjs');
const { realtimeEndpoint, startLiveTranscription } = require('../../electron/main/domains/speech/live-transcriber.cjs');
const { transcribeWithCloud } = require('../../electron/main/domains/speech/cloud-transcriber.cjs');

test('transcription mode belongs to one provider and model, survives metadata refresh and can be disabled', t => {
  const db = getStudioDatabase();
  t.after(closeStudioDatabase);
  const modelId = 'deployment-42';
  for (const id of ['a', 'b']) db.upsertProvider({ id, baseUrl: 'http://localhost:12345/v1' });
  const save = (providerId, capabilities) => db.upsertModel({ providerId, modelId, capabilities }).capabilities;
  assert.equal(save('a', { transcription: 'file' }).transcription, 'file');
  assert.equal(save('b', { transcription: 'realtime' }).transcription, 'realtime');
  assert.equal(save('a').transcription, 'file');
  assert.deepEqual(save('b', { chat: true }), { chat: true });
  assert.throws(() => save('a', { transcription: 'unknown' }));
  assert.equal(save('a').transcription, 'file');
  for (const [id, protocol] of Object.entries({
    'gpt-live-transcribe': 'realtime', 'gpt-transcribe': 'file', 'gpt-image-2.6-flare': 'none',
    'acme/whisper-large-v3': 'file', 'my-realtime-asr': 'realtime', 'chat-default': 'none',
  })) assert.equal(suggestCapabilities(id).transcription || 'none', protocol);
  assert.deepEqual(suggestCapabilities('gpt-image-2.6-flare'), { image: true });
});

test('live previews are bounded, isolated by turn and never substituted for the confirmed transcript', async () => {
  const socket = new EventTarget();
  socket.send = socket.close = () => {};
  const receive = event => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
  const previews = [];
  const start = async () => {
    const live = startLiveTranscription({
      credentials: Promise.resolve({}), modelId: 'live', open: async () => socket,
      onPreview: text => previews.push(text),
    });
    await new Promise(resolve => setImmediate(resolve));
    socket.dispatchEvent(new Event('open'));
    return live;
  };
  const ready = () => receive({ type: 'session.updated', session: {
    type: 'transcription', audio: { input: { transcription: { model: 'live' } } },
  } });
  const delta = (item_id, delta) => receive({ type: 'conversation.item.input_audio_transcription.delta', item_id, delta });
  const live = await start();
  delta('a', '未确认');
  ready();
  delta('a', '整理');
  delta('b', '其他');
  delta('a', '会意');
  assert.deepEqual(previews, ['整理', '整理会意']);
  const pending = live.finish();
  receive({ type: 'input_audio_buffer.committed', item_id: 'a' });
  delta('a', '记录');
  assert.equal(previews.at(-1), '整理会意记录');
  receive({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'a', transcript: '整理会议记录。' });
  assert.deepEqual(await pending, { text: '整理会议记录。' });
  delta('a', '迟到');
  assert.equal(previews.length, 3);

  const other = await start();
  ready();
  delta('stale', '旧');
  const finishing = other.finish();
  receive({ type: 'input_audio_buffer.committed', item_id: 'new' });
  delta('stale', '旧');
  assert.equal(previews.at(-1), '');
  delta('new', '😀'.repeat(300));
  assert.equal(previews.at(-1), '😀'.repeat(256));
  other.cancel();
  delta('new', '已取消');
  await assert.rejects(finishing, /取消/);
  assert.equal(previews.length, 6);
});

test('file transcription uses the configured ID and language field, never posts a live model', async t => {
  const db = getStudioDatabase();
  t.after(closeStudioDatabase);
  const providerId = 'audio-test';
  db.upsertProvider({ id: providerId, baseUrl: 'http://127.0.0.1:12345/gateway/v1' });
  let count = 0;
  const run = modelId => {
    db.upsertModel({ providerId, modelId });
    return transcribeWithCloud({
      providerId, modelId, pcmBuffer: Buffer.alloc(8000), language: 'zh',
      fetchImpl: async (url, { body }) => {
        count++;
        assert.equal(url, 'http://127.0.0.1:12345/gateway/v1/audio/transcriptions');
        assert.equal(body.get('model'), modelId);
        const modern = modelId === 'gpt-transcribe';
        assert.equal(body.get('languages[]'), modern ? 'zh' : null);
        assert.equal(body.get('language'), modern ? null : 'zh');
        return Response.json({ text: 'ok' });
      },
    });
  };
  await run('gpt-transcribe');
  await run('whisper-1');
  await assert.rejects(run('gpt-live-transcribe'), /转写方式/);
  assert.equal(count, 2);
});

test('realtime resolves the WebSocket route with SOCKS5 enabled and keeps proxy diagnostics private', async t => {
  const resolve = t.mock.method(networkService(), 'proxyFor', async () => {
    throw Object.assign(new Error('private route details'), { code: 'UNSUPPORTED_PROXY_ROUTE' });
  });
  const live = startLiveTranscription({
    credentials: Promise.resolve({ baseUrl: 'https://provider.test/v1' }), modelId: 'live', probe: true,
  });
  await assert.rejects(live.finish(), error => /SOCKS5/.test(error.message) && !error.message.includes('private'));
  assert.deepEqual(resolve.mock.calls[0].arguments, [
    'wss://provider.test/v1/realtime?intent=transcription', { allowSocks5: true },
  ]);
});

test('realtime waits for model confirmation, commits buffered audio once and only accepts its own final', async () => {
  assert.equal(realtimeEndpoint('https://example.org/gateway/v1/'), 'wss://example.org/gateway/v1/realtime?intent=transcription');
  assert.equal(realtimeEndpoint('http://localhost:3000'), 'ws://localhost:3000/v1/realtime?intent=transcription');
  assert.throws(() => realtimeEndpoint('http://example.org'));
  const socket = new EventTarget();
  const sent = [];
  let closed = 0;
  socket.send = data => sent.push(JSON.parse(data));
  socket.close = () => { closed++; };
  const receive = event => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
  const config = { credentials: Promise.resolve({}), modelId: 'custom-live', open: async () => socket };
  const live = startLiveTranscription(config);
  await new Promise(resolve => setImmediate(resolve));
  socket.dispatchEvent(new Event('open'));
  assert.equal(sent[0].session.audio.input.format.rate, 24000);
  assert.equal(sent[0].session.audio.input.transcription.model, config.modelId);
  live.append(Buffer.from([1, 2]));
  const pending = live.finish();
  assert.equal(sent.length, 1);
  receive({ type: 'session.updated', session: sent[0].session });
  assert.deepEqual(sent.slice(1), [
    { type: 'input_audio_buffer.append', audio: 'AQI=' },
    { type: 'input_audio_buffer.commit' },
  ]);
  receive({ type: 'input_audio_buffer.committed', item_id: 'turn' });
  const type = 'conversation.item.input_audio_transcription.completed';
  receive({ type, item_id: 'other', transcript: 'wrong' });
  receive({ type, item_id: 'turn', transcript: 'correct' });
  assert.deepEqual(await pending, { text: 'correct' });
  live.cancel();
  assert.equal(closed, 1);
  const cancelled = startLiveTranscription(config);
  cancelled.cancel();
  await assert.rejects(cancelled.finish(), /取消/);
  assert.equal(closed, 1);
});
