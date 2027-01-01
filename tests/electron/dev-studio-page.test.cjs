require('./helpers/isolated-studio-data.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { createPageDebugger } = require('../../electron/main/domains/dev-studio/debug-page.cjs');
const { localSources } = require('../../electron/main/domains/dev-studio/debug-page-source.cjs');

function project(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-page-')));
  const cleanup = [];
  t.after(async () => {
    try { await Promise.all(cleanup.map(dispose => dispose())); }
    finally { fs.rmSync(root, { force: true, recursive: true, maxRetries: 2 }); }
  });
  const write = (file, text) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
    return target;
  };
  return { root, write, after: dispose => cleanup.push(dispose) };
}

test('renderer source maps verify columns, source content, paths and external maps on disk', async t => {
  const { root, write } = project(t);
  const original = 'first();\nsecond();\n';
  const source = write('src/a.tsx', original);
  const text = 'a();b();\n//# sourceMappingURL=app.js.map';
  const file = write('dist/app.js', text);
  const map = { version: 3, sources: ['../src/a.tsx'], sourcesContent: [original], names: [], mappings: 'AAAA,IACA' };
  const sources = localSources({ root, send: async () => ({ scriptSource: text }) });
  const script = sources.candidate({ scriptId: '1', url: pathToFileURL(file).href, sourceMapURL: 'app.js.map' });
  write('dist/app.js.map', JSON.stringify(map));
  const translate = await sources.load(script);
  assert.equal(translate({ lineNumber: 0, columnNumber: 0 }).line, 1);
  const second = translate({ lineNumber: 0, columnNumber: 4 });
  assert.equal(second.source.path, 'src/a.tsx');
  assert.equal(second.line, 2);
  assert.ok(second.source.current());
  fs.writeFileSync(source, original + '// changed');
  assert.ok(!second.source.current());
  const stale = await sources.load(script);
  assert.equal(stale({ lineNumber: 0, columnNumber: 4 }).source.path, 'dist/app.js');
  write('dist/app.js', 'stale bundle');
  assert.equal(await sources.load(script), undefined);
  assert.equal(sources.candidate({ url: 'http://[::1]:8080/src/a.tsx' }).path, 'src/a.tsx');
  assert.equal(sources.candidate({ url: 'http://localhost/node_modules/foo.js' }), undefined);
  assert.equal(sources.candidate({ url: 'https://not-local.invalid/main.js' }), undefined);
  assert.equal(sources.candidate({ url: 'file:///outside/user.js' }), undefined);
  assert.equal(sources.candidate({ url: 'http://127.0.0.1/%2E%2E%2Foutside.js' }), undefined);
});

test('renderer translates wide generated lines and bounds the number of decoded mappings', async t => {
  const { root, write } = project(t);
  const content = 'first();\nsecond();\n';
  write('src/entry.ts', content);
  const sources = localSources({ root, send: async () => ({ scriptSource: 'x'.repeat(70000) }) });
  function script(width) {
    const map = { version: 3, sources: ['/src/entry.ts'], sourcesContent: [content],
      mappings: 'AAAA' + ',CAAA'.repeat(width - 1) + ',CACA' };
    return sources.candidate({
      scriptId: '1', url: 'http://localhost:5173/dist/app.js',
      sourceMapURL: 'data:application/json;base64,' + Buffer.from(JSON.stringify(map)).toString('base64'),
    });
  }
  const translate = await sources.load(script(40000));
  assert.equal(translate({ lineNumber: 0, columnNumber: 39999 }).line, 1);
  assert.equal(translate({ lineNumber: 0, columnNumber: 40000 }).line, 2);
  assert.equal(await sources.load(script(65536)), undefined);
  assert.equal(await sources.load(script(40000), 30000), undefined);
});

test('renderer blocks external sources, symlink escapes, stale inline maps and absent sourcesContent', async t => {
  const { root, write } = project(t), other = project(t);
  other.write('x.ts', 'print(x)');
  fs.symlinkSync(other.root, path.join(root, 'other'), process.platform === 'win32' ? 'junction' : 'dir');
  write('src/x.ts', 'print(x)');
  const sources = localSources({ root, send: async () => ({ scriptSource: 'print(x);' }) });
  const url = 'http://localhost:5173/src/x.ts?t=12345';
  for (const [source, text] of [['https://example.org/x.ts', 'print(x)'], ['../other/x.ts', 'print(x)'],
    ['x.ts', 'obsolete'], ['x.ts', undefined]]) {
    const json = JSON.stringify({ version: 3, sources: [source], sourcesContent: [text], mappings: 'AAAA' });
    const script = sources.candidate({ url, scriptId: '1', sourceMapURL: 'data:application/json,' + encodeURIComponent(json) });
    assert.equal(await sources.load(script), undefined);
  }
  assert.equal(await sources.load(sources.candidate({ url, scriptId: '2', sourceMapURL: 'https://example.org/x.ts.map' })), undefined);
});

