import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultSizes, parseStudioSizes, studioSplits, withSize,
} from '../../web/src/features/dev-studio/studio-split.ts';

const desktop = { width: 1400, height: 750, tree: true, inspector: true };

test('studio splitters expose pixel limits, defaults and independent persisted values', () => {
  const { tree, inspector, output } = studioSplits(desktop);
  assert.deepEqual(tree, { size: 220, min: 180, max: 420, floating: false });
  assert.deepEqual(inspector, { size: 310, min: 240, max: 520, floating: false });
  assert.deepEqual(output, { size: 150, min: 96, max: 525, floating: false });
  const left = withSize(defaultSizes, 'tree', 290);
  const right = withSize(left, 'inspector', 450);
  const stored = JSON.stringify(withSize(right, 'output', 255));
  assert.deepEqual(parseStudioSizes(stored), { tree: 290, inspector: 450, output: 255, lastSide: 'inspector' });
  assert.equal(left.inspector, 310);
  assert.equal(defaultSizes.tree, 220);
});

test('unreadable or invalid saved values fall back per pane', () => {
  for (const value of [null, 'null', '{broken', '[]', '{"tree":-1,"inspector":"bad","output":1e320}']) {
    assert.deepEqual(parseStudioSizes(value), defaultSizes);
  }
  assert.deepEqual(parseStudioSizes('{"tree":380,"inspector":900,"output":0,"lastSide":"bad"}'),
    { ...defaultSizes, tree: 380 });
});

test('narrowing the workspace preserves 400px of source and never overwrites the last drag', () => {
  const small = { ...desktop, width: 980, height: 510 };
  const preferred = { tree: 330, inspector: 390, output: 460, lastSide: 'tree' };
  const first = studioSplits(small, preferred);
  assert.equal(first.tree.size, 330);
  assert.equal(first.inspector.size, 250);
  assert.equal(first.output.size, 330);
  const next = withSize(preferred, 'inspector', 380);
  const second = studioSplits(small, next);
  assert.equal(second.tree.size, 200);
  assert.equal(second.inspector.size, 380);
  assert.equal(studioSplits({ ...small, inspector: false }, next).tree.size, 330);
  assert.equal(studioSplits({ ...small, tree: false }, preferred).inspector.size, 390);
  const restored = studioSplits(desktop, next);
  assert.equal(restored.tree.size, 330);
  assert.equal(restored.inspector.size, 380);
  assert.equal(restored.output.size, 460);
});

test('compact drawers can be detected before opening and always fit their container', () => {
  for (const tree of [false, true]) {
    for (const inspector of [false, true]) {
      for (const width of [0, 125, 239, 579, 580, 639, 640, 819, 820, 906, 1300]) {
        const panes = studioSplits({ width, height: width, tree, inspector });
        assert.equal(panes.tree.floating, width < (inspector ? 820 : 580));
        assert.equal(panes.inspector.floating, width < 640);
        for (const { min, max, size } of Object.values(panes)) {
          assert.ok(0 <= min && min <= size && size <= max && max <= width);
        }
        const used = (tree && !panes.tree.floating ? panes.tree.size : 0)
          + (inspector && !panes.inspector.floating ? panes.inspector.size : 0);
        assert.ok(width - used >= Math.min(400, width));
      }
    }
  }
});
