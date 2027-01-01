import { ChoiceGroup } from '../../shared/ui/ChoiceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { useCallback, useMemo, useState } from 'react';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import './styles/team-merge-conflict.css';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronsLeft,
  ChevronsRight,
  RotateCcw,
  X,
} from 'lucide-react';
import { BranchIcon } from '../../shared/ui/studio-icons';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import type { TeamMergeConflictReport } from '../../types/team';
import {
  composeMergedText,
  mergedFileContent,
  pendingMergeCount,
  selectMergeVersion,
  type FileResolveState,
  type MergeHunkChoice,
} from './team-merge-hunks';

const CONFLICT_KIND_LABEL: Record<string, string> = {
  both_modified: '双方修改',
  both_added: '双方新增',
  deleted_by_us: '本地已删除',
  deleted_by_them: '任务已删除',
  added_by_us: '本地新增',
  added_by_them: '任务新增',
  both_deleted: '双方删除',
};

function formatHunkRange(startLine: number, lineCount: number): string {
  if (lineCount <= 0) return '无内容';
  const endLine = startLine + lineCount - 1;
  return startLine === endLine ? `L${startLine}（1 行）` : `L${startLine}–${endLine}（${lineCount} 行）`;
}

function sideAction(deleted: boolean, content: string) {
  return deleted ? '删除文件' : content ? '保留文件' : '保留空文件';
}

function endingLabel(text: string) {
  if (!text) return '空文件';
  const format = text.includes('\r\n') ? 'CRLF' : 'LF';
  return text.endsWith('\n') ? format : format + ' · 末尾无换行';
}

function resultLabel(state: FileResolveState) {
  if (state.fileAction === 'delete') return '将删除文件';
  if (state.fileAction === 'pending') return '待选择';
  const count = pendingMergeCount(state);
  if (state.manualMode && count) return '请清除冲突标记';
  if (state.fileAction === 'keep') return sideAction(false, state.manualText);
  if (state.manualMode) return '手工编辑就绪';
  return count ? `${count} 处待解决` : '已解决';
}

