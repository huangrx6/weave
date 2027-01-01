export const WORKBENCH_START = 'workbench:start';

export function resolveWorkbenchTab<T extends { id: string }>(
  tabs: readonly T[],
  activeId: string | null,
  { toolsAllowed, hadTabs }: { toolsAllowed: boolean; hadTabs: boolean },
): T | typeof WORKBENCH_START | null {
  if (toolsAllowed && activeId === WORKBENCH_START) return WORKBENCH_START;
  // Only opening an empty workbench should create a start tab. Removing the
  // last visible tab from an open workbench should collapse it instead.
  if (!tabs.length) return toolsAllowed && !hadTabs ? WORKBENCH_START : null;
  return tabs.find(tab => tab.id === activeId) ?? tabs[tabs.length - 1];
}
