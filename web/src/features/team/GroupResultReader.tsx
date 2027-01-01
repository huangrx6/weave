import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, FileCode2, MessageSquare, PencilLine, Quote, Trash2, Undo2, X } from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { MarkdownActions } from '../../shared/markdown/markdown-actions';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import type { TeamGroupMember, TeamGroupSnapshot, TeamThread, TeamThreadDetail } from '../../types/team';
import { MessageActions } from '../conversation/transcript/MessageActions';
import { ReplyMarkdown } from '../conversation/transcript/ReplyMarkdown';
import { canAcceptGroupResult, reviewResultText, type ResultDecision } from './group-review';
import type { ReviewNavigation } from './GroupReviewOverview';
import { useReportPosition, type ReportPosition } from './useReportPosition';
import { ReportOutline } from './ReportOutline';
import { hasReviewDraft, type RevisionDraft } from './useReviewSession';
import { useThreadMarkdown } from './ThreadMessages';
import { threadStudioLocation } from './thread-studio-location';

export function ResultFiles({ item, onSelect, member }: Pick<ReviewNavigation, 'onSelect'> & {
  item: TeamGroupMember; member?: TeamThread;
}) {
  if (!item.files.length) return null;
  return <ul className="group-result-files" aria-label="变更文件" data-scroll>
    {[...new Set(item.files)].map(path => <li key={path}>
      <button type="button" disabled={!member} title={path} onClick={() => onSelect(item.id, path)}>
        <FileCode2 size={13} aria-hidden />
        <span className="group-file-path" dir="rtl"><bdi dir="ltr">{path}</bdi></span>
      </button>
    </li>)}
  </ul>;
}

type Props = Pick<ReviewNavigation, 'onSelect' | 'onMember'> & {
  item: TeamGroupMember;
  member: TeamThread;
  snapshot: TeamGroupSnapshot;
  locked: boolean;
  deciding: boolean;
  reportVersion: number;
  onDecide: (detail: TeamThreadDetail, decision: ResultDecision) => Promise<boolean>;
  focused: boolean;
  positions: Map<string, ReportPosition>;
  draft?: RevisionDraft;
  setDraft: (next?: RevisionDraft) => void;
};

