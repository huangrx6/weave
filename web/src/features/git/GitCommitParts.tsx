import { Copy, GitCommitHorizontal } from 'lucide-react';
import { FileName } from '../../shared/files/PathLabel';
import { useToast } from '../../shared/ui/Toast';

export function CommitHashButton({ hash, className }: { hash: string; className: string }) {
  const toast = useToast();
  const shortHash = hash.slice(0, 7);
  async function copy() {
    try {
      await navigator.clipboard.writeText(hash);
      toast.success(`已复制 ${shortHash}`);
    } catch {
      toast.error('无法复制提交哈希');
    }
  }
  return (
    <button type="button" className={className} title={`复制完整 Hash：${hash}`} onClick={copy}>
      <GitCommitHorizontal size={12} aria-hidden="true" />
      <code>{shortHash}</code>
      <Copy size={11} aria-hidden="true" />
    </button>
  );
}

const labels: Record<string, string> = { A: '新增', D: '删除', R: '重命名', C: '复制', M: '修改', '?': '未跟踪', T: '类型变更' };

export function CommitFileCode({ code }: { code: string }) {
  const key = code.charAt(0).toUpperCase();
  const letter = labels[key] ? key : 'M';
  return <span className="git-commit-code" role="img" aria-label={labels[letter]} title={labels[letter]}>{letter}</span>;
}

export function formatExactDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function CommitFileLabel({ path }: { path: string }) {
  const { name, dir } = splitPath(path);
  return <span className="git-commit-diff-file-copy">
    <FileName name={name} className="git-commit-diff-file-name" />
    {dir && <span className="git-commit-diff-file-dir"><bdi dir="ltr">{dir}</bdi></span>}
  </span>;
}

export function splitPath(filePath: string): { name: string; dir: string } {
  const idx = filePath.lastIndexOf('/');
  if (idx < 0) return { name: filePath, dir: '' };
  return { name: filePath.slice(idx + 1), dir: filePath.slice(0, idx) };
}
