import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compactAgentStatusLabel,
  partitionSidebarItems,
} from '../../web/src/features/tool-window/tool-sidebar-model.ts';

test('partitionSidebarItems groups browser tabs into one rail entry and keeps non-browser tabs in order', () => {
  const tabs = [
    { id: 't1', kind: 'terminal', title: '终端' },
    { id: 'b1', kind: 'browser', title: '登录工作台', agentOwnerKey: 'conversation:1' },
    { id: 'b2', kind: 'browser', title: '接口文档' },
    { id: 'e1', kind: 'extension', title: 'PPT 工坊', panelId: 'studio.ppt-studio' },
  ];
  const agentTabStates = {
    b1: { state: 'running', step: 2, total: 5, action: 'click', label: '正在点击 e7', needsYou: '', error: '' },
  };

  const part = partitionSidebarItems(tabs, 'b1', '', agentTabStates);
  assert.equal(part.isBrowserActive, true);
  assert.deepEqual(part.browserTabs.map(t => t.id), ['b1', 'b2']);
  assert.equal(part.entries.length, 3);
  assert.equal(part.entries[0].kind, 'tab');
  assert.equal(part.entries[0].id, 't1');

  const browserEntry = part.entries[1];
  assert.equal(browserEntry.kind, 'browser-group');
  assert.equal(browserEntry.active, true);
  assert.equal(browserEntry.hasAgentTabs, true);
  assert.equal(browserEntry.label, 'AI 浏览器');
  assert.deepEqual(browserEntry.tabs.map(t => t.id), ['b1', 'b2']);
  assert.equal(browserEntry.aiStatus?.tone, 'running');
  assert.equal(browserEntry.aiStatus?.text, '正在点击 e7');
  assert.equal(browserEntry.aiStatus?.canResume, false);

  assert.equal(part.entries[2].kind, 'tab');
  assert.equal(part.entries[2].id, 'e1');
});

test('partitionSidebarItems preserves remembered browser tab and surfaces background AI running status', () => {
  const tabs = [
    { id: 'b1', kind: 'browser', title: '登录工作台', agentOwnerKey: 'conversation:1' },
    { id: 'b2', kind: 'browser', title: '接口文档' },
    { id: 't1', kind: 'terminal', title: '终端' },
  ];
  const agentTabStates = {
    b1: { state: 'paused', step: 1, total: 3, action: 'click', label: '暂停', needsYou: '', error: '' },
  };

  // Terminal is currently active; browser rail item remembers b2 while surfacing paused AI status on b1.
  const part = partitionSidebarItems(tabs, 't1', 'b2', agentTabStates);
  assert.equal(part.isBrowserActive, false);
  const browserEntry = part.entries[0];
  assert.equal(browserEntry.kind, 'browser-group');
  assert.equal(browserEntry.active, false);
  assert.equal(browserEntry.targetTab.id, 'b2');
  assert.equal(browserEntry.aiStatus?.tone, 'paused');
  assert.equal(browserEntry.aiStatus?.text, '已接管此页');
  assert.equal(browserEntry.aiStatus?.canResume, true);
  assert.equal(browserEntry.aiStatus?.tabId, 'b1');
});

test('partitionSidebarItems prioritizes error and needs_you AI states when multiple AI tabs exist', () => {
  const tabs = [
    { id: 'b1', kind: 'browser', title: '任务一', agentOwnerKey: 'conversation:1' },
    { id: 'b2', kind: 'browser', title: '任务二', agentOwnerKey: 'conversation:2' },
    { id: 't1', kind: 'terminal', title: '终端' },
  ];
  const agentTabStates = {
    b1: { state: 'running', step: 1, total: 4, action: 'type', label: '正在输入', needsYou: '', error: '' },
    b2: { state: 'needs_you', step: 2, total: 4, action: 'wait', label: '', needsYou: '请完成扫码登录', error: '' },
  };

  const part = partitionSidebarItems(tabs, 't1', '', agentTabStates);
  const browserEntry = part.entries[0];
  assert.equal(browserEntry.kind, 'browser-group');
  assert.equal(browserEntry.aiStatus?.tone, 'needs_you');
  assert.equal(browserEntry.aiStatus?.text, '请完成扫码登录');
  assert.equal(browserEntry.aiStatus?.tabId, 'b2');
  // Without a remembered manual tab, clicking Browser focuses the highest-priority urgent AI tab.
  assert.equal(browserEntry.targetTab.id, 'b2');
});

test('plain browser tabs without AI owner use clean 浏览器 label and omit AI status', () => {
  const tabs = [
    { id: 'b1', kind: 'browser', title: '本地预览' },
    { id: 'b2', kind: 'browser', title: '文档' },
  ];
  const part = partitionSidebarItems(tabs, 'b1');
  const browserEntry = part.entries[0];
  assert.equal(browserEntry.kind, 'browser-group');
  assert.equal(browserEntry.label, '浏览器');
  assert.equal(browserEntry.hasAgentTabs, false);
  assert.equal(browserEntry.aiStatus, undefined);
});

test('compactAgentStatusLabel handles interrupted fallback when state is idle', () => {
  assert.deepEqual(compactAgentStatusLabel(undefined, true), { tone: 'interrupted', text: '上次中断' });
  assert.equal(compactAgentStatusLabel({ state: 'idle', step: 0, total: 0, action: '', label: '', needsYou: '', error: '' }, false), undefined);
});

test('the browser only offers resume after an acknowledged, reversible handoff', () => {
  const tab = { id: 'b1', kind: 'browser', title: '本地页面', agentOwnerKey: 'thread:1' };
  for (const [flags, label, resumable] of [
    [{ takingOver: true }, '正在接管', false],
    [{ stopped: true }, '本轮操作已停止', false],
    [{}, '已接管此页', true],
  ]) {
    const states = { b1: { state: 'paused', ...flags } };
    for (const selected of ['b1', '']) {
      const { aiStatus } = partitionSidebarItems([tab], selected, '', states).entries[0];
      assert.equal(aiStatus.text, label);
      assert.equal(aiStatus.canResume, resumable);
    }
  }
});
