import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { ChoiceGroup } from '../../shared/ui/ChoiceGroup';
import { TabIndicator } from '../../shared/ui/TabIndicator';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Ellipsis, RefreshCw, Search, SquareCheck, Trash2, X } from 'lucide-react';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import type { TodoDetails, TodoHistoryPlan } from '../../types/chat-types';
import { TaskStatusIcon } from '../conversation/tasks/TaskStatusIcon';
import {
  historyTaskStatus,
  matchesStatus,
  matchesTaskFilter,
  matchesTaskQuery,
  taskStatusNames,
  type TaskFilter,
} from '../conversation/tasks/todo-status';
import { summarizeTurnTodo, turnTaskStatus } from '../conversation/tasks/turn-todo';
import { formatRelativeTime } from './team-display';
import type { ThreadTodoState } from './useThreadTodo';
import { TeamBotAvatar } from './TeamBotAvatar';
import './styles/thread-todo-drawer.css';

type DrawerTab = 'current' | 'history';

const FILTER_OPTIONS: Array<{ value: TaskFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'incomplete', label: '未完成' },
  { value: 'active', label: '进行中' },
  { value: 'completed', label: '已完成' },
];

function scopeLabel(scope?: TodoDetails['scope']): string {
  if (scope === 'goal') return '长期目标';
  if (scope === 'legacy') return '早期记录';
  return '本轮执行';
}

function lifecycleLabel(lifecycle: TodoHistoryPlan['lifecycle']): string {
  if (lifecycle === 'open') return '进行中';
  if (lifecycle === 'ended') return '已结束';
  return '历史';
}

