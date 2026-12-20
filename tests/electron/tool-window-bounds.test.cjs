const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applicationBounds, embeddedToolBounds } = require('../../electron/main/services/tool-window/bounds.cjs');

test('embedded tools fill the reported workspace, including narrow hosts and fractional zoom', () => {
  const anchor = { x: 8, y: 46, width: 964, height: 562 };
  assert.deepEqual(embeddedToolBounds([980, 640], 1, anchor), anchor);
  assert.deepEqual(embeddedToolBounds([1225, 800], 1.25, anchor), { x: 10, y: 58, width: 1205, height: 702 });
  assert.deepEqual(embeddedToolBounds([720, 480], 1, anchor), { x: 8, y: 46, width: 712, height: 434 });
  assert.deepEqual(embeddedToolBounds([980, 640], 1), { x: 0, y: 0, width: 980, height: 640 });
});

test('standalone applications begin centered and use the available display', () => {
  const area = { x: -2000, y: 30, width: 2000, height: 1000 };
  const bounds = name => applicationBounds({ extensionId: 'user:studio.' + name }, null, area);
  assert.deepEqual(bounds('task-board'), { x: -1450, y: 220, width: 900, height: 620 });
  assert.deepEqual(bounds('notes-library'), { x: -1540, y: 150, width: 1080, height: 760 });
  assert.deepEqual(bounds('excalidraw'), { x: -1850, y: 105, width: 1700, height: 850 });
  assert.deepEqual(bounds('ppt-studio'), bounds('excalidraw'));
});

test('remembered placements are clamped even when the original monitor is gone', () => {
  const area = { x: 0, y: 30, width: 1200, height: 750 };
  const app = { extensionId: 'user:notes' };
  assert.deepEqual(applicationBounds(app, { x: 780, y: 20, width: 600, height: 422 }, area),
    { x: 600, y: 30, width: 600, height: 422 });
  assert.deepEqual(applicationBounds(app, { x: -2000, y: 40, width: 1800, height: 1100 }, area), area);
  const tiny = { x: 500, y: -900, width: 400, height: 300 };
  assert.deepEqual(applicationBounds(app, null, tiny), tiny);
});
