// CDP session shared by isolated browser windows and Electron page targets.
// The caller owns the transport, navigation, origin policy and target lifetime.
const { localSources, sourceFile, local } = require('./debug-page-source.cjs');
const { redactString } = require('../logs/index.cjs');

const commands = { resume: 'resume', pause: 'pause', next: 'stepOver', step: 'stepInto', out: 'stepOut' };
const sensitive = /password|passwd|secret|token|cookie|auth|api.?key|private.?key|credential|headers?|^env$/i;
const key = point => point.path + ':' + point.line;

// A blank Electron WebContents may need all setup commands queued before
// navigation. Share the exact same command list with its target manager.
const instrumentationHook = () => ['Debugger.setInstrumentationBreakpoint', { instrumentation: 'beforeScriptExecution' }];
function pageSetup(points = []) {
  const setup = [
    ['Runtime.enable', {}],
    ['Debugger.enable', {}],
    ['Debugger.setBlackboxPatterns', { patterns: ['/node_modules/', '/@vite/', '/@react-refresh'] }],
  ];
  if (points.some(point => sourceFile.test(point?.path))) setup.push(instrumentationHook());
  return setup;
}

function preview(name, value) {
  if (sensitive.test(name)) return '[已隐藏]';
  if (value.subtype === 'null') return 'null';
  if (value.type === 'object' || value.type === 'function') return '<' + (value.className || value.type) + '>';
  const text = value.type === 'string' ? JSON.stringify(String(value.value).slice(0, 320))
    : value.unserializableValue ?? value.description ?? String(value.value);
  return redactString(String(text).slice(0, 1024)).slice(0, 320);
}

