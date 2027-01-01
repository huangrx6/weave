const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { configureWindowCompositing, paceWindowZoom, createWindowWithMaterial, syncMainMaterial } = require('../../electron/main/services/window/material.cjs');

test('macOS zoom keeps existing Chromium switches and respects explicit presentation flags', () => {
  const switches = new Map([['disable-features', 'OtherFeature:mode/quiet']]);
  const commandLine = {
    getSwitchValue: name => switches.get(name) ?? '',
    appendSwitch: (name, value) => switches.set(name, value),
  };
  for (const platform of ['win32', 'linux']) configureWindowCompositing(commandLine, platform);
  assert.equal(switches.get('disable-features'), 'OtherFeature:mode/quiet');
  switches.set('enable-features', 'RemoteCoreAnimationAPI<Trial');
  configureWindowCompositing(commandLine, 'darwin');
  assert.equal(switches.get('disable-features'), 'OtherFeature:mode/quiet');
  switches.delete('enable-features');
  configureWindowCompositing(commandLine, 'darwin');
  configureWindowCompositing(commandLine, 'darwin');
  assert.equal(switches.get('disable-features'), 'OtherFeature:mode/quiet,RemoteCoreAnimationAPI');
  switches.clear();
  configureWindowCompositing(commandLine, 'darwin');
  assert.deepEqual([...switches], [['disable-features', 'RemoteCoreAnimationAPI']]);
});

test('macOS paces consecutive zoom frames in either direction, excluding manual proposals and isolated resizes', t => {
  const win = new EventEmitter();
  let now = 0;
  let visible = true;
  let fullscreen = false;
  win.isVisible = () => visible;
  win.isFullScreen = () => fullscreen;
  t.mock.method(performance, 'now', () => now);
  const waits = t.mock.method(Atomics, 'wait', () => 'timed-out');
  const frame = (ms = 16) => { now += ms; win.emit('resize'); };
  for (const platform of ['win32', 'linux']) paceWindowZoom(win, platform);
  assert.equal(win.listenerCount('resize'), 0);
  paceWindowZoom(win, 'darwin');
  frame();
  frame(300);
  for (let i = 0; i < 3; i++) { win.emit('will-resize'); frame(); }
  win.emit('resized');
  assert.equal(waits.mock.callCount(), 0);

  for (const action of ['maximize', 'unmaximize']) {
    if (action === 'unmaximize') win.emit('will-resize');
    frame();
    frame();
    frame();
    win.emit('resized');
    win.emit(action);
  }
  assert.deepEqual(waits.mock.calls.map(call => call.arguments[3]), [5, 5, 5, 5]);
  frame();
  win.emit('hide');
  visible = false;
  frame();
  visible = true;
  frame();
  fullscreen = true;
  frame();
  fullscreen = false;
  frame();
  assert.equal(waits.mock.callCount(), 4);
  for (let i = 0; i < 12; i++) frame(50);
  const count = waits.mock.callCount();
  frame();
  frame();
  assert.equal(waits.mock.callCount(), count, 'A missing resized event cannot pace a sustained resize indefinitely');
});

function fakeWindow() {
  const calls = [];
  return {
    calls,
    setVibrancy: value => calls.push(['sidebar', value]),
    setBackgroundMaterial: value => calls.push(['material', value]),
    setBackgroundColor: value => calls.push(['color', value]),
  };
}

function BrowserWindow(options) {
  return { ...fakeWindow(), options };
}

test('macOS initializes vibrancy in the constructor and keeps it across themes', () => {
  const win = createWindowWithMaterial(BrowserWindow, { show: false, backgroundColor: 'white' }, {}, 'darwin');
  assert.deepEqual(win.options, { show: false, backgroundColor: 'white', vibrancy: 'sidebar' });
  syncMainMaterial(win, {}, 'black', 'darwin');
  syncMainMaterial(win, { prefersReducedTransparency: true }, 'black', 'darwin');
  syncMainMaterial(win, { shouldUseHighContrastColors: true }, 'white', 'darwin');
  assert.deepEqual(win.calls, [
    ['color', '#00000000'], ['color', '#00000000'],
    ['sidebar', null], ['color', 'black'], ['color', 'white'],
  ]);
});

test('accessibility disables the effect before first show and can restore it on the same window', () => {
  for (const theme of [{ prefersReducedTransparency: true }, { shouldUseHighContrastColors: true }]) {
    const win = createWindowWithMaterial(BrowserWindow, { show: false, backgroundColor: 'paper' }, theme, 'darwin');
    assert.deepEqual(win.calls, [['sidebar', null], ['color', 'paper']]);
    syncMainMaterial(win, {}, 'paper', 'darwin');
    assert.deepEqual(win.calls.slice(2), [['sidebar', 'sidebar'], ['color', '#00000000']]);
  }
  const plain = createWindowWithMaterial(BrowserWindow, { backgroundColor: 'paper' }, {}, 'linux');
  assert.equal(plain.options.vibrancy, undefined);
  assert.deepEqual(plain.calls, [['color', 'paper']]);
});

test('Mica is restricted to supported Windows builds and can be disabled', () => {
  const win = fakeWindow();
  syncMainMaterial(win, {}, 'solid', 'win32', '10.0.22000');
  syncMainMaterial(win, {}, 'solid', 'win32', '10.0.22621');
  syncMainMaterial(win, { shouldUseHighContrastColors: true }, 'solid', 'win32', '10.0.22621');
  assert.deepEqual(win.calls, [
    ['color', 'solid'], ['material', 'mica'], ['color', '#00000000'],
    ['material', 'none'], ['color', 'solid'],
  ]);
});

test('unsupported and refusing compositors keep the opaque shell', () => {
  const win = fakeWindow();
  win.setVibrancy = () => { throw new Error('unavailable'); };
  syncMainMaterial(win, {}, 'solid', 'darwin');
  syncMainMaterial(win, {}, 'solid', 'linux');
  assert.deepEqual(win.calls, [['color', 'solid'], ['color', 'solid']]);
});
