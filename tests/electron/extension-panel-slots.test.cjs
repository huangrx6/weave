const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeManifest } = require('../../electron/main/domains/extensions/extension-manifest.cjs');

test('installed panel aliases normalize without changing signed manifest data', () => {
  const manifest = {
    format: 1, id: 'demo.slots', name: 'Slots', version: '1.0.0', permissions: ['ui.panels'],
    contributes: { panels: [
      { id: 'summary', title: 'Summary', slots: ['status.chip', 'composer.below'], details: 'detail', content: [{kind:'text', text:'Ready'}] },
      { id: 'detail', title: 'Detail', slot: 'status.detail', content: [{kind:'text', text:'Info'}] },
    ] },
  };
  const original = JSON.stringify(manifest);
  const normalize = () => normalizeManifest(manifest, 'local', 'user').contributes.panels;
  const panels = normalize();
  assert.equal(JSON.stringify(manifest), original);
  assert.deepEqual(panels[0].slots, ['tool.widget', 'composer.below']);
  assert.equal(panels[1].slot, 'session.detail');
  manifest.contributes.panels[0].slots = ['status.chip', 'tool.widget'];
  assert.throws(normalize, /重复/);
});

test('only global views may opt into their matching control center surface', () => {
  const view = { entry: 'ui/index.html', sourceId: 'demo', scope: 'global', controlCenter: 'inline' };
  const panel = { id: 'detail', title: 'Demo', slot: 'session.detail', view };
  const manifest = {
    format: 1, id: 'demo.center', name: 'Center', version: '1.0.0', permissions: ['ui.panels', 'ui.data'],
    runtime: { durableEntry: 'extension.mjs' },
    contributes: { panels: [panel], dataSources: [{ id: 'demo', title: 'Demo' }] },
  };
  const read = () => normalizeManifest(manifest, 'local', 'user').contributes.panels[0].view;
  assert.equal(read().controlCenter, 'inline');
  panel.slot = 'tool.view';
  assert.throws(read, /controlCenter/);
  view.controlCenter = 'app';
  assert.equal(read().controlCenter, 'app');
  view.scope = 'session';
  assert.throws(read, /controlCenter/);
  delete view.controlCenter;
  assert.equal(read().controlCenter, undefined);
});
