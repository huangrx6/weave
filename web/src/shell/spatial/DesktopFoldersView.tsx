import { LoadingState } from '../../shared/ui/LoadingState';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useMemo, useState } from 'react';
import { ChevronRight, Image as ImageIcon, Plus, Trash2 } from 'lucide-react';
import type { PiWorkspace } from '../layout/app-types';
import { formatRelativeTime } from '../../features/team/team-display';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { BoardStatus } from './BoardStatus';
import { boardPreview, projectContentsLabel, recentProjectBoards, type ProjectFilter, type ProjectGroups, type AttentionPreviews } from './boards';
import { boardHint } from './preview-hints';
import type { ProjectCover } from './project-covers';
import { useWindowColumn } from './useWindowColumn';

type DesktopFoldersViewProps = {
  onDropFolder: (file: File) => void;
  groups: ProjectGroups;
  previews: AttentionPreviews;
  art: ReadonlyMap<string, ProjectCover>;
  onEditCover: (ws: PiWorkspace) => void;
  filter: ProjectFilter;
  loading?: boolean;
  loadingBoards: boolean;
  unavailable: boolean;
  onOpenProject: (cwd: string) => void;
  onOpenBoard: (cwd: string, threadId: string) => void;
  onAddProject: () => void;
  onDeleteProject?: (ws: PiWorkspace) => Promise<void>;
};

