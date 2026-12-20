import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, CircleAlert,
  FileDiff, Inbox, ListChecks, MessageCircle, PauseCircle, RotateCw, Search, ShieldCheck, X,
} from 'lucide-react';
import type { TeamAttentionNeedsYouItem as Request, TeamAttentionReadyItem as Review,
  TeamAttentionSnapshot, TeamDecisionOptionDiagram, TeamPermissionDecision, TeamPlanNode } from '../../types/team';
import { Markdown } from '../../shared/markdown/Markdown';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { errorText } from '../../shared/lib/error-text';
import { attentionChoices, attentionLabels, submitAttentionChoice, type AttentionChoice } from './attention-actions';
import { formatRelativeTime, workspaceLabel } from './team-display';
import { summarizeBoardError } from './thread-error';
import './styles/needs-you-modal.css';

type NeedsYouModalProps = {
  onClose: () => void;
  onOpenBoard: (cwd: string, threadId: string, tab?: 'board' | 'chat' | 'diff') => void;
  onChanged: () => void;
};

const icons = {
  permission_request: ShieldCheck, plan_proposal: ListChecks, escalation: MessageCircle,
  failed: CircleAlert, relay_cap: PauseCircle, interrupted: PauseCircle, review: FileDiff,
};

const permissionHints: Record<TeamPermissionDecision, string> = {
  allow_once: '只放行当前操作',
  allow_turn: '本轮结束后重新询问',
  allow_always: '将此画板切换为全自动模式',
  deny: '阻止当前操作',
};

function permissionFields({ payload }: Request) {
  return [
    ['工具', payload.toolName],
    ['命令', payload.command],
    ['路径', payload.path],
  ].filter((pair): pair is [string, string] => typeof pair[1] === 'string' && !!pair[1]);
}

function unchanged(item: Request, next: TeamAttentionSnapshot) {
  return next.needsYou.some(candidate => candidate.id === item.id && candidate.kind === item.kind
    && candidate.createdAt === item.createdAt && candidate.content === item.content && candidate.threadId === item.threadId
    && candidate.workspace === item.workspace && JSON.stringify(candidate.payload) === JSON.stringify(item.payload));
}

function rowFor(item: Request | Review) {
  const request = 'threadTitle' in item;
  return {
    item, id: request ? 'request:' + item.id : 'review:' + item.threadId,
    kind: request ? item.kind : 'review' as const,
    label: request ? attentionLabels[item.kind] : '代码审阅',
    title: request ? item.threadTitle : item.title,
    seq: request ? item.threadSeqNo : item.seqNo,
    time: request ? item.createdAt : item.updatedAt,
    project: workspaceLabel(item.workspace),
  };
}

type Draft = { choice?: AttentionChoice; text?: string };
type Target = { item: Request; choice: AttentionChoice };

