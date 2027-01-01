import { useCallback, useLayoutEffect, useState } from 'react';
import { MIN_SPLIT_WIDTH, normalizePanelWidth, panelDimensions, splitPanelWidth } from './panel-width.ts';

// Keep the last drag available across remounts while its storage write is pending.
export function createPanelWidthPreference(key: string, minimum?: number) {
  let preference: number | null | undefined;
  let pendingSave: number | undefined;
  return {
    read() {
      if (preference !== undefined) return preference;
      try {
        return normalizePanelWidth(JSON.parse(localStorage.getItem(key) || 'null'), minimum);
      } catch { return null; }
    },
    write(width: number | null) {
      preference = width;
      window.clearTimeout(pendingSave);
      pendingSave = window.setTimeout(() => {
        try {
          if (width === null) localStorage.removeItem(key);
          else localStorage.setItem(key, String(width));
        } catch { /* Keep the in-memory preference. */ }
      }, 150);
    },
  };
}

const detailWidth = createPanelWidthPreference('studio.detail.md');
const summaryWidth = createPanelWidthPreference('studio.summary.width', 280);
export const getStoredPanelWidth = detailWidth.read;

export function usePreferredWidth(storage: ReturnType<typeof createPanelWidthPreference>) {
  const [preferred, setPreferred] = useState(storage.read);
  const save = useCallback((width: number | null) => {
    storage.write(width);
    setPreferred(width);
  }, [storage]);
  return { preferred, save };
}

export function usePanelAvailable(workspace: HTMLElement | null | undefined, railOpen?: boolean, compactOnly = false) {
  const [available, setAvailable] = useState(window.innerWidth);
  // Remeasure synchronously on rail changes. ResizeObserver handles manual resizing.
  useLayoutEffect(() => {
    if (!workspace) return;
    // CSS sizes the split. Only the grip, native tools and dialogs need
    // pixel updates; don't re-render the entire workbench and all its tabs.
    const measure = () => {
      const width = workspace.clientWidth;
      setAvailable(previous => compactOnly && (previous < MIN_SPLIT_WIDTH) === (width < MIN_SPLIT_WIDTH)
        ? previous : width);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    measure();
    return () => observer.disconnect();
  }, [workspace, railOpen, compactOnly]);
  return available;
}

export function usePanelWidth(workspace: HTMLElement | null | undefined, railOpen?: boolean, compactOnly = false, summary = false) {
  const normal = usePreferredWidth(detailWidth);
  const narrow = usePreferredWidth(summaryWidth);
  const { preferred, save } = summary ? { ...narrow, preferred: narrow.preferred ?? 300 } : normal;
  const available = usePanelAvailable(workspace, railOpen, compactOnly);
  const dimensions = panelDimensions(available, preferred);
  return { ...dimensions, splitWidth: splitPanelWidth(preferred), grip: { workspace, preferred, save, minimum: summary ? 280 : undefined } };
}
