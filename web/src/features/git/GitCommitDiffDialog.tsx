import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileCode2, GitCommitHorizontal } from 'lucide-react';
import type { GitCommit, GitReadResult } from '../../types/git-types';
import { PathLabel } from '../../shared/files/PathLabel';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { DiffView } from '../../shared/ui/DiffView';
import { LoadingState } from '../../shared/ui/LoadingState';
import { errorText } from '../../shared/lib/error-text';
import { CommitFileCode, CommitHashButton, formatExactDate, CommitFileLabel } from './GitCommitParts';

export default function GitCommitDiffDialog({
  cwd,
  repository = '.',
  commit,
  initialFilePath,
  onClose,
}: {
  cwd: string;
  repository?: string;
  commit: GitCommit;
  initialFilePath?: string;
  onClose: () => void;
}) {
  const [selectedPath, setSelectedPath] = useState(
    () => initialFilePath || commit.files[0]?.path || '',
  );
  const [diffFile, setDiffFile] = useState<GitReadResult['diff'] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const activeRow = useRef<HTMLButtonElement>(null);
  const index = Math.max(0, commit.files.findIndex(file => file.path === selectedPath));
  const selectedFile = commit.files[index];

  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedFile]);

  useEffect(() => {
    let current = true;
    setDiffFile(null);
    setError('');
    if (!selectedFile || !window.piApi?.gitWorkspaceRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void window.piApi.gitWorkspaceRead(cwd, {
      kind: 'diff', repository, layer: 'commit', hash: commit.hash, path: selectedFile.path,
      ...(selectedFile.previousPath ? { previousPath: selectedFile.previousPath } : {}),
    }).then(next => {
      if (current) setDiffFile(next);
    }).catch(cause => {
      if (current) setError(errorText(cause));
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [cwd, repository, commit.hash, selectedFile]);

  const subject = commit.message.split(/\r?\n/, 1)[0] || '(无提交说明)';
  const shortHash = commit.hash.slice(0, 7);

  return (
    <DetailDialog side layout="workspace" icon={GitCommitHorizontal} title={subject} itemKey={commit.hash}
      label={`提交差异 ${shortHash}`} onClose={onClose} className="git-commit-diff-dialog">
      <p className="git-commit-diff-meta">
        <CommitHashButton hash={commit.hash} className="git-commit-hash-copy" />
        <span>{commit.author}</span>
        <span>{formatExactDate(commit.date)}</span>
        <span>{commit.files.length} 个文件</span>
      </p>
      <div className="git-commit-diff-body">
        {commit.files.length > 1 && (
          <aside className="git-commit-diff-sidebar" aria-label="提交改动文件">
            {commit.files.map((file) => {
              const active = selectedFile?.path === file.path;
              return (
                <button
                  key={file.path}
                  ref={active ? activeRow : undefined}
                  type="button"
                  className={`git-commit-diff-file${active ? ' is-active' : ''}`}
                  title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
                  aria-current={active || undefined}
                  onClick={() => setSelectedPath(file.path)}
                >
                  <CommitFileCode code={file.code} />
                  <CommitFileLabel path={file.path} />
                </button>
              );
            })}
          </aside>
        )}

        <div className="git-commit-diff-stage">
          {selectedFile && (
            <div className="git-commit-diff-pathbar">
              <FileCode2 size={13} aria-hidden="true" />
              <PathLabel path={selectedFile.previousPath ? `${selectedFile.previousPath} → ${selectedFile.path}` : selectedFile.path} />
              {diffFile && (diffFile.added > 0 || diffFile.removed > 0) && (
                <span className="git-commit-diff-stats">
                  {diffFile.added > 0 && <span className="is-add">+{diffFile.added}</span>}
                  {diffFile.removed > 0 && <span className="is-del">−{diffFile.removed}</span>}
                </span>
              )}
              {commit.files.length > 1 && (
                <div className="git-commit-pager">
                  <button type="button" className="icon-button" aria-label="上一个文件" disabled={!index}
                    onClick={() => setSelectedPath(commit.files[index - 1].path)}><ChevronLeft aria-hidden /></button>
                  <span aria-live="polite">{index + 1} / {commit.files.length}</span>
                  <button type="button" className="icon-button" aria-label="下一个文件" disabled={index === commit.files.length - 1}
                    onClick={() => setSelectedPath(commit.files[index + 1].path)}><ChevronRight aria-hidden /></button>
                </div>
              )}
            </div>
          )}

          <div className="git-commit-diff-viewer">
            {loading ? (
              <LoadingState variant="section">正在读取文件差异…</LoadingState>
            ) : error ? (
              <div className="git-commit-diff-empty" role="alert">
                <span>{error}</span>
              </div>
            ) : diffFile ? (
              <DiffView file={diffFile} embedded responsive />
            ) : (
              <div className="git-commit-diff-empty">该提交没有可展示的文件差异</div>
            )}
          </div>
        </div>
      </div>
    </DetailDialog>
  );
}
