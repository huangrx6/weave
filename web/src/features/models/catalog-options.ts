import type { ModelOption } from '../../types/model-types';

/** Browsing a provider never stages a different model, even after a refresh. */
export function catalogSource(models: ModelOption[], requested: string, current: string, inherited?: string) {
  if (requested && models.some(model => model.provider === requested)) return requested;
  return models.find(model => model.id === current)?.provider
    ?? models.find(model => model.id === inherited)?.provider
    ?? models[0]?.provider ?? '';
}

export function matchesModel(item: ModelOption, search: string) {
  return !search || [item.id, item.name, item.providerName].some(value => value.toLowerCase().includes(search));
}

/** A filter narrows the directory. Only selecting a row can replace the staged ID. */
export function catalogOptions(models: ModelOption[], provider: string, query: string, current: string,
  executor?: { inherited?: string; external: boolean }) {
  const input = query.trim();
  const search = input.toLowerCase();
  const matches = models.filter(item => (!provider || item.provider === provider) && matchesModel(item, search));
  const following = !!executor && !current;
  const selectedId = following ? executor?.inherited : current;
  const selected = matches.find(item => item.id === selectedId);
  const inherited = executor?.inherited && matches.find(item => item.id === executor.inherited);
  // Keep effort-specific CLI IDs searchable, but show a single model row.
  // Prefer the selected variant so the checkmark stays on that row.
  const families = new Set<string>();
  const visible = executor?.external ? matches.filter(item => {
    if (!item.thinkingModelIds) return true;
    const ids = Object.values(item.thinkingModelIds);
    if (selected && ids.includes(selected.id)) return item === selected;
    if (inherited && ids.includes(inherited.id)) return item === inherited;
    const first = ids[0];
    if (!first) return true;
    if (families.has(first)) return false;
    families.add(first);
    return true;
  }) : matches;
  // Source selection is mandatory. Preserve manual IDs and undisclosed CLI
  // defaults without letting a known model from another source slip through.
  const unavailable = !input && !models.some(item => item.id === selectedId);
  const offerId = executor && input && !/\s/.test(input) && !models.some(item => item.id === input)
    && (executor.external || !visible.length || input.includes('/'));
  const customId = offerId ? input : executor && unavailable ? current : '';
  const canConfirm = (following && unavailable) || !!selected || (!!customId && customId === current);
  return { matches, visible, selected, selectedId, customId, following, canConfirm };
}
