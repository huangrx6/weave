import { ChoiceGroup } from '../../shared/ui/ChoiceGroup';
import { useEffect, useId, useState } from 'react';
import { Activity, AlertCircle, CheckCircle2, Clock, RefreshCw } from 'lucide-react';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { LoadingState } from '../../shared/ui/LoadingState';
import { errorText } from '../../shared/lib/error-text';
import type { TeamThread, TeamThreadEvent } from '../../types/team';
import type { TurnRequestsResponse } from '../../types/usage-types';
import { externalTurnFromEvent, externalTurnLabel, type ExternalTurn } from '../usage/external-turn';
import { ExternalTurnDetail } from '../usage/ExternalTurnDetail';
import { RequestEventDetailBody } from '../usage/RequestEventDetailDrawer';
import {
  formatEventCost,
  formatEventTime,
  formatExactTokens,
  formatLatency,
  formatModelHeading,
  formatTurnRequestRole,
} from '../usage/request-events-presentation';
import { threadReplyMetrics } from '../usage/reply-metrics';
import './styles/turn-requests.css';

export type TeamTurnRequestTarget = {
  eventId: string;
  threadId: string;
  engineId?: string;
  model?: string;
  durationMs?: number;
  tokens?: number;
  costUsd?: number;
  externalTurn?: ExternalTurn;
};

export function turnRequestTarget(event: TeamThreadEvent, thread: TeamThread): TeamTurnRequestTarget | null {
  if (!event.id || event.threadId !== thread.id || event.kind !== 'agent_turn' || !event.resolved || event.payload.streaming) return null;
  const externalTurn = externalTurnFromEvent(event, thread);
  if (externalTurn) return { eventId: event.id, threadId: thread.id, externalTurn };
  const { engineId, model, durationMs } = event.payload;
  const { totalTokens, costUsd } = threadReplyMetrics(event.payload, thread.engineId);
  return {
    eventId: event.id,
    threadId: event.threadId,
    engineId: typeof engineId === 'string' ? engineId : thread.engineId,
    model: typeof model === 'string' ? model : thread.model,
    durationMs: typeof durationMs === 'number' ? durationMs : undefined,
    tokens: totalTokens,
    costUsd,
  };
}

export function selectTurnRequest(target: TeamTurnRequestTarget, response: TurnRequestsResponse | undefined, selectedId: string) {
  const { threadId, eventId } = target;
  const items = Array.isArray(response?.items)
    ? response.items.filter(item => !item.threadId || item.threadId === threadId) : [];
  const reported = response?.externalTurn;
  const usage = reported?.threadId === threadId && reported.eventId === eventId ? reported : undefined;
  const externalTurn = usage ? externalTurnLabel(usage) : target.externalTurn;
  // External engines publish an execution summary. A later diagram request
  // can share the answer, but should never replace it as the default view.
  const selected = items.find(item => item.requestId === selectedId)
    ?? (externalTurn ? undefined : items.find(item => item.sourceKind === 'conversation') ?? items[0]);
  return { items, externalTurn, usage, selected };
}

