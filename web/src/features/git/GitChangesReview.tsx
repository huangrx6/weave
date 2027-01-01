import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { useEffect, useMemo, useState } from 'react';
import { CircleCheck, GitCommitHorizontal, Minus, Plus, Search } from 'lucide-react';
import type { GitFile, GitReadResult, GitState, GitWorkspaceAction } from '../../types/git-types';
import { PathLabel } from '../../shared/files/PathLabel';
import { errorText } from '../../shared/lib/error-text';
import type { ActionConfirmOptions } from '../../shared/ui/ConfirmDialog';
import { DiffView } from '../../shared/ui/DiffView';
import { CommitFileCode, CommitFileLabel } from './GitCommitParts';
import { conflictSides, groupChanges, hasMarkers, type ReviewGroup } from './git-review';

type Props = {
  cwd: string; repository: string; state: GitState; busy: boolean;
  message: string; setMessage: (message: string) => void;
  editing: boolean; setEditing: (dirty: boolean) => void;
  confirm: (options: ActionConfirmOptions) => Promise<boolean>;
  onApply: (action: GitWorkspaceAction) => void;
};

const labels = { conflict: '冲突', worktree: '未暂存', index: '已暂存' };
const order: ReviewGroup[] = ['conflict', 'index', 'worktree'];

export function GitChangesReview(props: Props) {
  const { state, busy, editing, onApply, confirm, message, setMessage } = props;
  const [search, setSearch] = useState('');
  const [selection, select] = useState<{ group: ReviewGroup; path: string }>();
  const all = useMemo(() => groupChanges(state.files), [state]);
  const groups = useMemo(() => search.trim() ? groupChanges(state.files, search) : all, [search, state, all]);
  const selected = selection && groups[selection.group].find(f => f.path === selection.path);
  const active = selected ? selection.group : order.find(group => groups[group].length);
  const file = selected || (active && groups[active][0]);
  const count = all.index.length;
  const locked = editing || busy;
  const canCommit = (count || state.merging) && !all.conflict.length && !state.rebasing && message.trim() && !locked;
  async function continueRebase() {
    if (!state.rebaseHead || locked || all.conflict.length) return;
    if (await confirm({
      title: '继续变基？', kind: 'save', confirmLabel: '继续变基',
      description: '将使用当前暂存结果和原提交说明，继续应用剩余提交。如果再次遇到冲突，会在此暂停。',
    })) onApply({ kind: 'continueRebase', rebaseHead: state.rebaseHead, indexVersion: state.indexVersion });
  }

  async function commit() {
    if (!canCommit) return;
    const branch = state.branch || '分离的 HEAD';
    if (await confirm({
      title: state.merging ? '确认完成合并？' : '确认本地提交？', kind: 'save',
      description: '将全部 ' + count + ' 个已暂存文件提交到 ' + branch + '。' +
        (all.worktree.length ? '另有 ' + all.worktree.length + ' 项未暂存变更会保留在工作区。' : '') +
        '\n\n' + message.trim(),
      confirmLabel: '确认提交',
    })) onApply({ kind: 'commit', message: message.trim(), indexVersion: state.indexVersion, mergeHead: state.mergeHead });
  }

  // Merge/rebase controls and a pending commit message must remain reachable even with no files.
  if (!state.files.length && !message && !state.merging && !state.rebasing) {
    return <div className="git-review-empty git-review-clean" role="status">
      <CircleCheck aria-hidden />
      <strong>工作区干净</strong>
      <span>没有未提交的变更</span>
    </div>;
  }

  return <div className="git-review-body">
    <aside className="git-review-left">
      <label className="search-field git-review-filter"><Search size={14} />
        <input type="search" placeholder="筛选文件路径" aria-label="筛选文件路径" disabled={locked}
          value={search} onChange={e => setSearch(e.target.value)} />
      </label>
      <div className="git-review-files">
        {order.map(group => {
          const files = groups[group];
          if (!files.length) return null;
          const index = group === 'index';
          const action = index ? '取消暂存' : '暂存';
          const Icon = index ? Minus : Plus;
          const toggle = (rows: GitFile[]) => onApply({ kind: index ? 'unstage' : 'stage', paths: rows.map(f => f.path) });
          return <section key={group} aria-label={labels[group]}>
            <div className="git-review-group">
              {labels[group]} {files.length}
              {group !== 'conflict' && <button className="dialog-text-action" disabled={locked} onClick={() => toggle(files)}>
                {search.trim() ? action + '筛选结果' : '全部' + action}
              </button>}
            </div>
            {files.map(row => {
              const current = active === group && file === row;
              const code = index ? row.index : row.worktree;
              return <div key={row.path} className="git-review-row dialog-list-row" data-current={current}>
                <button className="git-review-file" title={row.previousPath ? row.previousPath + ' → ' + row.path : row.path}
                  aria-current={current || undefined} disabled={locked && !current}
                  onClick={() => select({ group, path: row.path })}>
                  {row.conflict ? <span className="git-commit-code">!</span> : <CommitFileCode code={code} />}
                  <CommitFileLabel path={row.path} />
                </button>
                {!row.conflict && <button className="icon-button" title={action} aria-label={action + ' ' + row.path}
                  disabled={locked} onClick={() => toggle([row])}><Icon /></button>}
              </div>;
            })}
          </section>;
        })}
        {!file && <div className="git-review-empty">{state.files.length ? '没有匹配的文件' : '没有变更'}</div>}
      </div>
      <div className="git-review-commit">
        {state.rebasing ? <button className="settings-save" onClick={continueRebase}
          disabled={locked || !state.rebaseHead || !!all.conflict.length}>继续变基</button> : <>
          <textarea aria-label="提交说明" placeholder={state.merging ? '填写合并说明' : '填写提交说明'}
            value={message} maxLength={32000} disabled={busy}
            onChange={e => setMessage(e.target.value)}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isComposingKey(e.nativeEvent)) {
                e.preventDefault();
                void commit();
              }
            }} />
          <button className="settings-save" disabled={!canCommit} onClick={commit}>
            <GitCommitHorizontal size={16} />{state.merging ? '提交合并' : '提交'}{count ? ' · ' + count : ''}
          </button>
        </>}
      </div>
    </aside>
    {active && file ? <ChangeDetail key={active + ':' + file.path} {...props} group={active} file={file} />
      : <div className="git-review-empty" role="status">
          {state.files.length ? '调整筛选条件以查看差异' : '当前没有可显示的文件差异'}
        </div>}
  </div>;
}

