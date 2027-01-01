import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { ExternalTurnDetail } from './ExternalTurnDetail';
import { externalTurnsPage, type ExternalTurn } from './external-turn';
import type { TeamThread, TeamThreadEvent } from '../../types/team';
import { RequestEventList } from './RequestEventList';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { LoadingState } from '../../shared/ui/LoadingState';
import { usePanelNavigation, PanelScopeContext } from '../../shared/ui/PanelDock';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { errorText } from '../../shared/lib/error-text';
import type {
  ExternalTurnUsage,
  RequestEventItem,
  RequestEventOutcome,
  RequestEventsPage,
  UsageCurrency,
} from '../../types/usage-types';
import { RequestEventDetailBody } from './RequestEventDetailDrawer';
import {
  formatEventTime,
  formatExactTokens,
  formatLatency,
  formatModelHeading,
  formatOutcome,
  formatSourceKind,
  formatTurnRequestRole,
} from './request-events-presentation';
import './styles/request-events.css';
import './styles/thread-request-events.css';

const PAGE_SIZE = 50;

type RequestSource = { id: string; name: string; conversationId: string };

function ExternalTurns({ turns, names, onSelect, total, mixed }: {
  turns: ExternalTurn[];
  total: number;
  mixed: boolean;
  names?: Map<string, string>;
  onSelect: (id: string) => void;
}) {
  const engines = [...new Set(turns.map(turn => turn.engine))];
  // Keep both sources visible on mixed pages. A page of only external turns
  // has no competing list and should never open on an empty disclosure.
  const previewCount = mixed && turns.length > 4 ? 2 : turns.length;
  const rows = turns.map(turn => {
    const status = formatOutcome(turn.outcome);
    const { totalTokens } = turn.metrics;
    const title = [names?.get(turn.threadId), turn.engine, turn.model].filter(Boolean).join(' · ');
    return <button type="button" key={turn.eventId} className="req-thread-turn" onClick={() => onSelect(turn.eventId)}>
      <span>
        <strong title={title}>{title}</strong>
        <span className="req-thread-turn-meta">
          <span>{formatEventTime(turn.at)}</span>
          {turn.durationMs != null && <span>{formatLatency(turn.durationMs)}</span>}
          {totalTokens != null && <span>{turn.engineId === 'codex' && !turn.scope && '历史上报 '}{formatExactTokens(totalTokens)} tokens</span>}
        </span>
      </span>
      <span className={`req-outcome-pill is-${status.tone}`}><i aria-hidden="true" />{status.label}</span>
      <ChevronRight aria-hidden="true" />
    </button>;
  });
  return <section className="req-thread-turns panel-block is-flush" aria-label="外部执行">
    <h3 title={engines.join('、')}>{engines.slice(0, 3).join('、')}{engines.length > 3 && ' 等'} · {total > turns.length && '本页 '}{turns.length} 轮执行</h3>
    {rows.slice(0, previewCount)}
    {previewCount < rows.length && <details>
      <summary>
        <span>再显示 {rows.length - previewCount} 轮</span><span>收起其余执行记录</span>
        <ChevronDown aria-hidden="true" />
      </summary>
      {rows.slice(previewCount)}
    </details>}
  </section>;
}

function TurnPanel({ turn, currency, rate }: { turn: ExternalTurn; currency: UsageCurrency; rate: number }) {
  const [usage, setUsage] = useState<ExternalTurnUsage>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    void window.piApi.usageTurnRequests({ boardEventId: turn.eventId })
      .then(result => { if (active) setUsage(result.externalTurn); })
      .catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [turn.eventId, retry]);
  return <>
    {error && <div className="req-thread-state is-error" role="alert">{error}
      <button type="button" className="text-button" onClick={() => setRetry(n => n + 1)}>重试</button>
    </div>}
    <ExternalTurnDetail turn={turn} usage={usage} displayCurrency={currency} usdToCnyRate={rate} />
  </>;
}

const OUTCOME_FILTERS: ReadonlyArray<{ value: RequestEventOutcome | 'all'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'done', label: '成功' },
  { value: 'length', label: '截断' },
  { value: 'failed', label: '失败' },
  { value: 'aborted', label: '已中断' },
];

type ThreadCalls = {
  thread: TeamThread;
  events: TeamThreadEvent[];
  sources?: RequestSource[];
  team?: boolean;
  revision: string;
};

