import { useLayoutEffect, useRef } from 'react';
import { localMotionEnabled } from '../../lib/motion';

export type MotionFrame = {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  ink: string;
  surface: string;
  now: number;
  still: boolean;
};

// Paint on demand. A scene that returns false sleeps until its inputs or bounds change.
export function useMotionCanvas(draw: (frame: MotionFrame) => boolean) {
  const ref = useRef<HTMLCanvasElement>(null);
  const paint = useRef(draw);
  const wake = useRef<() => void>();
  useLayoutEffect(() => {
    paint.current = draw;
    wake.current?.();
  }, [draw]);

  useLayoutEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const contrast = matchMedia('(forced-colors: active)');
    let visible = true;
    let id = 0;
    let width = 0, height = 0, ink = '', surface = '';

    function schedule() {
      if (!id && visible && !document.hidden && width && height) id = requestAnimationFrame(frame);
    }
    const frame = (now: number) => {
      id = 0;
      if (!visible || document.hidden || !width || !height) return;
      const still = !localMotionEnabled() || contrast.matches;
      context.clearRect(0, 0, width, height);
      context.save();
      try {
        const again = paint.current({ ctx: context, width, height, ink, surface, now, still });
        if (!still && again) schedule();
      } finally {
        context.restore();
      }
    };
    const refresh = () => {
      cancelAnimationFrame(id);
      id = 0;
      if (!visible || document.hidden) return;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = Math.min(window.devicePixelRatio, 2);
      canvas.width = Math.ceil(width * ratio);
      canvas.height = Math.ceil(height * ratio);
      context.scale(canvas.width / width, canvas.height / height);
      const style = getComputedStyle(canvas);
      ink = style.color;
      surface = style.backgroundColor;
      frame(performance.now());
    };
    wake.current = schedule;
    const resize = new ResizeObserver(refresh);
    resize.observe(canvas);
    const view = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      refresh();
    });
    view.observe(canvas);
    const prefs = new MutationObserver(refresh);
    prefs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-page-transition', 'data-reduced-motion'] });
    document.addEventListener('visibilitychange', refresh);
    reduced.addEventListener('change', refresh);
    contrast.addEventListener('change', refresh);
    refresh();
    return () => {
      wake.current = undefined;
      cancelAnimationFrame(id);
      resize.disconnect();
      view.disconnect();
      prefs.disconnect();
      document.removeEventListener('visibilitychange', refresh);
      reduced.removeEventListener('change', refresh);
      contrast.removeEventListener('change', refresh);
    };
  }, []);
  return ref;
}
