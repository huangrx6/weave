const path = require('node:path');
const { once } = require('node:events');
const { pathToFileURL, fileURLToPath } = require('node:url');

const sensitive = /password|passwd|secret|token|cookie|auth|api.?key|private.?key|credential|headers?|^env$/i;

// Read only existing data descriptors. No evaluateOnCallFrame / callFunctionOn,
// custom serializers, proxies or getters. The whole value is unavailable if
// any part cannot be represented without loss.
async function copyValue(remote, send, budget, depth = 0) {
  if (!remote || --budget.values < 0) return;
  if (remote.subtype === 'null') return null;
  if (remote.type === 'string' && remote.value.length <= 1024 && (budget.chars -= remote.value.length) >= 0) return remote.value;
  if (remote.type === 'number' && Number.isFinite(remote.value)) return remote.value;
  if (remote.type === 'boolean') return remote.value;
  if (depth >= 2 || !remote.objectId || remote.type !== 'object' || --budget.objects < 0) return;
  const array = remote.subtype === 'array' && remote.className === 'Array';
  if (!(array || (!remote.subtype && remote.className === 'Object'))) return;
  if (array && !/^Array\((?:\d|[12]\d|3[0-2])\)$/.test(remote.description)) return;
  const { result } = await send('Runtime.getProperties', { objectId: remote.objectId, ownProperties: true });
  if (!result || result.length > (array ? 33 : 32)) return;
  const value = array ? [] : {};
  for (const p of result) {
    if (array && p.name === 'length') continue;
    if (!p.value || p.symbol || !p.enumerable || p.name.length > 80 || sensitive.test(p.name)
        || ['prototype', 'constructor', '__proto__'].includes(p.name) || array && p.name !== String(value.length)) return;
    const field = await copyValue(p.value, send, budget, depth + 1);
    if (field === undefined) return;
    value[p.name] = field;
  }
  if (array && result.find(p => p.name === 'length')?.value?.value !== value.length) return;
  return value;
}

async function captureFrame(frame, props, send, signatures) {
  const { position, scriptId, size, start } = frame;
  if (position.name === '(入口)' || !size || size > 256 * 1024) return;
  // Use the source known to V8, never an arbitrary local file or an inferred
  // argument order from Runtime.getProperties (locals mixed with parameters).
  // Cache only signatures, not source or parameter defaults, between steps.
  if (!signatures.has(scriptId)) {
    const { scriptSource } = await send('Debugger.getScriptSource', { scriptId });
    const [parsed] = await require('./trial-worker.cjs').trialScript([{ source: scriptSource, path: position.path }]);
    if (signatures.size >= 8) signatures.delete(signatures.keys().next().value);
    signatures.set(scriptId, (parsed.functions || []).map(({ name, line, endLine, params }) =>
      ({ name, line, endLine, params: params.map(p => p.name) })));
  }
  const matches = signatures.get(scriptId).filter(fn => fn.line <= position.line && fn.endLine >= position.line
    && start === fn.line
    && fn.name.split('.').at(-1) === position.name.split('.').at(-1));
  if (matches?.length !== 1 || matches[0].params.length > 16) return;
  const fn = matches[0];
  const budget = { values: 96, chars: 8192, objects: 6 };
  const params = [], locals = [];
  async function field(name, p, deep) {
    const item = { name, type: p?.value?.subtype || p?.value?.type || 'unknown' };
    if (sensitive.test(name)) return { ...item, missing: '敏感参数' };
    const v = await copyValue(p?.value, send, budget, deep ? 0 : 2);
    return v === undefined ? { ...item, missing: '无法完整读取' } : { ...item, value: v };
  }
  for (const name of fn.params) params.push(await field(name, props.find(p => p.name === name), true));
  for (const p of props) {
    if (p.value && !params.some(item => item.name === p.name) && !p.name.startsWith('__'))
      locals.push(await field(p.name, p, false));
    if (locals.length >= 32) break;
  }
  return { method: fn.name, params, locals };
}

function preview(value) {
  if (!value) return '未读取';
  if (value.type === 'string') return JSON.stringify(value.value.slice(0, 320));
  if (value.type === 'object' || value.type === 'function') {
    return value.subtype === 'null' ? 'null' : '<' + (value.className || value.type) + '>';
  }
  return value.unserializableValue ?? value.description ?? String(value.value);
}

