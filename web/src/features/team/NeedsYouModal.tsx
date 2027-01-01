import { guardDecisionClick } from '../../shared/lib/decision-click';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CircleAlert, Inbox, RotateCw, X } from 'lucide-react';
import type { PermissionConfirmRequest } from '../../types/permission-types';
import type { TeamAttentionSnapshot } from '../../types/team';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { errorText } from '../../shared/lib/error-text';
import { stillPending, submitAttentionBatch, watchTeamAttention, type AttentionTarget as Target } from './attention-actions';
import { editInboxDraft, reconcileInbox, type InboxState } from './inbox-state';
import { GrantDetails, InboxDetail, type Draft, type Grant, type GrantReview } from './InboxDetails';
import { InboxList } from './InboxList';
import { filterInbox, inboxRows, type InboxGroup } from './inbox-rows';
import './styles/needs-you-modal.css';

type NeedsYouModalProps = {
  onClose: () => void;
  onOpenBoard: (cwd: string, threadId: string, tab?: 'board' | 'chat' | 'diff', eventId?: string) => void;
  confirmations?: PermissionConfirmRequest[];
  onOpenConfirmation?: (request: PermissionConfirmRequest) => void;
  onChanged: () => void;
};

function EmptyInbox({ running }: { running: number }) {
  return <div className="ny-empty" role="status">
    <div><h3>暂无待处理事项</h3>
      {running > 0 && <p>{running} 个对话正在运行</p>}
    </div>
    <svg viewBox="0 0 188 106" fill="none" aria-hidden="true">
      <path d="M1 72Q38 78 38 53C38 35 12 49 30 62Q43 72 75 54M143 39Q173 43 185 14"
        stroke="currentColor" strokeDasharray="3 4" opacity=".48"/>
      <g transform="rotate(-9 108 60)">
        <path d="M63 44 102 16Q108 12 114 16L153 44v42q0 6-6 6H69q-6 0-6-6Z" fill="currentColor"/>
        <rect x="74" y="21" width="68" height="60" rx="5" fill="var(--dialog-surface)" stroke="currentColor" strokeWidth="2"/>
        <path d="m98 41 7 7 13-14" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M63 44 108 70 153 44v42q0 6-6 6H69q-6 0-6-6Z" fill="currentColor"/>
        <path d="m65 89 38-24q5-3 10 0l38 24" stroke="var(--dialog-surface)" strokeWidth="2" opacity=".48"/>
      </g>
      <path d="M48 17h12m-6-6v12m107 56h9m-4.5-4.5v9" stroke="var(--warning)" strokeWidth="2.5" strokeLinecap="round"/>
    </svg>
  </div>;
}

