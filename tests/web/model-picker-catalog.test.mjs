import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogDirectory, catalogOptions, enabledCatalogModels } from '../../web/src/features/models/catalog-options.ts';

const models = [
  { id: 'a/fast', name: 'Fast', provider: 'a', providerName: 'Alpha' },
  { id: 'b/fast', name: 'Fast', provider: 'b', providerName: 'Beta' },
];
const project = { inherited: 'a/fast', external: false };

test('directory search combines provider and model words without picking an identically named model', () => {
  const filtered = catalogOptions(models, '', ' Fast   BETA ', 'a/fast', project);
  assert.deepEqual(filtered.visible, [models[1]]);
  assert.equal(filtered.canConfirm, false);
  assert.equal(filtered.customId, '');
  assert.equal(catalogOptions(models, '', 'beta unknown', 'b/fast').visible.length, 0);
});

test('source and search filters do not implicitly switch the staged model', () => {
  const b = catalogOptions(models, 'b', ' FAST ', 'a/fast', project);
  assert.deepEqual(b.visible, [models[1]]);
  assert.equal(b.canConfirm, false);
  assert.equal(b.selected, undefined);
  assert.equal(b.customId, '');
  assert.equal(catalogOptions(models, '', 'ALPHA', 'a/fast', project).selected, models[0]);
  assert.equal(catalogOptions(models, '', 'b/fast', 'b/fast').selected, models[1]);
});

test('following the executor resolves capabilities without pinning the inherited ID', () => {
  const state = catalogOptions(models, '', '', '', project);
  assert.equal(state.following, true);
  assert.equal(state.selected, models[0]);
  assert.equal(state.canConfirm, true);
  const filtered = catalogOptions(models, 'a', 'Fast', '', project);
  assert.equal(filtered.selectedId, 'a/fast');
  assert.equal(filtered.selected, models[0]);
  assert.equal(filtered.canConfirm, true);
  const otherSource = catalogOptions(models, 'b', 'Fast', '', project);
  assert.equal(otherSource.selected, undefined);
  assert.equal(otherSource.canConfirm, false, 'a namesake from another provider cannot stand in for the default');
  assert.equal(catalogOptions(models, '', 'missing', '', project).canConfirm, false);
  assert.equal(catalogOptions([], '', '', '', { external: true }).canConfirm, true);
  assert.equal(catalogOptions(models, '', '', '').canConfirm, false);
});

test('only project pickers offer explicit custom IDs and preserve existing unknown models', () => {
  const custom = 'provider/custom';
  assert.equal(catalogOptions(models, '', custom, 'a/fast').customId, '');
  assert.equal(catalogOptions(models, '', 'fas', 'a/fast', project).customId, '');
  const pending = catalogOptions(models, '', custom, 'a/fast', project);
  assert.equal(pending.customId, custom);
  assert.equal(pending.canConfirm, false);
  assert.equal(catalogOptions(models, '', custom, custom, project).canConfirm, true);
  assert.equal(catalogOptions([], '', '', custom, project).customId, custom);
  assert.equal(catalogOptions(models, '', 'fas', '', { external: true }).customId, 'fas');
  assert.equal(catalogOptions(models, '', 'bad id', 'a/fast', project).customId, '');
});

test('CLI model IDs encoding effort share one row and remain individually searchable', () => {
  const thinkingModelIds = { low: 'flash-low', high: 'flash-high' };
  const variants = Object.values(thinkingModelIds).map(id => ({ id, provider: 'agy', providerName: 'AGY', name: id, thinkingModelIds }));
  const source = { external: true };
  assert.deepEqual(catalogOptions(variants, '', '', '', source).visible, [variants[0]]);
  const inherited = { ...source, inherited: 'flash-high' };
  assert.deepEqual(catalogOptions(variants, '', '', 'another', inherited).visible, [variants[1]]);
  assert.deepEqual(catalogOptions(variants, '', '', 'flash-low', inherited).visible, [variants[0]]);
  assert.deepEqual(catalogOptions(variants, '', '', 'flash-high', source).visible, [variants[1]]);
  assert.deepEqual(catalogOptions(variants, '', 'flash-high', '', source).visible, [variants[1]]);
  assert.equal(catalogOptions(variants, '', 'flash-high', 'flash-low', source).canConfirm, false);
});

