import assert from 'node:assert/strict';
import test from 'node:test';
import {
  conversationExtensionPositions,
  panelContributionId,
  placementOptionsFor,
  configurablePanels,
  placementFor,
} from '../../web/src/features/extensions/extension-placement.ts';
import { normalizePreferences } from '../../web/src/shared/lib/preferences.ts';
import { statusAppearance, statusIconDataUrl } from '../../web/src/shared/lib/extension-appearance.ts';

function extension(panels, { id = 'pi-metrics', scope = 'user' } = {}) {
  return {
    id,
    scope,
    name: '用量与额度',
    version: '0.5.5',
    manifest: { id, contributes: { panels } },
  };
}

test('placement preferences accept only the current display positions', () => {
  const normalized = normalizePreferences({
    extensionPlacements: {
      'user:pi-metrics/metrics-chip': 'below',
      'user:tools/summary': 'above',
      'user:quota/summary': 'header',
      'user:other/chip': 'both',
      'user:third/chip': 'nonsense',
      '': 'header',
    },
  });
  assert.deepEqual(normalized.extensionPlacements, {
    'user:pi-metrics/metrics-chip': 'below',
    'user:tools/summary': 'above',
    'user:quota/summary': 'header',
  });
  assert.deepEqual(normalizePreferences({}).extensionPlacements, {});
  assert.deepEqual(normalizePreferences({ extensionPlacements: [] }).extensionPlacements, {});
});

test('contribution id matches the main process format', () => {
  assert.equal(panelContributionId('user', 'pi-metrics', 'metrics-chip'), 'user:pi-metrics/metrics-chip');
  assert.equal(panelContributionId('project', 'acme', 'chip'), 'project:acme/chip');
});

test('tool views get appearance controls, while summaries also expose positions', () => {
  const slots = ['tool.widget', 'composer.above', 'composer.below'];
  const item = extension([
    { id: 'metrics-chip', title: '实时指标', icon: 'activity', color: 'info', slots },
    { id: 'detail', title: '详情', slot: 'tool.view', icon: 'cloud' },
  ]);
  assert.deepEqual(configurablePanels(item), [
    { id: 'user:pi-metrics/metrics-chip', title: '实时指标', slot: undefined, icon: 'activity', color: 'info', slots },
    { id: 'user:pi-metrics/detail', title: '详情', slot: 'tool.view', icon: 'cloud', color: undefined, slots: [] },
  ]);
});

test('settings use the plugin image for tool views and tool widgets until the user chooses a glyph', () => {
  const iconDataUrl = 'data:image/png;base64,example';
  const item = extension([
    { id: 'board', title: '画布', slot: 'tool.view' },
    { id: 'summary', title: '摘要', slot: 'tool.widget', icon: 'activity' },
    { id: 'inline', title: '内联', slot: 'composer.below', icon: 'activity' },
  ], { id: 'studio.excalidraw' });
  const [board, summary, inline] = configurablePanels({ ...item, iconDataUrl });
  assert.equal(statusIconDataUrl(board), iconDataUrl);
  assert.equal(statusIconDataUrl(summary), iconDataUrl);
  assert.equal(statusIconDataUrl(board, { color: 'accent' }), iconDataUrl);
  assert.equal(statusIconDataUrl(board, { icon: 'cloud' }), undefined);
  assert.equal(statusIconDataUrl(inline), undefined);
  assert.equal(statusIconDataUrl({ ...board, iconDataUrl: 'https://example.test/logo.png' }), undefined);
});

test('each status field inherits the panel default until overridden for that exact contribution', () => {
  const panel = { id: 'user:pi-metrics/quota', icon: 'gauge', color: 'info' };
  const { extensionAppearances } = normalizePreferences({ extensionAppearances: {
    [panel.id]: { color: 'warning', icon: '../icon.svg' },
    'project:pi-metrics/quota': { icon: 'wallet', color: '#fff' },
    'user:pi-metrics': { color: 'accent' },
    'user:pi-metrics/unused': { icon: 'constructor', color: 'inherit' },
  } });
  assert.deepEqual(extensionAppearances, {
    [panel.id]: { color: 'warning' },
    'project:pi-metrics/quota': { icon: 'wallet' },
  });
  assert.deepEqual(statusAppearance(panel, extensionAppearances[panel.id]), { icon: 'gauge', color: 'warning' });
  assert.deepEqual(statusAppearance(panel, extensionAppearances['project:pi-metrics/quota']), { icon: 'wallet', color: 'info' });
  assert.deepEqual(statusAppearance(panel), { icon: 'gauge', color: 'info' });
  assert.deepEqual(statusAppearance({ id: 'a', icon: 'pulse' }), { icon: 'activity', color: 'neutral' });
  assert.deepEqual(statusAppearance({ id: 'b', icon: 'future-glyph' }), { icon: 'activity', color: 'neutral' });
  assert.deepEqual(statusAppearance({ id: 'c', slot: 'tool.view' }), { icon: 'plug', color: 'neutral' });
});