test('renderer withholds a shifted breakpoint, resumes instrumentation and clears subscriptions', async t => {
  const { root, write } = project(t);
  const text = 'x();\ny();\n';
  write('x.js', text);
  const state = {}, calls = [];
  let event;
  const point = { path: 'x.js', line: 1 };
  const driver = await createPageDebugger({
    root, points: [point], onEvent(fn) { event = fn; return () => { event = null; }; },
    update(patch) { Object.assign(state, patch); },
    async send(method, params) {
      calls.push([method, params]);
      if (method === 'Debugger.getScriptSource') return { scriptSource: text };
      if (method === 'Debugger.setInstrumentationBreakpoint') return { breakpointId: 'hook' };
      if (method === 'Debugger.getPossibleBreakpoints') return { locations: [{ scriptId: '1', lineNumber: 0 }] };
      if (method === 'Debugger.setBreakpoint') return { breakpointId: 'shift', actualLocation: { scriptId: '1', lineNumber: 1 } };
      return {};
    },
  });
  event('Runtime.executionContextCreated', { context: { id: 7, origin: 'https://not-local.invalid' } });
  event('Debugger.scriptParsed', { scriptId: '9', executionContextId: 7, url: 'http://localhost:8080/x.js' });
  event('Debugger.scriptParsed', { scriptId: '1', url: 'http://localhost:8080/x.js' });
  event('Debugger.paused', { reason: 'instrumentation', data: { scriptId: '1' }, callFrames: [] });
  await driver.change([]);
  assert.deepEqual(state.verified, []);
  assert.deepEqual(calls.filter(([method]) => method === 'Debugger.getScriptSource').map(([, params]) => params.scriptId), ['1']);
  assert.ok(calls.some(([method, params]) => method === 'Debugger.removeBreakpoint' && params.breakpointId === 'shift'));
  assert.ok(calls.some(([method]) => method === 'Debugger.resume'));
  assert.throws(() => driver.control('evaluate'), /无效/);
  await driver.close();
  assert.equal(event, null);
});

test('renderer shuts down after its webContents disappears', async () => {
  let unsubscribed = false;
  const driver = await createPageDebugger({
    root: __dirname, update() {}, onEvent() {
      return () => { unsubscribed = true; throw new Error('Object has been destroyed'); };
    },
    async send(method) {
      if (method === 'Debugger.disable') throw new Error('WebContents destroyed');
      return {};
    },
  });
  await driver.close();
  await driver.close();
  assert.ok(unsubscribed);
  assert.throws(() => driver.control('pause'), /已结束/);
});