test('the directory groups CLI variants once and pins only the applied source', () => {
  const thinkingModelIds = { low: 'flash-low', high: 'flash-high' };
  const variants = Object.values(thinkingModelIds).map(id => ({ id, provider: 'agy', name: id, thinkingModelIds }));
  const catalog = [...models, ...variants];
  const state = (source, query, draft) => catalogDirectory(catalog, source, query, draft, 'flash-high',
    { external: true, inherited: 'flash-high' });
  const initial = state('', '', '');
  assert.deepEqual([...initial.sources.keys()], ['agy', 'a', 'b']);
  assert.deepEqual(initial.sources.get('agy').options, [variants[1]]);
  assert.equal(initial.selected, variants[1]);
  assert.equal(initial.following, true);
  const staged = state('b', '', 'b/fast');
  assert.deepEqual([...staged.sources.keys()], [...initial.sources.keys()]);
  assert.equal(staged.selected, models[1]);
  const filtered = state('b', 'flash-low', 'b/fast');
  assert.equal(filtered.preview, variants[0]);
  assert.equal(filtered.canConfirm, false);
  assert.equal(filtered.customId, '');
  assert.equal(state('b', '', 'flash-low').canConfirm, false);
  assert.equal(state('agy', '', 'flash-low').selected, variants[0]);
});

test('the shared directory preserves explicit manual IDs and undisclosed CLI defaults', () => {
  const cli = { external: true };
  const id = 'remote/custom';
  const pending = catalogDirectory([], '', id, '', '', cli);
  assert.equal(pending.customId, id);
  assert.equal(pending.canConfirm, false);
  const staged = catalogDirectory([], '', '', id, '', cli);
  assert.equal(staged.canConfirm, true);
  assert.equal(staged.customId, id);
  assert.equal(staged.following, false);
  const reset = catalogDirectory([], '', '', '', '', cli);
  assert.equal(reset.following, true);
  assert.equal(reset.canConfirm, true);
  assert.equal(catalogDirectory(models, 'a', 'beta', 'a/fast', '', project).customId, '');
});

test('fields respect enabled models and preserve unrestricted catalogs', () => {
  assert.deepEqual(enabledCatalogModels(models, ['b/fast']), [models[1]]);
  assert.deepEqual(enabledCatalogModels(models, ['unknown']), []);
  assert.equal(enabledCatalogModels(models, []), models);
  assert.equal(enabledCatalogModels(models), models);
});

test('a custom transcription ID must be selected explicitly, with no implicit CLI default', () => {
  const field = { external: true, manualOnly: true };
  assert.equal(catalogDirectory([], '', '', '', '', field).canConfirm, false);
  const search = catalogDirectory([], '', 'custom/fast', '', '', field);
  assert.equal(search.customId, 'custom/fast');
  assert.equal(search.canConfirm, false);
  assert.equal(catalogDirectory([], '', 'custom/fast', 'custom/fast', '', field).canConfirm, true);
});

test('room choices keep local CLI variants distinct from enabled Weave models without allowing arbitrary IDs', () => {
  const provider = 'cli:antigravity-cli';
  const thinkingModelIds = { high: provider + '/gemini-high', low: provider + '/gemini-low' };
  const cli = Object.values(thinkingModelIds).map(id => ({ provider, id, name: 'Gemini', thinkingModelIds }));
  const rows = [...enabledCatalogModels(models, ['b/fast']), ...cli];
  const result = catalogDirectory(rows, '', '', thinkingModelIds.low, thinkingModelIds.low);
  assert.deepEqual([...result.sources.keys()], [provider, 'b']);
  assert.deepEqual(result.sources.get(provider).options, [cli[1]]);
  assert.equal(result.selected, cli[1]);
  assert.equal(catalogDirectory(rows, '', 'gemini-high', '').visible[0], cli[0]);
  assert.equal(catalogDirectory(rows, '', 'cli:codex/unlisted', '').customId, '');
});
