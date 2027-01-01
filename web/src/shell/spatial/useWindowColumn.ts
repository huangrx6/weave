import { useLayoutEffect, useRef } from 'react';
import { splitZoomRule } from '../../shared/ui/panel-width';
import { getStoredPanelWidth } from '../../shared/ui/usePanelWidth';

// Height-dependent grids, centered empty states and bottom-aligned footers
// need a live layout even when their horizontal gutters are already stable.
const adaptiveContent = '.feature-empty, .pcal-board, .ps-workspace-foot, .rh-workspace-foot';
const listShell = '.plg-workspace-shell, .ps-workspace-shell, .rh-workspace-shell';

// Publish only settled geometry. Split panes move together with their
// wallpaper. The single-column path requires opaque, empty gutters.
export function useWindowColumn<T extends HTMLElement>(page: 'desktop' | 'capabilities', key: string, loading = false) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const report = window.piApi?.reportWindowColumn;
    if (!report || window.piApi.platform !== 'darwin' || loading) return;
    const canvas = ref.current;
    const stage = canvas?.closest('.spatial-stage');
    const header = stage?.querySelector('.spatial-header');
    const app = canvas?.closest('.app');
    if (!canvas || !stage || !header || !app) return;

    const desktop = page === 'desktop';
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    let column: HTMLElement | null = null;
    let frame = 0;
    let timer = 0;
    const measure = () => {
      // Capability shells fill the whole scrollport. Their header, inside
      // the responsive gutters, tracks the actual edges of the list.
      const next = canvas.querySelector<HTMLElement>(desktop ? '.project-desk' : '.capability-header');
      if (next !== column) {
        if (column) sizes.unobserve(column);
        column = next;
        if (column) sizes.observe(column);
      }
      if (!column || !column.offsetWidth || document.querySelector('dialog[open], [aria-modal="true"]') ||
          canvas.querySelector('.page-mask[data-loading=true]')) {
        report(null);
        return;
      }
      const bounds = canvas.getBoundingClientRect();
      const panel = stage.querySelector<HTMLElement>('.studio-panel-outlet > [data-mode]');
      if (panel) {
        const detail = panel.getBoundingClientRect();
        if (!desktop && panel.matches('.rw-frame[data-mode="split"]') && !reduce.matches &&
            document.documentElement.dataset.reducedMotion !== 'true' &&
            Math.abs(bounds.right - detail.left) < 1 && Math.abs(detail.right - innerWidth) < 1 &&
            Math.abs(detail.top) < 1 && Math.abs(detail.bottom - innerHeight) < 1) {
          report({
            mode: 'split', width: innerWidth, height: innerHeight, left: bounds.left, divider: detail.left,
            rule: splitZoomRule(getStoredPanelWidth()),
          });
        } else report(null);
        return;
      }
      if (app.classList.contains('has-custom-background') ||
          (!desktop && (!column.parentElement?.matches(listShell) || canvas.querySelector(adaptiveContent)))) {
        report(null);
        return;
      }
      const rect = column.getBoundingClientRect();
      const style = getComputedStyle(canvas);
      const padding = parseFloat(desktop ? style.paddingLeft : style.getPropertyValue('--space-8'));
      const spare = rect.left - bounds.left - padding;
      if (!Number.isFinite(spare) || spare < 1 || (desktop && (canvas.scrollTop > 0 || rect.bottom > innerHeight - 12)) ||
          Math.abs(bounds.right - innerWidth) > 1 || Math.abs(bounds.bottom - innerHeight) > 1 ||
          Math.abs(rect.left - bounds.left - (bounds.right - rect.right)) > 1) {
        report(null);
        return;
      }
      report({
        width: innerWidth, height: innerHeight, left: rect.left, columnWidth: rect.width,
        top: header.getBoundingClientRect().bottom, minWidth: innerWidth - 2 * spare,
      });
    };
    // Let a paint of the destination size pass before retiring the native layer.
    const schedule = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      timer = window.setTimeout(() => {
        frame = requestAnimationFrame(() => { frame = requestAnimationFrame(measure); });
      }, 32);
    };
    const sizes = new ResizeObserver(schedule);
    sizes.observe(canvas);
    sizes.observe(header);
    const changes = new MutationObserver(schedule);
    changes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-reduced-motion'] });
    reduce.addEventListener('change', schedule);
    changes.observe(app, { attributes: true, attributeFilter: ['class'] });
    changes.observe(document.body, { attributes: true, attributeFilter: ['open', 'aria-modal'], subtree: true });
    // A lazy route can mount its column after the canvas has settled.
    const content = new MutationObserver(records => {
      if (!column?.isConnected || records.some(record =>
        [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element &&
          (node.matches(adaptiveContent) || node.querySelector(adaptiveContent))))) schedule();
    });
    if (!desktop) {
      content.observe(canvas, { childList: true, subtree: true });
      changes.observe(canvas, { attributes: true, attributeFilter: ['data-loading'], subtree: true });
    }
    const outlet = stage.querySelector('.studio-panel-outlet');
    if (outlet) changes.observe(outlet, { attributes: true, attributeFilter: ['data-mode'], subtree: true });
    canvas.addEventListener('scroll', schedule);
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('focus', schedule);
    return () => {
      sizes.disconnect();
      changes.disconnect();
      content.disconnect();
      reduce.removeEventListener('change', schedule);
      canvas.removeEventListener('scroll', schedule);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('focus', schedule);
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      report(null);
    };
  }, [page, key, loading]);
  return ref;
}
