import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FOLLOW_BOTTOM_THRESHOLD,
  distanceFromBottom,
  isNearBottom,
  resolveLiveFollow,
  scrollLiveToLatest,
} from '../../web/src/features/conversation/transcript/chat-scroll.ts';

test('distance and follow threshold use the rendered viewport, not a 2px clamp', () => {
  const metrics = { scrollTop: 664, clientHeight: 300, scrollHeight: 1000 };
  assert.equal(distanceFromBottom(metrics), 36);
  assert.equal(isNearBottom(metrics), true);
  assert.equal(isNearBottom({ ...metrics, scrollTop: 663.9 }), false);
  assert.equal(FOLLOW_BOTTOM_THRESHOLD, 36);
});

test('overscroll is clamped to zero', () => {
  assert.equal(distanceFromBottom({ scrollTop: 800, clientHeight: 300, scrollHeight: 1000 }), 0);
});

test('a live panel ignores its own delayed scroll event and a clamp after reflow', () => {
  const metrics = { scrollTop: 200, clientHeight: 220, scrollHeight: 520 };
  assert.equal(resolveLiveFollow(true, 200, metrics), true);
  assert.equal(resolveLiveFollow(false, 200, { ...metrics, scrollHeight: 420 }), false);
  assert.equal(resolveLiveFollow(true, 250, { ...metrics, scrollHeight: 420 }), true);
  assert.equal(resolveLiveFollow(false, 250, { ...metrics, scrollHeight: 420 }), false);
});

test('a live panel releases on an upward move and follows after scrolling back down', () => {
  const bottom = { scrollTop: 200, clientHeight: 220, scrollHeight: 420 };
  assert.equal(resolveLiveFollow(true, 200, { ...bottom, scrollTop: 188 }), false);
  assert.equal(resolveLiveFollow(false, 160, { ...bottom, scrollTop: 161 }), false);
  assert.equal(resolveLiveFollow(false, 188, bottom), true);
});

test('streaming follows the latest line immediately and ignores fractional drift', () => {
  const panel = { clientHeight: 180, scrollHeight: 1000, scrollTop: 100 };
  scrollLiveToLatest(panel);
  assert.equal(panel.scrollTop, 820);
  panel.scrollTop = 819.75;
  scrollLiveToLatest(panel);
  assert.equal(panel.scrollTop, 819.75);
  panel.scrollHeight = 120;
  scrollLiveToLatest(panel);
  assert.equal(panel.scrollTop, 0);
});
