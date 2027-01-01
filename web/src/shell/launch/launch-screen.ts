import { createLaunchArtwork } from './launch-artwork';

const revealDelay = 160;
const statusDelay = 2400;

// This module is an HTML entry point: the first frame must not depend on React
// mounting or on the main process finishing its startup work.
function start(screen: HTMLElement, canvas: HTMLCanvasElement) {
  const root = document.documentElement;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const contrast = window.matchMedia('(forced-colors: active)');
  const started = performance.now();
  let frame = 0;
  let draw: ReturnType<typeof createLaunchArtwork> | undefined;
  let lastPaint = -Infinity;

  function paint(now: number) {
    if (document.hidden || !screen.isConnected || screen.dataset.leaving || !screen.dataset.visible) return;
    const elapsed = Math.max(0, now - started - revealDelay);
    const still = reduced.matches || contrast.matches || root.dataset.reducedMotion === 'true';
    if (!still && elapsed - lastPaint < (elapsed < 1150 ? 15 : 32)) {
      frame = requestAnimationFrame(paint);
      return;
    }
    try {
      draw ??= createLaunchArtwork(canvas);
      draw(elapsed, still);
      lastPaint = elapsed;
    } catch {
      // Drawing is optional. Keep the static brand and live status on GPU failure.
      screen.dataset.fallback = 'true';
      return;
    }
    if (!still) frame = requestAnimationFrame(paint);
  }

  function refresh() {
    cancelAnimationFrame(frame);
    if (screen.dataset.fallback) return;
    draw = undefined;
    lastPaint = -Infinity;
    paint(performance.now());
  }
  const show = window.setTimeout(() => {
    screen.dataset.visible = 'true';
    refresh();
  }, revealDelay);
  const status = window.setTimeout(() => { screen.dataset.status = 'true'; }, statusDelay);
  const observer = new MutationObserver(refresh);
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-reduced-motion'] });
  const resize = new ResizeObserver(refresh);
  resize.observe(canvas);
  reduced.addEventListener('change', refresh);
  contrast.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);
  return () => {
    clearTimeout(show);
    clearTimeout(status);
    cancelAnimationFrame(frame);
    observer.disconnect();
    resize.disconnect();
    reduced.removeEventListener('change', refresh);
    contrast.removeEventListener('change', refresh);
    document.removeEventListener('visibilitychange', refresh);
  };
}

function mount() {
  const screen = document.getElementById('launch-screen');
  const canvas = screen?.querySelector('canvas');
  if (screen && canvas) return start(screen, canvas);
}

let dispose = mount();

export function stopLaunchScreen() {
  dispose?.();
  dispose = undefined;
}
