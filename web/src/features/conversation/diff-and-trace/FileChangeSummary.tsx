/**
 * 一轮对话的文件变更汇总。
 *
 * 数据有两个来源：
 *  - Git 快照（主进程在回合前后用临时 index 对比工作树）：完整覆盖 bash、
 *    脚本、删除/新增等改动，并带统一 diff；
 *  - 工具参数（write/edit）：用于非 Git 仓库，或 Git 仓库之外的临时文件。
 *
 * 两者按绝对路径合并，Git 优先。点击文件会在当前会话打开变更标签页。
 */

import { useState } from 'react';
import { AlertTriangle, Undo2 } from 'lucide-react';
import type { TurnDiff, TurnDiffFile } from '../../../types/chat-types';
import { buildChangeReview, type DisplayFile, type FileChange } from './file-changes';
import { ChangeCounts, ChangeFileLabel, ReplyFileChanges } from './ReplyFileChanges';
import { useActionConfirmation } from '../../../shared/ui/ConfirmDialog';
import { useToast } from '../../../shared/ui/Toast';

const STATUS_MARK: Record<DisplayFile['status'], string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  written: '写入',
};

function statusLabel(file: DisplayFile) {
  if (file.status === 'deleted') return '已删除';
  if (file.binary) return '二进制文件';
  if (file.lines !== undefined) return `/ ${file.lines} 行`;
  if (file.status === 'written') return '已写入';
  return '';
}

export function FileChangeSummary({ files, gitDiff, onUndo, onOpenDiff, onOpenFile }: {
  files: FileChange[];
  gitDiff?: TurnDiff;
  onUndo?: (at: number) => Promise<void>;
  onOpenDiff?: (file: TurnDiffFile | undefined, turn: TurnDiff) => void;
  /** 打开文件预览；返回 false 表示文件已不可读（被移动或删除）。 */
  onOpenFile?: (path: string) => Promise<boolean> | boolean | void;
}) {
  const confirmation = useActionConfirmation();
  const toast = useToast();
  const [undoBusy, setUndoBusy] = useState(false);
  /** 已在磁盘上消失的文件：点过一次就记下来，不再反复失败。 */
  const [missing, setMissing] = useState<Set<string>>(() => new Set());
  const { display, review } = buildChangeReview(gitDiff, files, 0);
  if (display.length === 0) return null;
  const complete = display.every((file) => file.complete);
  const hasCounts = display.some((file) => file.complete);
  const { totalAdded: added, totalRemoved: removed } = review;
  const missingCount = display.filter((file) => missing.has(file.path)).length;
  const sourceHint = gitDiff
    ? '查看本轮 Git 快照和工具记录中的文件变更。'
    : '仅汇总工具确认的写入；非 Git 仓库无法统计命令产生的文件。';

  /** 打开预览；文件已经不在了就把这一行标记为失效，而不是让错误弹到主界面。 */
  async function openPreview(path: string) {
    if (missing.has(path)) return;
    let available = true;
    try {
      available = (await onOpenFile?.(path)) !== false;
    } catch {
      available = false;
    }
    if (!available) setMissing((current) => new Set(current).add(path));
  }

  const fileName = (file: DisplayFile) => file.label.split(/[\\/]/).pop() || file.label;
  const nameCounts = new Map<string, number>();
  for (const file of display) {
    const name = fileName(file);
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  const canUndo = gitDiff?.snapshot && !gitDiff.truncated && gitDiff.files.length === display.length && onUndo;
  async function undo() {
    if (!gitDiff || !onUndo || undoBusy) return;
    if (!await confirmation.confirm({
      title: '撤销本轮文件变更？',
      description: `将这 ${display.length} 个文件恢复到本轮开始时的内容。本轮新增的文件会从工作区移除。`,
      confirmLabel: '撤销变更', tone: 'danger',
    })) return;
    setUndoBusy(true);
    try { await onUndo(gitDiff.at); toast.success('已撤销本轮文件变更'); }
    catch (error) { toast.error(error); }
    finally { setUndoBusy(false); }
  }

  function renderFile(file: DisplayFile) {
    const name = fileName(file);
    // 只要本轮有变更记录，就进「变更」页；没有 onOpenDiff 时再退回文件预览。
    const gone = missing.has(file.path);
    const canDiff = Boolean(onOpenDiff);
    const canView = Boolean(onOpenFile && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(file.path));
    const openable = !gone && (canDiff || canView);
    return <button
      type="button"
      className={`file-change-item ${openable ? 'is-openable' : ''} ${gone ? 'is-missing' : ''}`}
      title={`${STATUS_MARK[file.status]} · ${file.path}${gone ? '\n文件已不在磁盘上（可能被移动或删除）' : ''}`}
      disabled={!openable}
      onClick={() => {
        if (!openable) return;
        if (canDiff) {
          onOpenDiff?.(review.files.find(item => item.path === file.path) || {
            path: file.path,
            label: file.label,
            status: file.status === 'written' ? 'modified' : file.status,
            added: file.added,
            removed: file.removed,
            completeCounts: file.complete,
            patch: file.patch,
            binary: file.binary,
            truncated: file.truncated,
          }, review);
          return;
        }
        void openPreview(file.path);
      }}
    >
      <span className="sr-only">{STATUS_MARK[file.status]} </span>
      <ChangeFileLabel path={file.path} label={nameCounts.get(name) === 1 ? name : file.label} />
      {gone
        ? <small className="file-change-missing">已移出磁盘</small>
        : file.complete
          ? <ChangeCounts added={file.added} removed={file.removed} />
          : <small>{statusLabel(file)}</small>}
    </button>;
  }

  const actions = (canUndo || gitDiff?.undone || onOpenDiff) && <>
    {(canUndo || gitDiff?.undone) && <button type="button" className="reply-card-action file-change-undo"
      disabled={undoBusy || gitDiff?.undone} onClick={() => void undo()}>
      {gitDiff?.undone ? '已撤销' : undoBusy ? '正在撤销' : '撤销'}<Undo2 aria-hidden="true" />
    </button>}
    {onOpenDiff && <button type="button" className="reply-card-action"
      onClick={() => onOpenDiff(undefined, review)}>查看变更</button>}
  </>;
  return <ReplyFileChanges label="本轮文件变更" hint={sourceHint} files={display} renderFile={renderFile}
    total={hasCounts && <ChangeCounts added={added} removed={removed} />} actions={actions}>
    {confirmation.dialog}

    {missingCount > 0 && <p className="file-change-missing-note" role="status">
      {missingCount} 个文件已不在磁盘上（可能被移动或删除），已从可打开列表中移除。
    </p>}

    {gitDiff?.truncated && <p className="file-change-incomplete-note">文件较多，仅显示已记录的部分，行数为小计。</p>}
    {!complete && hasCounts && <p className="file-change-incomplete-note" role="status">
      <AlertTriangle />
      部分文件未提供差异，行数可能不完整。
    </p>}
  </ReplyFileChanges>;
}
