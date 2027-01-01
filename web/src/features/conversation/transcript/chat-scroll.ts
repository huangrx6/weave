import { localMotionEnabled } from '../../../shared/lib/motion.ts';

type ScrollMetrics = Pick<HTMLElement, 'scrollTop' | 'clientHeight' | 'scrollHeight'>;

export const FOLLOW_BOTTOM_THRESHOLD = 36;

export function distanceFromBottom({ scrollTop, clientHeight, scrollHeight }: ScrollMetrics) {
  return Math.max(0, scrollHeight - clientHeight - scrollTop);
}

export function isNearBottom(metrics: ScrollMetrics, threshold = FOLLOW_BOTTOM_THRESHOLD) {
  return distanceFromBottom(metrics) <= threshold;
}

/** Keep streamed growth synchronous. Only animate an explicit, nearby jump. */
export function scrollLiveToLatest(viewport: HTMLElement, smooth = false) {
  const top = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  const distance = Math.abs(viewport.scrollTop - top);
  if (distance <= 0.5) return;
  if (smooth && distance <= viewport.clientHeight && localMotionEnabled()) {
    viewport.scrollTo({ top, behavior: 'smooth' });
  } else {
    viewport.scrollTop = top;
  }
}

/**
 * A wheel event can bubble out of an overflowing code block or tool result.
 * While that inner element can still scroll in the requested direction, the
 * transcript itself must remain pinned.
 */
export function nestedScrollableConsumesWheel(target: EventTarget | null, viewport: HTMLElement | null, deltaY: number) {
  if (!viewport || !(target instanceof Element) || !deltaY) return false;
  let node = target instanceof HTMLElement ? target : target.parentElement;
  while (node && node !== viewport) {
    if (node.scrollHeight > node.clientHeight + 1) {
      const overflowY = window.getComputedStyle(node).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
        if (deltaY < 0 && node.scrollTop > 1) return true;
        if (deltaY > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1) return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

/**
 * Re-evaluate following after a live panel scrolls. Pinning records its new
 * position before the queued scroll event. When content shrinks, the browser
 * can also clamp scrollTop to the new bottom.
 */
export function resolveLiveFollow(following: boolean, previousTop: number, metrics: ScrollMetrics) {
  const moved = metrics.scrollTop - previousTop;
  if (moved < -0.5 && !isNearBottom(metrics, 1)) return false;
  return following || (moved > 0.5 && isNearBottom(metrics));
}
