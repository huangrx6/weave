const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { windowColumn, trackWindowColumn } = require('../../electron/main/services/window/zoom.cjs');

const layout = { width: 1388, height: 870, left: 344.5, top: 48, columnWidth: 960, minWidth: 1285 };
const split = {
  mode: 'split', width: 1388, height: 870, left: 261, divider: 870,
  rule: { preferred: null, percent: 46, minSource: 390, minSplit: 780 },
};

function setup() {
  const bounds = { width: 1388, height: 870 };
  const ipc = new EventEmitter();
  const mainFrame = {};
  const contents = Object.assign(new EventEmitter(), { ipc, mainFrame, getZoomFactor: () => 1 });
  const handle = Buffer.alloc(8);
  const win = Object.assign(new EventEmitter(), {
    webContents: contents, getNativeWindowHandle: () => handle, getContentBounds: () => bounds,
    isMaximized: () => false,
    isDestroyed: () => false,
  });
  const calls = [];
  const move = trackWindowColumn(win, (...args) => { calls.push(args); return true; });
  const publish = (rect, senderFrame = mainFrame) => ipc.emit('pi:window-column', { senderFrame }, rect);
  return { win, publish, move, calls, bounds, handle };
}

test('centered columns use window points and reject stale or out-of-bounds renderer geometry', () => {
  const bounds = { width: 1735, height: 1088 };
  assert.deepEqual(windowColumn(layout, bounds, 1.25), {
    rect: [1735, 1088, 415, 60, 1231, 1028], minWidth: 1607,
  });
  for (const change of [{ left: -2 }, { width: 1400 }, { height: NaN }, { columnWidth: 0 },
    { minWidth: 1500 }, { minWidth: 120 }, { top: 920 }, { left: 600 }]) {
    assert.equal(windowColumn({ ...layout, ...change }, bounds, 1.25), null);
  }
  assert.equal(trackWindowColumn({}, null), null);
});

test('both zoom directions keep the original column until the destination paints', () => {
  const { move, publish, calls, handle, bounds } = setup();
  publish(layout, {});
  assert.equal(move(), false);
  publish(layout);
  bounds.width = 1500;
  assert.equal(move(), true);
  bounds.width = 1869;
  publish({ ...layout, width: 1500 });
  assert.equal(move(), true);
  assert.deepEqual(calls, Array(2).fill([handle, 1388, 870, 332, 48, 985, 822]));
  publish({ ...layout, width: 1869, left: 585 });
  assert.deepEqual(calls.at(-1), [handle]);
  bounds.width = 1388;
  assert.equal(move(), true);
  assert.equal(calls.at(-1)[1], 1869);
  // Restore to a fluid width: release the column before the responsive layout.
  bounds.width = 1200;
  assert.equal(move(), false);
  assert.deepEqual(calls.at(-1), [handle]);
});

test('split zoom follows the CSS divider in both directions until a matching paint', () => {
  const { move, publish, bounds, calls, handle } = setup();
  publish(split);
  bounds.width = 1510;
  assert.equal(move(), true);
  assert.deepEqual(calls.at(-1), [handle, 1388, 870, 261, 870, 935]);
  bounds.width = 1869;
  publish({ ...split, width: 1510, divider: 935 });
  assert.equal(calls.length, 1, 'a late intermediate viewport must not end the transition');
  assert.equal(move(), true);
  assert.deepEqual(calls.at(-1), [handle, 1388, 870, 261, 870, 1129]);
  publish({ ...split, width: 1869, divider: 1129 });
  assert.deepEqual(calls.at(-1), [handle, true]);
  bounds.width = 1388;
  assert.equal(move(), true);
  assert.deepEqual(calls.at(-1), [handle, 1869, 870, 261, 1129, 870]);
  publish(null);
  assert.deepEqual(calls.at(-1), [handle]);
});

test('split zoom preserves custom widths, clamps, zoom factor and the compact boundary', () => {
  const { move, publish, bounds, calls, handle } = setup();
  const custom = { ...split, divider: 788, rule: { ...split.rule, preferred: 600, percent: 56 } };
  publish(custom);
  for (const [width, divider] of [[1869, 1269], [1261, 701], [1041, 651]]) {
    bounds.width = width;
    assert.equal(move(), true);
    assert.deepEqual(calls.at(-1), [handle, 1388, 870, 261, 788, divider]);
  }
  bounds.width = 1040;
  assert.equal(move(), false);
  assert.deepEqual(calls.at(-1), [handle]);
  const scaled = windowColumn(split, { width: 1735, height: 1088 }, 1.25);
  assert.equal(scaled.dividerAt(1510 * 1.25), 935 * 1.25);
  assert.equal(scaled.minWidth, Math.ceil(1041 * 1.25));
});

test('split zoom rejects mismatched or invalid geometry before touching native layers', () => {
  const { move, publish, calls } = setup();
  for (const change of [{ left: -1 }, { divider: 904 }, { divider: NaN }, { rule: null },
    { rule: { ...split.rule, percent: 0 } }, { rule: { ...split.rule, preferred: Infinity } }]) {
    publish({ ...split, ...change });
    assert.equal(move(), false);
  }
  assert.equal(calls.length, 0);
});

test('native split geometry stays in sync with the panel width rules across zoom factors', async () => {
  const { panelDimensions, splitZoomRule, MIN_SPLIT_WIDTH } = await import('../../web/src/shared/ui/panel-width.ts');
  for (const preferred of [null, 340, 540, 920]) {
    const divider = width => width - panelDimensions(width - split.left, preferred).panelWidth;
    const layout = { ...split, rule: splitZoomRule(preferred), divider: divider(split.width) };
    for (const scale of [0.8, 1, 1.25, 1.5]) {
      const bounds = { width: Math.round(split.width * scale), height: Math.round(split.height * scale) };
      const column = windowColumn(layout, bounds, scale);
      for (const width of [MIN_SPLIT_WIDTH + split.left, 1123, 1388, 1869, 2048]) {
        assert.ok(Math.abs(column.dividerAt(width * scale) - divider(width) * scale) < 0.01);
      }
    }
  }
});

test('a narrow restore stays live from the first frame, even if the maximized list has wide gutters', () => {
  const { win, publish, bounds, move, calls } = setup();
  win.isMaximized = () => true;
  let width = 1136;
  win.getNormalBounds = () => ({ width });
  bounds.width = 1869;
  const wide = { ...layout, width: bounds.width, left: 585 };
  publish(wide);
  for (const size of [1868, 1500, 1285, 1136]) {
    bounds.width = size;
    assert.equal(move(), false);
  }
  assert.equal(calls.length, 0);
  width = wide.minWidth;
  bounds.width = wide.width;
  publish(wide);
  assert.equal(move(), true);
  publish(null);
});

test('column zoom cannot outlive navigation, a wallpaper, a hidden window or a stalled renderer', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { win, move, publish, calls, handle } = setup();
  for (const interrupt of [() => win.emit('hide'), () => win.webContents.emit('did-navigate'),
    () => win.webContents.emit('render-process-gone'), () => publish(null), () => t.mock.timers.tick(700)]) {
    publish(layout);
    assert.equal(move(), true);
    interrupt();
    assert.equal(move(), false);
    assert.deepEqual(calls.at(-1), [handle]);
  }
  assert.equal(calls.length, 10);
});
