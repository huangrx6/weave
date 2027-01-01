import type { TeamThreadEvent } from '../../types/team';
import type { TurnMetrics } from '../../types/usage-types';
import { formatCompactTokens, formatExactTokens, formatLatency } from './request-events-presentation.ts';

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function threadReplyMetrics(payload: TeamThreadEvent['payload'], defaultEngine?: string): TurnMetrics {
  if ((payload.codexUsage as { scope?: string } | undefined)?.scope === 'unavailable') return {};
  if (payload.turnMetrics) return payload.turnMetrics;
  // Older Pi events contain only the last model request. CLI totals belong to
  // the execution itself and can still be shown without querying the session.
  const engine = payload.engineId || defaultEngine;
  return engine && engine !== 'pi-studio'
    ? { totalTokens: positive(payload.tokens), costUsd: positive(payload.costUsd) }
    : {};
}

export function describeReplyMetrics(metrics: TurnMetrics, durationMs?: unknown, durationInHistory = false, historical = false) {
  const speed = positive(metrics.avgTps);
  const total = positive(metrics.totalTokens);
  const elapsed = positive(durationMs);
  const cost = positive(metrics.costUsd);
  const reference = positive(metrics.referenceCostUsd);
  const requests = positive(metrics.requestCount);
  const values = [
    speed && `平均 ${speed.toFixed(1)} tok/s`,
    total && `${formatCompactTokens(total)} tokens`,
    !total && cost && `$${cost.toFixed(4)}`,
    !total && !cost && requests && `${requests} 次调用`,
    !durationInHistory && elapsed && formatLatency(elapsed),
  ].filter((part): part is string => Boolean(part));
  if (!values.length) return;
  const detail = [
    requests && `${requests} 次模型调用`,
    speed && `平均生成 ${speed.toFixed(1)} tok/s`,
    metrics.avgTtftMs != null && metrics.avgTtftMs >= 0 && Number.isFinite(metrics.avgTtftMs)
      && `平均首字 ${formatLatency(metrics.avgTtftMs)}`,
    total && `${historical ? '历史上报' : '共'} ${formatExactTokens(total)} tokens`,
    total && historical && '可能包含之前轮次的用量',
    positive(metrics.inputTokens) && `输入 ${formatExactTokens(metrics.inputTokens!)}`,
    positive(metrics.outputTokens) && `输出 ${formatExactTokens(metrics.outputTokens!)}`,
    positive(metrics.reasoningOutputTokens) && `其中推理 ${formatExactTokens(metrics.reasoningOutputTokens!)}`,
    positive(metrics.cacheReadTokens) && `缓存读取 ${formatExactTokens(metrics.cacheReadTokens!)}`,
    positive(metrics.cacheWriteTokens) && `缓存写入 ${formatExactTokens(metrics.cacheWriteTokens!)}`,
    positive(metrics.modelDurationMs) && `模型耗时 ${formatLatency(metrics.modelDurationMs)}`,
    elapsed && `本轮耗时 ${formatLatency(elapsed)}`,
    cost && `费用 $${cost.toFixed(4)}`,
    reference && `参考费用 $${reference.toFixed(4)}`,
  ].filter(Boolean).join(' · ');
  return { values, detail };
}
