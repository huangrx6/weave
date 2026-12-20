import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterToolWidgets,
  formatExtensionTooltip,
  resolveExtensionPanelTarget,
} from '../../web/src/features/extensions/extension-tray.ts';

function widget(id, extensionId, title, extra = {}) {
  return {
    id,
    extensionId,
    extensionName: title,
    scope: 'user',
    contributionId: 'widget',
    title,
    slot: 'tool.widget',
    size: 'compact',
    priority: 0,
    sourceOrder: 0,
    content: [],
    ...extra,
  };
}

function detail(id, extensionId, contributionId, slot = 'tool.view') {
  return {
    id,
    extensionId,
    extensionName: contributionId,
    scope: 'user',
    contributionId,
    title: contributionId,
    slot,
    size: 'compact',
    priority: 0,
    sourceOrder: 0,
    content: [],
  };
}

test('filterToolWidgets excludes builtin:studio-metrics from Tools Space widgets', () => {
  const keepAwake = widget('user:keep-awake/widget', 'user:keep-awake', '防止电脑休眠', { details: 'control' });
  const scripts = widget('user:scripts/widget', 'user:scripts', '项目脚本', { details: 'list' });
  const metrics = widget('builtin:studio-metrics/chip', 'builtin:studio-metrics', '实时指标', { details: 'metrics-detail' });

  assert.deepEqual(filterToolWidgets([keepAwake, metrics, scripts]), [keepAwake, scripts]);
});

test('resolveExtensionPanelTarget matches tool.view and session.detail targets', () => {
  const keepAwakeWidget = widget('user:keep-awake/widget', 'user:keep-awake', '防止电脑休眠', { details: 'control' });
  const metricsChip = widget('builtin:studio-metrics/chip', 'builtin:studio-metrics', '实时指标', { details: 'metrics-detail' });
  const surface = [
    detail('user:keep-awake/control', 'user:keep-awake', 'control', 'tool.view'),
    detail('builtin:studio-metrics/metrics-detail', 'builtin:studio-metrics', 'metrics-detail', 'session.detail'),
  ];

  assert.equal(resolveExtensionPanelTarget(keepAwakeWidget, surface)?.id, 'user:keep-awake/control');
  assert.equal(resolveExtensionPanelTarget(metricsChip, surface)?.id, 'builtin:studio-metrics/metrics-detail');
  assert.equal(formatExtensionTooltip({ title: '防止电脑休眠', content: [{ kind: 'text', text: '保持唤醒中' }] }), '防止电脑休眠 · 保持唤醒中');
});