export function TeamTurnRequestsDrawer({
  target,
  onClose,
}: {
  target: TeamTurnRequestTarget | null;
  onClose: () => void;
}) {
  const panelId = useId();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState<TurnRequestsResponse & { eventId: string; threadId: string }>();
  const [selectedId, setSelectedId] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!target?.eventId) return;
    const base = 'team-task-' + target.threadId;
    return window.piApi.onRequestEventRecorded(notice => {
      // The notification only invalidates this view. The main process resolves
      // the exact submission, including when a fork started after we opened.
      const relevant = notice.conversationPublicId === base || notice.conversationPublicId.startsWith(base + '-');
      if (relevant) setReloadNonce(n => n + 1);
    });
  }, [target]);

  useEffect(() => {
    if (!target) {
      setLoaded(undefined);
      setSelectedId('');
      setError('');
      setLoading(true);
      return;
    }
    setError('');
    let active = true;
    setLoading(true);
    void window.piApi
      .usageTurnRequests({ boardEventId: target.eventId })
      .then((res) => {
        if (!active) return;
        setLoaded({ ...res, eventId: target.eventId, threadId: target.threadId });
      })
      .catch((cause) => {
        if (active) setError(errorText(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [target, reloadNonce]);

  if (!target) return null;

  const data = loaded?.eventId === target.eventId && loaded.threadId === target.threadId ? loaded : undefined;
  const { items, externalTurn, usage, selected } = selectTurnRequest(target, data, selectedId);
  const currency = data?.displayCurrency ?? 'USD';
  const rate = data?.usdToCnyRate ?? 7.2;
  const main = items.filter(item => item.sourceKind === 'conversation');
  const diagrams = items.filter(item => item.sourceKind === 'diagram');

  const hasDetail = Boolean(externalTurn || items.length);
  const hasList = items.length > 1 || Boolean(externalTurn && items.length);
  const summary = [
    externalTurn ? `${externalTurn.engine} · ${items.length} 次请求` : `共 ${items.length} 次`,
    main.length ? `主对话 ${main.length}` : !externalTurn && target.engineId === 'pi-studio' ? '主对话暂无记录' : '',
    diagrams.length ? `画板 ${diagrams.length}` : '',
  ].filter(Boolean).join(' · ');
  const subbar = (
    <div className="t2-turn-req-subbar">
      <span>{hasList ? summary : selected
        ? <>{formatTurnRequestRole(selected)} · {formatModelHeading(selected)}</>
        : externalTurn ? `${externalTurn.engine} · 本轮执行` : (target.model || target.engineId || '本轮请求记录')}</span>
      <button
        type="button"
        className="t2-turn-req-refresh"
        title="刷新本轮请求记录"
        aria-label="刷新本轮请求记录"
        aria-busy={loading}
        disabled={loading}
        onClick={() => setReloadNonce((n) => n + 1)}
      >
        <RefreshCw size={13} />
        <span>{loading ? '刷新中' : '刷新'}</span>
      </button>
    </div>
  );

  return (
    <SideDrawer
      layout={hasList ? 'workspace' : 'list'} label="本轮网络与模型调用" icon={Activity}
      itemKey={target.eventId}
      onClose={onClose}
      className="t2-turn-requests-drawer"
    >
      {!hasList && subbar}
      <div className="t2-turn-req-body">
        {error && (
          <div className={`t2-turn-req-state is-error${hasDetail ? ' is-inline' : ''}`} role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}
        {loading && !hasDetail && (
          <div className="t2-turn-req-state">
            <LoadingState variant="section">正在加载本轮请求轨迹…</LoadingState>
          </div>
        )}
        {!error && !loading && !hasDetail && (
          <div className="t2-turn-req-empty">
            <Activity size={20} aria-hidden="true" />
            <strong>{target.tokens || target.costUsd ? '本轮用量' : '本轮暂无请求记录'}</strong>
            <p>请求可能尚未完成。也可以在日志设置中检查是否已开启请求采集。</p>
            {(target.durationMs || target.tokens || target.costUsd) ? (
              <div className="t2-turn-req-fallback-meta">
                {target.durationMs ? <span><Clock size={12} /> 耗时 {formatLatency(target.durationMs)}</span> : null}
                {target.tokens ? <span>用量 {formatExactTokens(target.tokens)} tokens</span> : null}
                {target.costUsd ? <span>费用 ${target.costUsd.toFixed(4)}</span> : null}
              </div>
            ) : null}
          </div>
        )}
        {hasDetail && (
          <div data-panel-workspace={hasList || undefined} className={`t2-turn-req-layout${hasList ? ' has-rail' : ''}`}>
            {hasList && (
              <div className="t2-turn-req-rail">
                {subbar}
                <ChoiceGroup className="t2-turn-req-list" role="tablist" aria-orientation="vertical" aria-label="本轮请求列表">
                  {externalTurn && (
                    <button
                      type="button"
                      role="tab"
                      id={`${panelId}-tab-external`}
                      aria-controls={panelId}
                      aria-selected={!selected}
                      className={`t2-turn-req-item${!selected ? ' is-active' : ''}`}
                      onClick={() => setSelectedId('')}
                    >
                      <Activity size={13} aria-hidden="true" />
                      <span className="t2-turn-req-main">
                        <strong>{externalTurn.engine} · 本轮执行</strong>
                        <small>{externalTurn.model}</small>
                      </span>
                    </button>
                  )}
                  {items.map((item, idx) => {
                    const limited = item.outcome === 'length';
                    const aborted = item.outcome === 'aborted';
                    const ok = item.outcome === 'done';
                    const active = selected?.requestId === item.requestId;
                    const totalTokens = item.inputTokens + item.outputTokens + item.cacheReadTokens + item.cacheWriteTokens;
                    return (
                      <button
                        key={item.requestId}
                        type="button"
                        role="tab"
                        id={`${panelId}-tab-${idx}`}
                        aria-controls={panelId}
                        aria-selected={active}
                        className={`t2-turn-req-item${active ? ' is-active' : ''}`}
                        onClick={() => setSelectedId(item.requestId)}
                      >
                        <span className={`t2-turn-req-status ${limited ? 'is-limited' : aborted ? 'is-aborted' : ok ? 'is-ok' : 'is-err'}`}>
                          {ok ? <CheckCircle2 size={13} aria-label="成功" /> : <AlertCircle size={13} aria-label={limited ? '输出达上限' : aborted ? '已中断' : '失败'} />}
                        </span>
                        <span className="t2-turn-req-main">
                          <strong title={formatModelHeading(item)}>#{idx + 1} · {formatTurnRequestRole(item)} · {formatModelHeading(item)}</strong>
                          <small>
                            {item.boardAttempt && `第 ${item.boardAttempt} 次执行 · `}
                            {limited && '输出达上限 · '}{aborted && '已中断 · '}
                            {formatEventTime(item.startedAt)} · {formatLatency(item.durationMs)} · {formatExactTokens(totalTokens)} tok
                            {item.costUsd > 0 ? ` · ${formatEventCost(item, currency, rate).label}` : ''}
                          </small>
                        </span>
                      </button>
                    );
                  })}
                </ChoiceGroup>
              </div>
            )}
            <div
              className="t2-turn-req-detail"
              id={panelId}
              role={hasList ? 'tabpanel' : undefined}
              aria-labelledby={hasList ? `${panelId}-tab-${selected ? items.indexOf(selected) : 'external'}` : undefined}
            >
              {selected ? (
                <RequestEventDetailBody key={selected.requestId} event={selected} displayCurrency={currency} usdToCnyRate={rate} />
              ) : externalTurn && (
                <ExternalTurnDetail turn={externalTurn} usage={usage} displayCurrency={currency} usdToCnyRate={rate} />
              )}
            </div>
          </div>
        )}
      </div>
    </SideDrawer>
  );
}
