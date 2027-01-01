import { useEffect, useState } from 'react';
import { ArrowRight, GitCommitHorizontal } from 'lucide-react';
import type { GitReadResult, GitState, GitSyncKind, GitSyncPreview, GitWorkspaceAction } from '../../types/git-types';
import { errorText } from '../../shared/lib/error-text';
import { Select } from '../../shared/ui/Select';
import { syncBlock } from './git-review';

type Props = {
  cwd: string;
  repository: string;
  state: GitState;
  operation: GitSyncKind;
  busy: boolean;
  onApply: (action: GitWorkspaceAction) => void;
};

export function GitSyncReview(props: Props) {
  const { state, busy } = props;
  const [remote, setRemote] = useState(() => [state.upstreamRemote, 'origin'].find(r => state.remotes.includes(r)) || state.remotes[0]);
  if (!remote || !state.branch) return <div className="git-review-empty">
    {!remote ? '尚未配置远程仓库。请先添加远程地址，再刷新。' : '当前处于分离头指针状态。请先切换到本地分支。'}
  </div>;
  return <section className="git-sync-review">
    <div className="git-sync-options">远程仓库
      <Select label="远程仓库" value={remote} onChange={setRemote} disabled={busy}
        options={state.remotes.map(value => ({ value, label: value }))} />
    </div>
    <RemoteReview key={remote} {...props} remote={remote} />
  </section>;
}

function RemoteReview({ remote, operation, cwd, repository, state, busy, onApply }: Props & { remote: string }) {
  const pull = operation === 'pull';
  const [target, setTarget] = useState('');
  const [config, setConfig] = useState<{ pushUrls: string[]; version: string }>();
  const urls = config?.pushUrls || [];
  const [preview, setPreview] = useState<GitSyncPreview>();
  const [failure, setFailure] = useState('');
  const targetIndex = target ? Number(target) : undefined;
  useEffect(() => {
    let current = true;
    async function load() {
      if (!pull && !config) {
        const info = await window.piApi.gitWorkspaceRead(cwd, { kind: 'remoteInfo', repository, remote });
        if (current) setConfig(info);
        return;
      }
      if (config && config.pushUrls.length > 1 && targetIndex === undefined) return;
      const result = await window.piApi.gitWorkspaceRead(cwd, {
        kind: 'syncPreview', repository, operation, remote, targetIndex, remoteVersion: config?.version,
      });
      if (result.head !== state.head || result.branch !== state.branch) throw new Error('本地分支已变化，请刷新。');
      if (current) setPreview(result);
    }
    load().catch(e => { if (current) setFailure(errorText(e)); });
    return () => { current = false; };
  }, [cwd, repository, operation, remote, targetIndex, state, pull, config]);
  const label = pull ? '拉取' : '推送';
  const remoteRef = remote + '/' + preview?.target;
  const [source, destination] = pull ? [remoteRef, state.branch] : [state.branch, remoteRef];
  const block = preview && syncBlock(preview);
  const count = preview ? (pull ? preview.incoming : preview.outgoing) : 0;
  return <>
    {urls.length > 1 && <div className="git-sync-options">目标地址
      <Select label="目标地址" value={target} placeholder="选择本次推送地址" disabled={busy}
        onChange={value => { if (value !== target) { setFailure(''); setPreview(undefined); setTarget(value); } }}
        options={urls.map((url, i) => ({ value: String(i), label: (i + 1) + ' · ' + url }))} />
    </div>}
    {failure ? <div className="git-review-error" role="alert">{failure}</div> : preview ? <>
      <div className="git-sync-summary">
        <div className="git-sync-direction">
          <bdi title={source}>{source}</bdi><ArrowRight aria-hidden size={16} /><bdi title={destination}>{destination}</bdi>
        </div>
        <div className="git-sync-address" title={preview.address}>{preview.address}</div>
        <div className="git-sync-counts">待拉取 {preview.incoming}　待推送 {preview.outgoing}</div>
      </div>
      {Boolean(count) && <CommitList cwd={cwd} repository={repository} preview={preview} count={count} />}
      <div className="git-sync-note">{block || (pull
          ? preview.outgoing || preview.mergeMode === 'no-ff' ? '将合并远程更改，可能生成合并提交或需要处理冲突。' : '将快进当前分支。'
          : [!preview.remoteHead && '将创建远程分支。', preview.setUpstream && '将设置上游分支。', '仅推送已提交的内容。'].filter(Boolean).join(''))}</div>
      <footer className="dialog-frame-footer">
        <button className="settings-save" disabled={busy || !!block}
          onClick={() => onApply({ kind: operation, remote, version: preview.version, targetIndex })}>
          {busy ? '正在' + label + '…' : '确认' + label}
        </button>
      </footer>
    </> : <div className="git-review-empty" role="status">
      {urls.length && !target ? '此仓库有多个推送地址，请指定一个目标。' : '正在核对远程分支…'}
    </div>}
  </>;
}

function CommitList({ cwd, repository, preview, count }: {
  cwd: string; repository: string; preview: GitSyncPreview; count: number;
}) {
  const [rows, setRows] = useState<GitReadResult['syncCommits']>([]);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const pull = preview.operation === 'pull';
  useEffect(() => {
    let current = true;
    window.piApi.gitWorkspaceRead(cwd, {
      kind: 'syncCommits', repository, offset, tip: pull ? preview.remoteHead : preview.head,
      exclude: pull ? preview.head : preview.remoteHead,
    }).then(next => {
      if (!current) return;
      if (!next.length) setError('提交列表有变化，请刷新。');
      else setRows(prev => prev.concat(next));
    }).catch(e => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [cwd, repository, offset, preview, pull]);
  return <div className="git-sync-log">
    {rows.map(row => <div key={row.hash} className="git-sync-row dialog-list-row">
      <GitCommitHorizontal size={16} /><span className="dialog-row-title" title={row.subject}>{row.subject || '无提交说明'}</span><code className="dialog-row-meta" title={row.hash}>{row.hash.slice(0, 8)}</code>
    </div>)}
    {error ? <div className="git-review-error" role="alert">{error}</div>
      : rows.length < count && <button className="dialog-text-action" disabled={offset === rows.length}
        onClick={() => setOffset(rows.length)}>{offset === rows.length ? '读取中…' : '加载更多提交'}</button>}
  </div>;
}