export function TeamMergeConflictModal({
  taskSeqNo,
  taskTitle,
  report,
  busy = false,
  onClose,
  onDiscardWorktree,
  onApplyResolved,
}: {
  taskSeqNo: number;
  taskTitle: string;
  report: TeamMergeConflictReport;
  busy?: boolean;
  onClose: () => void;
  onDiscardWorktree?: () => void;
  onApplyResolved: (resolvedFiles: Record<string, string | null>) => Promise<void>;
}) {
  const confirmation = useActionConfirmation();
  const [failure, setFailure] = useState('');
  const [selectedPath, setSelectedPath] = useState(report.conflicts[0]?.filePath || '');
  const [statesByFile, setStatesByFile] = useState<Record<string, FileResolveState>>(() =>
    Object.fromEntries(report.conflicts.map(file => [file.filePath, selectMergeVersion(file)])));

  const hasUnsavedProgress = useMemo(
    () => Object.values(statesByFile).some((st) => (
      st.manualDirty || st.fileAction === 'delete' || st.fileAction === 'keep'
      || Object.values(st.choices).some((choice) => choice !== 'pending')
    )),
    [statesByFile],
  );

  const requestClose = useCallback(async () => {
    if (busy) return;
    if (hasUnsavedProgress) {
      const accepted = await confirmation.confirm({
        title: '放弃当前的冲突解决进度？',
        description: '关闭后，文件选择、代码块选择和手工编辑内容都会丢失。',
        confirmLabel: '放弃并关闭',
        tone: 'danger',
        kind: 'discard',
      });
      if (!accepted) return;
    }
    onClose();
  }, [busy, confirmation, hasUnsavedProgress, onClose]);

  const { dialogRef, onKeyDown } = useModalDialog();


  const activeFile = useMemo(
    () => report.conflicts.find((f) => f.filePath === selectedPath) || report.conflicts[0] || null,
    [report.conflicts, selectedPath],
  );
  const activeState = activeFile ? statesByFile[activeFile.filePath] : null;
  const leftDeleted = activeFile?.kind === 'deleted_by_us';
  const rightDeleted = activeFile?.kind === 'deleted_by_them';
  const endingsOnly = activeState?.fileAction && !leftDeleted && !rightDeleted;

  const resolvedFileCount = useMemo(
    () => report.conflicts.filter((f) => {
      const st = statesByFile[f.filePath];
      return st && pendingMergeCount(st) === 0;
    }).length,
    [report.conflicts, statesByFile],
  );
  const allResolved = report.conflicts.length > 0 && resolvedFileCount === report.conflicts.length;

  function updateActiveState(updater: (prev: FileResolveState) => FileResolveState) {
    if (!activeFile) return;
    setStatesByFile((prev) => {
      const current = prev[activeFile.filePath];
      if (!current) return prev;
      return { ...prev, [activeFile.filePath]: updater(current) };
    });
  }

  function setHunkChoice(hunkId: string, choice: MergeHunkChoice) {
    updateActiveState((prev) => {
      const nextChoices = { ...prev.choices, [hunkId]: choice };
      return {
        ...prev,
        manualMode: false,
        manualDirty: false,
        choices: nextChoices,
        manualText: composeMergedText(prev.hunks, nextChoices, prev.trailingNewline, prev.versions),
      };
    });
  }

  function applyAllForActiveFile(choice: 'ours' | 'theirs' | 'pending') {
    if (activeFile) updateActiveState(() => selectMergeVersion(activeFile, choice));
  }

  function toggleManualMode(nextManual: boolean) {
    updateActiveState(prev => ({ ...prev, manualMode: nextManual }));
  }

  async function handleConfirmMerge() {
    if (!allResolved || busy) return;
    setFailure('');
    try {
      const resolvedFiles = Object.fromEntries(report.conflicts.map(file =>
        [file.filePath, mergedFileContent(statesByFile[file.filePath])]));
      await onApplyResolved(resolvedFiles);
    } catch (error) {
      // A native modal obscures app-level toasts. Keep the user's choices
      // visible so they can inspect or copy edits before closing.
      setFailure(errorText(error));
    }
  }

  return createPortal(
    <>
      <dialog ref={dialogRef} className="tmc-modal" onKeyDown={onKeyDown}
        onCancel={event => { event.preventDefault(); void requestClose(); }}
        aria-label={`解决任务 #${taskSeqNo} 合并冲突`}>
        <header className="tmc-header">
          <div className="tmc-header-left">
            <h2>解决合并冲突</h2>
            <span className="td-seq-badge" title={taskTitle}>#{taskSeqNo}</span>
            <span className="tmc-task-title" title={taskTitle}>{taskTitle}</span>
            <span className="team-branch-pill" title={`${report.baseBranch} ⇄ ${report.branchName}`}>
              <BranchIcon size={12} aria-hidden="true" />
              <bdi>{report.baseBranch}</bdi> ⇄ <bdi>{report.branchName}</bdi>
            </span>
          </div>
          <div className="tmc-header-right dialog-tools">
            <span className={`tmc-progress-pill ${allResolved ? 'is-done' : ''}`}>
              {allResolved ? <CheckCircle2 size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />}
              已解决 {resolvedFileCount} / {report.conflicts.length} 个文件
            </span>
            <button
              type="button"
              className="icon-button"
              aria-label="关闭合并冲突窗口"
              disabled={busy}
              onClick={() => void requestClose()}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* Conflict File Tabs */}
        <ChoiceGroup className="tmc-file-tabs workbench-tabs" role="tablist" aria-label="冲突文件列表">
          {report.conflicts.map((file) => {
            const st = statesByFile[file.filePath];
            const pending = st ? pendingMergeCount(st) : 1;
            const solved = pending === 0;
            const isSelected = activeFile?.filePath === file.filePath;
            return (
              <button
                key={file.filePath}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`tmc-file-tab workbench-tab ${isSelected ? 'is-active' : ''} ${solved ? 'is-solved' : ''}`}
                onClick={() => setSelectedPath(file.filePath)}
              >
                <FileKindIcon path={file.filePath} />
                <span className="tmc-file-name workbench-tab-label" title={file.filePath}>{file.filePath}</span>
                <span className="tmc-file-kind">{CONFLICT_KIND_LABEL[file.kind] || file.kind}</span>
                {solved ? (
                  <CheckCircle2 size={13} className="tmc-solved-icon" aria-label="已解决" />
                ) : (
                  <span className="tmc-pending-badge">{pending} 处冲突</span>
                )}
              </button>
            );
          })}
        </ChoiceGroup>

        {/* Column Action Bar */}
        {activeFile && activeState && (
          <div className="tmc-comparison">
            <div className="tmc-pane-headers">
              <div className="tmc-pane-head is-left dialog-list-row">
                <div className="tmc-pane-label">
                  <strong className="dialog-row-title" title={activeFile.oursLabel}>{activeFile.oursLabel}</strong>
                  <span>{endingsOnly ? endingLabel(activeFile.oursContent) : leftDeleted ? '已删除' : '本地代码'}</span>
                </div>
                <button
                  type="button"
                  className="dialog-text-action"
                  title={activeState.fileAction ? undefined : '当前文件全部采用左侧代码'}
                  disabled={busy}
                  onClick={() => applyAllForActiveFile('ours')}
                >
                  {leftDeleted || rightDeleted ? sideAction(leftDeleted, activeFile.oursContent) : '全部采用左侧'}
                  <ChevronsRight size={13} aria-hidden="true" />
                </button>
              </div>

              <div className="tmc-pane-head is-center dialog-list-row">
                <div className="tmc-pane-label">
                  <strong className="dialog-row-title">合并结果</strong>
                  <span aria-live="polite">{resultLabel(activeState)}</span>
                </div>
                <div className="tmc-center-tools">
                  {!activeState.fileAction && <SegmentedControl
                    label="合并方式"
                    value={activeState.manualMode ? 'manual' : 'hunks'}
                    options={[{ value: 'hunks', label: '逐块合并' }, { value: 'manual', label: '手工编辑全文' }]}
                    onChange={mode => toggleManualMode(mode === 'manual')}
                  />}
                  <button
                    type="button"
                    className="icon-button"
                    title="重置当前文件选择"
                    aria-label="重置当前文件选择"
                    disabled={busy}
                    onClick={() => applyAllForActiveFile('pending')}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="tmc-pane-head is-right dialog-list-row">
                <button
                  type="button"
                  className="dialog-text-action"
                  title={activeState.fileAction ? undefined : '当前文件全部采用右侧任务代码'}
                  disabled={busy}
                  onClick={() => applyAllForActiveFile('theirs')}
                >
                  <ChevronsLeft size={13} aria-hidden="true" />
                  {leftDeleted || rightDeleted ? sideAction(rightDeleted, activeFile.theirsContent) : '全部采用右侧'}
                </button>
                <div className="tmc-pane-label is-end">
                  <strong className="dialog-row-title" title={activeFile.theirsLabel}>{activeFile.theirsLabel}</strong>
                  <span>{endingsOnly ? endingLabel(activeFile.theirsContent) : rightDeleted ? '已删除' : '任务分支'}</span>
                </div>
              </div>
            </div>

            {/* 3-Pane Synchronized Body */}
            <div className="tmc-body">
              {activeState.manualMode || activeState.fileAction ? (
                <div className="tmc-manual-grid">
                  <pre className="tmc-ref-code" aria-label="左侧参考代码">
                    {leftDeleted ? '（已删除）' : activeFile.oursContent || '（空文件）'}
                  </pre>
                  <div className="tmc-manual-editor-wrap">
                    {activeState.fileAction === 'pending' || activeState.fileAction === 'delete' ? (
                      <div className="tmc-cell tmc-pending-placeholder">
                        {endingsOnly ? '仅换行格式不同，请选择保留哪一侧的格式。' : activeState.fileAction === 'delete'
                          ? '完成合并后，此文件将被删除。'
                          : '请在上方选择删除或保留文件。保留后可以继续编辑。'}
                      </div>
                    ) : <textarea aria-label={`手动合并内容：${activeFile.filePath}`}
                      className="tmc-manual-editor"
                      placeholder="（空文件）"
                      disabled={busy}
                      spellCheck={false}
                      value={activeState.manualText}
                      onChange={(event) => {
                        const next = event.target.value;
                        updateActiveState((prev) => ({ ...prev, manualText: next, manualDirty: true }));
                      }}
                    />}
                  </div>
                  <pre className="tmc-ref-code" aria-label="右侧参考代码">
                    {rightDeleted ? '（已删除）' : activeFile.theirsContent || '（空文件）'}
                  </pre>
                </div>
              ) : (
                <div className="tmc-hunk-list">
                  {activeState.hunks.map((hunk) => {
                    if (hunk.kind === 'equal') {
                      const collapsed = hunk.oursLines.length > 10;
                      const previewLines = collapsed
                        ? [...hunk.oursLines.slice(0, 3), `··· 省略 ${hunk.oursLines.length - 6} 行相同代码 ···`, ...hunk.oursLines.slice(-3)]
                        : hunk.oursLines;
                      return (
                        <div key={hunk.id} className="tmc-row is-equal">
                          <pre className="tmc-cell is-left">{previewLines.join('\n')}</pre>
                          <pre className="tmc-cell is-center">{previewLines.join('\n')}</pre>
                          <pre className="tmc-cell is-right">{previewLines.join('\n')}</pre>
                        </div>
                      );
                    }

                    const choice = activeState.choices[hunk.id] || 'pending';
                    const isResolved = choice !== 'pending';
                    const resolvedLines = isResolved
                      ? (choice === 'ours'
                        ? hunk.oursLines
                        : choice === 'theirs'
                          ? hunk.theirsLines
                          : choice === 'both_lt'
                            ? [...hunk.oursLines, ...hunk.theirsLines]
                            : choice === 'both_tl'
                              ? [...hunk.theirsLines, ...hunk.oursLines]
                              : [])
                      : null;

                    return (
                      <div key={hunk.id} className={`tmc-row is-conflict ${isResolved ? 'is-resolved' : ''}`}>
                        {/* Left (Ours) Pane + IDEA-style >> arrow */}
                        <div className={`tmc-cell is-left ${choice === 'ours' || choice === 'both_lt' || choice === 'both_tl' ? 'is-picked' : ''}`}>
                          <div className="tmc-hunk-bar">
                            <span className="tmc-line-range">
                              {formatHunkRange(hunk.oursStartLine, hunk.oursLines.length)}
                            </span>
                            <button
                              type="button"
                              className="dialog-text-action"
                              aria-pressed={choice === 'ours'}
                              title="采纳左侧（当前分支）代码块"
                              onClick={() => setHunkChoice(hunk.id, 'ours')}
                            >
                              采纳左侧
                              <ChevronsRight size={13} aria-hidden="true" />
                            </button>
                          </div>
                          <pre className="tmc-code-block">
                            {hunk.oursLines.length ? hunk.oursLines.join('\n') : '（左侧无此代码块）'}
                          </pre>
                        </div>

                        {/* Center (Live Merged Result) Pane */}
                        <div className={`tmc-cell is-center ${isResolved ? 'is-resolved' : 'is-pending'}`}>
                          <div className="tmc-hunk-bar">
                            <span className="tmc-status-tag">
                              {choice === 'pending' && '待选择合并方式'}
                              {choice === 'ours' && '已采纳左侧'}
                              {choice === 'theirs' && '已采纳右侧'}
                              {choice === 'both_lt' && '已保留：左 + 右'}
                              {choice === 'both_tl' && '已保留：右 + 左'}
                              {choice === 'none' && '已忽略此块'}
                            </span>
                            <div className="tmc-center-pick-group dialog-row-actions">
                              <button
                                type="button"
                                aria-pressed={choice === 'both_lt'}
                                onClick={() => setHunkChoice(hunk.id, 'both_lt')}
                              >
                                左+右
                              </button>
                              <button
                                type="button"
                                aria-pressed={choice === 'both_tl'}
                                onClick={() => setHunkChoice(hunk.id, 'both_tl')}
                              >
                                右+左
                              </button>
                              {isResolved && (
                                <button
                                  type="button"
                                  title="撤销选择"
                                  onClick={() => setHunkChoice(hunk.id, 'pending')}
                                >
                                  撤销
                                </button>
                              )}
                            </div>
                          </div>
                          {isResolved ? (
                            <pre className="tmc-code-block is-result">
                              {resolvedLines && resolvedLines.length ? resolvedLines.join('\n') : '（已删除此代码块）'}
                            </pre>
                          ) : (
                            <div className="tmc-pending-placeholder">
                              点击左侧 <strong>采纳左侧 »</strong>、右侧 <strong>« 采纳右侧</strong>，或上方 <strong>左+右</strong> 实时生成合并代码
                            </div>
                          )}
                        </div>

                        {/* Right (Theirs) Pane + IDEA-style << arrow */}
                        <div className={`tmc-cell is-right ${choice === 'theirs' || choice === 'both_lt' || choice === 'both_tl' ? 'is-picked' : ''}`}>
                          <div className="tmc-hunk-bar">
                            <button
                              type="button"
                              className="dialog-text-action"
                              aria-pressed={choice === 'theirs'}
                              title="采纳右侧（任务分支）代码块"
                              onClick={() => setHunkChoice(hunk.id, 'theirs')}
                            >
                              <ChevronsLeft size={13} aria-hidden="true" />
                              采纳右侧
                            </button>
                            <span className="tmc-line-range">
                              {formatHunkRange(hunk.theirsStartLine, hunk.theirsLines.length)}
                            </span>
                          </div>
                          <pre className="tmc-code-block">
                            {hunk.theirsLines.length ? hunk.theirsLines.join('\n') : '（右侧无此代码块）'}
                          </pre>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {failure && <div className="tmc-error" role="alert">{failure}</div>}
        <footer className="tmc-footer dialog-frame-footer">
          {onDiscardWorktree && <div className="tmc-footer-left dialog-footer-start">
            <button type="button" className="dialog-text-action is-danger-hover"
              disabled={busy} onClick={onDiscardWorktree}>
              放弃并丢弃工作树
            </button>
          </div>}
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void requestClose()}>
            取消
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!allResolved || busy}
            onClick={() => void handleConfirmMerge()}
          >
            {busy ? '正在提交合并…' : allResolved ? '应用解决并完成合并' : `还有 ${report.conflicts.length - resolvedFileCount} 个文件未解决`}
          </button>
        </footer>
      </dialog>
      {confirmation.dialog}
    </>,
    document.body,
  );
}
