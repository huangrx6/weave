'use strict';

const { networkService } = require('../network/index.cjs');
const { whisperLanguageCode } = require('./catalog.cjs');

const LIVE_RATE = 24_000;

// Limit transient captions without cutting a surrogate pair or truncating the final.
function previewTail(text) {
  return Array.from(text.slice(-512)).slice(-256).join('');
}

function realtimeEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) url.protocol = 'ws:';
  else throw new Error('实时转写需要 HTTPS 或本机服务地址。');
  url.pathname = (url.pathname.replace(/\/(audio\/transcriptions|realtime)\/?$/, '').replace(/\/+$/, '') || '/v1') + '/realtime';
  url.searchParams.delete('model');
  url.searchParams.set('intent', 'transcription');
  return url.href;
}

async function connect({ baseUrl, apiKey }) {
  const { WebSocket, ProxyAgent } = require('undici');
  const endpoint = realtimeEndpoint(baseUrl);
  const proxy = await networkService().proxyFor(endpoint, { allowSocks5: true });
  const dispatcher = proxy ? new ProxyAgent(proxy) : undefined;
  try {
    const socket = new WebSocket(endpoint, {
      dispatcher,
      headers: apiKey ? { Authorization: 'Bearer ' + apiKey } : {},
    });
    socket.addEventListener('close', () => { void dispatcher?.destroy(); }, { once: true });
    return socket;
  } catch (error) {
    void dispatcher?.destroy();
    throw error;
  }
}

// One connection per recording, one manual commit. Buffer references belong
// to the capture session until it is finished or cancelled.
function startLiveTranscription({ credentials, modelId, language, onPreview, open = connect, probe = false }) {
  let socket;
  let ready = false;
  let finished = false;
  let closed = false;
  let itemId;
  let previewId;
  let preview = '';
  let settle;
  const result = new Promise(resolve => { settle = resolve; });
  const pending = [];
  let timer = setTimeout(() => end('实时转写连接超时，请检查网络和代理。'), 12_000);

  function end(error, text = '') {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    pending.length = 0;
    socket?.close();
    settle({ error, text });
  }

  function send(event) {
    if (closed) return;
    try { socket.send(JSON.stringify(event)); }
    catch { end('实时转写连接已断开。'); }
  }

  function append(buffer) {
    if (closed) return;
    if (!ready) pending.push(buffer);
    else send({ type: 'input_audio_buffer.append', audio: buffer.toString('base64') });
  }

  function commit() {
    clearTimeout(timer);
    timer = setTimeout(() => end('实时转写未返回最终结果，请重试。'), 45_000);
    send({ type: 'input_audio_buffer.commit' });
  }

  function onMessage({ data }) {
    if (closed) return;
    let event;
    try { event = JSON.parse(data); }
    catch { return end('服务返回了无效的实时转写消息。'); }
    switch (event.type) {
      case 'session.updated':
        if (ready) break;
        if (event.session?.type !== 'transcription' || event.session.audio?.input?.transcription?.model !== modelId) {
          return end('服务未确认所选实时转写模型，请检查模型 ID 和接口。');
        }
        clearTimeout(timer);
        ready = true;
        if (probe) return end();
        for (const buffer of pending) append(buffer);
        pending.length = 0;
        if (finished && !closed) commit();
        break;
      case 'conversation.item.input_audio_transcription.delta':
        // Manual commit may be acknowledged after the first partials. Never
        // turn the speculative text into a final, even on timeout.
        if (!ready || !onPreview || typeof event.item_id !== 'string' || !event.item_id ||
            typeof event.delta !== 'string' || !event.delta) break;
        if ((itemId || previewId) && (itemId || previewId) !== event.item_id) break;
        previewId = event.item_id;
        preview = previewTail(preview + event.delta);
        onPreview(preview);
        break;
      case 'input_audio_buffer.committed':
        if (!ready || !finished || itemId || typeof event.item_id !== 'string' || !event.item_id) break;
        itemId = event.item_id;
        if (previewId && previewId !== itemId) {
          preview = '';
          onPreview('');
        }
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (finished && itemId && itemId === event.item_id) end(null, String(event.transcript ?? '').trim());
        break;
      case 'conversation.item.input_audio_transcription.failed':
      case 'error':
        end('实时转写失败，请检查模型权限和实时接口配置。');
        break;
    }
  }

  void credentials.then(async config => {
    if (closed) return;
    socket = await open(config);
    if (closed) return socket.close();
    socket.addEventListener('error', () => end('实时转写连接失败，请检查服务地址、密钥和代理。'));
    socket.addEventListener('close', () => end('实时转写连接提前关闭。'));
    socket.addEventListener('message', onMessage);
    socket.addEventListener('open', () => {
      const lang = whisperLanguageCode(language);
      send({ type: 'session.update', session: {
        type: 'transcription',
        audio: { input: {
          format: { type: 'audio/pcm', rate: LIVE_RATE },
          transcription: { model: modelId, ...(lang ? { languages: [lang] } : {}) },
          turn_detection: null,
        } },
      } });
    });
  }, error => end(error.message)).catch(error => end(error?.code === 'UNSUPPORTED_PROXY_ROUTE'
    ? '实时转写不支持当前代理，请在网络设置中使用 HTTP、HTTPS 或 SOCKS5 代理。'
    : '无法建立实时转写连接，请检查服务地址和代理。'));

  return {
    append,
    cancel: () => end('实时转写已取消。'),
    async finish() {
      if (!finished) {
        finished = true;
        if (ready && !closed && !probe) commit();
      }
      const { error, text } = await result;
      if (error) throw new Error(error);
      return { text };
    },
  };
}

module.exports = { LIVE_RATE, previewTail, realtimeEndpoint, startLiveTranscription };
