import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createElement } from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const read = file => readFileSync(new URL('../../web/' + file, import.meta.url), 'utf8');
const html = read('index.html');
const compile = file => ts.transpileModule(read('src/' + file), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const hook = compile('shell/hooks/useLaunchScreen.ts');
const main = compile('main.tsx');
const animation = compile('shell/launch/launch-screen.ts');
const flush = () => new Promise(resolve => setImmediate(resolve));

// Execute the pre-React entry, hook and main startup in one isolated window.
// Advancing the clock fires expired timers and samples one display frame.
function launch({ systemMotionOff = false, appMotionOff = false, contrast = false, noCanvas = false } = {}) {
  const startup = Promise.withResolvers();
  const motion = Object.assign(new EventTarget(), { matches: systemMotionOff });
  const forced = Object.assign(new EventTarget(), { matches: contrast });
  const root = { inert: true, setAttribute(key, value) { this[key] = value; } };
  const status = { textContent: html.match(/id="launch-status"[^>]*>([^<]*)/)[1] };
  const fades = [], draws = [];
  const screen = {
    dataset: {}, isConnected: true,
    querySelector: selector => selector === 'canvas' && html.includes('<canvas') ? {} : null,
    remove() { this.isConnected = false; },
    animate(_, { duration }) {
      const { promise, resolve } = Promise.withResolvers();
      const fade = { duration, finished: promise, finish: resolve };
      fades.push(fade);
      return fade;
    },
  };
  const document = Object.assign(new EventTarget(), {
    documentElement: { dataset: { reducedMotion: String(appMotionOff) } },
    getElementById(id) {
      return { root, 'launch-screen': screen.isConnected ? screen : null, 'launch-status': status }[id] ?? null;
    },
  });
  let now = 0, ready = 0, sequence = 0;
  const frames = new Map(), timers = new Map(), observers = new Set();
  class Observer {
    observe() { observers.add(this); }
    disconnect() { observers.delete(this); }
  }
  const window = {
    document, performance: { now: () => now },
    ResizeObserver: Observer, MutationObserver: Observer,
    matchMedia: query => query.includes('forced-colors') ? forced : motion,
    piApi: { waitForStartup: () => startup.promise, workspaceReady: () => { ready++; } },
    requestAnimationFrame(fn) { frames.set(++sequence, fn); return sequence; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout(fn, delay) { timers.set(++sequence, { at: now + delay, fn }); return sequence; },
    clearTimeout: id => timers.delete(id),
  };
  const exports = {};
  const launchModule = {};
  const imports = {
    react: { useEffect: effect => effect(), default: {} },
    'react/jsx-runtime': { jsx() {}, jsxs() {} },
    'react-dom/client': { default: { createRoot: () => ({ render() {} }) } },
    './launch-artwork': { createLaunchArtwork() {
      if (noCanvas) throw new Error('canvas unavailable');
      return (elapsed, reduced) => draws.push({ elapsed, reduced });
    } },
    '../launch/launch-screen': launchModule,
    './shell/hooks/useLaunchScreen': exports,
    './shared/lib/desktop-platform': { desktopPlatform: () => 'darwin' },
    './shared/lib/renderer-log-reporter': { installGlobalRendererErrorLogging() {}, getRendererLogReporter: () => ({ reportError() {} }) },
  };
  const context = { ...window, window, require: id => imports[id] ?? {} };
  runInNewContext(animation, { ...context, exports: launchModule });
  runInNewContext(hook, { ...context, exports });
  runInNewContext(main, { ...context, exports: {} });
  return {
    startup, root, screen, status, fades, document, draws, motion, ...exports,
    get ready() { return ready; },
    advance(ms) {
      for (const [id, timer] of timers) {
        if (timer.at > ms) continue;
        timers.delete(id);
        now = timer.at;
        timer.fn();
      }
      now = ms;
      for (const [id, fn] of [...frames]) if (frames.delete(id)) fn(ms);
    },
    assertStopped() {
      assert.equal(frames.size + timers.size + observers.size, 0);
      for (const media of [motion, forced]) assert.equal(getEventListeners(media, 'change').length, 0);
      assert.equal(getEventListeners(document, 'visibilitychange').length, 0);
    },
  };
}

test('a quick start never waits for the logo or fade and notifies preload once', async () => {
  const h = launch();
  h.startup.resolve();
  await flush();
  h.advance(120);
  assert.equal(h.draws.length, 0);
  h.useLaunchScreen(true);
  h.useLaunchScreen(true);
  assert.equal(h.ready, 1);
  assert.equal(h.root.inert, false);
  assert.equal(h.screen.isConnected, false);
  assert.equal(h.fades.length, 0);
  h.assertStopped();
});

test('a slow start follows startup and workspace readiness independently', async () => {
  const h = launch();
  h.advance(159);
  assert.notEqual(h.screen.dataset.visible, 'true');
  h.advance(180);
  assert.equal(h.screen.dataset.visible, 'true');
  h.advance(2300);
  assert.notEqual(h.screen.dataset.status, 'true');
  h.advance(2450);
  assert.equal(h.screen.dataset.status, 'true');
  h.advance(8000);
  assert.equal(h.status.textContent, '正在打开工作区');
  const before = h.draws.at(-1);
  h.startup.resolve();
  await flush();
  h.useLaunchScreen(false);
  h.advance(16000);
  assert.equal(h.status.textContent, '正在恢复对话');
  assert.ok(h.draws.at(-1).elapsed > before.elapsed);
  assert.equal(h.ready, 0);
  assert.equal(h.root.inert, true);
  assert.equal(h.fades.length, 0);
  h.useLaunchScreen(true);
  h.useLaunchScreen(true);
  assert.deepEqual(h.fades.map(f => f.duration), [120]);
  assert.equal(h.ready, 0);
  h.fades[0].finish();
  await flush();
  assert.equal(h.ready, 1);
  assert.equal(h.root.inert, false);
  h.assertStopped();
});

test('readiness can interrupt the weave, and reduced motion can interrupt the fade', async () => {
  const h = launch();
  h.advance(420);
  h.useLaunchScreen(true);
  assert.equal(h.fades[0].duration, 120);
  h.motion.matches = true;
  h.motion.dispatchEvent(new Event('change'));
  await flush();
  assert.equal(h.ready, 1);
  h.assertStopped();
});

test('app and system accessibility preferences use still artwork and skip the fade', () => {
  for (const settings of [{ appMotionOff: true }, { systemMotionOff: true }, { contrast: true }]) {
    const h = launch(settings);
    h.advance(1500);
    h.advance(2000);
    assert.deepEqual(h.draws.map(draw => draw.reduced), [true]);
    h.useLaunchScreen(true);
    assert.equal(h.ready, 1);
    assert.equal(h.fades.length, 0);
    h.assertStopped();
  }
});

test('a hidden window suspends painting and resumes without replaying the intro', () => {
  const h = launch();
  h.advance(500);
  const last = h.draws.at(-1);
  h.document.hidden = true;
  h.document.dispatchEvent(new Event('visibilitychange'));
  h.advance(8000);
  assert.equal(h.draws.at(-1), last);
  h.document.hidden = false;
  h.document.dispatchEvent(new Event('visibilitychange'));
  h.advance(8100);
  assert.ok(h.draws.at(-1).elapsed > 7000);
  h.dismissLaunchScreen();
  h.assertStopped();
});

test('canvas failure falls back to static branding and leaves status and dismissal working', () => {
  const h = launch({ noCanvas: true });
  h.advance(3000);
  assert.equal(h.screen.dataset.fallback, 'true');
  assert.equal(h.screen.dataset.status, 'true');
  h.dismissLaunchScreen();
  h.assertStopped();
});

test('startup failure unlocks the error surface without signalling a working workspace', async () => {
  const h = launch();
  h.advance(3000);
  h.startup.reject(new Error('startup unavailable'));
  await flush();
  assert.equal(h.screen.isConnected, false);
  assert.equal(h.root.inert, false);
  assert.equal(h.root.role, 'alert');
  assert.equal(h.ready, 0);
  h.assertStopped();
});

test('an error boundary during fade cannot claim readiness before retry succeeds', async () => {
  const h = launch();
  h.advance(500);
  h.useLaunchScreen(true);
  h.dismissLaunchScreen();
  assert.equal(h.root.inert, false);
  h.fades[0].finish();
  await flush();
  assert.equal(h.ready, 0);
  h.useLaunchScreen(true);
  assert.equal(h.ready, 1);
  h.assertStopped();
});

test('only app startup renders the wordmark, regular loaders retain their own label and mark', () => {
  const entry = html.indexOf('/src/shell/launch/launch-screen.ts');
  assert.ok(entry >= 0 && entry < html.indexOf('/src/main.tsx'));
  assert.doesNotMatch(html, /loading-weave|loading-indicator/);
  const exports = {};
  runInNewContext(compile('shared/ui/LoadingState.tsx'), { exports, require: () => jsx });
  for (const variant of ['panel', 'section', 'row', 'inline']) {
    const markup = renderToStaticMarkup(createElement(exports.LoadingState, { variant }, '读取项目'));
    assert.match(markup, variant === 'inline' || variant === 'row' ? /loading-indicator/ : /loading-weave/);
    assert.equal(markup.replace(/<[^>]*>/g, ''), '读取项目');
    assert.doesNotMatch(markup, /<canvas/);
  }
});