test('the author controls which display positions a user can choose', () => {
  const values = slots => placementOptionsFor(slots).map(option => option.value);
  assert.deepEqual(values(['session.header', 'tool.widget', 'composer.above', 'composer.below']), ['header', 'above', 'below', 'tools', 'hidden']);
  assert.deepEqual(values(['tool.widget', 'composer.above', 'composer.below']), ['above', 'below', 'tools', 'hidden']);
  assert.deepEqual(values(['tool.widget']), ['tools', 'hidden']);
  assert.deepEqual(values(['composer.below']), ['below', 'hidden']);
});

test('removed positions fall back to a declared summary location', () => {
  assert.equal(placementFor({ x: 'legacy' }, 'x', ['tool.widget']), 'tools');
  assert.equal(placementFor({ x: 'menu' }, 'x', ['composer.above']), 'above');
  assert.equal(placementFor({ x: 'header' }, 'x', ['tool.widget']), 'tools');
  assert.equal(placementFor({}, 'x', ['session.header', 'tool.widget']), 'header');
  assert.equal(placementFor({ x: 'hidden' }, 'x', ['tool.widget']), 'hidden');
});

test('summary layout keeps the chosen location and hides inactive or session-only readings', () => {
  const globalDetail = {
    id: 'user:demo/control', extensionId: 'user:demo', contributionId: 'control', slot: 'tool.view',
    view: { entry: 'ui/index.html', sourceId: 'user:demo/control', scope: 'global', url: 'pi-ext://view/control.html' },
  };
  const globalWidget = {
    id: 'user:demo/widget', extensionId: 'user:demo', slot: 'tool.widget', details: 'control',
  };
  const activeWidget = {
    id: 'user:demo/active', extensionId: 'user:demo', slot: 'tool.widget',
    slots: ['tool.widget', 'composer.below'], visibility: 'while-active',
  };
  const view = { id: 'project:app/tool', extensionId: 'project:app', slot: 'tool.view' };
  const layout = (session, active, placements = {}) => conversationExtensionPositions([globalDetail, globalWidget, activeWidget, view], placements, session, active);
  assert.deepEqual(layout(undefined, false).toolWidgets, [globalWidget]);
  assert.deepEqual(layout('chat', false).toolWidgets, [globalWidget]);
  assert.deepEqual(layout('chat', true).toolWidgets, [globalWidget, activeWidget]);
  assert.deepEqual(layout('chat', true, { [globalWidget.id]: 'hidden', [activeWidget.id]: 'below' }).belowItems, [activeWidget]);
});

test('tool widgets remain available across app sections unless linked to a session-scoped view', () => {
  const detail = (extensionId, scope) => ({
    id: `${extensionId}/control`, extensionId, contributionId: 'control', slot: 'tool.view',
    view: { entry: 'ui/index.html', sourceId: `${extensionId}/control`, scope, url: 'pi-ext://view/control.html' },
  });
  const widget = (extensionId, extra) => ({
    id: `${extensionId}/widget`, extensionId, contributionId: 'widget', slot: 'tool.widget',
    details: 'control', ...extra,
  });
  const global = widget('user:keep-awake');
  const scoped = widget('user:session-readiness');
  const standalone = { id: 'user:scripts/widget', extensionId: 'user:scripts', slot: 'tool.widget' };
  const items = [standalone, scoped, detail('user:session-readiness', 'session'), global, detail('user:keep-awake', 'global')];
  const layout = (placements, session) => conversationExtensionPositions(items, placements, session, false);
  assert.deepEqual(layout({}).toolWidgets, [standalone, global]);
  assert.deepEqual(layout({}, 'chat').toolWidgets, [standalone, scoped, global]);
  assert.deepEqual(layout({}, 'chat').globalToolWidgets, [standalone, global]);
  assert.deepEqual(layout({ [global.id]: 'hidden' }).globalToolWidgets, [standalone]);
});
