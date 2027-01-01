import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownToLine, ArrowUpFromLine, FileDiff, RefreshCw, X } from 'lucide-react';
import { BranchIcon } from '../../shared/ui/studio-icons';
import { errorText } from '../../shared/lib/error-text';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import type { GitRepository, GitState, GitWorkspaceAction, GitWorkspacePage } from '../../types/git-types';
import { GitChangesReview } from './GitChangesReview';
import { GitSyncReview } from './GitSyncReview';
import { gitChangedEvent } from './useWorkspaceRepositories';
import '../../shared/styles/detail-dialog.css';
import './styles/git-review.css';

const pages = [
  { key: 'changes', label: '变更', Icon: FileDiff },
  { key: 'pull', label: '拉取', Icon: ArrowDownToLine },
  { key: 'push', label: '推送', Icon: ArrowUpFromLine },
] as const;

const success = {
  stage: '已暂存', unstage: '已取消暂存', commit: '已提交到本地',
  resolveConflict: '已保存并暂存解决结果', abortMerge: '已中止合并', abortRebase: '已中止变基', continueRebase: '已继续变基',
  push: '推送完成', pull: '拉取完成',
};

export default function GitWorkspaceDialog({ cwd, repository, page: initialPage, onClose }: {
  cwd: string; repository?: GitRepository; page: GitWorkspacePage; onClose: () => void;
}) {
  const { dialogRef, onKeyDown, dismiss } = useModalDialog();
  const { confirm, dialog } = useActionConfirmation('git-review-confirm');
  const [page, setPage] = useState(initialPage);
  const [state, setState] = useState<GitState>();
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(true);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const version = useRef(0);
  const id = repository?.id;

  async function refresh() {
    const request = ++version.current;
    setBusy(true);
    try {
      if (!id) throw new Error('当前项目没有可用的 Git 仓库。');
      const result = await window.piApi.gitWorkspaceRead(cwd, { kind: 'state', repository: id });
      if (request !== version.current) return;
      setRevision(request);
      setState(result);
      if (result.merging || result.rebasing || result.files.some(f => f.conflict)) setPage('changes');
    } catch (e) {
      if (request !== version.current) return;
      setState(undefined);
      setError(errorText(e));
    } finally {
      if (request === version.current) setBusy(false);
    }
  }

  useEffect(() => {
    void refresh();
    return () => { version.current++; };
  }, [cwd, id]);

  async function close() {
    if (writing) return;
    if ((editing || message.trim()) && !await confirm({
      title: '放弃未保存的草稿？', kind: 'discard', tone: 'danger', confirmLabel: '放弃草稿',
      description: '关闭将清除尚未保存的冲突编辑和提交说明。已暂存的变更会保留。',
    })) return;
    void dismiss(onClose);
  }

  async function reload() {
    if (editing && !await confirm({
      title: '重新读取冲突文件？', kind: 'discard', tone: 'danger', confirmLabel: '放弃编辑并刷新',
      description: '未保存的冲突编辑会丢失。提交说明和已暂存的内容会保留。',
    })) return;
    setEditing(false);
    setError('');
    setNotice('');
    await refresh();
  }

  async function apply(action: GitWorkspaceAction) {
    if (!state || !id || busy) return;
    setBusy(true);
    setWriting(true);
    let completed = false;
    setError('');
    setNotice('');
    try {
      await window.piApi.gitCheckout(cwd, { ...action, head: state.head, branch: state.branch, repository: id });
      if (action.kind === 'commit' || action.kind === 'abortMerge' || action.kind === 'abortRebase') setMessage('');
      setEditing(false);
      completed = true;
      if (action.kind === 'pull' || action.kind === 'push') setPage('changes');
    } catch (e) {
      setError(errorText(e));
      if (editing || action.kind === 'resolveConflict') {
        setBusy(false);
        setWriting(false);
        return;
      }
    }
    window.dispatchEvent(new CustomEvent(gitChangedEvent, { detail: { cwd, repository: id } }));
    await refresh();
    setWriting(false);
    if (completed) setNotice(success[action.kind]);
  }

  const conflicts = state?.files.filter(file => file.conflict).length || 0;
  const inProgress = state?.merging || state?.rebasing || conflicts > 0;
  const operation = state?.rebasing ? '变基' : '合并';
  async function abort() {
    if (!state || !(await confirm({
      title: '中止' + operation + '？', tone: 'danger', kind: 'discard', confirmLabel: '中止' + operation,
      description: 'Git 将尝试恢复操作前的工作区。此次冲突处理中的修改和暂存结果可能丢失。',
    }))) return;
    void apply(state.rebasing ? { kind: 'abortRebase' } : { kind: 'abortMerge', mergeHead: state.mergeHead });
  }
  return createPortal(<>
    <dialog ref={dialogRef} className="detail-overlay native-dialog-motion" aria-label="Git 工作区"
      onKeyDown={onKeyDown} onCancel={e => { e.preventDefault(); void close(); }}
      onMouseDown={e => { if (e.target === e.currentTarget) void close(); }}>
      <div className="detail-dialog git-review" data-dialog-size="xl" data-page={page}>
        <header className="detail-header">
          <div className="detail-heading"><h2 title={repository?.root}>{repository?.name || 'Git 工作区'}</h2>
            {state && <span className="git-review-branch" title={state.branch || state.head}><BranchIcon size={14} />{state.branch || state.head.slice(0, 8)}</span>}
          </div>
          <button className="icon-button" aria-label="刷新 Git 状态" disabled={busy}
            onClick={reload}><RefreshCw className={busy ? 'spin' : ''} /></button>
          <button className="icon-button" aria-label="关闭 Git 工作区" disabled={writing} onClick={close}><X /></button>
        </header>
        <div className="git-review-pages">
          {pages.map(({ key, label, Icon }) => <button key={key} aria-pressed={page === key}
            disabled={busy || (key !== 'changes' && inProgress)}
            onClick={() => { setPage(key); setError(''); setNotice(''); }}>
            <Icon size={15} />{label}{key === 'changes' && state && <span>{state.files.length}</span>}
          </button>)}
          {notice && <span role="status">{notice}</span>}
        </div>
        {error && <div className="git-review-error" role="alert">{error}</div>}
        {inProgress && <div className="git-review-warning">
          <span>{state?.merging || state?.rebasing ? operation + '中 · ' : ''}
            {conflicts ? conflicts + ' 个文件需要解决冲突' : state?.rebasing
              ? state.rebaseHead ? '检查暂存结果，确认后继续变基。' : '请在终端检查当前变基进度。' : '冲突已解决，检查暂存内容后提交合并。'}</span>
          {(state?.merging || state?.rebasing) && <button className="settings-outline" disabled={busy}
            onClick={abort}>中止{operation}</button>}
        </div>}
        {state && id ? page === 'changes' ?
          <GitChangesReview cwd={cwd} repository={id} state={state} busy={busy} onApply={apply} editing={editing}
            setEditing={setEditing} message={message} setMessage={setMessage} confirm={confirm} />
          : <GitSyncReview key={page + revision} cwd={cwd} repository={id} state={state} operation={page}
            busy={busy} onApply={apply} />
          : busy && <div className="git-review-empty" role="status">正在读取工作区…</div>}
      </div>
    </dialog>
    {dialog}
  </>, document.body);
}
