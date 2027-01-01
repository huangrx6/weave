import test from 'node:test';
import assert from 'node:assert/strict';
import { awakeSummary, awakeActions } from '../../web/src/shell/spatial/control-state.ts';
import { resolveWorkbenchTab, WORKBENCH_START } from '../../web/src/shell/spatial/workbench-tabs.ts';

const now = 1_800_000_000_000;
const timed = { mode: 'duration', active: true, startedAt: now - 15 * 60000, endsAt: now + 30 * 60000 };
const summary = (state, time = now) => awakeSummary(state, false, false, time);
const actions = state => summary(state).choices.map(choice => choice.action);

test('the active indicator is absent when off, and idle controls use the supported plugin methods', () => {
  assert.equal(summary({mode: 'off'}).short, '');
  assert.deepEqual(actions({mode: 'off'}), ['start15', 'start45', 'forever']);
  assert.deepEqual(awakeActions.start45, {method: 'startDuration', params: {minutes: 45}});
  assert.equal(summary({mode:'indefinite', active:true}).short, '∞');
  assert.deepEqual(actions({mode:'indefinite', active:true}), ['start15', 'start45', 'stop']);
});

test('countdown rounds up, stays bounded across clock changes and waits for the engine to turn off', () => {
  assert.equal(summary(timed).short, '30m');
  assert.equal(Math.round(summary(timed).progress), 67);
  assert.deepEqual(actions(timed), ['extend15', 'extend60', 'forever']);
  assert.equal(summary(timed, timed.startedAt - 1).progress, 100);
  assert.equal(summary(timed, timed.endsAt - 1).short, '1m');
  assert.equal(summary(timed, timed.endsAt + 10).short, '到期');
  assert.equal(summary(timed, timed.endsAt + 10).progress, 0);
});

test('battery pauses and unavailable power controls have different recovery actions', () => {
  const paused = { ...timed, active: false, paused: true };
  assert.equal(summary(paused).short, '暂停');
  assert.deepEqual(actions(paused), ['stop']);
  assert.equal(summary({ ...timed, active: false }).short, '异常');
  assert.deepEqual(actions({ ...timed, error: 'engine unavailable' }), ['retry', 'stop']);
  assert.equal(awakeSummary(null, true, true).choices[0].action, 'retry');
  assert.equal(awakeSummary(null, true, false).short, '');
});

import { controlCatalog, workbenchCatalog, workbenchUrl } from '../../web/src/shell/spatial/control-catalog.ts';

test('search and control center share the same user-level app and inline catalog', () => {
  const items = [
    { id: 'a', slot: 'tool.view', view: { scope: 'global' } },
    { id: 'b', slot: 'session.detail', view: { scope: 'global', controlCenter: 'inline' } },
    { id: 'c', slot: 'session.detail', view: { scope: 'global' } },
    { id: 'd', slot: 'tool.view', view: { scope: 'session' } },
  ];
  const catalog = controlCatalog(items, true);
  assert.deepEqual(catalog.map(entry => entry.id), ['terminal', 'browser', 'a', 'b', 'services']);
  assert.deepEqual(catalog.map(entry => entry.kind), ['tool', 'tool', 'app', 'service', 'service']);
  assert.deepEqual(controlCatalog(items, false).map(entry => entry.id), ['a', 'b', 'services']);
});

test('new tab offers openable views once and never lists services or orphaned session views', () => {
  const items = [
    { id: 'ppt', slot: 'tool.view', view: { scope: 'global', controlCenter: 'app' } },
    { id: 'ppt', slot: 'tool.view', view: { scope: 'global' } },
    { id: 'help', slot: 'tool.view' },
    { id: 'sleep', slot: 'session.detail', view: { scope: 'global', controlCenter: 'inline' } },
    { id: 'inline', slot: 'tool.view', view: { scope: 'global', controlCenter: 'inline' } },
    { id: 'widget', slot: 'tool.widget' },
    { id: 'thread', slot: 'tool.view', view: { scope: 'session' } },
  ];
  assert.deepEqual(workbenchCatalog(items).map(i => i.id), ['ppt', 'help']);
  assert.deepEqual(workbenchCatalog(items, 'thread:t').map(i => i.id), ['ppt', 'help', 'thread']);
});

test('new tab separates tool searches from web addresses', () => {
  assert.equal(workbenchUrl('localhost:5173/demo'), 'http://localhost:5173/demo');
  assert.equal(workbenchUrl('example.test'), 'https://example.test/');
  assert.equal(workbenchUrl('https://example.test/path?a=1'), 'https://example.test/path?a=1');
  for (const input of ['PPT 工坊', 'javascript:alert(1)', 'file:///tmp', 'https://u:p@test', 'x:422', '']) {
    assert.equal(workbenchUrl(input), undefined);
  }
});

test('closing the final visible workbench tab collapses the panel and manual reopen shows the picker', () => {
  const closing = { toolsAllowed: true, hadTabs: true };
  // React panels unregister to null, while removed native tools and apps can leave a stale id.
  for (const activeId of [null, 'tool:browser-group', 'tool:terminal', 'app:notes']) {
    assert.equal(resolveWorkbenchTab([], activeId, closing), null);
    assert.equal(resolveWorkbenchTab([], activeId, { ...closing, hadTabs: false }), WORKBENCH_START);
  }
  assert.equal(resolveWorkbenchTab([], WORKBENCH_START, closing), WORKBENCH_START);
  assert.equal(resolveWorkbenchTab([], null, { toolsAllowed: false, hadTabs: false }), null);
});

test('workbench keeps the selected tab or falls back to the last visible tab', () => {
  const open = { toolsAllowed: true, hadTabs: true };
  const files = { id: 'files' };
  const terminal = { id: 'tool:terminal' };
  assert.equal(resolveWorkbenchTab([files, terminal], 'files', open), files);
  assert.equal(resolveWorkbenchTab([files, terminal], 'todos', open), terminal);
  assert.equal(resolveWorkbenchTab([files], null, open), files);
  assert.equal(resolveWorkbenchTab([files], WORKBENCH_START, open), WORKBENCH_START);
});
