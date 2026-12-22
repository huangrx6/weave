'use strict';

// Only a completed native exit releases a macOS Space. The resize events used
// to lay out the title bar (and even isFullScreen()) can change earlier.
const spaces = new WeakMap();

// AppKit restores the window on the original desktop before leave-full-screen.
// Conceal it before removing any views, but keep the Space alive until native exit.
function concealFullscreenWindow(win) {
  const space = spaces.get(win);
  if (!space || win.isDestroyed() || !(space.active || win.isFullScreen())) return false;
  if (space.opacity === undefined) {
    space.opacity = win.getOpacity();
    win.setOpacity(0);
  }
  return true;
}

function hideWindow(win) {
  if (!win || win.isDestroyed()) return;
  const space = spaces.get(win);
  if (space?.pendingHide) return;
  if (concealFullscreenWindow(win)) {
    space.pendingHide = true;
    if (win.isFullScreen()) win.setFullScreen(false);
    return;
  }
  win.hide();
}

function cancelWindowHide(win) {
  const space = spaces.get(win);
  if (!space) return;
  space.pendingHide = false;
  // A Space transition itself can emit show. Only an explicit reveal restores opacity.
  if (space.opacity !== undefined) {
    win.setOpacity(space.opacity);
    space.opacity = undefined;
  }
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

module.exports = { installCloseToHide, hideWindow, cancelWindowHide, concealFullscreenWindow };