export function DesktopFoldersView({
  groups, art, previews, filter, loading, loadingBoards, unavailable, onDropFolder,
  onOpenProject, onOpenBoard, onAddProject, onEditCover, onDeleteProject,
}: DesktopFoldersViewProps) {
  const rows = groups[filter];
  const canvas = useWindowColumn<HTMLElement>('desktop', filter, !groups.all.length && !!loading);
  const recent = useMemo(() => recentProjectBoards(groups, filter), [groups, filter]);
  const heading = filter === 'needs_you' ? '待处理项目' : filter === 'running' ? '运行中的项目' : '项目空间';
  const showAddProject = filter === 'all';
  const showNoProjectsEmpty = showAddProject && !groups.all.length;
  const confirmation = useActionConfirmation();
  const toast = useToast();
  const [deletingCwd, setDeletingCwd] = useState<string | null>(null);

  async function handleDeleteProject(ws: PiWorkspace, boards: ProjectGroups['all'][number]['boards']) {
    if (!onDeleteProject || deletingCwd) return;
    const sessionCount = ws.sessionCount ?? ws.sessions?.length ?? 0;
    const scopeParts = [
      boards.length ? projectContentsLabel(boards) : '',
      sessionCount > 0 ? `${sessionCount} 个会话` : '',
    ].filter(Boolean);
    const description = scopeParts.length > 0
      ? `将从 Weave 移除此项目，并永久删除其下 ${scopeParts.join('和 ')}、关联子任务、临时代码副本及项目设置。本地磁盘中的项目文件夹会保留。`
      : '将从 Weave 移除此项目及其关联设置与工作区记录。本地磁盘中的项目文件夹会保留。';
    const ok = await confirmation.confirm({
      title: `删除项目「${ws.name}」？`,
      description,
      confirmLabel: '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!ok) return;
    setDeletingCwd(ws.cwd);
    try {
      await onDeleteProject(ws);
      toast.success(`已删除项目「${ws.name}」`);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setDeletingCwd(null);
    }
  }

  return (
    <main ref={canvas} className="spatial-canvas-scroll spatial-desk-canvas" aria-label={heading} key={filter}
      onScroll={({ currentTarget }) => currentTarget.toggleAttribute('data-scrolled', currentTarget.scrollTop > 0)}>
      {!groups.all.length && loading ? <PageLoading>正在读取项目…</PageLoading> :
        <div className="project-desk">
          <header className="spatial-page-hero">
            <div className="spatial-page-title-row"><h1>{heading}</h1></div>
            {showAddProject && !!groups.all.length && <button type="button" className="spatial-primary-btn" onClick={onAddProject}>
              <Plus aria-hidden="true" />添加项目
            </button>}
          </header>

          {rows.length ? <div className="spatial-folder-list">
            {rows.map(project => {
              const { ws, parent, boards, running, needsYou, updatedAt } = project;
              return <article className="spatial-folder-card" key={ws.cwd}
                data-card-state={needsYou ? 'needs_you' : running ? 'running' : undefined} aria-busy={deletingCwd === ws.cwd}>
                <button type="button" className="spatial-folder-open" onClick={() => onOpenProject(ws.cwd)}
                  aria-description={ws.cwd} data-overflow-hint="fields" disabled={deletingCwd === ws.cwd}>
                  <span className="spatial-folder-title">
                    {art.has(ws.cwd) && <img src={art.get(ws.cwd)?.src} width="32" height="32" alt="" draggable={false} />}
                    <strong data-hint-text="">{ws.name}</strong>
                    {needsYou > 0 ? <span data-state="needs_you">待处理 {needsYou}</span> :
                      running > 0 && <span data-state="running"><LiveIndicatorGlyph />运行中 {running}</span>}
                  </span>
                  {parent && <span className="spatial-folder-path" data-hint-text="">{parent}</span>}
                  <span className="spatial-folder-footer">
                    <span>{unavailable ? '未同步' : loadingBoards ? '同步中…' : projectContentsLabel(boards)}</span>
                    {needsYou > 0 && running > 0 && <span data-state="running"><LiveIndicatorGlyph />运行中 {running}</span>}
                    {!loadingBoards && updatedAt > 0 && <time dateTime={new Date(updatedAt).toISOString()}>
                      {formatRelativeTime(updatedAt)}
                    </time>}
                  </span>
                </button>
                <button type="button" className="spatial-folder-edit" title="更换配图"
                  aria-label={`更换配图 ${ws.name}`} disabled={!!deletingCwd} onClick={() => onEditCover(ws)}>
                  <ImageIcon aria-hidden="true" />
                </button>
                {onDeleteProject && <button type="button" className="spatial-card-delete spatial-folder-delete"
                  aria-label={`删除项目 ${ws.name}`} title="删除项目" disabled={!!deletingCwd}
                  onClick={() => void handleDeleteProject(ws, boards)}>
                  <Trash2 size={15} aria-hidden="true" />
                </button>}
              </article>;
            })}
          </div> : unavailable && groups.all.length ? null : loadingBoards && groups.all.length ? <LoadingState variant="section">正在读取工作空间…</LoadingState> :
            showNoProjectsEmpty ? <button type="button" className="project-start" onClick={onAddProject}
              onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }}
              onDrop={event => {
                event.preventDefault();
                const file = event.dataTransfer.files[0];
                if (file) onDropFolder(file);
              }}>
              <span><strong>打开项目文件夹</strong>也可以把文件夹拖到这里</span>
              <Plus aria-hidden="true" size={18} />
            </button> : <div role="status" className="project-filter-empty">暂无{heading}</div>}
          {!!recent.length && <section className="project-recent" aria-labelledby="project-recent-heading">
            <h2 id="project-recent-heading">{filter === 'needs_you' ? '待处理' : '正在运行'}</h2>
            <div className="project-recent-list">
              {recent.map(({ ws, parent, board }) => (
                <button type="button" key={board.id} disabled={deletingCwd === ws.cwd}
                  onClick={() => onOpenBoard(ws.cwd, board.id)} title={`${ws.name} / ${board.title}`}
                  {...boardHint(board, ws.name, boardPreview(board, previews))}>
                  <span className="project-recent-copy">
                    <span className="project-recent-title">{board.title}</span>
                    <span className="project-recent-source">{ws.name}{parent && ` · ${parent}`}</span>
                  </span>
                  <BoardStatus board={board} />
                  <time dateTime={new Date(board.updatedAt).toISOString()}>{formatRelativeTime(board.updatedAt)}</time>
                  <ChevronRight aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>}
        </div>}
      {confirmation.dialog}
    </main>
  );
}
