import { useLayoutEffect, useRef } from 'react';
import { localMotionEnabled, onMotionInterrupted } from '../../shared/lib/motion';

// Tray buttons slide into place independently of their portraits. A second pick
// can move the first slot while the portrait is still travelling towards it.
export function useInvitationMotion(checked: ReadonlySet<string>) {
  const tray = useRef<HTMLDivElement>(null);
  const pending = useRef<{ left: Map<Element, number>; from?: DOMRect }>();
  const active = useRef(new Map<Element, Animation>());

  function record(card?: HTMLButtonElement) {
    if (!localMotionEnabled()) return;
    const left = new Map<Element, number>();
    for (const button of tray.current?.children ?? []) {
      const rect = button.getBoundingClientRect();
      if (rect.width) left.set(button, rect.left);
    }
    pending.current = { left, from: card?.querySelector('.room-choice-face')?.getBoundingClientRect() };
  }

  useLayoutEffect(() => {
    const animations = active.current;
    const stop = () => {
      for (const animation of animations.values()) animation.cancel();
      animations.clear();
    };
    const release = onMotionInterrupted(stop);
    return () => { release(); stop(); };
  }, []);

  useLayoutEffect(() => {
    const before = pending.current;
    pending.current = undefined;
    const animations = active.current;
    for (const [node, animation] of animations) {
      if (!node.isConnected || node instanceof HTMLButtonElement) animation.cancel();
    }
    if (!before || !tray.current || !localMotionEnabled()) return;

    function play(node: Element, frames: Keyframe[], duration: number, easing: string) {
      const motion = node.animate(frames, { duration, easing });
      animations.set(node, motion);
      const done = () => { if (animations.get(node) === motion) animations.delete(node); };
      void motion.finished.then(done, done);
    }

    const face = tray.current.querySelector('.room-choice-face');
    const { from } = before;
    const to = from && face?.getBoundingClientRect();
    for (const [button, left] of before.left) {
      if (!button.isConnected) continue;
      const rect = button.getBoundingClientRect();
      const dx = left - rect.left;
      if (rect.width && Math.abs(dx) > .5) {
        play(button, [{ transform: `translateX(${dx}px)` }, { transform: 'none' }], 180, 'cubic-bezier(.22, 1, .36, 1)');
      }
    }
    if (!face || !from || !to?.width) return;
    const x = from.left - to.left + (from.width - to.width) / 2;
    const y = from.top - to.top + (from.height - to.height) / 2;
    // Sample a shallow arc once. Unlike a single intermediate waypoint, this
    // keeps the portrait from changing direction abruptly at peak speed.
    const lift = Math.min(42, Math.abs(x) * .12);
    const frames = Array.from({ length: 9 }, (_, i) => {
      const remaining = 1 - i / 8;
      const dy = y * remaining - 4 * lift * remaining * (1 - remaining);
      const scale = 1 + (from.width / to.width - 1) * remaining;
      return { transform: `translate(${x * remaining}px, ${dy}px) scale(${scale})` };
    });
    play(face, frames, 300, 'cubic-bezier(.32, .06, .25, 1)');
  }, [checked]);

  return { record, tray };
}
