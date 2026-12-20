const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { installCloseToHide, hideWindow, cancelWindowHide } = require('../../electron/main/services/window/close-to-hide.cjs');

function createWindow(platform = 'darwin') {
  const win = Object.assign(new EventEmitter(), {
    actions: [], fullscreen: false, destroyed: false, keepAlive: true,
    isFullScreen() { return this.fullscreen; },
    isDestroyed() { return this.destroyed; },
    setFullScreen(value) {
      this.actions.push(['fullscreen', value]);
      this.fullscreen = value;
    },
    hide() { this.actions.push('hide'); },
    enter() {
      this.fullscreen = true;
      this.emit('enter-full-screen');
    },
    close() {
      let prevented = false;
      this.emit('close', { preventDefault() { prevented = true; } });
      return prevented;
    },
  });
  installCloseToHide(win, () => win.keepAlive, platform);
  return win;
}

test('macOS close waits for native Space exit even after the fullscreen flag changes', () => {
  const win = createWindow();
  win.enter();
  assert.equal(win.close(), true);
  win.emit('resize');
  win.emit('hide');
  win.emit('show');
  assert.equal(win.close(), true);
  hideWindow(win);
  assert.deepEqual(win.actions, [['fullscreen', false]]);
  win.emit('leave-full-screen');
  assert.deepEqual(win.actions, [['fullscreen', false], 'hide']);
});

test('hiding the last tab during an existing macOS exit waits without starting another exit', () => {
  const win = createWindow();
  win.enter();
  win.fullscreen = false;
  hideWindow(win);
  assert.deepEqual(win.actions, []);
  win.emit('leave-full-screen');
  assert.deepEqual(win.actions, ['hide']);
});

test('reopening a window cancels only its own pending hide', () => {
  const main = createWindow();
  const floating = createWindow();
  main.enter();
  floating.enter();
  main.close();
  hideWindow(floating);
  cancelWindowHide(main);
  main.emit('leave-full-screen');
  floating.emit('leave-full-screen');
  assert.deepEqual(main.actions, [['fullscreen', false]]);
  assert.deepEqual(floating.actions, [['fullscreen', false], 'hide']);
  assert.equal(main.close(), true);
  assert.equal(main.actions.at(-1), 'hide');
});

test('quit and destruction supersede a pending hide', () => {
  for (const change of [{ keepAlive: false }, { destroyed: true }]) {
    const win = createWindow();
    win.enter();
    win.close();
    Object.assign(win, change);
    win.emit('leave-full-screen');
    assert.deepEqual(win.actions, [['fullscreen', false]]);
  }
});

test('normal close hides immediately outside macOS fullscreen and never intercepts real quit', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const win = createWindow(platform);
    if (platform !== 'darwin') win.enter();
    assert.equal(win.close(), true);
    win.keepAlive = false;
    win.enter();
    assert.equal(win.close(), false);
    assert.deepEqual(win.actions, ['hide']);
  }
});
