const test = require('node:test');
const assert = require('node:assert/strict');
const { libraryToolbar, acceptsTool } = require('../../electron/main/services/tool-window/library-toolbar.cjs');

test('only a matching library view can project bounded toolbar state', () => {
  const item = { extensionId: 'user:studio.asset-library', view: {} };
  const value = { kind: 'assets', title: 'a'.repeat(90), count: 20, filters: -1, pending: NaN, mode: 'other', action: 'close' };
  assert.equal(libraryToolbar({ ...item, view: undefined }, value), undefined);
  assert.equal(libraryToolbar({ ...item, extensionId: 'user:studio.other' }, value), undefined);
  assert.equal(libraryToolbar(item, { kind: 'notes' }), undefined);
  assert.deepEqual(libraryToolbar(item, value), {
    kind: 'assets', title: 'a'.repeat(40), count: 20, filters: 0, pending: 0, mode: 'gallery', sidebar: false,
  });
});

test('toolbar commands are scoped to the active floating tab and library', () => {
  const toolbar = libraryToolbar({ extensionId: 'user:studio.notes-library', view: {} }, { kind: 'notes' });
  const active = { toolbar, tabId: 'a', mode: 'window' };
  assert.equal(acceptsTool(active, 'a', 'outline'), true);
  assert.equal(acceptsTool(active, 'a', 'import'), false);
  assert.equal(acceptsTool(active, 'b', 'focus'), false);
  assert.equal(acceptsTool({ ...active, mode: 'tab' }, 'a', 'sidebar'), false);
  assert.equal(acceptsTool(undefined, 'a', 'sidebar'), false);
});