function ChangeDetail(props: Props & { group: ReviewGroup; file: GitFile }) {
  const { group, file, cwd, repository, state } = props;
  const [diff, setDiff] = useState<GitReadResult['diff']>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (group === 'conflict') return;
    let current = true;
    setDiff(undefined);
    setError('');
    window.piApi.gitWorkspaceRead(cwd, {
      kind: 'diff', repository, layer: group, path: file.path,
      ...(file.previousPath ? { previousPath: file.previousPath } : {}),
    }).then(data => { if (current) setDiff(data); })
      .catch(e => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [group, file, cwd, repository, state]);
  return <div className="git-commit-diff-stage">
    <div className="git-commit-diff-pathbar">
      <span>{labels[group]}</span>
      <PathLabel path={file.previousPath && group === 'index' ? file.previousPath + ' → ' + file.path : file.path} />
      {diff?.completeCounts && <span className="git-commit-diff-stats">
        <span className="is-add">+{diff.added}</span><span className="is-del">−{diff.removed}</span>
      </span>}
    </div>
    {group === 'conflict' ? <ConflictEditor {...props} /> : <div className="git-commit-diff-viewer">
      {error ? <div className="git-review-error" role="alert">{error}</div> : diff ? <DiffView file={diff} embedded responsive />
        : <div className="git-review-empty" role="status">正在读取差异…</div>}
    </div>}
  </div>;
}

function ConflictEditor({ file, cwd, repository, state, confirm, busy, onApply, editing, setEditing }: Props & { file: GitFile }) {
  const [original, setOriginal] = useState<string>();
  const [draft, setDraft] = useState('');
  const [loadError, setLoadError] = useState('');
  const [external, setExternal] = useState('');
  const sides = useMemo(() => conflictSides(original || ''), [original]);
  useEffect(() => {
    let current = true;
    setOriginal(undefined);
    setLoadError('');
    setExternal('');
    window.piApi.gitWorkspaceRead(cwd, { kind: 'preview', layer: 'worktree', side: 'after', path: file.path, repository })
      .then(data => {
        if (!current) return;
        if (data.kind !== 'text' || typeof data.text !== 'string' || data.truncated ||
            ['inode/symlink', 'application/x-gitlink'].includes(data.mimeType)) {
          setExternal('此文件无法在面板中完整编辑。');
        } else {
          setOriginal(data.text);
          setDraft(data.text);
        }
      }).catch(e => {
        if (!current) return;
        if (file.index === 'D' || file.worktree === 'D') setExternal('此文件涉及删除冲突。');
        else setLoadError(errorText(e));
      });
    return () => { current = false; };
  }, [file, cwd, repository, state]);
  function edit(value: string) {
    setEditing(value !== original);
    setDraft(value);
  }
  async function resolve() {
    if (!await confirm({
      title: '标记此文件已解决？', kind: 'save', confirmLabel: '确认并暂存',
      description: file.path + '\n' + (external
        ? '请确保已在外部处理冲突。将按文件当前内容或删除状态暂存。' : '将保存编辑结果并暂存该文件，其他文件保持不变。'),
    })) return;
    if (external) onApply({ kind: 'stage', paths: [file.path], markResolved: true });
    else if (original !== undefined) onApply({ kind: 'resolveConflict', path: file.path, mergeHead: state.mergeHead, expectedText: original, text: draft });
  }
  if (loadError) return <div className="git-review-error" role="alert">{loadError} 请刷新后重试。</div>;
  if (external) return <div className="git-review-empty">{external} 请在外部处理后再暂存。
    <button className="settings-outline" onClick={resolve} disabled={busy}>标记已解决</button>
  </div>;
  if (original === undefined) return <div className="git-review-empty">正在读取冲突文件…</div>;
  return <div className="git-conflict-review">
    <div className="dialog-row-actions">
      {sides && <>
        <span>共 {sides.count} 处冲突</span>
        <button disabled={busy || editing} onClick={() => edit(sides.ours)}>保留上方</button>
        <button disabled={busy || editing} onClick={() => edit(sides.theirs)}>保留下方</button>
      </>}
      <button disabled={busy || !editing} onClick={() => edit(original)}>还原草稿</button>
    </div>
    <textarea aria-label="冲突解决结果" value={draft} disabled={busy} spellCheck={false}
      onChange={e => edit(original.includes('\r\n') ? e.target.value.replace(/\n/g, '\r\n') : e.target.value)} />
    <span>{hasMarkers(draft) ? '可直接编辑并清除冲突标记。' : '请核对结果，保存后会暂存此文件。'}</span>
    <div className="dialog-frame-footer">
      <button className="settings-save" disabled={busy || hasMarkers(draft)} onClick={resolve}>保存并标记已解决</button>
    </div>
  </div>;
}
