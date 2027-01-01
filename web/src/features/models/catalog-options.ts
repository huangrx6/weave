import type { ModelOption } from '../../types/model-types';

export function enabledCatalogModels(models: ModelOption[], enabled?: string[]) {
  if (!enabled?.length) return models;
  const allowed = new Set(enabled);
  return models.filter(model => allowed.has(model.id));
}

/** Browsing a provider never stages a different model, even after a refresh. */
export function catalogSource(models: ModelOption[], requested: string, current: string, inherited?: string) {
  if (requested && models.some(model => model.provider === requested)) return requested;
  return models.find(model => model.id === current)?.provider
    ?? models.find(model => model.id === inherited)?.provider
    ?? models[0]?.provider ?? '';
}

function matchesModel(item: ModelOption, search: string) {
  if (!search) return true;
  const fields = [item.id, item.name, item.provider, item.providerName].join(' ').toLowerCase();
  return search.split(/\s+/).every(word => fields.includes(word));
}

type Executor = { inherited?: string; external: boolean; manualOnly?: boolean };

/** A filter narrows the directory. Only selecting a row can replace the staged ID. */
export function catalogOptions(models: ModelOption[], provider: string, query: string, current: string, executor?: Executor) {
  const input = query.trim();
  const search = input.toLowerCase();
  const matches = models.filter(item => (!provider || item.provider === provider) && matchesModel(item, search));
  const following = !!executor && !executor.manualOnly && !current;
  const selectedId = following ? executor?.inherited : current;
  const selected = matches.find(item => item.id === selectedId);
  const inherited = executor?.inherited && matches.find(item => item.id === executor.inherited);
  // Keep effort-specific CLI IDs searchable, but show a single model row.
  // Prefer the selected variant so the checkmark stays on that row.
  const families = new Set<string>();
  const visible = matches.filter(item => {
    if (!item.thinkingModelIds) return true;
    const ids = Object.values(item.thinkingModelIds);
    if (selected && ids.includes(selected.id)) return item === selected;
    if (inherited && ids.includes(inherited.id)) return item === inherited;
    const first = ids[0];
    if (!first) return true;
    if (families.has(first)) return false;
    families.add(first);
    return true;
  });
  // Source selection is mandatory. Preserve manual IDs and undisclosed CLI
  // defaults without letting a known model from another source slip through.
  const unavailable = !input && !models.some(item => item.id === selectedId);
  const offerId = executor && input && !/\s/.test(input) && !models.some(item => item.id === input)
    && (executor.external || !visible.length || input.includes('/'));
  const customId = offerId ? input : executor && unavailable ? current : '';
  const canConfirm = (following && unavailable) || !!selected || (!!customId && customId === current);
  return { matches, visible, selected, selectedId, customId, following, canConfirm };
}

/** Search and merge effort variants before grouping. Only the applied model pins a source. */
export function catalogDirectory(models: ModelOption[], requested: string, query: string, current: string,
  appliedId?: string, executor?: Executor) {
  const result = catalogOptions(models, '', query, current, executor);
  const groups = new Map<string, { name: string; options: ModelOption[] }>();
  for (const item of result.visible) {
    const group = groups.get(item.provider);
    if (group) group.options.push(item);
    else groups.set(item.provider, { name: item.providerName || item.provider, options: [item] });
  }
  const first = models.find(item => item.id === appliedId)?.provider;
  const pinned = first && groups.get(first);
  const sources = first && pinned && first !== groups.keys().next().value
    ? new Map([[first, pinned], ...groups]) : groups;
  const preferred = catalogSource(models, requested, current, executor?.inherited);
  const provider = sources.has(preferred) ? preferred : sources.keys().next().value ?? preferred;
  // Expanding another source can show a preview, but cannot commit that preview.
  const selected = result.selected?.provider === provider ? result.selected : undefined;
  const canConfirm = result.selected ? !!selected : result.canConfirm;
  const preview = canConfirm ? undefined : sources.get(provider)?.options[0];
  return { ...result, sources, provider, selected, canConfirm, preview };
}
