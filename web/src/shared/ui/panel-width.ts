export const MIN_PANEL_WIDTH = 340;
export const MIN_SPLIT_WIDTH = 780;
const MIN_SOURCE_WIDTH = 390;
const DEFAULT_PERCENT = 46;
const MAX_PERCENT = 56;

// Existing explicit pixel preferences survive window and sidebar changes.
// With no preference the inspector follows the workspace, leaving room for the source.
export function normalizePanelWidth(value: unknown, minimum = MIN_PANEL_WIDTH) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.max(minimum, Math.round(value))
    : null;
}

export function panelDimensions(available: number, preferred: number | null) {
  const compact = available < MIN_SPLIT_WIDTH;
  const panelMaxWidth = compact ? available : Math.min(available - MIN_SOURCE_WIDTH, Math.floor(available * MAX_PERCENT / 100));
  const panelWidth = compact ? available : Math.min(preferred ?? Math.round(available * DEFAULT_PERCENT / 100), panelMaxWidth);
  return { compact, panelMaxWidth, panelWidth };
}

// Resolve both columns in the same grid layout. A pixel width supplied by
// ResizeObserver already belongs to the previous viewport during native zoom.
export function splitPanelWidth(preferred: number | null) {
  if (preferred === null) return `round(nearest, ${DEFAULT_PERCENT}cqw, 1px)`;
  return `min(${preferred}px, calc(100cqw - ${MIN_SOURCE_WIDTH}px), round(down, ${MAX_PERCENT}cqw, 1px))`;
}

// Describe the same sizing rule in CSS pixels for the native zoom transition.
// A saved width can be temporarily clamped by either of the two limits.
export function splitZoomRule(preferred: number | null) {
  return {
    preferred, percent: preferred === null ? DEFAULT_PERCENT : MAX_PERCENT,
    minSource: MIN_SOURCE_WIDTH, minSplit: MIN_SPLIT_WIDTH,
  };
}