async function createPageDebugger(options) {
  const { send, onEvent, update, report = message => options.log?.('[调试] ' + message + '\n') } = options;
  const sources = localSources(options);
  const scripts = new Map(), bindings = new Map();
  let points = new Map(), frames = [], instrumentation, lastVerified;
  const excluded = new Set();
  let closed = false, ready = false, revision = 0, generation = 0;
  let mapBytes = 0, segments = 0;
  let queue = Promise.resolve();

  function enqueue(task) {
    const next = queue.then(() => !closed && task());
    queue = next.catch(() => {});
    return next;
  }
  function schedule(task) {
    enqueue(task).catch(() => { if (!closed) report('页面脚本已变化，请刷新后重试。'); });
  }
  function active(script) { return !closed && scripts.get(script.scriptId) === script; }

  function publish() {
    const verified = new Map();
    for (const { point } of bindings.values()) verified.set(key(point), point);
    const signature = JSON.stringify([...verified.keys()]);
    if (!closed && signature !== lastVerified) {
      lastVerified = signature;
      update({ verified: [...verified.values()] });
    }
  }
  function resumed() {
    if (!frames.length) return;
    frames = [];
    if (!closed) update({ paused: false, stack: [], variables: [], frameIndex: 0 });
  }
  async function remove(id) {
    bindings.delete(id);
    try { await send('Debugger.removeBreakpoint', { breakpointId: id }); }
    catch { /* a navigation can already have discarded this script */ }
  }

  async function load(script) {
    if (script.loaded) return;
    script.resolve = await sources.load(script, 200000 - segments);
    if (active(script)) segments += script.segmentCount || 0;
    script.loaded = true;
    // Release the potentially large inline map once the compact lookup exists.
    script.sourceMapURL = undefined;
  }

  async function bind(script) {
    if (!active(script) || !points.size || script.revision === revision) return;
    if (!script.sourceMapURL && !script.resolve && !script.loaded &&
        ![...points.values()].some(p => p.path === script.path)) return;
    script.revision = revision;
    await load(script);
    if (!script.resolve || !active(script)) return;
    const pending = new Map(points);
    for (const binding of bindings.values()) {
      if (binding.script === script) pending.delete(key(binding.point));
    }
    if (![...pending.values()].some(point => script.paths.has(point.path))) return;
    // Reverse mapping uses only actual V8 statement positions. A request on a
    // comment or blank line may not slide onto the following statement.
    const { locations } = await send('Debugger.getPossibleBreakpoints', {
      start: { scriptId: script.scriptId, lineNumber: 0, columnNumber: 0 },
    });
    if (locations.length > 100000) {
      report('脚本过大，已跳过此脚本的断点绑定。');
      return;
    }
    const checked = new Map();
    const direct = [...pending.values()].some(p => p.path === script.path);
    for (const location of locations) {
      if (!active(script) || !pending.size) break;
      let match = script.resolve(location);
      if (direct && (!match || !pending.has(match.source.path + ':' + match.line))) {
        match = script.resolve(location, script.path);
      }
      if (!match) continue;
      const { source, line } = match;
      const point = pending.get(source.path + ':' + line);
      if (!point) continue;
      pending.delete(key(point));
      if (!checked.has(source)) checked.set(source, source.current());
      if (!checked.get(source)) continue;
      const result = await send('Debugger.setBreakpoint', { location: {
        scriptId: script.scriptId, lineNumber: location.lineNumber, columnNumber: location.columnNumber || 0,
      } });
      if (!active(script)) return;
      const actual = script.resolve(result.actualLocation, point.path);
      if (result.actualLocation.scriptId === script.scriptId && actual?.source === source && actual.line === line) {
        bindings.set(result.breakpointId, { script, point, source });
      } else {
        await remove(result.breakpointId);
      }
    }
    publish();
  }

  function change(next) {
    if (!Array.isArray(next) || next.length > 500) throw new Error('断点列表无效');
    const desired = new Map();
    for (const point of next) {
      if (typeof point?.path !== 'string' || !sourceFile.test(point.path)
        || !Number.isSafeInteger(point.line) || point.line < 1) continue;
      desired.set(key(point), { path: point.path, line: point.line });
    }
    return enqueue(async () => {
      points = desired;
      revision++;
      if (points.size && !instrumentation) {
        const result = await send(...instrumentationHook());
        instrumentation = result.breakpointId;
      } else if (!points.size && instrumentation) {
        await remove(instrumentation);
        instrumentation = undefined;
      }
      const current = new Map();
      for (const [id, { point, source }] of bindings) {
        if (!current.has(source)) current.set(source, source.current());
        if (!points.has(key(point)) || !current.get(source)) await remove(id);
      }
      for (const script of scripts.values()) {
        try { await bind(script); }
        catch { /* an unloaded script can disappear while changing breakpoints */ }
      }
      publish();
    });
  }

  async function selectFrame(index) {
    const frame = frames[index];
    if (!frame) throw new Error('调用栈位置无效');
    const variables = [], seen = new Set();
    const scopes = frame.scopes.filter(scope => ['local', 'block', 'catch', 'script', 'module'].includes(scope.type));
    for (const scope of scopes.slice(0, 3)) {
      const objectId = scope.object?.objectId;
      if (!objectId) continue;
      const properties = await send('Runtime.getProperties', { objectId, ownProperties: true, generatePreview: false });
      if (closed || frames[index] !== frame) return;
      for (const { name, value } of properties.result) {
        if (variables.length >= 80) break;
        if (!value || seen.has(name) || name.startsWith('__')) continue;
        seen.add(name);
        variables.push({ name: name.slice(0, 100), value: preview(name, value).slice(0, 320) });
      }
    }
    if (!closed && frames[index] === frame) {
      update({ paused: true, stack: frames.map(f => f.position), variables, frameIndex: index });
    }
  }

  async function pause(params, epoch) {
    if (epoch !== generation) return;
    const { reason, callFrames, hitBreakpoints = [] } = params;
    if (reason === 'instrumentation') {
      const script = scripts.get(params.data?.scriptId || callFrames[0]?.location.scriptId);
      try { if (script) await bind(script); }
      finally {
        if (!closed && epoch === generation) await send('Debugger.resume');
      }
      return;
    }
    const rows = [], checked = new Map();
    const hit = hitBreakpoints.map(id => bindings.get(id)).find(Boolean);
    for (const frame of callFrames.slice(0, 40)) {
      const script = scripts.get(frame.location.scriptId);
      if (!script) continue;
      await load(script);
      if (!active(script)) continue;
      const match = script.resolve?.(frame.location, hit?.point.path);
      if (!match) continue;
      const { source, line } = match;
      if (!checked.has(source)) checked.set(source, source.current());
      if (!checked.get(source)) continue;
      const position = { path: source.path, line, name: (frame.functionName || '(入口)').slice(0, 144) };
      rows.push({ position, scopes: frame.scopeChain });
    }
    if (closed || epoch !== generation) return;
    if (!rows.length || (hitBreakpoints.length && (!hit || key(rows[0].position) !== key(hit.point)))) {
      for (const id of hitBreakpoints) if (bindings.has(id)) await remove(id);
      publish();
      if (hit) report('页面与项目源码已不一致，已取消此断点。请刷新页面。');
      await send('Debugger.resume');
      return;
    }
    frames = rows;
    await selectFrame(0);
  }

  function event(method, params = {}) {
    if (closed) return;
    if (method === 'Runtime.executionContextCreated') {
      const context = params.context;
      try {
        if (context.auxData?.isDefault === false || (context.origin && !local(new URL(context.origin)))) {
          excluded.add(context.id);
        }
      } catch { excluded.add(context.id); }
    } else if (method === 'Debugger.scriptParsed') {
      if (excluded.has(params.executionContextId) || scripts.size >= 2048) return;
      const script = sources.candidate(params);
      if (!script) return;
      script.mapSize = script.sourceMapURL?.length || 0;
      if (mapBytes + script.mapSize > 32 * 1024 * 1024) return;
      mapBytes += script.mapSize;
      scripts.set(script.scriptId, script);
      if (ready && points.size) schedule(() => bind(script));
    } else if (method === 'Runtime.executionContextsCleared' || method === 'Debugger.globalObjectCleared') {
      generation++;
      mapBytes = segments = 0;
      excluded.clear();
      scripts.clear();
      bindings.clear();
      resumed();
      publish();
    } else if (method === 'Runtime.executionContextDestroyed') {
      excluded.delete(params.executionContextId);
      for (const [id, script] of scripts) {
        if (script.executionContextId !== params.executionContextId) continue;
        mapBytes -= script.mapSize;
        segments -= script.segmentCount || 0;
        scripts.delete(id);
      }
      for (const [id, { script }] of bindings) if (!active(script)) bindings.delete(id);
      publish();
    } else if (method === 'Debugger.paused') {
      const epoch = generation;
      schedule(async () => {
        try { await pause(params, epoch); }
        catch (error) {
          // Never strand a page at a hidden instrumentation or stale pause.
          if (epoch === generation && !closed) await send('Debugger.resume').catch(() => {});
          throw error;
        }
      });
    } else if (method === 'Debugger.resumed') {
      resumed();
    }
  }

  const unsubscribe = onEvent(event);
  async function close() {
    if (closed) return;
    closed = true;
    try { unsubscribe(); } catch { /* the owner's webContents may have already been destroyed */ }
    scripts.clear();
    bindings.clear();
    frames = [];
    try { await send('Debugger.disable'); } catch { /* target has closed */ }
  }
  try {
    for (const request of pageSetup()) await send(...request);
    await change(options.points || []);
    ready = true;
  } catch (error) {
    await close();
    throw error;
  }

  return {
    change, close,
    control(action, index) {
      if (closed) throw new Error('调试已结束');
      if (action === 'frame') {
        if (!Number.isInteger(index) || !frames[index]) throw new Error('调用栈位置无效');
        return enqueue(() => selectFrame(index));
      }
      if (!Object.hasOwn(commands, action)) throw new Error('无效的调试操作');
      return enqueue(() => send('Debugger.' + commands[action]));
    },
  };
}

module.exports = { createPageDebugger, pageSetup };