export function NeedsYouModal({ onClose, onOpenBoard, onChanged, confirmations, onOpenConfirmation }: NeedsYouModalProps) {
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const [{ snapshot, drafts, changed }, setInbox] = useState<InboxState>({ snapshot: null, drafts: {}, changed: false });
  const [activeId, setActiveId] = useState('');
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<InboxGroup>('all');
  const [detail, setDetail] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [review, setReview] = useState<GrantReview>();
  const [actionError, setActionError] = useState('');
  const [readError, setReadError] = useState('');
  const error = actionError || readError || (changed ? '待办已更新，相关选择已清除。' : '');
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const cancelReview = useRef<HTMLButtonElement>(null);
  const singleButton = useRef<HTMLButtonElement>(null);
  const batchButton = useRef<HTMLButtonElement>(null);
  const clearButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const reloadButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<'single' | 'batch' | 'clear' | 'result' | null>(null);
  const latestRead = useRef(0);
  const submission = useRef<{ refreshQueued: boolean } | null>(null);
  const grant = review?.grants[review.index];
  const locked = submitting || !!review || discarding;
  const busy = loading || submitting || discarding;
  const decisions = snapshot?.needsYou ?? [];
  const allRows = useMemo(() => inboxRows(snapshot, confirmations), [snapshot, confirmations]);
  const total = allRows.length;
  const showGroups = group !== 'all' || allRows.some(row => row.group !== allRows[0].group);
  const chosen = decisions.flatMap(item => {
    const choice = drafts[item.id]?.choice;
    return choice ? [{ item, choice }] : [];
  });
  const term = query.trim();
  const filtered = !!term || group !== 'all';
  const hasChoices = chosen.length > 0;
  const batchHint = filtered ? '清除筛选后可批量提交' : chosen.length < 2 ? '选择至少两项后可批量提交' : undefined;
  const rows = useMemo(() => filterInbox(allRows, group, term), [allRows, group, term]);
  const openRow = useCallback((id: string) => { setActiveId(id); setDetail(true); }, []);
  function resetFilters() {
    setQuery('');
    setGroup('all');
    search.current?.focus();
  }
  const currentId = grant ? 'request:' + grant.item.id : activeId;
  const active = rows.find(row => row.id === currentId) ?? rows[0];
  const request = active && 'threadTitle' in active.item ? active.item : undefined;

  useEffect(() => {
    const stop = watchTeamAttention(() => void refresh(false));
    void refresh(false);
    return () => {
      ++latestRead.current;
      stop();
    };
  }, []);

  useEffect(() => {
    if (review && snapshot && review.targets.some(({ item }) => !stillPending(item, snapshot))) {
      setReview(undefined);
      setActionError('事项已更新，请核对后再提交。');
    }
  }, [snapshot, review]);

  useLayoutEffect(() => {
    if (!detail || review) return;
    // A live update can remove the open request. On a single pane, never
    // substitute another conversation under the user's reply/confirm button.
    if (activeId !== active?.id) {
      setDetail(false);
      if (!list.current?.clientWidth && !submitting && !returnFocus.current) {
        requestAnimationFrame(() => {
          const row = list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]');
          (row ?? search.current ?? dialogRef.current)?.focus();
        });
      }
      return;
    }
    if (!list.current?.clientWidth && !returnFocus.current) detailHeading.current?.focus({ preventScroll: true });
  }, [activeId, active?.id, detail, review, submitting, dialogRef]);

  useLayoutEffect(() => {
    if (discarding) {
      returnFocus.current = hasChoices ? 'clear' : 'result';
      if (hasChoices) keepButton.current?.focus();
      else setDiscarding(false);
      return;
    }
    if (review) {
      returnFocus.current = review.targets.length > 1 ? 'batch' : 'single';
      cancelReview.current?.focus();
      return;
    }
    if (submitting || !returnFocus.current) return;
    const origin = returnFocus.current;
    returnFocus.current = null;
    const target = reloadButton.current ?? (origin === 'batch' ? batchButton.current
      : origin === 'clear' ? clearButton.current
      : origin === 'single' ? singleButton.current
      : list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]'));
    if (target && !target.disabled && target.getClientRects().length) target.focus();
    else dialogRef.current?.focus({ preventScroll: true });
  }, [review, submitting, discarding, hasChoices, dialogRef]);

  useEffect(() => {
    // Do not switch away from a draft when another conversation needs attention.
    if (active && !grant && !filtered && active.id !== activeId) setActiveId(active.id);
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.id, detail, hasChoices, activeId, grant, filtered]);

  function reconcile(next: TeamAttentionSnapshot, completed?: Set<string>) {
    setReadError('');
    setInbox(prev => reconcileInbox(prev, next, completed));
  }

  function editDraft(draft: Draft) {
    if (request) setInbox(prev => editInboxDraft(prev, snapshot, request, draft));
  }

  async function refresh(manual = true) {
    // A change can arrive while the batch's last snapshot is still in transit.
    // Keep listening but defer reads until the write has finished.
    if (submission.current) {
      submission.current.refreshQueued = true;
      return;
    }
    const id = ++latestRead.current;
    if (manual) {
      setLoading(true);
      setActionError('');
      setReadError('');
      setInbox(prev => ({ ...prev, changed: false }));
    }
    try {
      const next = await window.piApi.teamAttention();
      if (id !== latestRead.current) return;
      reconcile(next);
      if (manual) onChanged();
    } catch (cause) { if (id === latestRead.current) setReadError(errorText(cause)); }
    finally { if (id === latestRead.current) setLoading(false); }
  }

  function clearChoices() {
    if (!discarding && Object.values(drafts).some(draft => draft.text?.trim() || draft.savedText)) {
      setDetail(false);
      setDiscarding(true);
      return;
    }
    returnFocus.current = 'result';
    setDiscarding(false);
    setInbox(prev => ({ ...prev, drafts: {}, changed: false }));
  }

  function submit(targets: Target[]) {
    if (busy || review) return;
    const grants = targets.filter((target): target is Grant =>
      target.choice.kind === 'permission' && target.choice.decision !== 'deny');
    if (!grants.length) return void execute(targets);
    setActionError('');
    setReview({ targets, grants, index: 0 });
  }

  function approve() {
    if (!review || busy) return;
    if (review.index + 1 < review.grants.length) {
      setReview({ ...review, index: review.index + 1 });
      return;
    }
    setReview(undefined);
    void execute(review.targets);
  }

  async function execute(targets: Target[]) {
    if (!targets.length || busy || submission.current) return;
    submission.current = { refreshQueued: false };
    const id = ++latestRead.current;
    const completed = new Set<string>();
    setSubmitting(true);
    setActionError('');
    try {
      const { snapshot: latest, stale, failure } = await submitAttentionBatch(targets, completed);
      if (id !== latestRead.current) return;
      // A retried board may already have a new failure with the same thread-based id.
      reconcile(latest, completed);
      if (failure) {
        const progress = completed.size ? `已确认提交 ${completed.size} 项。` : '';
        setActionError(progress + errorText(failure.cause));
      } else if (stale) {
        const prefix = completed.size ? `已提交 ${completed.size} 项，剩余事项有变化。` : '事项已更新，';
        setActionError(prefix + '请核对后再提交。');
      } else setDetail(false);
    } catch (cause) {
      if (id !== latestRead.current) return;
      // Keep the current detail in place during a batch. Only remove confirmed successes on failure.
      if (snapshot && completed.size) {
        reconcile({ ...snapshot, needsYou: decisions.filter(item => !completed.has(item.id)) });
      }
      const progress = completed.size ? `已提交 ${completed.size} 项，刷新收件箱失败。` : '';
      setActionError(progress + errorText(cause));
    } finally {
      const { refreshQueued } = submission.current;
      submission.current = null;
      if (id === latestRead.current) {
        returnFocus.current = 'result';
        setSubmitting(false);
        onChanged();
        if (refreshQueued) void refresh(false);
      }
    }
  }

  const close = () => { if (!submitting) void dismiss(onClose); };
  const open = () => {
    if (!active || busy) return;
    void dismiss(() => {
      onClose();
      if (active.kind === 'confirmation') {
        onOpenConfirmation?.(active.item);
        return;
      }
      const eventId = request && ['permission_request', 'escalation', 'plan_proposal'].includes(request.kind) ? request.id : undefined;
      onOpenBoard(active.item.workspace, active.item.threadId, !request ? 'diff' : 'chat', eventId);
    });
  };
  const back = () => {
    if (review) { setReview(undefined); return; }
    setDetail(false);
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus());
  };
  function escapeInbox() {
    if (submitting) return;
    if (discarding) setDiscarding(false);
    else if (review || (detail && active && !list.current?.clientWidth)) back();
    else if (query) setQuery('');
    else if (group !== 'all') setGroup('all');
    else close();
  }

  return <dialog className="needs-you-dialog native-dialog-motion modal-surface" data-dialog-size="lg" data-detail={!!review || (detail && !!active)}
    aria-label="收件箱" ref={dialogRef} onKeyDown={event => {
      onKeyDown(event);
      if (event.defaultPrevented || isComposingKey(event.nativeEvent) || event.target instanceof Element && event.target.closest('dialog') !== event.currentTarget) return;
      // Consecutive native cancel events can be non-cancelable. Keep Escape
      // in this dialog while stepping out of detail, search and category.
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!event.repeat) escapeInbox();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && search.current) {
        event.preventDefault();
        if (locked) return;
        setDetail(false);
        requestAnimationFrame(() => search.current?.select());
      }
    }}
    onCancel={event => {
      event.preventDefault();
      if (event.cancelable) escapeInbox();
      else onClose();
    }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <header className="dialog-frame-header">
      <button type="button" className="icon-button ny-back" aria-label="返回列表" onClick={back}><ArrowLeft /></button>
      <Inbox size={18} aria-hidden="true" /><h2>收件箱</h2>
      {total > 0 && <span className="ny-count" role="status">{filtered ? rows.length + ' / ' + total : total}</span>}
      <div className="dialog-tools">
        <button type="button" className="icon-button" aria-label="刷新收件箱" title="刷新收件箱" disabled={busy} onClick={() => refresh()}><RotateCw /></button>
        <button type="button" className="icon-button" aria-label="关闭收件箱" title="关闭收件箱" disabled={submitting} onClick={close}><X /></button>
      </div>
    </header>
    {error && <div role="alert" className="ny-error" data-empty={!total}><CircleAlert size={16} /><span>{error}</span>
      <button type="button" className="ny-link dialog-text-action" ref={reloadButton} disabled={busy} onClick={() => refresh()}>重新加载</button></div>}
    {!total && !snapshot && loading && <LoadingState variant="section">正在读取收件箱…</LoadingState>}
    {snapshot && !total && !error && <EmptyInbox running={snapshot.counts?.running ?? 0} />}
    {total > 0 && <div className="needs-you-body">
      <aside>
        <InboxList list={list} search={search} current={active?.id} rows={rows} group={group} showGroups={showGroups}
          query={query} drafts={drafts} locked={locked} onGroup={setGroup} onQuery={setQuery}
          onSelect={setActiveId} onOpen={openRow} onReset={resetFilters} />
        {hasChoices && (discarding ? <div className="ny-discard" role="group" aria-labelledby="inbox-discard">
          <p id="inbox-discard">清除全部选择和未提交的回复？</p>
          <div className="ny-batch dialog-frame-footer">
            <button type="button" ref={keepButton} className="secondary-button" onClick={() => setDiscarding(false)}>保留草稿</button>
            <button type="button" className="primary-button danger-button" onClickCapture={guardDecisionClick} onClick={clearChoices}>确认清除</button>
          </div>
        </div> : <div className="ny-batch dialog-frame-footer" role="group" aria-label="批量操作">
          {filtered
            ? <button type="button" className="secondary-button" disabled={busy || locked} onClick={resetFilters}>清除筛选</button>
            : <button type="button" ref={clearButton} className="secondary-button" disabled={busy || locked} onClick={clearChoices}>清除选择</button>}
          <button type="button" ref={batchButton} className="primary-button" disabled={busy || locked || !!batchHint}
            title={batchHint} onClick={() => submit(chosen)}>批量提交 {chosen.length}</button>
        </div>)}
      </aside>
      {review && grant ? <article className="needs-you-item" aria-label="核对授权">
        <GrantDetails {...review} />
        <footer className="needs-you-footer dialog-frame-footer">
          <button ref={cancelReview} type="button" className="ny-link secondary-button" onClick={() => setReview(undefined)}>返回待处理</button>
          <button type="button" className="spatial-primary-btn primary-button" disabled={busy}
            onClickCapture={guardDecisionClick} onClick={approve}>
            {review.index + 1 < review.grants.length ? '确认并核对下一项' :
              review.targets.length > 1 ? `确认并提交 ${review.targets.length} 项` : grant.choice.label}
          </button>
        </footer>
      </article> : active ? <article className="needs-you-item" key={active.id}
        onFocusCapture={() => { if (filtered && active.id !== activeId) setActiveId(active.id); }}>
        <InboxDetail row={active} draft={request && drafts[request.id]} heading={detailHeading} confirm={singleButton}
          busy={busy} submitting={submitting} update={editDraft} submit={target => submit([target])}
          open={active.kind === 'confirmation' && !onOpenConfirmation ? undefined : open} />
      </article> : <div className="ny-no-match">可按项目、成员或对话编号搜索</div>}
    </div>}
  </dialog>;
}
