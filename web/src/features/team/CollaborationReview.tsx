import { ReplyMarkdown } from '../conversation/transcript/ReplyMarkdown';
import { MessageActions } from '../conversation/transcript/MessageActions';
import { ArrowLeft, CheckCheck, Layers, MessageSquare, RefreshCw, Sparkles, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import type { TeamThread, TeamThreadDetail, TeamThreadDiff, TeamThreadTab } from '../../types/team';
import { TeamThreadDiffView } from './TeamThreadDiffView';
import { MarkdownActions } from '../../shared/markdown/markdown-actions';
import { useThreadMarkdown } from './ThreadMessages';
import { threadStudioLocation } from './thread-studio-location';
import { canAcceptGroupResult, reviewResultText, revisionRequest, sameGroupResult } from './group-review';
import { checkGroupResult } from './useGroupReview';
import { summarizeThreadError } from './thread-error';
import { DISPLAY_STATE_LABEL, SUBSTATE_LABEL } from './team-display';

type Props = {
  members: TeamThread[];
  thread: TeamThread;
  file?: string;
  returnForChanges?: boolean;
  onSelect: (id: string) => void;
  onChanged: () => void;
  onOpenThread: (tab: TeamThreadTab) => void;
  onBack: () => void;
  onGroup: () => void;
};

type Review = { reviewId: string; verdict: string; summary: string; notesCount: number; revision: string };

export function CollaborationReview({ members, thread, file, returnForChanges, onSelect, onChanged, onOpenThread, onBack, onGroup }: Props) {
  const [diff, setDiff] = useState<TeamThreadDiff | null>(null);
  const [detail, setDetail] = useState<TeamThreadDetail>();
  const [canAccept, setCanAccept] = useState(false);
  const answer = useMemo(() => detail ? reviewResultText(detail) : '', [detail]);
  const member = detail?.thread || thread;
  const location = threadStudioLocation(member, thread.workspace, detail?.runtimeLocation);
  const markdown = useThreadMarkdown('cwd' in location ? location.cwd : '');
  const [selected, setSelected] = useState(file || '');
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState('');
  const [returning, setReturning] = useState(!!returnForChanges);
  const [feedback, setFeedback] = useState('');
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState('');
  const [groupUnavailable, setGroupUnavailable] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef(0);
  const confirmation = useActionConfirmation();
  const toast = useToast();
  const { id, workspace, parentThreadId, worktreeId } = thread;
  const settled = thread.displayState === 'settled';
  const ready = member.displayState === 'ready' && member.internalSubstate !== 'accepted' && !member.groupMerged;
  const reload = useCallback(async () => {
    const seq = ++request.current;
    setLoading(true);
    setFailure('');
    setGroupUnavailable(false);
    setCanAccept(false);
    try {
      const [next, result] = await Promise.all([
        worktreeId && !settled ? window.piApi.teamThreadDiff(id) : null,
        window.piApi.teamThreadGet(id),
      ]);
      if (seq !== request.current) return;
      if (!result || result.thread.id !== id || result.thread.workspace !== workspace ||
        result.thread.parentThreadId !== parentThreadId || result.thread.worktreeId !== worktreeId ||
        (next && (next.threadId !== id || next.worktreeId !== worktreeId))) {
        throw new Error('成员任务或工作树已变化，请刷新后重新查看。');
      }
      setDiff(next);
      setDetail(result);
      // Only text results can be accepted individually. Load the report first,
      // so inspecting the rest of the group never delays reading its answer.
      if (!worktreeId && result.thread.displayState === 'ready' && parentThreadId) {
        const group = await window.piApi.teamGroupInspect(parentThreadId).catch(() => null);
        if (seq !== request.current) return;
        const item = group?.members.find(m => m.id === id);
        if (group && item) setCanAccept(canAcceptGroupResult(group, item, result.thread));
        setGroupUnavailable(!group || !item);
      }
    } catch (cause) {
      if (seq === request.current) { setDiff(null); setDetail(undefined); setFailure(errorText(cause)); }
    } finally {
      if (seq === request.current) setLoading(false);
    }
  }, [id, worktreeId, settled, workspace, parentThreadId]);

  useEffect(() => {
    void reload();
    return () => { request.current++; };
  }, [reload, thread.updatedAt]);

  const revision = diff?.revision;
  const testing = member.verifyStatus === 'running';
  const current = revision && revision === member.verifySummary?.revision;
  const verified = current && member.verifyStatus === 'passed';
  const rejected = member.verifyStatus === 'failed';
  const locked = !!busy || loading || testing || !detail;
  const canInspect = !!revision && ready && !locked;
  const state = SUBSTATE_LABEL[member.internalSubstate] || DISPLAY_STATE_LABEL[member.displayState];
  const criteria = member.acceptanceCriteria?.trim() || member.description?.trim();
  const blocked = member.internalSubstate === 'failed' && member.lastError?.trim();
  const showDiff = diff && (diff.changed || diff.inspectionError);

  async function perform(action: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(action);
    setMessage('');
    try { await fn(); }
    catch (cause) { setMessage(errorText(cause)); }
    finally {
      onChanged();
      await reload();
      setBusy('');
    }
  }

  return <section className="collab-review" aria-label="成员详情" data-report={!showDiff || undefined}>
    <div className="collab-bar">
      <button type="button" className="icon-button" title="返回协作" aria-label="返回协作" onClick={onBack}><ArrowLeft /></button>
      <button type="button" className="group-link" title="整组验收" aria-label="整组验收" onClick={onGroup}><Layers size={14} /><span>整组验收</span></button>
      <Select label="选择验收线程" className="collab-inspect-select" value={id} disabled={!!busy}
        onChange={onSelect} options={members.map(m => ({ value: m.id, label: m.title,
          description: SUBSTATE_LABEL[m.internalSubstate] || DISPLAY_STATE_LABEL[m.displayState] }))} />
      <span className="collab-summary" role="status">{state}</span>
      <button type="button" className="icon-button" title="打开成员对话" aria-label="打开成员对话" onClick={() => onOpenThread('chat')}><MessageSquare /></button>
      <button type="button" className="icon-button" title="刷新验收信息" disabled={!!busy || loading}
        onClick={() => void reload()} aria-label="刷新验收信息"><RefreshCw /></button>
    </div>
    {showDiff && criteria && <div className="collab-requirement">
      <strong>验收条件</strong><span>{criteria}</span>
    </div>}
    {diff && showDiff ? <TeamThreadDiffView thread={member} diff={diff} loading={loading}
      selectedFilePath={selected} onSelectFilePath={setSelected} onRefreshDiff={reload}
      reviewResult={review && review.revision === revision ? review : null}
      onLocateReview={() => onOpenThread('chat')} onDismissReviewResult={() => setReview(undefined)}
      onSubmittedBatch={() => { onChanged(); onBack(); }} /> :
      <div className="collab-result group-paper" aria-label="成员报告" tabIndex={0} data-scroll>
        <h3>{member.title}</h3>
        {criteria && criteria !== member.title && <p className="group-standard"><strong>验收条件</strong>{criteria}</p>}
        {failure ? <div role="alert" className="group-read-error">
          <span>{failure}</span>
          <button type="button" className="group-link" onClick={() => void reload()}>重新读取</button>
        </div> : !detail ? <LoadingState variant="section">正在读取结果…</LoadingState>
          : blocked ? <p className="collab-warning" role="alert">{summarizeThreadError(blocked)}</p>
          : answer ? <MarkdownActions.Provider value={markdown}>
            <ReplyMarkdown>{answer}</ReplyMarkdown>
          </MarkdownActions.Provider>
          : <p className="group-empty">{member.displayState === 'running' ? '成员正在执行，完成后会在这里显示结果。' : '暂无可显示的正文，请打开成员对话查看。'}</p>}
        {detail && member.isolation === 'workspace' && ready && <p className="group-standard">改动已直接保存在共享工作区，没有独立分支可合入。</p>}
      </div>}
    <div className="collab-review-actions">
      {message && <div className="collab-warning" role="alert">{message}</div>}
      {groupUnavailable && !message && <div className="collab-warning" role="alert">未能核对整组验收状态，请刷新后再收下结果。</div>}
      {returning && ready && <>
        <span className="collab-verdict">{worktreeId ? '退回后需要重新集成并验收。' : '退回后，成员会根据意见重新提交结果。'}</span>
        <textarea aria-label="修改意见" placeholder="写下希望成员修改的地方…" autoFocus readOnly={!!busy}
          value={feedback} onChange={e => setFeedback(e.target.value)} />
      </>}
      {revision && <div className="collab-verdict" role="status">
        {testing || busy === 'verify' ? '正在验证' : verified ? '本项验证通过'
          : rejected ? current ? '本项验证失败' : '上次验证失败，请重新验证' : '代码将在整组验收时统一验证。'}
        {current && <details><summary>查看验证输出</summary><pre>{[member.verifySummary.command,
          member.verifySummary.stdout, member.verifySummary.stderr].filter(Boolean).join('\n') || '命令没有输出'}</pre></details>}
        {member.reviewVerdict && <span>上次 AI 初审 · {member.reviewVerdict === 'approved' ? '通过' : member.reviewVerdict === 'changes_requested' ? '需修改并重新初审' : '已批注'}</span>}
      </div>}
      <div className="collab-action-row">
        {!showDiff && answer && !returning && <MessageActions text={answer} label="复制结果" />}
        {ready && detail && <button type="button" className="secondary-button" disabled={locked}
          onClick={() => setReturning(value => !value)}><Undo2 size={14} />{returning ? '取消' : '退回修改'}</button>}
        {returning && ready && detail ? <button type="button" className="primary-button" disabled={!feedback.trim() || locked}
          onClick={() => void perform('return', async () => {
            if (answer && !worktreeId) {
              const seq = request.current;
              const latest = await window.piApi.teamThreadGet(id);
              if (seq !== request.current || !latest || !sameGroupResult(detail, latest) ||
                latest.thread.displayState !== 'ready' || latest.thread.verifyStatus === 'running') {
                throw new Error('成员结果已变化，请核对后再发送修改意见。');
              }
            }
            await window.piApi.teamThreadSend(id, revisionRequest(feedback));
            setReturning(false);
            setFeedback('');
            toast.success('已退回「' + thread.title + '」');
          })}>发送修改意见</button> : revision && <>
          {rejected && <button type="button" className="secondary-button" disabled={!canInspect}
            onClick={() => void perform('verify', async () => {
              const result = await window.piApi.teamThreadVerify(id, { expectedRevision: revision });
              if (!result.ok) setMessage(result.summary.stderr || '验证失败，请查看命令输出。');
            })}><CheckCheck size={14} />重试本项验证</button>}
          <button type="button" className="secondary-button" disabled={!canInspect}
            onClick={() => void perform('review', async () => {
              const result = await window.piApi.teamThreadReview(id);
              setReview({ ...result, revision });
            })}><Sparkles size={14} />{busy === 'review' ? '初审中…' : '初审此项'}</button>
        </>}
        {!returning && canAccept && detail && answer && <button type="button" className="primary-button"
          disabled={locked} onClick={() => void perform('archive', async () => {
            const seq = request.current;
            if (await confirmation.confirm({ title: '确认收下此项结果？', description: '将标记为已收下，不会创建 Git 提交。', confirmLabel: '确认收下', kind: 'save' })) {
              await checkGroupResult(parentThreadId, detail);
              if (seq !== request.current) throw new Error('成员结果已更新，请重新核对。');
              await window.piApi.teamThreadArchive(id, { acceptResult: true });
            }
          })}>收下结果</button>}
      </div>
    </div>
    {confirmation.dialog}
  </section>;
}
