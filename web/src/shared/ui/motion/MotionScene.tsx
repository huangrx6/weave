import { memo, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { getActivePreferences, subscribeActivePreferences } from '../../lib/preferences';
import type { SceneProps } from './suites';
import type { Frame } from './animation';
import { bindTypingEvents } from './typing-events';
import '../../styles/motion-scene.css';

const suiteSnapshot = () => getActivePreferences().motionSuite;
export function useMotionSuite() {
  return useSyncExternalStore(subscribeActivePreferences, suiteSnapshot, suiteSnapshot);
}

function connect(canvas: HTMLCanvasElement, initial: SceneProps) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const host = canvas.parentElement!;
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.documentElement;
  const isRail = initial.variant === 'rail';
  const interactive = initial.variant === 'corner' || initial.variant === 'actor';
  let props = initial;
  let frame: Frame | undefined;
  let draw: ((ctx: CanvasRenderingContext2D, w: number, h: number, dt: number) => void) | undefined;
  let active = false, dark = false;
  let visible = false,
    disposed = false;
  let handle = 0,
    last = 0,
    width = 0,
    height = 0,
    pointer: number | undefined;

  function schedule() {
    if (!handle && visible && !document.hidden && draw && !disposed) {
      handle = requestAnimationFrame(tick);
    }
  }
  function tick(now: number) {
    handle = 0;
    if (!context || !draw || !width || !height || !visible || document.hidden) return;
    const slow = frame && frame.sleep > 0.99;
    const interval = props.dragging || pointer != null || (frame && frame.run > 0.2) ? 0 : slow ? 62 : 31;
    if (last && now - last < interval && active) {
      schedule();
      return;
    }
    const density = Math.min(3, Math.max(window.devicePixelRatio, width < 220 ? 2.5 : 1.5));
    const w = Math.round(width * density),
      h = Math.round(height * density);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    context.setTransform(w / width, 0, 0, h / height, 0, 0);
    draw(context, width, height, last ? Math.min(0.05, (now - last) / 1000) : 0);
    last = now;
    if (active && !(props.variant === 'success' && frame && frame.time >= 1.2)) schedule();
  }
  function refresh() {
    last = 0;
    dark = root.dataset.theme === 'dark';
    active =
      props.variant !== 'portrait' && !props.reduced && !media.matches && root.dataset.reducedMotion !== 'true';
    if (frame) {
      frame.dark = dark;
      frame.active = active;
    }
    if (!active || document.hidden) {
      cancel();
      frame?.typing.reset();
    }
    if (interactive) host.toggleAttribute('data-interactive', active);
    schedule();
  }
  const size = new ResizeObserver(([entry]) => {
    width = entry.contentRect.width;
    height = entry.contentRect.height;
    schedule();
  });
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) refresh();
    else {
      frame?.typing.reset();
      last = 0;
      cancelAnimationFrame(handle);
      handle = 0;
    }
  });
  const theme = new MutationObserver(refresh);
  size.observe(canvas);
  intersection.observe(canvas);
  theme.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-reduced-motion'] });
  media.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);

  // The rail delegates all changes to the existing model control. The pet above the
  // composer can be played with independently and never changes a reasoning level.
  const surface = isRail ? host.parentElement! : host;
  const xOf = (e: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    return Math.max(0, Math.min(1, ((e.clientX - box.left) / box.width - 0.1) / 0.8));
  };
  function down(event: PointerEvent) {
    if (!frame?.active || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    pointer = event.pointerId;
    surface.setPointerCapture(pointer);
    frame.start(xOf(event));
  }
  function move(event: PointerEvent) {
    if (frame?.active && event.isPrimary) frame.move(xOf(event));
  }
  function leave() {
    if (frame && pointer === undefined) frame.hover = -1;
  }
  function release(event: PointerEvent) {
    if (event.pointerId !== pointer) return;
    frame?.end(event.type !== 'pointerup');
    pointer = undefined;
  }
  function cancel() {
    if (pointer === undefined) return;
    frame?.end(true);
    if (surface.hasPointerCapture(pointer)) surface.releasePointerCapture(pointer);
    pointer = undefined;
  }
  const events = new AbortController();
  const composer = initial.variant === 'corner'
    ? host.closest<HTMLElement>('.weave-composer, .temporary-composer, .appearance-atmosphere-preview')
    : null;
  const unsubscribeTyping = composer && bindTypingEvents(composer, (kind, at) => {
    if (visible && !document.hidden) frame?.input(kind, at);
  });
  const options = { signal: events.signal };
  if (interactive || isRail) {
    surface.addEventListener('pointermove', move, options);
    surface.addEventListener('pointerleave', leave, options);
  }
  if (interactive) {
    surface.addEventListener('pointerdown', down, options);
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
      surface.addEventListener(event, release, options);
    window.addEventListener('blur', cancel, options);
  }
  async function load() {
    if (initial.variant === 'loading') {
      // Status icons can appear before any character art has been requested.
      const { paintLoading } = await import('./loading');
      let elapsed = 0;
      draw = (ctx, w, h, dt) => {
        elapsed = active ? elapsed + dt : 0;
        paintLoading(ctx, w, h, props.suite, elapsed, dark);
      };
    } else {
      const renderer = await import('./render');
      if (disposed) return;
      const scene = new renderer.Frame(props);
      frame = scene;
      await renderer.ready;
      draw = (ctx, w, h, dt) => {
        scene.advance(dt);
        renderer.paint(ctx, w, h, scene);
      };
    }
    if (!disposed) refresh();
  }
  void load().catch(() => {
    if (!disposed) host.hidden = true;
  });
  return {
    update(next: SceneProps) {
      const changed = next.reduced !== props.reduced;
      props = next;
      frame?.update(next);
      if (changed) refresh();
      else schedule();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(handle);
      cancel();
      size.disconnect();
      intersection.disconnect();
      theme.disconnect();
      unsubscribeTyping?.();
      media.removeEventListener('change', refresh);
      document.removeEventListener('visibilitychange', refresh);
      events.abort();
    },
  };
}

export const MotionScene = memo(function MotionScene(props: SceneProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const instance = useRef<ReturnType<typeof connect>>();
  useLayoutEffect(() => {
    instance.current = connect(canvas.current!, props);
    return () => {
      instance.current?.dispose();
      instance.current = undefined;
    };
  }, [props.variant, props.suite]);
  useLayoutEffect(() => instance.current?.update(props), [props]);
  return (
    <span
      aria-hidden="true"
      className={['motion-scene', props.className].filter(Boolean).join(' ')}
      data-motion-scene={props.variant}
      data-suite={props.suite}
    >
      <canvas ref={canvas} />
    </span>
  );
});
