import {
  ArrowUpRight,
  CheckCircle2,
  FileCode2,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TurnDiffFile } from '../../types/chat-types';
import type {
  ReviewAnnotation,
  ReviewSeverity,
  TeamReviewProgress,
  TeamThread,
  TeamThreadDiff,
  TeamThreadEvent,
  WorktreeSetupStatus,
} from '../../types/team';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import { DiffView, type NewDiffAnnotationPayload } from '../../shared/ui/DiffView';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import { AnnotationDraftBar } from '../../features/conversation/diff-and-trace/AnnotationDraftBar';
import { TeamChangedFileRow } from './TeamChangedFileRow';
import { TeamDiffEnvironment } from './TeamDiffEnvironment';
import { splitUnifiedPatchByFile } from './team-display';

export function TeamThreadDiffView({
  thread,
  delivery,
  onContinue,
  diff,
  worktreeSetup,
  onRefreshSetup,
  loading,
  reviewProgress,
  reviewResult,
  onLocateReview,
  onDismissReviewResult,
  selectedFilePath,
  onSelectFilePath,
  onRefreshDiff,
  onSubmittedBatch,
}: {
  thread: TeamThread;
  delivery?: TeamThreadEvent;
  onContinue?: () => void;
  diff: TeamThreadDiff | null;
  worktreeSetup?: WorktreeSetupStatus | null;
  onRefreshSetup?: () => Promise<void> | void;
  loading: boolean;
  reviewProgress?: TeamReviewProgress | null;
  onLocateReview: (reviewId: string) => void;
  reviewResult?: { reviewId: string; verdict: string; summary: string; notesCount: number } | null;
  onDismissReviewResult?: () => void;
  selectedFilePath?: string;
  onSelectFilePath?: (filePath: string) => void;
  onRefreshDiff: () => Promise<void> | void;
  onSubmittedBatch?: () => void;
}) {
  const toast = useToast();
  const visible = useSurfaceActive();
  const confirmation = useActionConfirmation();
  const [loaded, setLoaded] = useState<{ threadId: string; items: ReviewAnnotation[] }>();
  const annotations = loaded?.threadId === thread.id ? loaded.items : [];
  const [fileFilter, setFileFilter] = useState<'all' | 'annotated'>('all');
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const [internalSelected, setInternalSelected] = useState('');
  const [submittingBatch, setSubmittingBatch] = useState(false);
  const [reviewElapsedSec, setReviewElapsedSec] = useState(0);

  useEffect(() => {
    if (!reviewProgress?.active) {
      setReviewElapsedSec(0);
      return;
    }
    const startedAt = reviewProgress.startedAt || Date.now();
    const update = () => setReviewElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [reviewProgress?.active, reviewProgress?.startedAt]);

  const annotationRead = useRef({ threadId: '', sequence: 0 });
  const loadAnnotations = useCallback(async () => {
    const scope = annotationRead.current;
    if (scope.threadId !== thread.id || !window.piApi?.reviewListAnnotations) return;
    const read = ++scope.sequence;
    try {
      const list = await window.piApi.reviewListAnnotations('team_thread', thread.id);
      if (annotationRead.current === scope && read === scope.sequence) {
        setLoaded({ threadId: thread.id, items: list || [] });
      }
    } catch {
      // Ignore transient errors.
    }
  }, [thread.id]);

  useEffect(() => {
    if (!visible) return;
    annotationRead.current = { threadId: thread.id, sequence: 0 };
    void loadAnnotations();
    const off = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.streaming || event?.reviewProgress || (event?.kind && event.kind !== 'thread')) return;
      if (!event?.id || event.id === thread.id) {
        void loadAnnotations();
      }
    });
    return () => { annotationRead.current = { threadId: '', sequence: 0 }; off?.(); };
  }, [loadAnnotations, thread.id, visible]);

  const patchesByFile = useMemo(
    () => splitUnifiedPatchByFile(diff?.patch || ''),
    [diff?.patch],
  );

  const annotationsByFile = useMemo(() => {
    const map = new Map<string, ReviewAnnotation[]>();
    for (const item of annotations) {
      const list = map.get(item.filePath) || [];
      list.push(item);
      map.set(item.filePath, list);
    }
    return map;
  }, [annotations]);

  const draftAnnotations = useMemo(
    () => annotations.filter((a) => a.status === 'draft'),
    [annotations],
  );

  const files = diff?.files || [];
  const term = query.trim().toLowerCase();
  const matchingFiles = useMemo(() => term ? files.filter(f => f.path.toLowerCase().includes(term)) : files, [files, term]);
  const annotatedFiles = useMemo(() => matchingFiles.filter(f => annotationsByFile.has(f.path)), [matchingFiles, annotationsByFile]);
  const visibleFiles = fileFilter === 'all' ? matchingFiles : annotatedFiles;
  const activePath = selectedFilePath || internalSelected;
  const activeFileEntry = visibleFiles.find(f => f.path === activePath) || visibleFiles[0] || null;

  const activeDiffFile = useMemo<TurnDiffFile | null>(() => {
    if (!activeFileEntry) return null;
    return {
      path: activeFileEntry.path,
      label: activeFileEntry.path,
      status: activeFileEntry.status,
      added: activeFileEntry.added,
      removed: activeFileEntry.removed,
      binary: activeFileEntry.binary,
      patch: patchesByFile[activeFileEntry.path] || '',
    };
  }, [activeFileEntry, patchesByFile]);

  async function handleAddAnnotation(payload: NewDiffAnnotationPayload) {
    try {
      await window.piApi.reviewSaveAnnotation({
        scopeKind: 'team_thread',
        scopeId: thread.id,
        targetKind: 'diff_line',
        filePath: payload.filePath,
        side: payload.side,
        startLine: payload.startLine,
        endLine: payload.endLine,
        codeSnippet: payload.codeSnippet,
        body: payload.body,
        severity: payload.severity,
        status: 'draft',
      });
      await loadAnnotations();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleUpdateAnnotation(id: string, patch: { body: string; severity: ReviewSeverity }) {
    try {
      const existing = annotations.find((a) => a.id === id);
      if (!existing) return;
      await window.piApi.reviewSaveAnnotation({
        id,
        scopeKind: 'team_thread',
        scopeId: thread.id,
        targetKind: existing.targetKind,
        filePath: existing.filePath,
        side: existing.side,
        startLine: existing.startLine,
        endLine: existing.endLine,
        codeSnippet: existing.codeSnippet,
        body: patch.body,
        severity: patch.severity,
        status: existing.status,
      });
      await loadAnnotations();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleDeleteAnnotation(id: string) {
    const item = annotations.find(annotation => annotation.id === id);
    if (!item) return;
    const location = item.filePath + (item.startLine ? ` 第 ${item.startLine} 行` : '');
    const accepted = await confirmation.confirm({
      title: '删除这条批注？',
      description: `将删除${location ? '「' + location + '」的' : ''}批注${item.attachmentPath ? '及其附件' : ''}。删除后无法恢复。`,
      kind: 'delete',
      tone: 'danger',
      confirmLabel: '删除批注',
    });
    if (!accepted) return;
    try {
      await window.piApi.reviewDeleteAnnotation(id);
      await loadAnnotations();
    } catch (cause) {
      toast.error(`删除批注失败，请刷新后重试。${errorText(cause)}`);
    }
  }

  async function handleResolveAnnotation(id: string, status: ReviewAnnotation['status']) {
    try {
      await window.piApi.reviewResolveAnnotation(id, status);
      await loadAnnotations();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleSubmitBatch(summaryNote: string) {
    if (thread.groupMerged || draftAnnotations.length === 0 || submittingBatch) return;
    setSubmittingBatch(true);
    try {
      const res = await window.piApi.reviewSubmitBatch('team_thread', thread.id, {
        summaryNote: summaryNote || undefined,
      });
      toast.success(`已发送 ${res.count} 条批注，线程正在原地精修`);
      await loadAnnotations();
      onSubmittedBatch?.();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSubmittingBatch(false);
    }
  }

  function selectFile(path: string) {
    setInternalSelected(path);
    onSelectFilePath?.(path);
  }

  if (loading && !diff) {
    return <LoadingState variant="panel">正在检查工作树代码变更…</LoadingState>;
  }

  const environment = <TeamDiffEnvironment thread={thread} diff={diff} worktreeSetup={worktreeSetup} onRefreshSetup={onRefreshSetup} />;

  async function refresh() {
    await Promise.all([onRefreshDiff(), onRefreshSetup?.()]);
  }

  if (!diff || diff.inspectionError || files.length === 0) {
    const merged = !diff?.inspectionError && delivery?.kind === 'system_notice' && delivery.payload.deliveryMode === 'merge'
      && typeof delivery.payload.targetBranch === 'string' && delivery.payload.targetBranch;
    return (
      <div className="t2-diff-shell">
        {!merged && environment}
        <div className="t2-diff-empty">
          {diff?.inspectionError ? (
            <p className="t2-inline-alert is-danger">{diff.inspectionError}</p>
          ) : <>
            {merged ? <CheckCircle2 size={26} /> : <FileCode2 size={26} />}
            <h3>{merged ? `已合入 ${merged}` : '暂无文件变更'}</h3>
            {merged && <p>{delivery?.payload.stashPopConflict ? '本地改动未能自动恢复，请检查 Git stash。' : '当前没有待合入的变更，可以继续在此工作空间提需求。'}</p>}
            {thread.groupMerged && <p>本组已合入。可在「整组验收」查看最终变更。</p>}
          </>}
          {merged && onContinue ? <button type="button" className="secondary-button t2-btn" onClick={onContinue}>
            回到项目经理
          </button> : <button type="button" className="secondary-button t2-btn" onClick={() => void refresh()}>
            <RefreshCw size={13} />
            <span>{diff?.inspectionError ? '重新检查' : '刷新变更'}</span>
          </button>}
        </div>
      </div>
    );
  }

  const formatElapsed = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? `${m}分 ${String(s).padStart(2, '0')}秒` : `${s}秒`;
  };

  const reviewVerdictLabel = reviewResult
    ? (reviewResult.verdict === 'approved' ? '审查通过' : reviewResult.verdict === 'changes_requested' ? '建议修改' : '已批注')
    : '';

  return (
    <div className="t2-diff-shell">
      {environment}
      {reviewProgress?.active ? (
        <button className="t2-diff-review-banner is-running" type="button"
          onClick={() => onLocateReview(reviewProgress.reviewId)} title="查看审查进度">
          <LoadingIndicator size={13} />
          <span className="t2-diff-review-title">
            AI 代码初审{reviewProgress.reviewerName ? ` · ${reviewProgress.reviewerName}` : ''}
          </span>
          <span className="t2-diff-review-detail">
            {reviewProgress.detail || '正在分析代码变更…'}
          </span>
          <span className="t2-diff-review-meta">
            {(reviewProgress.filesCount ?? files.length) > 0 && `${reviewProgress.filesCount ?? files.length} 个文件`}
            {reviewProgress.chars && reviewProgress.chars > 0 ? ` · ${reviewProgress.chars.toLocaleString()} 字` : ''}
            {` · ${formatElapsed(reviewElapsedSec)}`}
          </span>
          <span className="t2-diff-review-jump">查看审查节点<ArrowUpRight size={14} /></span>
        </button>
      ) : reviewResult ? (
        <div
          className={`t2-diff-review-banner is-done${reviewResult.verdict === 'approved' ? ' is-approved' : ''}`}
          role="status"
        >
          {reviewResult.verdict === 'approved'
            ? <CheckCircle2 size={13} aria-hidden="true" />
            : <Sparkles size={13} aria-hidden="true" />}
          <span className="t2-diff-review-title">AI 代码初审 · {reviewVerdictLabel}</span>
          <span className="t2-diff-review-detail" title={reviewResult.summary}>
            {reviewResult.summary}
          </span>
          <button type="button" className="secondary-button is-accent" onClick={() => onLocateReview(reviewResult.reviewId)}>
            查看审查节点
          </button>
          {reviewResult.notesCount > 0 && (
            <button
              type="button"
              className="secondary-button is-accent"
              onClick={() => {
                setQuery('');
                setFileFilter('annotated');
                const firstAnnotated = files.find((f) => (annotationsByFile.get(f.path)?.length || 0) > 0);
                if (firstAnnotated) selectFile(firstAnnotated.path);
              }}
            >
              查看批注 ({reviewResult.notesCount})
            </button>
          )}
          {onDismissReviewResult && (
            <button
              type="button"
              className="icon-button is-compact"
              aria-label="关闭初审提示"
              onClick={onDismissReviewResult}
            >
              <X size={12} />
            </button>
          )}
        </div>
      ) : null}
      <div className="t2-diff-layout">
        <aside className="t2-diff-files" aria-label="变更文件列表">
          <div className="t2-diff-files-head">
            <SegmentedControl<typeof fileFilter> label="按批注筛选文件" value={fileFilter} onChange={setFileFilter}
              options={[
                { value: 'all', label: '全部 (' + matchingFiles.length + ')' },
                { value: 'annotated', label: '含批注 (' + annotatedFiles.length + ')' },
              ]} />
            <button
              type="button"
              className="icon-button"
              title="刷新变更"
              aria-label="刷新变更"
              onClick={() => void refresh()}
            >
              <RefreshCw size={12} />
            </button>
          </div>

          <div className="search-field t2-diff-search">
            <Search size={14} aria-hidden="true" />
            <input type="search" ref={search} value={query} onChange={e => setQuery(e.target.value)}
              aria-label="筛选变更文件" placeholder="搜索文件或目录" />
            {query && <button type="button" className="icon-button" aria-label="清空筛选" onClick={() => { setQuery(''); search.current?.focus(); }}><X aria-hidden /></button>}
          </div>
          <div className="t2-diff-files-list">
            {visibleFiles.map(file => (
              <TeamChangedFileRow
                key={file.path}
                file={file}
                selected={activeFileEntry?.path === file.path}
                annotations={annotationsByFile.get(file.path)?.length}
                onSelect={selectFile}
              />
            ))}
          </div>
        </aside>

        <div className="t2-diff-viewer">
          <div className="t2-diff-viewer-head">
            <div className="t2-diff-viewer-file">
              {activeFileEntry ? (
                <>
                  <FileCode2 size={13} aria-hidden="true" />
                  <code className="t2-diff-viewer-path" title={activeFileEntry.path}>
                    {activeFileEntry.path}
                  </code>
                  {(activeFileEntry.added > 0 || activeFileEntry.removed > 0) && (
                    <span className="t2-diff-viewer-stats">
                      {activeFileEntry.added > 0 && <span className="t2-diff-add">+{activeFileEntry.added}</span>}
                      {activeFileEntry.removed > 0 && <span className="t2-diff-del">−{activeFileEntry.removed}</span>}
                    </span>
                  )}
                </>
              ) : (
                <span className="t2-muted">未选择文件</span>
              )}
            </div>
          </div>
          <div className="t2-diff-viewer-body">
            {activeDiffFile ? (
              <DiffView
                file={activeDiffFile}
                embedded
                responsive
                annotations={annotationsByFile.get(activeDiffFile.path) || []}
                onAddAnnotation={thread.groupMerged ? undefined : handleAddAnnotation}
                onUpdateAnnotation={thread.groupMerged ? undefined : handleUpdateAnnotation}
                onDeleteAnnotation={thread.groupMerged ? undefined : handleDeleteAnnotation}
                onResolveAnnotation={thread.groupMerged ? undefined : handleResolveAnnotation}
              />
            ) : (
              <div className="t2-diff-empty" role="status">{term ? '没有匹配的文件' : '还没有含批注的文件'}</div>
            )}
          </div>
        </div>
      </div>

      {confirmation.dialog}
      {!thread.groupMerged && <AnnotationDraftBar
        drafts={draftAnnotations}
        busy={submittingBatch}
        submitLabel="发给 Agent 原地精修"
        onSubmit={handleSubmitBatch}
      />}
    </div>
  );
}