export function ThreadRequestEventsDrawer({ threadTitle, onClose, ...scope }: ThreadCalls & {
  threadTitle?: string;
  onClose: () => void;
}) {
  return <RequestEventsDrawer scope={scope} title={threadTitle} onClose={onClose} />;
}

export function ChatRequestEventsDrawer({ chatId, title, onClose }: {
  chatId: string;
  title?: string;
  onClose: () => void;
}) {
  return <RequestEventsDrawer key={chatId} scope={{ chatId }} title={title} onClose={onClose} />;
}

function RequestEventsDrawer({ scope: target, title, onClose }: {
  scope: ThreadCalls | { chatId: string };
  title?: string;
  onClose: () => void;
}) {
  const threadScope = 'thread' in target ? target : undefined;
  const { thread, events, sources, revision } = threadScope ?? {};
  const team = threadScope?.team ?? Boolean(sources && sources.length > 1);
  const chat = 'chatId' in target;
  const conversationScope = chat ? 'temp:' + target.chatId : 'thread:' + target.thread.id;
  const backLabel = chat ? '返回本次聊天调用列表' : '返回本次线程调用列表';
  const { activeLabel } = usePanelNavigation();
  const scope = useContext(PanelScopeContext);
  const panelLabel = chat ? '聊天调用记录' : team ? '团队调用记录' : '线程调用记录';
  const visible = useSurfaceActive() && scope?.visible !== false && activeLabel === panelLabel;
  const threadId = thread?.id;
  const names = useMemo(() => team && sources ? new Map(sources.map(source => [source.id, source.name])) : undefined, [sources, team]);
  const sourceKey = JSON.stringify(sources?.map(source => source.id).sort() ?? [threadId]);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<RequestEventOutcome | 'all'>('all');
  // Derive page one synchronously so a new search never queries the old offset.
  const filterKey = JSON.stringify([conversationScope, sourceKey, debouncedQuery, outcomeFilter]);
  const [pagination, setPagination] = useState({ filterKey, page: 1 });
  const currentPage = pagination.filterKey === filterKey ? pagination.page : 1;
  const pageKey = JSON.stringify([filterKey, currentPage]);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [pendingNewCount, setPendingNewCount] = useState(0);

  const [loaded, setLoaded] = useState<{ key: string; page: RequestEventsPage }>();
  const pageData = loaded?.key === pageKey ? loaded.page : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const { displayCurrency = 'USD', usdToCnyRate = 7.2 } = pageData ?? {};
  const sourceRow = useRef<HTMLButtonElement | null>(null);
  const [selection, setSelection] = useState<{ kind: 'request' | 'turn'; id: string } | null>(null);
  const selectedRequestId = selection?.kind === 'request' ? selection.id : null;
  const selectRequest = (id: string) => setSelection({ kind: 'request', id });

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPagination(previous => previous.filterKey === filterKey ? previous : { filterKey, page: 1 });
    setSelection(null);
  }, [filterKey]);

  useEffect(() => {
    setPendingNewCount(0);
  }, [sourceKey]);

  const emptyScope = !debouncedQuery && outcomeFilter === 'all' && pageData?.totalCount === 0;
  useEffect(() => {
    if (!visible) return;
    return window.piApi.onRequestEventRecorded(({ conversationPublicId: id }) => {
      if (!id) return;
      const matches = chat ? id === conversationScope : (sources ?? [{ id: threadId, conversationId: '' }]).some(source => {
        const prefix = 'team-task-' + source.id;
        return id === source.conversationId || id === prefix || id.startsWith(prefix + '-');
      });
      if (!matches) return;
      if (emptyScope) setReloadNonce(n => n + 1);
      else setPendingNewCount(count => count + 1);
    });
  }, [visible, chat, conversationScope, sources, threadId, emptyScope]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoading(true);
    setError('');
    void window.piApi.usageRequestEvents({
      conversationId: conversationScope,
      ...(!chat && { includeThreadMembers: team, includeExternalTurns: true }),
      query: debouncedQuery || undefined,
      outcome: outcomeFilter !== 'all' ? outcomeFilter : undefined,
      limit: PAGE_SIZE,
      offset: (currentPage - 1) * PAGE_SIZE,
    })
      .then((result) => {
        if (!active) return;
        setLoaded({ key: pageKey, page: result });
        setPendingNewCount(0);
      })
      .catch((cause) => {
        if (active) setError(errorText(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [visible, chat, conversationScope, team, debouncedQuery, outcomeFilter, currentPage, pageKey, reloadNonce, revision]);

  const items = pageData?.items ?? [];
  const totalCount = pageData?.totalCount ?? 0;
  const { turns: visibleTurns, total: externalCount, local } = useMemo(() => thread && events ? externalTurnsPage(
    pageData, thread, events, debouncedQuery, outcomeFilter, (currentPage - 1) * PAGE_SIZE, PAGE_SIZE,
  ) : { turns: [], total: 0, local: false }, [pageData, thread, events, debouncedQuery, outcomeFilter, currentPage]);
  const totalPages = Math.max(1, Math.ceil(Math.max(totalCount, externalCount) / PAGE_SIZE));
  useEffect(() => {
    if (pageData && currentPage > totalPages) setPagination({ filterKey, page: totalPages });
  }, [pageData, currentPage, totalPages, filterKey]);
  const filtering = !!debouncedQuery || outcomeFilter !== 'all';
  const selectedTurn = selection?.kind === 'turn' ? visibleTurns.find(turn => turn.eventId === selection.id) : undefined;

  const selectedIndex = useMemo(
    () => (selectedRequestId ? items.findIndex((item) => item.requestId === selectedRequestId) : -1),
    [items, selectedRequestId],
  );
  const selectedEvent: RequestEventItem | null = selectedIndex >= 0 ? items[selectedIndex] : null;
  const detailTitle = selectedTurn ? selectedTurn.engine + ' · 执行详情' : selectedEvent ? formatModelHeading(selectedEvent) : '';
  const selectedOutcome = selectedEvent ? formatOutcome(selectedEvent.outcome) : null;

  // Keep the list mounted while inspecting a row so Back preserves its scroll and expansion.
  useLayoutEffect(() => {
    if (!detailTitle && sourceRow.current) {
      sourceRow.current.focus({ preventScroll: true });
      sourceRow.current = null;
    }
  }, [detailTitle]);

  function refreshList() {
    setPagination({ filterKey, page: 1 });
    setReloadNonce(n => n + 1);
  }

  function moveDetail(delta: -1 | 1) {
    if (selectedIndex < 0) return;
    const next = items[selectedIndex + delta];
    if (next) selectRequest(next.requestId);
  }

  return (
    <SideDrawer
      layout="list" closeLabel="关闭调用记录" title={team ? '团队调用记录' : detailTitle || '调用记录'}
      heading={detailTitle ? (
        <div className="req-thread-title-group">
          <button
            type="button"
            className="req-thread-back" aria-label={backLabel}
            onClick={() => setSelection(null)}
            title={backLabel + '（Esc）'}
          >
            <ArrowLeft aria-hidden="true" />
            <span>列表</span>
          </button>
          <strong className="req-thread-heading" title={detailTitle}>
            {detailTitle}
          </strong>
          {selectedOutcome && (
            <span className={`req-outcome-pill is-${selectedOutcome.tone}`}>
              <i aria-hidden="true" />{selectedOutcome.label}
            </span>
          )}
        </div>
      ) : undefined}
      label={panelLabel}
      icon={Activity}
      itemKey={conversationScope}
      className="req-thread-drawer"
      onClose={onClose}
      beforeEscape={() => {
        if (detailTitle) {
          setSelection(null);
          return true;
        }
        return false;
      }}
    >
        {!selectedTurn && <header className="req-thread-header">
          {selectedEvent ? (
            <div className="req-detail-meta">
              <span>{formatEventTime(selectedEvent.startedAt)}</span>
              {selectedEvent.threadId && names?.has(selectedEvent.threadId) && <span>· {names.get(selectedEvent.threadId)}</span>}
              <span>·</span>
              <span>{chat ? formatTurnRequestRole(selectedEvent) : formatSourceKind(selectedEvent.sourceKind)}</span>
              {selectedEvent.attempt > 1 && (
                <>
                  <span>·</span>
                  <span>第 {selectedEvent.attempt} 次尝试</span>
                </>
              )}
            </div>
          ) : (
            <div className="req-thread-subline-row">
              <div className="req-thread-subline" title={title || undefined}>
                <span>{team ? '整个团队' : title || (chat ? '当前聊天' : '当前线程')}{pageData && (totalCount || !externalCount ? ` · ${totalCount} 次模型请求` : '')}{!local && externalCount > 0 && ` · ${externalCount} 轮外部执行`}</span>
              </div>
              <button
                type="button"
                className="icon-button req-thread-refresh"
                title="刷新调用记录"
                aria-label="刷新调用记录"
                onClick={refreshList}
              >
                <RefreshCw aria-hidden="true" />
              </button>
            </div>
          )}
        </header>}

        {selectedTurn ? (
          <TurnPanel key={selectedTurn.eventId} turn={selectedTurn} currency={displayCurrency} rate={usdToCnyRate} />
        ) : selectedEvent ? (
          <RequestEventDetailBody
            key={selectedEvent.requestId}
            event={selectedEvent}
            displayCurrency={displayCurrency}
            usdToCnyRate={usdToCnyRate}
            navigation={{ index: selectedIndex, count: items.length, onMove: moveDetail }}
            onPricingUpdated={() => setReloadNonce((n) => n + 1)}
          />
        ) : null}
        <div className="req-thread-content" hidden={Boolean(detailTitle)}>
          <div className="req-thread-filters">
            <div className="search-field req-thread-search">
              <Search aria-hidden="true" />
              <input
                ref={searchRef} type="search"
                value={searchInput}
                aria-label="搜索调用记录"
                placeholder="搜索引擎、模型、错误或 ID…"
                onChange={(event) => setSearchInput(event.target.value)}
              />
              {searchInput && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="清空搜索"
                  onClick={() => { setSearchInput(''); searchRef.current?.focus(); }}
                >
                  <X aria-hidden="true" />
                </button>
              )}
            </div>
            <SegmentedControl className="req-thread-outcome-pills" label="按结果筛选"
              value={outcomeFilter} options={OUTCOME_FILTERS} onChange={setOutcomeFilter} />
          </div>

          {pendingNewCount > 0 && (
            <button
              type="button"
              className="req-thread-new-banner"
              onClick={refreshList}
            >
              <RefreshCw aria-hidden="true" />
              <span>有 {pendingNewCount} 条新的模型请求，点击刷新</span>
            </button>
          )}

          <div key={pageKey} className="req-thread-list-scroll" aria-busy={loading}
            onClickCapture={event => {
              if (event.target instanceof Element) sourceRow.current = event.target.closest<HTMLButtonElement>('button');
            }}>
            {local && !error && (
              <p className="req-detail-note" role="status">外部执行仅显示当前线程已加载的回复。请重启 Weave 加载完整记录。</p>
            )}
            {pageData && !error && visibleTurns.length > 0 && (
              <ExternalTurns turns={visibleTurns} names={names} total={externalCount}
                mixed={items.length > 0}
                onSelect={id => setSelection({ kind: 'turn', id })} />
            )}
            {!pageData && !error ? (
              <div className="req-thread-state">
                <LoadingState variant="section">正在加载调用记录…</LoadingState>
              </div>
            ) : error ? (
              <div className="req-thread-state is-error" role="alert">
                <span>{error}</span>
                <button type="button" className="secondary-button" onClick={() => setReloadNonce((n) => n + 1)}>
                  重试
                </button>
              </div>
            ) : items.length > 0 ? (
              <div className="request-events-table-card panel-block is-flush" data-keep-source={chat || !!names || undefined}>
                <RequestEventList items={items} lockedConversation threadNames={names} onSelect={selectRequest} />
              </div>
            ) : !visibleTurns.length && (
              <div className="req-thread-empty">
                <Activity aria-hidden="true" />
                <strong>{filtering ? '没有匹配的调用记录' : '暂无模型调用记录'}</strong>
                <p>
                  {filtering
                    ? '调整搜索关键词或结果筛选后重试。'
                    : pageData?.collectionEnabled === false ? '请求采集已关闭，开启后可记录新的调用。'
                    : chat ? '这段聊天的模型请求会在完成后显示。'
                    : '模型请求和外部引擎的执行详情会在完成后显示。'}
                </p>
              </div>
            )}
          </div>

          {totalPages > 1 && (
            <nav className="req-detail-nav panel-footer" aria-label="调用记录分页">
              <button
                type="button"
                disabled={currentPage <= 1 || loading}
                onClick={() => setPagination({ filterKey, page: currentPage - 1 })}
              >
                <ChevronLeft aria-hidden="true" />上一页
              </button>
              <span>第 {currentPage} / {totalPages} 页</span>
              <button
                type="button"
                disabled={currentPage >= totalPages || loading}
                onClick={() => setPagination({ filterKey, page: currentPage + 1 })}
              >
                下一页<ChevronRight aria-hidden="true" />
              </button>
            </nav>
          )}
        </div>
    </SideDrawer>
  );
}
