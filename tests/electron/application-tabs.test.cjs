const assert = require('node:assert/strict');
const test = require('node:test');
const { applicationTabs } = require('../../electron/main/services/tool-window/application-tabs.cjs');

test('floating plugin tabs are numbered only among open instances of the same app', () => {
  const item = { id: 'notes', title: '知识库', view: {} };
  const first = { tabId: 'a', item };
  const other = { tabId: 'b', item: { id: 'draw', title: '画板', view: {} } };
  const document = { tabId: 'c', item, itemId: 'file', title: '使用手册' };
  const second = { tabId: 'd', item };
  const browser = { tabId: 'e', item: { id: 'browser', title: '浏览器' }, title: 'Weave' };
  const labels = tabs => applicationTabs(tabs).map(tab => tab.title);
  assert.deepEqual(labels([first, other, document, second, browser]), ['知识库', '画板', '使用手册', '知识库 2', 'Weave']);
  assert.deepEqual(labels([other, document, second]), ['画板', '使用手册', '知识库']);
  assert.equal(second.title, undefined);
});
