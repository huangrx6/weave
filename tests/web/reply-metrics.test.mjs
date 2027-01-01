import assert from 'node:assert/strict';
import test from 'node:test';
import { describeReplyMetrics, threadReplyMetrics } from '../../web/src/features/usage/reply-metrics.ts';
import { conversationExtensionPositions, placementFor, placementOptionsFor, REPLY_METRICS_ID } from '../../web/src/features/extensions/extension-placement.ts';

test('per-answer metrics use the completed snapshot and separate wall time from average model speed', () => {
  const turnMetrics = {
    requestCount: 3, totalTokens: 12500, outputTokens: 1100, inputTokens: 10000, cacheReadTokens: 1400,
    avgTps: 45.3, avgTtftMs: 157, modelDurationMs: 24000, referenceCostUsd: 0.05, costUsd: 0,
  };
  const summary = describeReplyMetrics(threadReplyMetrics({ turnMetrics, tokens: 100 }), 84000);
  assert.deepEqual(summary.values, ['平均 45.3 tok/s', '12.5K tokens', '1m 24s']);
  assert.deepEqual(describeReplyMetrics(turnMetrics, 84000, true).values, ['平均 45.3 tok/s', '12.5K tokens']);
  assert.equal(describeReplyMetrics({}, 84000, true), undefined);
  assert.match(summary.detail, /3 次模型调用.*平均首字 157ms.*12,500 tokens.*缓存读取 1,400.*模型耗时 24.0s.*本轮耗时 1m 24s/);
  assert.match(summary.detail, /参考费用 \$0.0500/);
});

test('older replies never extrapolate throughput or use a Pi last-request count as the turn total', () => {
  const cli = threadReplyMetrics({ engineId: 'codex', tokens: 5170 }, 'pi-studio');
  assert.deepEqual(describeReplyMetrics(cli, 2000).values, ['5.17K tokens', '2.0s']);
  assert.equal(describeReplyMetrics(threadReplyMetrics({ tokens: 40, costUsd: 1 }, 'pi-studio')), undefined);
  assert.equal(describeReplyMetrics({ totalTokens: -1, avgTps: Infinity, costUsd: NaN }, 0), undefined);
  assert.deepEqual(describeReplyMetrics({}, 1500).values, ['1.5s']);
});

test('Studio metrics keep the hidden preference, and never also render in a header or composer slot', () => {
  const slots = ['session.header', 'composer.above', 'composer.below'];
  const id = REPLY_METRICS_ID;
  assert.deepEqual(placementOptionsFor(slots, id).map(option => option.label), ['回复旁', '隐藏摘要']);
  assert.equal(placementFor({ [id]: 'hidden' }, id, slots), 'hidden');
  for (const value of ['header', 'above', 'below']) {
    const positions = conversationExtensionPositions([{ id, slots }], { [id]: value }, 'thread:lead', true);
    assert.ok(Object.values(positions).every(items => !items.length));
  }
});