// Node publishes an ephemeral inspector endpoint on stderr. Only use the first
// loopback URL printed before execution, never a URL from a project log.
async function startNode(context) {
  const { config, spawn, entry, log } = context;
  const child = spawn(config.runtime || 'node',
    [...(config.runtimeArgs || []), '--inspect-brk=127.0.0.1:0', '--enable-source-maps', entry, ...config.args], { silent: true });
  // Do not advance a launch group if the interpreter fails to start.
  await once(child, 'spawn');
  const driver = attachNode(child, context);
  let banner = '';
  let listening = false;
  child.stdout.setEncoding('utf8').on('data', log);
  child.stderr.setEncoding('utf8').on('data', chunk => {
    if (!listening) {
      banner = (banner + chunk).slice(-4096);
      const match = banner.match(/^Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[\da-f-]{36})\r?\n/m);
      if (match) { listening = true; driver.connect(match[1]); }
    }
    const text = chunk.replace(/^Debugger listening on ws:\/\/[^\n]*\n?|^For help, see: https:\/\/nodejs\.org\/[^\n]*\n?|^Debugger attached\.\r?\n?|^Waiting for the debugger to disconnect[^\n]*\n?/gm, '');
    if (text) log(text);
  });
  return driver;
}

// Electron owns both protocols on one process and supplies its validated
// inspector URL separately. Only the standalone launcher reads Node's stderr.
function attachNode(child, { config, root, points, relative, report, update, finish, onContextDestroyed }) {
  const requests = new Map(), scripts = new Map(), sizes = new Map(), bindings = new Map();
  const signatures = new Map();
  let seq = 0, version = 0, frames = [], socket, closed = false, connected = false;
  let initial = true, lastPointChange = Promise.resolve();
  let contextId;
  const timer = setTimeout(() => fail(new Error('等待本机 Node 调试端口超时')), 15000);

  function disconnect() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    version++;
    for (const reply of requests.values()) reply({ error: { message: '调试连接已断开' } });
    requests.clear();
    socket?.close();
  }

  function fail(err) {
    if (closed) return;
    report(err.message);
    disconnect();
    if (finish) void finish('failed', err);
    else child.kill();
  }

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (closed || socket?.readyState !== 1) return reject(new Error('请等待调试器连接'));
      const id = ++seq;
      const timer = setTimeout(() => {
        requests.delete(id);
        reject(new Error(method + ' 超时'));
      }, 10000);
      requests.set(id, ({ result, error }) => {
        clearTimeout(timer);
        if (error) reject(new Error(error.message));
        else resolve(result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  function publish() {
    update({ verified: [...bindings.values()].filter(b => b.verified).map(b => b.point) });
  }

  function verify(id, location) {
    const b = bindings.get(id);
    if (!b) return;
    if (location.lineNumber + 1 === b.point.line && scripts.get(location.scriptId) === b.point.path) {
      b.verified = true;
    } else {
      // V8 shifts comments and empty lines to the next executable location.
      // Never silently stop on another line.
      bindings.delete(id);
      report(b.point.path + ':' + b.point.line + ' 不是可执行位置，请在语句上设置断点。');
      send('Debugger.removeBreakpoint', { breakpointId: id }).catch(error => report(error.message));
    }
    publish();
  }

  async function synchronize() {
    const desired = points.slice();
    for (const [id, { point }] of bindings) {
      if (desired.some(p => p.path === point.path && p.line === point.line)) continue;
      await send('Debugger.removeBreakpoint', { breakpointId: id });
      bindings.delete(id);
    }
    for (const point of desired) {
      if ([...bindings.values()].some(b => b.point.path === point.path && b.point.line === point.line)) continue;
      try {
        const { breakpointId, locations } = await send('Debugger.setBreakpointByUrl', {
          url: pathToFileURL(path.join(root, point.path)).href, lineNumber: point.line - 1,
        });
        bindings.set(breakpointId, { point, verified: false });
        for (const location of locations) verify(breakpointId, location);
      } catch (err) { report(err.message); }
    }
    publish();
  }

  function change(next) {
    points = next;
    if (connected) {
      lastPointChange = lastPointChange.then(synchronize, synchronize);
      return lastPointChange;
    }
  }

  async function selectFrame(index) {
    const stamp = ++version;
    const frame = frames[index];
    if (frames.length && !frame) throw new Error('调用栈已更新');
    const stack = frames.map(item => item.position);
    const variables = [];
    let capture;
    const scope = frame?.scopeChain.find(item => ['local', 'module', 'script'].includes(item.type));
    if (scope?.object.objectId) {
      try {
        const props = await send('Runtime.getProperties', { objectId: scope.object.objectId, ownProperties: true });
        const rows = (props.result || []).slice(0, 80);
        for (const prop of rows) {
          if (prop.value && !prop.name.startsWith('__')) variables.push({ name: prop.name, value: preview(prop.value) });
        }
        if (scope.type === 'local' && config.kind === 'node' && stamp === version)
          capture = await captureFrame(frame, rows, send, signatures);
      } catch (error) { if (stamp === version) report(error.message); }
    }
    if (stamp === version && !closed) update({ paused: true, stack, variables, frameIndex: index, capture });
  }

  async function pause({ callFrames, hitBreakpoints }) {
    const first = initial;
    initial = false;
    frames = callFrames.slice(0, 40).flatMap(item => {
      const file = scripts.get(item.location.scriptId);
      if (!file) return [];
      const position = { name: item.functionName || '(入口)', path: file, line: item.location.lineNumber + 1 };
      return [{ position, scopeChain: item.scopeChain, scriptId: item.location.scriptId,
        size: sizes.get(item.location.scriptId), start: item.functionLocation && item.functionLocation.lineNumber + 1 }];
    });
    const current = frames[0]?.position;
    const unbound = hitBreakpoints?.length && !hitBreakpoints.some(id => bindings.has(id));
    const skipEntry = first && points.length && !hitBreakpoints?.length &&
      !points.some(p => p.path === current?.path && p.line === current?.line);
    if (unbound || skipEntry || (first && !current && config.kind === 'electron')) {
      await send('Debugger.resume');
      return;
    }
    await selectFrame(0);
  }

  function handleMessage({ data }) {
    if (closed) return;
    const { id, method, params, ...reply } = JSON.parse(data);
    if (id) {
      requests.get(id)?.(reply);
      requests.delete(id);
    } else if (method === 'Runtime.executionContextCreated' && params.context.auxData?.isDefault) {
      contextId = params.context.id;
    } else if (method === 'Runtime.executionContextDestroyed' && contextId === params.executionContextId) {
      // V8 waits for a detach on normal exit. An application writing the same
      // words as Node's stderr banner must never terminate a debug session.
      disconnect();
      onContextDestroyed?.();
    } else if (method === 'Debugger.scriptParsed' && params.url.startsWith('file:')) {
      try {
        const file = relative(fileURLToPath(params.url));
        if (file) {
          scripts.set(params.scriptId, file);
          sizes.set(params.scriptId, params.length);
          signatures.delete(params.scriptId);
        }
      } catch { /* Unrecognized source URL. */ }
    } else if (method === 'Debugger.breakpointResolved') {
      verify(params.breakpointId, params.location);
    } else if (method === 'Debugger.paused') {
      pause(params).catch(fail);
    } else if (method === 'Debugger.resumed') {
      frames = [];
      version++;
      update({ paused: false, stack: [], variables: [], frameIndex: 0 });
    }
  }

  function connect(url) {
    try { socket = new WebSocket(url); } catch (err) { fail(err); return; }
    socket.addEventListener('message', event => {
      try { handleMessage(event); }
      catch { fail(new Error('无法识别 Node 调试器的响应')); }
    });
    socket.addEventListener('error', () => fail(new Error('无法连接本地 Node 调试器')));
    socket.addEventListener('close', () => fail(new Error('Node 调试连接意外关闭')));
    socket.addEventListener('open', async () => {
      try {
        await send('Runtime.enable');
        await send('Debugger.enable');
        await send('Debugger.setBlackboxPatterns', { patterns: ['^node:', '/node_modules/'] });
        clearTimeout(timer);
        connected = true;
        await change(points);
        await send('Runtime.runIfWaitingForDebugger');
      } catch (error) { fail(error); }
    });
  }
  child.once('close', disconnect);

  return {
    connect, change, close: disconnect,
    async control(action, index) {
      if (action === 'frame') {
        if (!frames[index]) throw new Error('调用栈已更新');
        return selectFrame(index);
      }
      await lastPointChange;
      const operation = { next: 'stepOver', step: 'stepInto', out: 'stepOut', resume: 'resume', pause: 'pause' }[action];
      await send('Debugger.' + operation);
    },
  };
}

module.exports = { startNode, attachNode };
