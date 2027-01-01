import assert from 'node:assert/strict';
import test from 'node:test';
import { motionStops, motionGrabOffset, seekMotionRail } from '../../web/src/features/models/thinking-motion-rail.ts';
import { concreteThinkingLevels } from '../../web/src/types/model-types.ts';
import { motionRank } from '../../web/src/shared/ui/motion/suites.ts';

test('illustration tiers do not collapse real model stops, including models with sparse capabilities', () => {
  assert.deepEqual(concreteThinkingLevels.map(motionRank), [0, 1, 1, 2, 3, 4, 4]);
  for (const levels of [concreteThinkingLevels, ['off', 'low', 'medium', 'high', 'max'], ['low', 'high'], ['xhigh'], ['off']]) {
    const stops = motionStops(levels);
    assert.equal(stops.length, levels.length);
    assert.equal(new Set(stops).size, levels.length);
    stops.forEach((stop, index) => {
      const hit = seekMotionRail(0.1 + stop * 0.8, stops, 0);
      assert.equal(hit.index, index);
      assert.ok(Math.abs(hit.ratio - stop) < 1e-10);
    });
    assert.equal(seekMotionRail(-1, stops, 0).ratio, stops[0]);
    assert.equal(seekMotionRail(2, stops, 0).ratio, stops.at(-1));
  }
});

test('grabbing the edge of the thumb avoids a jump and preserves continuous travel in both directions', () => {
  const stops = motionStops(concreteThinkingLevels);
  assert.equal(motionGrabOffset(0.1, 0.5), 0);
  for (const start of [0.46, 0.5, 0.54]) {
    const offset = motionGrabOffset(start, 0.5);
    assert.equal(seekMotionRail(start, stops, offset).ratio, 0.5);
    assert.equal(seekMotionRail(0.1, stops, offset).ratio, 0);
    assert.equal(seekMotionRail(0.9, stops, offset).ratio, 1);
    let previous = 0;
    for (let step = 0; step <= 1000; step++) {
      const { ratio, index } = seekMotionRail(step / 1000, stops, offset);
      assert.ok(ratio >= previous && ratio <= 1);
      assert.ok(ratio - previous < 0.004);
      assert.equal(index, Math.round(ratio * (stops.length - 1)));
      previous = ratio;
    }
  }
});
