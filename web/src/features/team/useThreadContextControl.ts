import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RequestTrace } from '../../types/chat-types';
import type { ContextPolicy, ContextUsage } from '../conversation/composer/context-usage';
import { useSessionMetrics } from '../usage/use-session-metrics';
import { errorText } from '../../shared/lib/error-text';
import type { RoomCompaction } from './room-trace-text';

type Notice = {
  sessionId: string;
  answerId: string;
  previousSteps: number;
  status: RoomCompaction['status'] | 'queued';
  detail?: string;
};

export function useThreadContextControl({
  enabled,
  conversationId,
  modelRef,
  running,
}: {
  enabled: boolean;
  conversationId?: string;
  modelRef?: string;
  running: boolean;
}) {
  const [policy, setPolicy] = useState<ContextPolicy | null>(null);
  const [notice, setNotice] = useState<Notice>();
  const policyReqRef = useRef(0);

  const effectiveId = enabled && conversationId ? conversationId : undefined;
  const current = notice?.sessionId === effectiveId ? notice : undefined;
  const compacting = current?.status === 'running' || current?.status === 'queued';
  const { summary, refresh } = useSessionMetrics(effectiveId);

  const resolvedModelRef = useMemo(() => {
    const explicit = (modelRef || '').trim();
    if (explicit) return explicit;
    if (summary?.recentProvider && summary?.recentModel) {
      return `${summary.recentProvider}/${summary.recentModel}`;
    }
    return '';
  }, [modelRef, summary?.recentProvider, summary?.recentModel]);

  const loadPolicy = useCallback(() => {
    if (!enabled || !window.piApi?.contextPolicy) {
      setPolicy(null);
      return;
    }
    const seq = ++policyReqRef.current;
    void window.piApi.contextPolicy(resolvedModelRef ? { modelRef: resolvedModelRef } : {})
      .then((next) => {
        if (seq === policyReqRef.current) setPolicy(next ?? null);
      })
      .catch(() => {
        if (seq === policyReqRef.current) setPolicy(null);
      });
  }, [enabled, resolvedModelRef]);

  useEffect(() => {
    loadPolicy();
    if (!enabled) return;
    const onFocus = () => loadPolicy();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [enabled, loadPolicy]);

  const usage = useMemo<ContextUsage | null>(() => {
    if (!enabled || !summary) return null;
    const used = Math.max(0, Number(summary.latestContextTokens) || 0);
    if (used <= 0) return null;
    const contextWindow = Math.max(0, Number(policy?.contextWindow) || 0);
    return {
      usedTokens: used,
      contextWindow,
      percent: contextWindow > 0 ? Math.min(100, Math.round((used / contextWindow) * 100)) : 0,
      ...(summary.latestContextAt ? { at: summary.latestContextAt } : {}),
    };
  }, [enabled, summary, policy?.contextWindow]);

  const latestTrace = useMemo<Pick<RequestTrace, 'stats'> | undefined>(() => {
    if (!summary?.latestTraceStats) return undefined;
    return { stats: summary.latestTraceStats };
  }, [summary?.latestTraceStats]);

  const compact = useCallback(async (answerId: string, previousSteps: number) => {
    if (!effectiveId || compacting || !window.piApi?.conversationCompact) return;
    const request: Notice = { sessionId: effectiveId, answerId, previousSteps, status: running ? 'queued' : 'running' };
    setNotice(request);
    try {
      const { status = 'pending' } = await window.piApi.conversationCompact({ id: effectiveId, waitForResult: true });
      setNotice(value => value === request ? { ...request, status } : value);
      void refresh(true);
    } catch (cause) {
      setNotice(value => value === request ? { ...request, status: 'failed', detail: errorText(cause) } : value);
    }
  }, [effectiveId, compacting, running, refresh]);

  return {
    sessionId: effectiveId,
    usage,
    policy,
    latestTrace,
    compacting,
    notice: current,
    canCompact: Boolean(effectiveId) && !compacting && Boolean(usage),
    compact,
  };
}
