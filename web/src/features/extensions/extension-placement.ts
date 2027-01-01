import type { ExtensionHostItem, ExtensionSummarySlot, ExtensionUiItem, ExtensionUiSlot } from '../../types/extension-types';
import type { ExtensionPlacement } from '../../shared/lib/preferences';
import type { StatusPanel } from '../../shared/lib/extension-appearance';

export const REPLY_METRICS_ID = 'builtin:studio-metrics/metrics-chip';

const summaryPositions = {
  'session.header': 'header',
  'tool.widget': 'tools',
  'composer.above': 'above',
  'composer.below': 'below',
} as const satisfies Record<ExtensionSummarySlot, ExtensionPlacement>;

export type ConfigurablePanel = StatusPanel & {
  title: string;
  slots: ExtensionSummarySlot[];
};

const placementOptions: Array<{ value: ExtensionPlacement; label: string }> = [
  { value: 'header', label: '会话顶栏' },
  { value: 'above', label: '输入框上方' },
  { value: 'below', label: '输入框下方' },
  { value: 'tools', label: '控制中心' },
  { value: 'hidden', label: '隐藏摘要' },
];

export function isSummarySlot(slot: ExtensionUiSlot): slot is ExtensionSummarySlot {
  return Object.hasOwn(summaryPositions, slot);
}

export function placementOptionsFor(slots: readonly ExtensionUiSlot[], id?: string) {
  // Retain the existing visible preference key for the built-in reply summary.
  if (id === REPLY_METRICS_ID) return [
    { value: 'header' as const, label: '回复旁' },
    { value: 'hidden' as const, label: '隐藏摘要' },
  ];
  const positions = new Set<ExtensionPlacement>(['hidden']);
  for (const slot of slots) {
    if (isSummarySlot(slot)) positions.add(summaryPositions[slot]);
  }
  return placementOptions.filter(option => positions.has(option.value));
}

export function panelContributionId(scope: string, extensionId: string, panelId: string): string {
  return `${scope}:${extensionId}/${panelId}`;
}

export function configurablePanels(item: ExtensionHostItem): ConfigurablePanel[] {
  const manifest = item.manifest;
  if (!manifest) return [];
  return (manifest.contributes?.panels ?? []).flatMap(panel => {
    const slots = (panel.slots ?? [panel.slot]).filter(isSummarySlot);
    if (!slots.length && panel.slot !== 'tool.view' && panel.slot !== 'session.detail') return [];
    return [{
      id: panelContributionId(item.scope, manifest.id, panel.id),
      title: panel.title,
      slot: panel.slot,
      slots,
      icon: panel.icon,
      color: panel.color,
      ...((panel.slot === 'tool.view' || panel.slot === 'tool.widget') && item.iconDataUrl ? { iconDataUrl: item.iconDataUrl } : {}),
    }];
  });
}

export function placementFor(
  placements: Readonly<Record<string, ExtensionPlacement>> | undefined,
  id: string,
  slots: readonly ExtensionUiSlot[],
): ExtensionPlacement {
  const stored = placements?.[id];
  const options = placementOptionsFor(slots, id);
  if (stored && options.some(option => option.value === stored)) return stored;
  if (slots.includes('session.header')) {
    return 'header';
  }
  if (slots.includes('tool.widget')) {
    return 'tools';
  }
  return options[0].value;
}

export function placementForItem(
  placements: Readonly<Record<string, ExtensionPlacement>> | undefined,
  item: ExtensionUiItem,
): ExtensionPlacement {
  return placementFor(placements, item.id, item.slots ?? [item.slot]);
}

/**
 * A widget or summary is globally visible (outside an active chat session) when:
 * - It targets `tool.widget` and its linked detail view (if any) is not `session`-scoped, OR
 * - Its linked `tool.view` / `session.detail` declares `view.scope === 'global'`.
 */
export function isGlobalStatusSummary(
  item: ExtensionUiItem,
  items: readonly ExtensionUiItem[],
): boolean {
  const detail = item.details
    ? items.find(candidate => candidate.extensionId === item.extensionId
      && (candidate.slot === 'tool.view' || candidate.slot === 'session.detail')
      && candidate.contributionId === item.details)
    : undefined;
  if (detail?.view?.scope === 'session') return false;
  if (detail?.view?.scope === 'global') return true;
  const slots = item.slots ?? [item.slot];
  return slots.includes('tool.widget');
}

/** Resolve each contribution once for the selected conversation and Control Center. */
export function conversationExtensionPositions(
  items: readonly ExtensionUiItem[],
  placements: Readonly<Record<string, ExtensionPlacement>>,
  sessionId: string | undefined,
  turnActive: boolean,
) {
  const inline: Record<'header' | 'above' | 'below' | 'tools', ExtensionUiItem[]> = {
    header: [], above: [], below: [], tools: [],
  };
  for (const item of items) {
    if (item.id === REPLY_METRICS_ID) continue;
    if (!(item.slots ?? [item.slot]).some(isSummarySlot)) continue;
    if (!sessionId && !isGlobalStatusSummary(item, items)) continue;
    if (item.visibility === 'while-active' && !turnActive) continue;
    const position = placementForItem(placements, item);
    if (position !== 'hidden') inline[position].push(item);
  }
  return {
    headerItems: inline.header,
    aboveItems: inline.above,
    belowItems: inline.below,
    toolWidgets: inline.tools,
    globalToolWidgets: inline.tools.filter(item => isGlobalStatusSummary(item, items)),
  };
}
