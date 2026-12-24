import { ChoiceGroup } from '../../shared/ui/ChoiceGroup';
import { useEffect, useId, useState } from 'react';
import { Activity, AlertCircle, CheckCircle2, Clock, RefreshCw } from 'lucide-react';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { LoadingState } from '../../shared/ui/LoadingState';
import { errorText } from '../../shared/lib/error-text';
import type { TeamThread, TeamThreadEvent } from '../../types/team';
import type { RequestEventItem, UsageCurrency } from '../../types/usage-types';
import { RequestEventDetailBody } from '../usage/RequestEventDetailDrawer';
import {
  formatEventCost,
  formatEventTime,
  formatExactTokens,
  formatLatency,
  formatModelHeading,
  formatTurnRequestRole,
} from '../usage/request-events-presentation';
import './styles/turn-requests.css';

export type TeamTurnRequestTarget = {
  eventId: string;
  threadId: string;
  engineId?: string;
  model?: string;
  durationMs?: number;
  tokens?: number;
  costUsd?: number;
};

export function turnRequestTarget(event: TeamThreadEvent, thread: TeamThread): TeamTurnRequestTarget {
  const { engineId, model, durationMs, tokens, costUsd } = event.payload;
  return {
    eventId: event.id,
    threadId: event.threadId,
    engineId: typeof engineId === 'string' ? engineId : thread.engineId,
    model: typeof model === 'string' ? model : thread.model,
    durationMs: typeof durationMs === 'number' ? durationMs : undefined,
    tokens: typeof tokens === 'number' ? tokens : undefined,
    costUsd: typeof costUsd === 'number' ? costUsd : undefined,
  };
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
  const [loaded, setLoaded] = useState<{ eventId: string; items: RequestEventItem[] }>();
  const [currency, setCurrency] = useState<UsageCurrency>('USD');
  const [rate, setRate] = useState(7.2);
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
        const list = Array.isArray(res?.items) ? res.items : [];
        setLoaded({ eventId: target.eventId, items: list });
        setCurrency(res?.displayCurrency || 'USD');
        setRate(res?.usdToCnyRate || 7.2);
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

  const items = loaded?.eventId === target.eventId ? loaded.items : [];
  const main = items.filter(item => item.sourceKind === 'conversation');
  const diagrams = items.filter(item => item.sourceKind === 'diagram');
  const selected = items.find(item => item.requestId === selectedId) || main[0] || items[0];

  const hasList = !error && items.length > 1;
  const summary = [
    `共 ${items.length} 次`,
    main.length ? `主对话 ${main.length}` : target.engineId === 'pi-studio' ? '主对话暂无记录' : '',
    diagrams.length ? `画板 ${diagrams.length}` : '',
  ].filter(Boolean).join(' · ');
  const subbar = (
    <div className="t2-turn-req-subbar">
      <span>{hasList ? summary : selected
        ? <>{formatTurnRequestRole(selected)} · {formatModelHeading(selected)}</>
        : (target.model || target.engineId || '本轮请求记录')}</span>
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
        {loading && !items.length ? (
          <div className="t2-turn-req-state">
            <LoadingState variant="section">正在加载本轮请求轨迹…</LoadingState>
          </div>
        ) : error ? (
          <div className="t2-turn-req-state is-error" role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        ) : items.length === 0 ? (
          <div className="t2-turn-req-empty">
            <Activity size={20} aria-hidden="true" />
            <strong>本轮暂无请求记录</strong>
            <p>
              {target.engineId === 'pi-studio'
                ? '请求可能尚未完成。也可以在日志设置中检查是否已开启请求采集。'
                : '外部 CLI 引擎自行发送请求，Weave 无法显示原始请求内容。'}
            </p>
            {(target.durationMs || target.tokens || target.costUsd) ? (
              <div className="t2-turn-req-fallback-meta">
                {target.durationMs ? <span><Clock size={12} /> 耗时 {formatLatency(target.durationMs)}</span> : null}
                {target.tokens ? <span>用量 {formatExactTokens(target.tokens)} tokens</span> : null}
                {target.costUsd ? <span>费用 ${target.costUsd.toFixed(4)}</span> : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div data-panel-workspace={hasList || undefined} className={`t2-turn-req-layout${hasList ? ' has-rail' : ''}`}>
            {hasList && (
              <div className="t2-turn-req-rail">
                {subbar}
                <ChoiceGroup className="t2-turn-req-list" role="tablist" aria-orientation="vertical" aria-label="本轮请求列表">
                  {items.map((item, idx) => {
                    const limited = item.outcome === 'length';
                    const ok = item.status === 'done' && !limited;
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
                        <span className={`t2-turn-req-status ${limited ? 'is-limited' : ok ? 'is-ok' : 'is-err'}`}>
                          {ok ? <CheckCircle2 size={13} aria-label="成功" /> : <AlertCircle size={13} aria-label={limited ? '输出达上限' : '失败'} />}
                        </span>
                        <span className="t2-turn-req-main">
                          <strong title={formatModelHeading(item)}>#{idx + 1} · {formatTurnRequestRole(item)} · {formatModelHeading(item)}</strong>
                          <small>
                            {item.boardAttempt && `第 ${item.boardAttempt} 次执行 · `}
                            {limited && '输出达上限 · '}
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
            {selected && (
              <div
                className="t2-turn-req-detail"
                id={panelId}
                role={hasList ? 'tabpanel' : undefined}
                aria-labelledby={hasList ? `${panelId}-tab-${items.indexOf(selected)}` : undefined}
              >
                <RequestEventDetailBody
                  key={selected.requestId}
                  event={selected}
                  displayCurrency={currency}
                  usdToCnyRate={rate}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </SideDrawer>
  );
}
