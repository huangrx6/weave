'use strict';

// Only a completed native exit releases a macOS Space. The resize events used
// to lay out the title bar (and even isFullScreen()) can change earlier.
const spaces = new WeakMap();

function hideWindow(win) {
  if (!win || win.isDestroyed()) return;
  const space = spaces.get(win);
  if (space) {
    if (space.pendingHide) return;
    const fullscreen = win.isFullScreen();
    if (fullscreen || space.active) {
      space.pendingHide = true;
      if (fullscreen) win.setFullScreen(false);
      return;
    }
  }
  win.hide();
}

function cancelWindowHide(win) {
  const space = spaces.get(win);
  if (space) space.pendingHide = false;
}

function installCloseToHide(win, shouldHide, platform = process.platform) {
  if (platform === 'darwin') {
    const space = { active: win.isFullScreen(), pendingHide: false };
    spaces.set(win, space);
    win.on('enter-full-screen', () => { space.active = true; });
    win.on('leave-full-screen', () => {
      space.active = false;
      if (!space.pendingHide) return;
      space.pendingHide = false;
      if (!win.isDestroyed() && shouldHide()) win.hide();
    });
  }
  win.on('close', event => {
    if (!shouldHide()) return;
    event.preventDefault();
    hideWindow(win);
  });
}

module.exports = { installCloseToHide, hideWindow, cancelWindowHide };
