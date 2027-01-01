const path = require('node:path');

function loadPositioner() {
  const { app } = require('electron');
  try {
    return require(app.isPackaged
      ? path.join(process.resourcesPath, 'window-zoom.node')
      : path.resolve(__dirname, '../../../../dist/native/window-zoom.node'));
  } catch {
    // Development checkouts without a native build still support native zoom.
    return null;
  }
}

function splitColumn(layout, bounds, scale) {
  const { width, left, divider, rule } = layout;
  const { preferred, percent, minSource, minSplit } = rule || {};
  if (![left, divider, percent, minSource, minSplit].every(Number.isFinite) ||
      left < 0 || divider <= left || divider >= width ||
      minSource < 1 || minSplit <= minSource || width - left < minSplit ||
      percent <= 0 || percent >= 100 ||
      (preferred !== null && (!Number.isFinite(preferred) || preferred <= 0))) return null;

  // Mirror CSS round(nearest) for proportional widths and round(down) for
  // the maximum. Round in CSS pixels before converting to window points.
  const dividerAt = windowWidth => {
    const available = windowWidth / scale - left;
    const fraction = available * percent / 100;
    const detail = preferred === null ? Math.round(fraction)
      : Math.min(preferred, available - minSource, Math.floor(fraction));
    return windowWidth - detail * scale;
  };
  if (Math.abs(dividerAt(width * scale) - divider * scale) > 1) return null;
  return {
    rect: [bounds.width, bounds.height, left * scale, divider * scale],
    minWidth: Math.ceil((left + minSplit) * scale),
    dividerAt,
  };
}

// Check geometry against the actual window. All native handles are acquired
// here, never passed through the preload bridge.
function windowColumn(layout, bounds, scale) {
  if (!layout || !Number.isFinite(scale) || scale <= 0) return null;
  const { width, height, left, top, columnWidth, minWidth } = layout;
  if (![width, height].every(Number.isFinite) || Math.abs(width * scale - bounds.width) > 1 ||
      Math.abs(height * scale - bounds.height) > 1) return null;
  if (layout.mode === 'split') return splitColumn(layout, bounds, scale);
  if (![left, top, columnWidth, minWidth].every(Number.isFinite) ||
      minWidth < columnWidth || minWidth > width || columnWidth <= 0 ||
      left < 16 || left + columnWidth > width - 16 || top < 1 || top > height - 32) return null;
  // Include the card shadows inside the rigid column. Round the crop outward
  // to backing-independent whole points, retaining the source's pixel phase.
  const x = Math.floor((left - 12) * scale);
  const y = Math.floor(top * scale);
  return {
    rect: [bounds.width, bounds.height, x, y, Math.ceil((left + columnWidth + 12) * scale) - x, bounds.height - y],
    minWidth: Math.ceil(minWidth * scale),
  };
}

function trackWindowColumn(win, position = loadPositioner()) {
  if (!position) return null;
  const contents = win.webContents;
  let column = null;
  let active = false;
  let timeout;
  function clear(settled = false) {
    clearTimeout(timeout);
    if (active && !win.isDestroyed()) {
      if (settled === true && column.dividerAt) position(win.getNativeWindowHandle(), true);
      else position(win.getNativeWindowHandle());
    }
    active = false;
    column = null;
  }
  contents.ipc.on('pi:window-column', (event, layout) => {
    if (win.isDestroyed() || event.senderFrame !== contents.mainFrame) return;
    const next = windowColumn(layout, win.getContentBounds(), contents.getZoomFactor());
    if (layout && !next) return; // a queued intermediate viewport
    clear(Boolean(next?.dividerAt));
    // Decide before restore begins. Dropping the layer halfway through a
    // shrink would expose the previous Chromium viewport at the breakpoint.
    if (next && win.isMaximized() && win.getNormalBounds().width < next.minWidth) return;
    column = next;
  });
  contents.on('did-navigate', clear);
  contents.on('render-process-gone', clear);
  win.on('hide', clear);
  win.on('closed', clear);
  win.on('enter-full-screen', clear);
  return () => {
    if (!column) return false;
    const { width } = win.getContentBounds();
    const args = column.dividerAt ? [...column.rect, column.dividerAt(width)] : column.rect;
    if (width < column.minWidth || !position(win.getNativeWindowHandle(), ...args)) {
      clear();
      return false;
    }
    // The next settled viewport retires the column. Never hold it indefinitely
    // if the renderer stops responding or the animation gets interrupted.
    if (!active) timeout = setTimeout(clear, 650);
    active = true;
    return true;
  };
}

module.exports = { trackWindowColumn, windowColumn };