function HistoryActions({ disabled, onClear }: { disabled: boolean; onClear: () => void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return <>
    <button type="button" className="icon-button" aria-label="历史任务更多操作" title="历史任务更多操作"
      aria-haspopup="menu" aria-expanded={!!anchor} disabled={disabled}
      onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
      <Ellipsis aria-hidden="true" />
    </button>
    {anchor && <ActionMenu anchor={anchor} placement="below" align="end" label="历史任务操作"
      onClose={() => setAnchor(null)}
      items={[{ label: '清空全部任务记录…', icon: Trash2, destructive: true, disabled, run: onClear }]} />}
  </>;
}

export function TeamThreadTodoDrawer({
  threadTitle,
  member,
  todoState,
  historyRequest = 0,
  onClose,
}: {
  threadTitle: string;
  member?: { name: string; avatarId: string; engineId: string };
  todoState: ThreadTodoState;
  historyRequest?: number;
  onClose: () => void;
}) {
  const {
    current,
    history,
    nextCursor,
    loading,
    loadingMore,
    deleting,
    canDeleteHistory,
    error,
    refresh,
    loadMore,
    deleteHistoryPlan,
    clearHistory,
  } = todoState;
  const confirmation = useActionConfirmation();
  const panelId = useId();
  const currentSummary = useMemo(() => (current ? summarizeTurnTodo(current) : null), [current]);
  const hasCurrent = Boolean(currentSummary && currentSummary.tasks.length > 0);
  const [selectedTab, setSelectedTab] = useState<DrawerTab | null>(historyRequest ? 'history' : null);
  const tab = selectedTab ?? (hasCurrent || !history.length ? 'current' : 'history');
  const canClearAll = canDeleteHistory && history.length > 0 && (history.length > 1 || nextCursor !== null);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<TaskFilter>('all');

  useEffect(() => {
    if (historyRequest) setSelectedTab('history');
  }, [historyRequest]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredHistory = useMemo(
    () => history.filter((plan) => matchesTaskFilter(plan, filter, normalizedQuery)),
    [history, filter, normalizedQuery],
  );

  async function handleDeleteHistory(plan: TodoHistoryPlan) {
    if (!canDeleteHistory || deleting) return;
    const accepted = await confirmation.confirm({
      title: '删除这条历史任务？',
      description: `将删除「${plan.title || '任务清单 #' + plan.planId}」的任务记录，不影响对话消息。删除后无法恢复。`,
      kind: 'delete',
      tone: 'danger',
      confirmLabel: '删除记录',
    });
    if (accepted) await deleteHistoryPlan(plan.planId);
  }

  async function handleClearAllHistory() {
    if (!canClearAll || deleting) return;
    const accepted = await confirmation.confirm({
      title: '清空本线程的全部任务记录？',
      description: '将删除本线程的所有任务清单，包括进行中和未显示的记录。对话消息会保留，删除的清单无法恢复。',
      kind: 'delete',
      tone: 'danger',
      confirmLabel: '清空记录',
    });
    if (!accepted) return;
    await clearHistory();
  }

  return (
    <SideDrawer
      label="任务清单"
      icon={SquareCheck}
      layout="list"
      className="t2-todo-drawer"
      onClose={onClose}
    >
      <div className="t2-todo-shell">
        <div className="t2-todo-bar">
          <ChoiceGroup className="t2-todo-tabs panel-tabs" role="tablist" aria-label="任务清单视图">
            <button
              type="button"
              role="tab"
              id={panelId + '-current'}
              aria-controls={panelId}
              aria-selected={tab === 'current'}
              onClick={() => setSelectedTab('current')}
            >
              <span>当前清单</span>
              {currentSummary && currentSummary.total > 0 && (
                <span className="t2-todo-tab-count">
                  {currentSummary.done}/{currentSummary.total}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              id={panelId + '-history'}
              aria-controls={panelId}
              aria-selected={tab === 'history'}
              onClick={() => setSelectedTab('history')}
            >
              <span>历史任务</span>
              {history.length > 0 && (
                <span className="t2-todo-tab-count">{history.length}</span>
              )}
            </button>
            <TabIndicator />
          </ChoiceGroup>
          <div className="t2-todo-bar-actions">
            <button type="button" className="icon-button" aria-label="刷新任务清单" title="刷新任务清单"
              disabled={loading} onClick={() => void refresh()}>
              <RefreshCw aria-hidden="true" className={loading ? 'spin' : undefined} />
            </button>
            {tab === 'history' && canClearAll && (
              <HistoryActions disabled={deleting} onClear={handleClearAllHistory} />
            )}
          </div>
        </div>

        <div data-panel-content="" className="t2-todo-scroll" role="tabpanel" id={panelId}
          aria-labelledby={panelId + '-' + tab} aria-busy={loading} tabIndex={0}>
          {member && <header className="t2-todo-member" data-overflow-hint="fields">
            <TeamBotAvatar id={member.avatarId} engineId={member.engineId} name={member.name} />
            <strong data-hint-text="">{member.name}</strong>
          </header>}
          {error && (
            <div className="t2-todo-notice" role="alert">
              <span>{error}</span>
            </div>
          )}

          {tab === 'current' ? (
            hasCurrent && currentSummary ? (
              <section className="t2-todo-current-card panel-block is-flush" aria-label="当前执行清单">
                <header className="t2-todo-current-head">
                  <div className="t2-todo-current-title" data-overflow-hint="fields">
                    <strong data-hint-text="">{current?.title || (!member && threadTitle) || '当前执行清单'}</strong>
                    <span>{scopeLabel(current?.scope)}</span>
                  </div>
                  <span className="t2-todo-progress-text">
                    {currentSummary.total ? `${currentSummary.done}/${currentSummary.total}` : '已结束'}
                  </span>
                </header>
                <div className="t2-todo-rail" aria-hidden="true">
                  <span
                    className={`t2-todo-rail-fill${currentSummary.allDone ? ' is-done' : ''}`}
                    style={{ transform: `scaleX(${currentSummary.percent / 100})` }}
                  />
                </div>
                <ul className="t2-todo-items">
                  {currentSummary.tasks.map((task) => {
                    const status = turnTaskStatus(task, currentSummary, true);
                    const active = status === 'active';
                    const headline = active ? (task.activeForm || task.subject) : task.subject;
                    return (
                      <li key={task.id} className={`t2-todo-row is-${status}`}>
                        <TaskStatusIcon status={status} label={taskStatusNames[status]} />
                        <span className="t2-todo-row-id">#{task.id}</span>
                        <div className="t2-todo-row-copy">
                          <div className="t2-todo-row-top">
                            <span className="t2-todo-row-text">{headline}</span>
                            {status === 'blocked' && (
                              <span className="t2-todo-status-chip">
                                依赖 {(task.blockedBy || []).map((id) => `#${id}`).join('、')}
                              </span>
                            )}
                            {status === 'unfinished' && (
                              <span className="t2-todo-status-chip">已结束</span>
                            )}
                          </div>
                          {active && task.activeForm && task.activeForm !== task.subject && (
                            <p className="t2-todo-row-sub">{task.subject}</p>
                          )}
                          {task.description && (
                            <p className="t2-todo-row-sub">{task.description}</p>
                          )}
                          {task.closedReason && (
                            <p className="t2-todo-row-sub">原因：{task.closedReason}</p>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : !error && (
              <div className="t2-todo-empty">
                <span className="t2-todo-empty-icon" aria-hidden="true">
                  <SquareCheck size={16} />
                </span>
                <span className="t2-todo-empty-label">{loading ? '正在读取任务…' : '本轮暂无执行清单'}</span>
              </div>
            )
          ) : (
            <div className="t2-todo-history">
              {history.length > 0 && (
                <div className="t2-todo-history-controls">
                  <div className="search-field t2-todo-search">
                    <Search size={13} aria-hidden="true" />
                    <input
                      type="search" ref={search}
                      value={query}
                      placeholder="搜索任务…"
                      aria-label="搜索任务或清单标题"
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    {query && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label="清空搜索"
                        onClick={() => { setQuery(''); search.current?.focus(); }}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                  <SegmentedControl<TaskFilter> label="按任务状态筛选" value={filter} options={FILTER_OPTIONS} onChange={setFilter} />
                </div>
              )}

              {history.length === 0 ? (
                <div className="t2-todo-empty">
                  <span className="t2-todo-empty-icon" aria-hidden="true">
                    <SquareCheck size={16} />
                  </span>
                  <span className="t2-todo-empty-label">{loading ? '正在读取历史任务…' : '暂无历史任务'}</span>
                </div>
              ) : filteredHistory.length === 0 ? (
                <div className="t2-todo-empty">
                  <span className="t2-todo-empty-icon" aria-hidden="true">
                    <Search size={16} />
                  </span>
                  <span className="t2-todo-empty-label">没有匹配的任务</span>
                </div>
              ) : (
                <div className="t2-todo-plan-list">
                  {filteredHistory.map((plan, index) => {
                    const counts = summarizeTurnTodo(plan);
                    const matchingTasks = counts.tasks.filter((task) => (
                      matchesTaskQuery(plan, task, normalizedQuery)
                      && (filter === 'all' || matchesStatus(historyTaskStatus(plan, task), filter))
                    ));
                    const timestamp = plan.updatedAt || plan.createdAt;
                    return (
                      <details
                        key={`${plan.planId}:${plan.turnId || plan.goalId || index}`}
                        className="t2-todo-plan-card panel-block is-flush"
                        open={index === 0 || plan.lifecycle === 'open' || Boolean(normalizedQuery)}
                      >
                        <summary className="t2-todo-plan-summary">
                          <span className="t2-todo-plan-title" title={plan.title}>
                            {plan.title || `任务清单 #${plan.planId}`}
                          </span>
                          <span className="t2-todo-plan-meta">
                            <span>{scopeLabel(plan.scope)}</span>
                            {counts.total > 0 && <span>{counts.done}/{counts.total}</span>}
                            <span className={`t2-todo-lifecycle is-${plan.lifecycle}`}>
                              {lifecycleLabel(plan.lifecycle)}
                            </span>
                            {Boolean(timestamp) && <span>{formatRelativeTime(timestamp)}</span>}
                          </span>
                          <span className="t2-todo-plan-head-actions">
                            {canDeleteHistory && (
                              <button
                                type="button"
                                className="icon-button is-danger-hover"
                                aria-label="删除此条历史任务"
                                title="删除此条记录"
                                disabled={deleting}
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  void handleDeleteHistory(plan);
                                }}
                              >
                                <Trash2 aria-hidden="true" />
                              </button>
                            )}
                            <ChevronDown className="t2-todo-plan-chevron" aria-hidden="true" />
                          </span>
                        </summary>
                        <ul className="t2-todo-items t2-todo-plan-items">
                          {matchingTasks.map((task) => {
                            const status = historyTaskStatus(plan, task);
                            return (
                              <li key={task.id} className={`t2-todo-row is-${status}`}>
                                <TaskStatusIcon status={status} label={taskStatusNames[status]} />
                                <span className="t2-todo-row-id">#{task.id}</span>
                                <div className="t2-todo-row-copy">
                                  <div className="t2-todo-row-top">
                                    <span className="t2-todo-row-text">{task.subject}</span>
                                    {status !== 'completed' && status !== 'pending' && (
                                      <span className="t2-todo-status-chip">{taskStatusNames[status]}</span>
                                    )}
                                  </div>
                                  {task.closedReason && (
                                    <p className="t2-todo-row-sub">原因：{task.closedReason}</p>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    );
                  })}

                </div>
              )}
              {nextCursor !== null && (
                <div className="t2-todo-more">
                  <button
                    type="button"
                    className="secondary-button t2-btn t2-btn-sm"
                    disabled={loadingMore}
                    onClick={() => void loadMore()}
                  >
                    {loadingMore ? '正在加载…' : '加载更早记录'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {confirmation.dialog}
      </div>
    </SideDrawer>
  );
}