// Optional integration with a real isolated Chromium. The pipe is inherited
// only by this child. Never attach to the user's existing browser or profile.
function launchChromium(after, profile, events) {
  const child = spawn(process.env.WEAVE_TEST_CHROMIUM, ['--headless', '--remote-debugging-pipe',
    '--disable-background-networking', '--no-first-run', '--disable-extensions', '--disable-sync',
    '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let seq = 0, buffer = '', stderr = '';
  child.stderr.setEncoding('utf8').on('data', data => { stderr = (stderr + data).slice(-1024); });
  child.stdio[4].setEncoding('utf8').on('data', data => {
    const messages = (buffer + data).split('\0');
    buffer = messages.pop();
    for (const message of messages) {
      const { id, result, error, method, params, sessionId } = JSON.parse(message);
      if (id) {
        pending.get(id)?.(result, error);
        pending.delete(id);
      } else events(method, params, sessionId);
    }
  });
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => reject(new Error('CDP ' + method + ' timeout ' + stderr)), 7000);
      pending.set(id, (result, error) => {
        clearTimeout(timer);
        if (error) reject(new Error(method + ' ' + error.message));
        else resolve(result);
      });
      child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  after(async () => {
    if (child.exitCode !== null || child.signalCode) return;
    const exit = once(child, 'close');
    await send('Browser.close').catch(() => child.kill());
    await exit;
  });
  return send;
}

test('Chromium binds Vite TS before execution, steps, reloads, reads file maps and verifies direct JS',
  { skip: !process.env.WEAVE_TEST_CHROMIUM, timeout: 30000 }, async t => {
    const { root, write, after } = project(t);
    const ts = require('typescript');
    const source = [
      'function refund(amount: number) {',
      '  const secretToken = "hidden";',
      '  const after = amount - 1;',
      '  return after;',
      '}',
      'function checkout() {',
      '  const paid = 120;',
      '  console.log("done", refund(paid - 40));',
      '}',
      'checkout();',
    ].join('\n');
    const entry = 'client/src/refund.ts', pageRoot = path.join(root, 'client');
    write(entry, source);
    const compiled = ts.transpileModule(source, { fileName: 'refund.ts', compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, sourceMap: true, inlineSources: true,
    } });
    const map = JSON.parse(compiled.sourceMapText);
    const generated = compiled.outputText.replace(/\/\/# sourceMappingURL=.*/, '');
    const page = write('client/dist/index.html', '<script src="./app.js"></script>');
    write('client/dist/app.js', generated + '//# sourceMappingURL=app.js.map');
    write('client/dist/app.js.map', JSON.stringify({ ...map, file: 'app.js', sources: ['../src/refund.ts'] }));
    write('client/index.html', '<script type="module" src="/src/refund.ts?t=23"></script>');
    const vite = await import('vite');
    const viteServer = await vite.createServer({
      root: pageRoot, configFile: false, envFile: false, logLevel: 'error', optimizeDeps: { noDiscovery: true },
      server: { host: '127.0.0.1', port: 0 },
    });
    await viteServer.listen();
    const server = viteServer.httpServer;
    after(() => viteServer.close());
    let id, callback, done = 0;
    const state = {}, trace = [];
    const cdp = launchChromium(after, path.join(root, 'profile'), (method, params, targetSession) => {
      if (targetSession !== id) return;
      if (method === 'Runtime.consoleAPICalled' && params.args[0]?.value === 'done') done++;
      if (method === 'Debugger.paused' || method === 'Debugger.scriptParsed') {
        trace.push([method, params.reason, params.url?.slice(0, 160), params.data?.scriptId, params.hitBreakpoints]);
      }
      callback?.(method, params);
    });
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
    id = (await cdp('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    const send = (method, params) => cdp(method, params, id);
    const point = { path: entry, line: 3 };
    const driver = await createPageDebugger({
      root, pageRoot, points: [point], send, onEvent(fn) { callback = fn; return () => { callback = null; }; },
      report(text) { trace.push(text); }, update(patch) { Object.assign(state, patch); },
    });
    async function wait(condition) {
      const deadline = Date.now() + 5000;
      while (!condition()) {
        if (Date.now() > deadline) assert.fail(JSON.stringify({ state, trace, done }));
        await delay(15);
      }
    }
    for (const [i, url] of ['http://127.0.0.1:' + server.address().port, null, pathToFileURL(page).href].entries()) {
      if (url) await send('Page.navigate', { url });
      else await send('Page.reload');
      await wait(() => state.paused && state.stack[0]?.line === 3);
      assert.deepEqual(state.verified, [point]);
      assert.equal(state.stack[0].path, entry);
      assert.equal(state.variables.find(v => v.name === 'amount')?.value, '80');
      assert.equal(state.variables.find(v => v.name === 'secretToken')?.value, '[已隐藏]');
      await driver.control('frame', 1);
      assert.equal(state.stack[1].line, 8);
      assert.equal(state.variables.find(v => v.name === 'paid')?.value, '120');
      await driver.control('next');
      await wait(() => state.paused && state.stack[0]?.line === 4);
      assert.equal(state.variables.find(v => v.name === 'after')?.value, '79');
      await driver.control('resume');
      await wait(() => !state.paused && done === i + 1);
    }
    const first = write('client/dist/first.html', '<script src="./first.js"></script>');
    const rawPoint = { path: 'client/dist/first.js', line: 1 };
    write(rawPoint.path, 'const invoice = 12;\nconsole.log("done",invoice);');
    await driver.change([rawPoint]);
    await send('Page.navigate', { url: pathToFileURL(first).href });
    await wait(() => state.paused && state.stack[0]?.line === 1);
    assert.deepEqual(state.verified, [rawPoint]);
    write(rawPoint.path, 'const invoice = 13;\nconsole.log("done",invoice);');
    await driver.change([rawPoint]);
    assert.deepEqual(state.verified, []);
    await driver.control('resume');
    await wait(() => !state.paused && done === 4);
    await driver.close();
  });