function RequestDetails({ item, draft, disabled, update }: {
  item: Request; draft?: Draft; disabled: boolean; update: (draft: Draft) => void;
}) {
  const [diagrams, setDiagrams] = useState<TeamDecisionOptionDiagram[]>([]);
  const [failed, setFailed] = useState(false);
  const [seed, setSeed] = useState(0);
  const [showRaw, setShowRaw] = useState(false);
  const options = attentionChoices(item);
  const permissions = item.kind === 'permission_request' ? permissionFields(item) : [];
  const steps = item.kind === 'plan_proposal' && Array.isArray(item.payload.nodes) ? item.payload.nodes as TeamPlanNode[] : [];
  const summary = item.kind === 'failed' ? summarizeBoardError(item.content) : '';

  useEffect(() => {
    if (item.kind !== 'escalation') return;
    let current = true;
    setFailed(false);
    void window.piApi.teamDrawDecisionMicroDiagrams({
      question: item.content || item.threadTitle,
      options: attentionChoices(item).map(o => o.label), seed,
    }).then(res => { if (current) setDiagrams(res.diagrams); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [item, seed]);

  return <>
    {item.kind === 'failed' ? <>
      <p>{summary}</p>
      {item.content.trim() && item.content.trim() !== summary.trim() &&
        <button type="button" className="ny-link" aria-expanded={showRaw} onClick={() => setShowRaw(!showRaw)}>
          {showRaw ? '收起原始错误' : '查看原始错误'}<ChevronDown size={13} />
        </button>}
      {showRaw && <pre>{item.content}</pre>}
    </> : item.content && <Markdown codeChrome>{item.content}</Markdown>}
    {permissions.length > 0 && <dl className="ny-operation">
      {permissions.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
    </dl>}
    {item.kind === 'permission_request' && item.payload.canAllowOnce === false &&
      <p>此引擎不支持单次授权，请在引擎中确认。</p>}
    {steps.length > 0 && <section>
      <h4>计划步骤 · {steps.length}</h4>
      <ol>{steps.map((node, index) => <li key={node.key || index}>
        <strong>{node.title}</strong>{node.description && <p>{node.description}</p>}
      </li>)}</ol>
    </section>}
    {options.length > 0 && <section>
      <h4>{item.kind === 'permission_request' ? '授权范围' : item.kind === 'escalation' ? '选择回复' : '处理方式'}</h4>
      {failed && <button type="button" className="ny-link" onClick={() => setSeed(seed + 1)}>重新加载示意图</button>}
      <div className="ny-options" data-permission={item.kind === 'permission_request'} role="group" aria-label={attentionLabels[item.kind]}>
        {options.map(choice => {
          const active = !draft?.text && draft?.choice?.label === choice.label;
          const diagram = diagrams.find(d => d.option === choice.label);
          return <button key={choice.label} type="button" disabled={disabled} aria-pressed={active}
            aria-label={choice.label} aria-describedby={choice.kind === 'permission' ? 'ny-' + choice.decision : undefined}
            onClick={() => update(active ? {} : { choice })}>
            <span>{choice.label}
              {choice.kind === 'permission' && <small id={'ny-' + choice.decision}>{permissionHints[choice.decision]}</small>}
              {diagram && <small>{diagram.nodes.map((node, i) =>
                <span key={node.id}>{i > 0 && <ArrowRight size={11} />}{node.label}</span>)}</small>}
            </span>
            {active && <Check aria-hidden="true" size={15} />}
          </button>;
        })}
      </div>
    </section>}
    {item.kind === 'escalation' && <textarea rows={2} aria-label="自定义回复" disabled={disabled}
      placeholder="或输入自己的回复…" value={draft?.text ?? ''}
      onChange={e => {
        const text = e.target.value;
        update({ text, choice: text.trim() ? { kind: 'reply', label: text.trim() } : undefined });
      }} />}
  </>;
}

function ReviewDetails({ item }: { item: Review }) {
  const verification = { running: '验证中', passed: '验证通过', failed: '验证失败', none: '尚未验证' };
  return <>
    <div className="ny-stats">
      <strong>{item.changedFiles} 个文件有改动</strong>
      <span className="spatial-diff-add">+{item.addedLines}</span>
      <span className="spatial-diff-del">−{item.removedLines}</span>
    </div>
    {item.branchName && <pre>{item.branchName}</pre>}
    <p>{verification[item.verifyStatus]}{item.reviewVerdict && ' · ' + item.reviewVerdict}</p>
  </>;
}

function EmptyInbox({ running }: { running: number }) {
  return <div className="ny-empty" role="status">
    <div><h3>暂无待处理事项</h3>
      {running > 0 && <p>{running} 个画板正在运行</p>}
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

export function NeedsYouModal({ onClose, onOpenBoard, onChanged }: NeedsYouModalProps) {
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const confirmation = useActionConfirmation();
  const [snapshot, setSnapshot] = useState<TeamAttentionSnapshot | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [activeId, setActiveId] = useState('');
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const busy = loading || submitting;
  const decisions = snapshot?.needsYou ?? [];
  const ready = snapshot?.readyForReview ?? [];
  const total = decisions.length + ready.length;
  const chosen = decisions.flatMap(item => {
    const choice = drafts[item.id]?.choice;
    return choice ? [{ item, choice }] : [];
  });
  const term = query.trim().toLowerCase();
  const hasChoices = chosen.length > 0;
  const batchHint = term ? '清空搜索后可批量提交' : chosen.length < 2 ? '选择至少两项后可批量提交' : undefined;
  const rows = [...decisions, ...ready].map(rowFor).filter(row =>
    [row.title, row.project, row.label, '#' + row.seq].some(value => value.toLowerCase().includes(term)));
  const active = rows.find(row => row.id === activeId) ?? rows[0];
  const DetailIcon = active && icons[active.kind];
  const request = active && 'threadTitle' in active.item ? active.item : undefined;
  const selected = request && drafts[request.id]?.choice;

  useEffect(() => {
    let current = true;
    void window.piApi.teamAttention().then(next => { if (current) setSnapshot(next); })
      .catch(cause => { if (current) setError(errorText(cause)); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active?.id, detail, hasChoices]);

  function reconcile(next: TeamAttentionSnapshot, completed?: Set<string>) {
    setDrafts(prev => Object.fromEntries(decisions.filter(item => prev[item.id] && !completed?.has(item.id) && unchanged(item, next))
      .map(item => [item.id, prev[item.id]])));
    setSnapshot(next);
  }

  async function refresh() {
    setLoading(true);
    setError('');
    try {
      reconcile(await window.piApi.teamAttention());
      onChanged();
    } catch (cause) { setError(errorText(cause)); }
    finally { setLoading(false); }
  }

  async function clearChoices() {
    if (Object.values(drafts).some(draft => draft.text?.trim()) && !await confirmation.confirm({
      title: '清除选择和回复？', description: '尚未提交的自定义回复也会被清除。', kind: 'discard', confirmLabel: '清除',
    })) return;
    setDrafts({});
  }

  async function execute(targets: Target[]) {
    if (!targets.length || busy) return;
    const completed = new Set<string>();
    setSubmitting(true);
    setError('');
    try {
      for (const { item, choice } of targets) {
        if (choice.kind !== 'permission' || choice.decision === 'deny') continue;
        if (!await confirmation.confirm({
          title: `授权给「${item.threadTitle}」？`,
          description: [item.content, ...permissionFields(item).map(pair => pair.join('  ')),
            `${choice.label} · ${permissionHints[choice.decision]}`].filter(Boolean).join('\n'),
          kind: 'risk', confirmLabel: choice.label, cancelLabel: '返回待处理',
        })) return;
      }
      const latest = await window.piApi.teamAttention();
      if (targets.some(target => !unchanged(target.item, latest))) {
        reconcile(latest);
        setError('事项已更新，请核对后再提交。');
        return;
      }
      for (const { item, choice } of targets) {
        await submitAttentionChoice(item, choice);
        completed.add(item.id);
      }
      // A retried board may already have a new failure with the same thread-based id.
      reconcile(await window.piApi.teamAttention(), completed);
      setDetail(false);
    } catch (cause) {
      // Keep the current detail in place during a batch. Only remove confirmed successes on failure.
      if (snapshot && completed.size) {
        reconcile({ ...snapshot, needsYou: decisions.filter(item => !completed.has(item.id)) });
      }
      setError(errorText(cause));
    } finally { setSubmitting(false); onChanged(); }
  }

  const close = () => { if (!submitting) void dismiss(onClose); };
  const open = () => {
    if (!active || busy) return;
    void dismiss(() => {
      onClose();
      onOpenBoard(active.item.workspace, active.item.threadId, !request ? 'diff' : request.kind === 'plan_proposal' ? 'board' : 'chat');
    });
  };
  const back = () => {
    setDetail(false);
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus());
  };

  return <dialog className="needs-you-dialog native-dialog-motion" data-detail={detail && !!active}
    aria-label="收件箱" ref={dialogRef} onKeyDown={event => {
      onKeyDown(event);
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.target instanceof Element && event.target.closest('dialog') !== event.currentTarget) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && search.current) {
        event.preventDefault();
        setDetail(false);
        requestAnimationFrame(() => search.current?.select());
      }
    }}
    onCancel={event => {
      event.preventDefault();
      if (detail && active && !list.current?.clientWidth) back();
      else if (query) setQuery('');
      else close();
    }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <header>
      <button type="button" className="icon-button ny-back" aria-label="返回列表" onClick={back}><ArrowLeft /></button>
      <Inbox size={18} aria-hidden="true" /><h2>收件箱</h2>
      {total > 0 && <span className="ny-count">{total}</span>}
      <div className="dialog-tools">
        <button type="button" className="icon-button" aria-label="刷新收件箱" title="刷新收件箱" disabled={busy} onClick={refresh}><RotateCw /></button>
        <button type="button" className="icon-button" aria-label="关闭收件箱" title="关闭收件箱" disabled={submitting} onClick={close}><X /></button>
      </div>
    </header>
    {error && <div role="alert" className="ny-error" data-empty={!total}><CircleAlert size={16} /><span>{error}</span>
      <button type="button" className="ny-link" disabled={busy} onClick={refresh}>重新加载</button></div>}
    {!snapshot && loading && <LoadingState variant="section">正在读取收件箱…</LoadingState>}
    {snapshot && !total && !error && <EmptyInbox running={snapshot.counts?.running ?? 0} />}
    {total > 0 && <div className="needs-you-body">
      <aside>
        <div className="ny-search"><Search size={14} />
          <input ref={search} value={query} disabled={submitting} aria-label="搜索收件箱" placeholder="搜索事项或项目"
            onChange={e => setQuery(e.target.value)} />
          {query && <button type="button" className="icon-button" aria-label="清除搜索" onClick={() => { setQuery(''); search.current?.focus(); }}><X /></button>}
        </div>
        <div className="ny-list" ref={list} onKeyDown={event => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || submitting) return;
          event.preventDefault();
          const i = rows.indexOf(active);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : i + (event.key === 'ArrowDown' ? 1 : -1);
          if (!rows[next]) return;
          setActiveId(rows[next].id);
          list.current?.querySelectorAll('button')[next]?.focus();
        }}>
          {rows.map(row => {
            const checked = 'threadTitle' in row.item && !!drafts[row.item.id]?.choice;
            return <button key={row.id} type="button" className="ny-row" data-kind={row.kind}
              aria-current={row.id === active?.id} disabled={submitting}
              onClick={() => { setActiveId(row.id); setDetail(true); }}>
              <strong title={row.title}>{row.title}</strong>
              {checked && <span className="ny-chosen">已选</span>}
              <small><span>{row.label}</span> · {row.project}</small>
              <time>{formatRelativeTime(row.time)}</time>
            </button>;
          })}
          {!rows.length && <p role="status">没有匹配的事项</p>}
        </div>
        {hasChoices && <div className="ny-batch" role="group" aria-label="批量操作">
          <button type="button" className="spatial-secondary-btn" disabled={busy} onClick={clearChoices}>清除选择</button>
          <button type="button" className="spatial-secondary-btn is-accent" disabled={busy || !!batchHint}
            title={batchHint} onClick={() => execute(chosen)}>批量提交 {chosen.length}</button>
        </div>}
      </aside>
      {active ? <article className="needs-you-item">
        <div className="ny-scroll" key={active.id}>
          <div className="ny-heading">
            <span className="ny-symbol" data-kind={active.kind}><DetailIcon aria-hidden="true" /></span>
            <div>
              <h3>{active.title}</h3>
              <div className="ny-meta" title={active.item.workspace}>
                <span>{active.label}</span>
                {active.item.botName && <span>{active.item.botName}</span>}
                <span>{active.project} #{active.seq}</span>
              </div>
            </div>
          </div>
          {'threadTitle' in active.item
            ? <RequestDetails item={active.item} draft={drafts[active.item.id]} disabled={busy}
              update={draft => setDrafts(prev => ({ ...prev, [request!.id]: draft }))} />
            : <ReviewDetails item={active.item} />}
        </div>
        <footer className="needs-you-footer">
          {request && request.kind !== 'plan_proposal' ? <>
            <button type="button" className="ny-link" disabled={busy} onClick={open}>打开画板<ArrowUpRight size={14} /></button>
            <button type="button" className="spatial-primary-btn" disabled={busy || !selected}
              onClick={() => selected && execute([{ item: request, choice: selected }])}>
              {submitting ? '提交中…' : request.kind === 'escalation' ? '回复并继续' : request.kind === 'permission_request' ? '确认决定' : '确认执行'}
            </button>
          </> :
            <button type="button" className="spatial-primary-btn" disabled={busy} onClick={open}>{request ? '审阅计划' : '查看改动'}<ArrowUpRight /></button>}
        </footer>
      </article> : <div className="ny-no-match"><button type="button" className="ny-link" onClick={() => setQuery('')}>显示全部事项</button></div>}
    </div>}
    {confirmation.dialog}
  </dialog>;
}
