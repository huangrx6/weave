const { release } = require('node:os');
const { trackWindowColumn } = require('./zoom.cjs');

// During animated macOS zoom, the remote GPU layer can present the next
// viewport before AppKit commits its window frame. Use Chromium's local
// presentation path, keeping GPU compositing and native vibrancy enabled.
// Chromium reads this process-wide setting before app.ready.
function configureWindowCompositing(commandLine, platform = process.platform) {
  if (platform !== 'darwin') return;
  const feature = 'RemoteCoreAnimationAPI';
  const disabled = commandLine.getSwitchValue('disable-features');
  const enabled = commandLine.getSwitchValue('enable-features');
  if ([disabled, enabled].some(list => list.split(',').some(entry => entry.split(/[<:]/, 1)[0] === feature))) return;
  commandLine.appendSwitch('disable-features', [disabled, feature].filter(Boolean).join(','));
}

// Electron 45 on macOS can commit a new window frame with the previous
// renderer surface. AppKit runs zoom in a nested loop: a timer or a promise
// after 'resize' is already too late for that frame. Move a stable centered
// column with the window and keep the timing fallback for fluid layouts.
function paceWindowZoom(win, platform = process.platform) {
  if (platform !== 'darwin') return;
  const moveColumn = win.webContents && trackWindowColumn(win);
  const sleeper = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  // Bound the fallback to one transition even if 'resized' never arrives.
  const frameBudgetMs = 5;
  const maxGapMs = 80;
  const maxTransitionMs = 500;
  let previous = -Infinity;
  let deadline = -Infinity;
  const reset = () => { previous = -Infinity; };

  // Edge drags issue will-resize for each proposed size. Zoom produces a
  // burst of resize events between proposals, ending in a single resized.
  win.on('will-resize', reset);
  win.on('resized', reset);
  win.on('hide', reset);
  win.on('resize', () => {
    if (!win.isVisible() || win.isFullScreen()) return reset();
    if (moveColumn?.()) return reset();
    const now = performance.now();
    const interval = now - previous;
    previous = now;
    if (interval >= maxGapMs) {
      deadline = now + maxTransitionMs;
      return;
    }
    if (now < deadline) Atomics.wait(sleeper, 0, 0, frameBudgetMs);
  });
}

// Only the main window exposes the native backing, through its navigation rail.
// Avoid rebuilding AppKit's effect view on every light/dark change.
const applied = new WeakMap();

function createWindowWithMaterial(BrowserWindow, options, theme, platform = process.platform) {
  // macOS needs a compositing surface that supports alpha from the first frame.
  // Enabling vibrancy only after construction can leave dismissed overlays in the rail.
  const sidebar = platform === 'darwin';
  const win = new BrowserWindow(sidebar ? { ...options, vibrancy: 'sidebar' } : options);
  applied.set(win, sidebar);
  // Resolve accessibility preferences while the window is still hidden.
  syncMainMaterial(win, theme, options.backgroundColor, platform);
  return win;
}

function syncMainMaterial(win, theme, fallback, platform = process.platform, version = release()) {
  const available = !theme.prefersReducedTransparency && !theme.shouldUseHighContrastColors;
  const sidebar = platform === 'darwin' && typeof win.setVibrancy === 'function';
  const mica = platform === 'win32' && Number(version.split('.')[2]) >= 22621 &&
    typeof win.setBackgroundMaterial === 'function';
  const enabled = available && (sidebar || mica);
  const previous = applied.get(win);
  try {
    if (enabled !== previous && (enabled || previous)) {
      if (sidebar) win.setVibrancy(enabled ? 'sidebar' : null);
      if (mica) win.setBackgroundMaterial(enabled ? 'mica' : 'none');
    }
    applied.set(win, enabled);
    win.setBackgroundColor(enabled ? '#00000000' : fallback);
  } catch {
    // Remote sessions and older compositors can refuse a material at runtime.
    applied.delete(win);
    win.setBackgroundColor(fallback);
  }
}

module.exports = { configureWindowCompositing, paceWindowZoom, createWindowWithMaterial, syncMainMaterial };