// The parent keys the reader by member. A delayed IPC reply must never replace
// the selected member's answer or supply a different member's approval action.
export function GroupResultReader({ item, member, snapshot, locked, deciding, reportVersion, onDecide,
  onMember, onSelect, draft, setDraft, focused, positions }: Props) {
  const body = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const rework = useRef<HTMLButtonElement>(null);
  const focusAfterToggle = useRef(false);
  const confirmation = useActionConfirmation();
  const [selection, setSelection] = useState<{ source: TeamThreadDetail; text: string }>();
  const [detail, setDetail] = useState<TeamThreadDetail>();
  const [failure, setFailure] = useState('');
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const { id, workspace, updatedAt } = member;
  const { threadId } = snapshot;
  useEffect(() => {
    let active = true;
    setLoading(true);
    setSelection(undefined);
    setFailure('');
    void window.piApi.teamThreadGet(id).then(next => {
      if (!active) return;
      if (!next || next.thread.id !== id || next.thread.workspace !== workspace || next.thread.parentThreadId !== threadId) {
        throw new Error('成员任务已变化，请刷新验收信息。');
      }
      setDetail(next);
    }).catch(cause => {
      if (!active) return;
      setDetail(undefined);
      setFailure(errorText(cause));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id, updatedAt, workspace, threadId, retry, reportVersion]);

  const thread = detail?.thread || member;
  const paper = useReportPosition(positions, id, thread.updatedAt, !!detail && !failure && !loading);
  const location = threadStudioLocation(thread, workspace, detail?.runtimeLocation);
  const markdown = useThreadMarkdown('cwd' in location ? location.cwd : '');
  const answer = useMemo(() => detail ? reviewResultText(detail) : '', [detail]);
  const criteria = thread.acceptanceCriteria?.trim();
  const accepted = thread.internalSubstate === 'accepted';
  const ready = thread.displayState === 'ready' && thread.verifyStatus !== 'running' && !accepted && snapshot.status !== 'merged';
  const actionable = detail && answer && canAcceptGroupResult(snapshot, item, thread);
  const editing = draft && !draft.collapsed && item.state === 'result' && ready;
  const saved = hasReviewDraft(draft);
  const changed = draft && draft.version !== thread.updatedAt;
  const quote = selection?.source === detail ? selection?.text : '';

  // Move focus only on an explicit toggle. Restoring another member's draft
  // must not pull focus away from the index, the pager or the report.
  useLayoutEffect(() => {
    if (!focusAfterToggle.current) return;
    focusAfterToggle.current = false;
    (editing ? editor.current : rework.current)?.focus({ preventScroll: true });
  }, [editing]);

  useEffect(() => {
    if (!actionable || draft || !detail || loading) return;
    const readSelection = () => {
      const range = window.getSelection();
      const text = range && !range.isCollapsed && body.current?.contains(range.anchorNode) &&
        body.current.contains(range.focusNode) ? range.toString().trim() : '';
      setSelection(text ? { source: detail, text } : undefined);
    };
    document.addEventListener('selectionchange', readSelection);
    return () => document.removeEventListener('selectionchange', readSelection);
  }, [actionable, draft, detail, loading]);

  function toggleDraft(next?: RevisionDraft) {
    focusAfterToggle.current = true;
    setDraft(next);
  }

  function collapseDraft() {
    toggleDraft(draft && saved ? { ...draft, collapsed: true } : undefined);
  }

  async function discardDraft() {
    if (await confirmation.confirm({
      title: '舍弃这份修改意见？', description: '将删除「' + item.title + '」的意见草稿及引用。',
      kind: 'discard', confirmLabel: '舍弃', cancelLabel: '继续编辑',
    })) toggleDraft();
  }

  async function sendFeedback() {
    if (!detail || !actionable || !draft || !draft.feedback.trim() || changed || locked || loading) return;
    const feedback = (draft.quote ? draft.quote.replace(/^/gm, '> ') + '\n\n' : '') + draft.feedback.trim();
    if (await onDecide(detail, { kind: 'return', feedback })) setDraft();
  }

  return <>
    {focused && !!answer && <ReportOutline paper={paper} />}
    <div ref={paper} className="group-paper" tabIndex={0} aria-label="成员报告" data-scroll>
      <h3>{item.title}</h3>
      {criteria && criteria !== item.title && <p className="group-standard"><strong>验收条件</strong>{criteria}</p>}
      <ResultFiles item={item} member={member} onSelect={onSelect} />
      {failure ? <div className="group-read-error" role="alert">
        <span>{failure}</span>
        <button type="button" className="group-link" onClick={() => setRetry(n => n + 1)}>重新读取</button>
      </div> : answer ? <div ref={body}>
        <MarkdownActions.Provider value={markdown}><ReplyMarkdown>{answer}</ReplyMarkdown></MarkdownActions.Provider>
      </div> : loading ? <LoadingState variant="row">正在读取结果…</LoadingState>
        : <p className="group-empty">{item.files.length ? '点击文件查看代码变更' : '暂无可显示的正文，请打开成员对话查看。'}</p>}
    </div>
    {editing ? <form className="group-feedback" aria-label="退回修改" onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
      event.preventDefault();
      if (!deciding) collapseDraft();
    }} onSubmit={event => { event.preventDefault(); void sendFeedback(); }}>
      {draft.quote && <div className="group-quote">
        <Quote size={13} aria-hidden /><blockquote data-scroll>{draft.quote}</blockquote>
        <button type="button" className="icon-button" aria-label="移除引用" disabled={locked}
          onClick={() => { setDraft({ ...draft, quote: '' }); editor.current?.focus(); }}><X aria-hidden /></button>
      </div>}
      <textarea ref={editor} aria-label="修改意见" rows={2} value={draft.feedback} readOnly={deciding}
        placeholder="写下希望成员修改的地方…" onChange={e => setDraft({ ...draft, feedback: e.target.value })} />
      <div className="group-reader-actions">
        {saved && <button type="button" className="icon-button group-discard" title="舍弃草稿" aria-label="舍弃草稿"
          disabled={deciding} onClick={() => void discardDraft()}><Trash2 aria-hidden /></button>}
        <button type="button" className="group-link" disabled={deciding} onClick={collapseDraft}>
          {saved ? <><ChevronDown size={14} aria-hidden />收起</> : '取消'}
        </button>
        {changed ? <button key="recheck" type="button" className="group-link group-recheck" disabled={locked || loading || !actionable}
          onClick={() => { setDraft({ ...draft, version: thread.updatedAt }); editor.current?.focus(); }}>
          报告已更新，确认已核对
        </button>
          : <button key="send" type="submit" className="primary-button" disabled={locked || loading || !actionable || !draft.feedback.trim()}>
            发送修改意见
          </button>}
      </div>
    </form> : <footer className="group-reader-actions">
      <MessageActions text={answer} label="复制结果">
        <button type="button" className="message-action" aria-label="打开成员对话" title="打开成员对话"
          onClick={() => onMember(id)}><MessageSquare aria-hidden /></button>
      </MessageActions>
      <button type="button" className="group-link" onClick={() => onSelect(id)}>
        {item.files.length ? '查看变更' : '查看详情'}<ChevronRight size={13} aria-hidden />
      </button>
      {ready && <button type="button" ref={rework} className="group-link group-rework" disabled={locked || loading || !!failure}
        onMouseDown={event => { if (quote) event.preventDefault(); }}
        onClick={() => {
          if (draft) { toggleDraft({ ...draft, collapsed: false }); return; }
          if (!actionable) { onSelect(id, undefined, true); return; }
          toggleDraft({ version: thread.updatedAt, quote: quote || '', feedback: '' });
          setSelection(undefined);
          window.getSelection()?.removeAllRanges();
        }}>{draft ? <><PencilLine size={14} aria-hidden />继续编辑</>
          : actionable && quote ? <><Quote size={14} aria-hidden />引用退回</> : <><Undo2 size={14} aria-hidden />退回修改</>}</button>}
      {actionable && !saved && <button type="button" className="primary-button" disabled={locked || loading}
        onClick={() => void onDecide(detail, { kind: 'accept' })}><Check size={14} aria-hidden />收下结果</button>}
      {accepted && <span className="group-accepted" role="status"><Check size={14} aria-hidden />已收下</span>}
    </footer>}
    {confirmation.dialog}
  </>;
}
