import type { ExtensionUiItem } from '../../types/extension-types';

export function isMetricsExtensionItem(item: Pick<ExtensionUiItem, 'extensionId'>): boolean {
  return item.extensionId === 'builtin:studio-metrics';
}

/**
 * Returns `tool.widget` extension items hosted in Control Center,
 * excluding `builtin:studio-metrics` (which lives in the workspace status bar).
 */
export function filterToolWidgets(items: readonly ExtensionUiItem[]): ExtensionUiItem[] {
  return items.filter((item) => !isMetricsExtensionItem(item));
}

export function resolveExtensionPanelTarget(
  item: ExtensionUiItem,
  surfaceItems: readonly ExtensionUiItem[],
): ExtensionUiItem | undefined {
  if (!item.details) return undefined;
  return surfaceItems.find(
    (panel) => (panel.slot === 'session.detail' || panel.slot === 'tool.view')
      && panel.extensionId === item.extensionId
      && panel.contributionId === item.details,
  );
}

export function formatExtensionTooltip(item: Pick<ExtensionUiItem, 'title' | 'content'>): string {
  const parts: string[] = [];
  for (const block of item.content ?? []) {
    if (!block || typeof block !== 'object') continue;
    if ((block.kind === 'text' || block.kind === 'heading') && 'text' in block && typeof block.text === 'string') {
      const text = block.text.trim();
      if (text) parts.push(text);
    } else if (block.kind === 'badge' && 'label' in block && typeof block.label === 'string') {
      const label = block.label.trim();
      if (label) parts.push(label);
    } else if (block.kind === 'metric' && 'value' in block && typeof block.value === 'string') {
      const label = 'label' in block && typeof block.label === 'string' ? block.label.trim() : '';
      const value = block.value.trim();
      if (value) parts.push(label ? `${label} ${value}` : value);
    }
    if (parts.length >= 2) break;
  }
  const summary = parts.join(' · ');
  if (!summary || summary === item.title) return item.title;
  return `${item.title} · ${summary}`;
}
