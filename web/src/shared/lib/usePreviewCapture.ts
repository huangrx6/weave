import { useLayoutEffect, useRef } from 'react';

// An action advances the next frame. Bursts share one pending request, and a
// hidden reply or covered panel consumes no capture budget.
export function usePreviewCapture(
  capture: (current: () => boolean) => Promise<boolean>,
  revision: number | undefined,
  enabled: boolean,
  idleMs: number,
  minimumMs: number,
) {
  const target = useRef<HTMLSpanElement>(null);
  const latest = useRef(capture);
  const invalidate = useRef<() => void>();
  useLayoutEffect(() => { latest.current = capture; });
  useLayoutEffect(() => { invalidate.current?.(); }, [revision]);
  useLayoutEffect(() => {
    const element = target.current;
    if (!enabled || !element) return;
    let disposed = false;
    let visible = false;
    let busy = false;
    let due = Infinity;
    let started = -Infinity;
    let timer: number | undefined;
    let misses = 0;
    const current = () => visible && !document.hidden && !disposed;
    function request(delay: number) {
      if (!current()) return;
      due = Math.min(due, performance.now() + delay);
      if (busy) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(tick, Math.max(started + minimumMs, due) - performance.now());
    }
    async function tick() {
      if (!current()) return;
      due = Infinity;
      started = performance.now();
      busy = true;
      const ok = await latest.current(current).catch(() => false);
      busy = false;
      misses = ok ? 0 : misses + 1;
      request(misses ? Math.min(2500, 200 * 2 ** Math.min(4, misses - 1)) : idleMs);
    }
    function refresh() {
      if (current()) request(0);
      else window.clearTimeout(timer);
    }
    const observer = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].isIntersecting;
      refresh();
    });
    observer.observe(element);
    document.addEventListener('visibilitychange', refresh);
    invalidate.current = () => request(35);
    return () => {
      disposed = true;
      invalidate.current = undefined;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      observer.disconnect();
    };
  }, [enabled, idleMs, minimumMs]);
  return target;
}
