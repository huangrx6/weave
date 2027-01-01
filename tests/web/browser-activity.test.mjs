import assert from 'node:assert/strict';
import test from 'node:test';
import { interactionHistory } from '../../web/src/features/conversation/transcript/interaction-history.ts';
import { buildNarrativePhases } from '../../web/src/features/conversation/transcript/narrative-stream-model.ts';
import { activityKind } from '../../web/src/features/conversation/transcript/turn-content.ts';

function tool(name, args = {}) {
  return { kind: 'tool', key: name, live: false, call: { type: 'toolCall', id: name, name, arguments: args } };
}

test('browser tools map to browser activity kind', () => {
  assert.equal(activityKind(tool('browser_open', { url: 'https://example.com' })), 'browser');
  assert.equal(activityKind(tool('browser_snapshot')), 'browser');
  assert.equal(activityKind(tool('browser_extract')), 'browser');
  assert.equal(activityKind(tool('browser_extract_pages')), 'browser');
  assert.equal(activityKind(tool('browser_discover_fields')), 'browser');
  assert.equal(activityKind(tool('browser_inspect', { mode: 'tokens' })), 'browser');
  assert.equal(activityKind(tool('browser_batch', { steps: [{ action: 'click', ref: 'e1' }] })), 'browser');
  assert.equal(activityKind(tool('browser_click', { ref: 'e1' })), 'browser');
  assert.equal(activityKind(tool('browser_hover', { ref: 'e1' })), 'browser');
  assert.equal(activityKind(tool('browser_type', { ref: 'e2', text: 'hi' })), 'browser');
  assert.equal(activityKind(tool('browser_press', { key: 'Escape' })), 'browser');
  assert.equal(activityKind(tool('browser_drag', { sourceRef: 'e1', targetRef: 'e2' })), 'browser');
  assert.equal(activityKind(tool('browser_viewport', { preset: 'desktop' })), 'browser');
  assert.equal(activityKind(tool('browser_console', { level: 'error' })), 'browser');
  assert.equal(activityKind(tool('browser_network', { failedOnly: true })), 'browser');
  assert.equal(activityKind(tool('browser_wait', { urlIncludes: '/done' })), 'browser');
  assert.equal(activityKind(tool('browser_highlight', { ref: 'e1' })), 'browser');
  assert.equal(activityKind(tool('browser_ask_user', { reason: '请登录' })), 'browser');
  assert.equal(activityKind(tool('browser_evaluate', { expression: '1+1' })), 'browser');
  assert.equal(activityKind(tool('read', { path: 'a.ts' })), 'explore');
});

test('only local browser and desktop calls can claim the activity preview', () => {
  assert.equal(interactionHistory([
    { id: '1', name: 'browser_external' },
    { id: '2', name: 'mcp__other__browser_open' },
    { id: '3', name: 'desktop_unknown' },
    { id: '4', name: 'constructor' },
  ]), undefined);
  const history = interactionHistory([
    { id: '1', name: 'browser_click', status: 'completed', arguments: { url: 'https://private.page' } },
    { id: '2', name: 'bash', status: 'completed' },
    { id: '3', name: 'desktop_type', status: 'completed', summary: 'private', arguments: { text: 'private' } },
    { id: '4', name: 'browser_drag', status: 'failed', output: 'private' },
  ]);
  assert.deepEqual(history.calls, [
    { id: '1', kind: 'browser' }, { id: '3', kind: 'desktop' }, { id: '4', kind: 'browser' },
  ]);
  assert.equal(history.source, '应用内浏览器 · 电脑操控');
  assert.equal(history.title, '拖动网页元素失败');
  assert.doesNotMatch(JSON.stringify(history), /private/);
  assert.doesNotMatch(interactionHistory([{ id: '5', name: 'desktop_click' }]).title, /^已/);
});

test('receipt only reuses successful browser screenshot output from the same history', () => {
  const image = 'data:image/png;base64,AQID';
  const screen = { id: 'a', name: 'browser_screenshot', status: 'completed', image };
  assert.equal(interactionHistory([screen]).thumbnail, image);
  assert.equal(interactionHistory([{ ...screen, status: 'failed' }]).thumbnail, undefined);
  assert.equal(interactionHistory([{ ...screen, name: 'desktop_screenshot' }]).thumbnail, undefined);
  assert.equal(interactionHistory([{ ...screen, image: 'https://private.test/shot.png' }]).thumbnail, undefined);
});

test('a trailing verification snapshot does not hide the action being checked', () => {
  const tools = ['browser_open', 'browser_select', 'browser_drag', 'browser_drag', 'browser_snapshot']
    .map((name, index) => ({ name, id: String(index), status: 'completed' }));
  const history = interactionHistory(tools);
  assert.equal(history.title, '已选择网页选项并拖动网页元素');
  assert.equal(history.calls.length, tools.length);
  assert.equal(activityKind(tool('desktop_click')), 'desktop');
});

test('temporary conversation steps have safe labels, even on failure and while typing', () => {
  const entries = [tool('browser_type', { text: 'private' }), tool('desktop_type', { text: 'private' })];
  entries[1].live = true;
  const phases = buildNarrativePhases(entries, new Map([
    ['browser_type', { role: 'toolResult', content: [], isError: true }],
  ]));
  const steps = phases.flatMap(phase => phase.steps);
  assert.deepEqual(steps.map(({ prefix, status, detail }) => [prefix, status, detail]), [
    ['填写网页表单', 'error', undefined], ['正在输入文本', 'running', undefined],
  ]);
});
