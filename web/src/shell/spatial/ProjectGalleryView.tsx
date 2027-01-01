import { useReorderMotion } from '../../shared/ui/useReorderMotion';
import { localMotionEnabled } from '../../shared/lib/motion';
import { PageLoading } from '../../shared/ui/PageLoading';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { GripVertical, Search, Trash2, Users } from 'lucide-react';
import { BranchIcon } from '../../shared/ui/studio-icons';
import type { TeamBot, TeamThread, TeamThreadCreateInput } from '../../types/team';
import { Select, type SelectOption } from '../../shared/ui/Select';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import { ENGINE_META, TeamEngineIcon } from '../../features/team/TeamEngineBadge';
import { TeamBotAvatar } from '../../features/team/TeamBotAvatar';
import { RoomPickerDialog } from '../../features/team/RoomPickerDialog';
import { ProjectQuestion } from '../../features/team/ProjectQuestion';
import type { ProjectDrafts } from '../../features/team/project-question';
import { rolePortrait, roomLeaderAvatar } from '../../features/team/member-identity';
import { formatRelativeTime, SUBSTATE_LABEL } from '../../features/team/team-display';
import { boardStatusLabel, galleryPreview, galleryState, indexBoards, isRoom, projectContentsLabel, projectRecordLabel, reorderBoardIds, sortGalleryBoards, type GallerySortDir, type GallerySortMode, type AttentionPreviews } from './boards';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { BoardStatus } from './BoardStatus';

type ProjectGalleryViewProps = {
  cwd: string;
  projectName: string;
  cover?: string;
  parent?: string;
  previews: AttentionPreviews;
  loadingBoards: boolean;
  threads: TeamThread[];
  bots: TeamBot[];
  requestRoom: boolean;
  onRequestHandled: () => void;
  requestChat?: boolean;
  onChatFocused: () => void;
  drafts: ProjectDrafts;
  excerpts: Map<string, string>;
  onOpenBoard: (threadId: string) => void;
  onQuickCreate: (input: TeamThreadCreateInput) => Promise<void>;
  onDeleteBoard?: (thread: TeamThread) => Promise<void>;
};

const filters = { all: '全部', draft: '未开始', idle: '空闲', needs_you: '待处理', running: '进行中', answered: '已回复', ready: '待审阅', pending: '待启动', settled: '已完成' };

type SortPreference = { mode: GallerySortMode; dir: GallerySortDir };
const SORT_OPTIONS = [
  { mode: 'updated', dir: 'desc', label: '最近更新' },
  { mode: 'updated', dir: 'asc', label: '最早更新' },
  { mode: 'created', dir: 'desc', label: '最近创建' },
  { mode: 'created', dir: 'asc', label: '最早创建' },
  { mode: 'name', dir: 'asc', label: '名称 A–Z' },
  { mode: 'name', dir: 'desc', label: '名称 Z–A' },
  { mode: 'status', dir: 'desc', label: '状态优先' },
  { mode: 'manual', dir: 'desc', label: '手动排序' },
] as const;

const SORT_PREF_KEY = 'studio.gallery.sort.v1';
const sortKey = ({ mode, dir }: SortPreference) => mode + '-' + dir;
const sortOptions = SORT_OPTIONS.map(item => ({ value: sortKey(item), label: item.label }));

function readSortPref(): SortPreference {
  try {
    const raw = JSON.parse(localStorage.getItem(SORT_PREF_KEY) || 'null');
    const match = SORT_OPTIONS.find(item => item.mode === raw?.mode
      && (item.mode === 'manual' || item.mode === 'status' || item.dir === raw?.dir));
    if (match) return { mode: match.mode, dir: match.dir };
  } catch { /* Ignore invalid local preferences. */ }
  return { mode: 'updated', dir: 'desc' };
}

function readManualOrder(cwd: string): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem('studio.gallery.order:' + cwd) || 'null');
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function ProjectGalleryView({ cwd, projectName, cover, parent, previews, threads, onOpenBoard, onDeleteBoard, loadingBoards, bots, drafts, excerpts, requestChat, onChatFocused, requestRoom, onRequestHandled, onQuickCreate }: ProjectGalleryViewProps) {
  const [creatingRoom, setCreatingRoom] = useState(false);
  useEffect(() => {
    if (!requestRoom) return;
    onRequestHandled();
    setCreatingRoom(true);
  }, [requestRoom, onRequestHandled]);

  const confirmation = useActionConfirmation();
  const toast = useToast();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const search = query.trim().toLocaleLowerCase();
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [sortPref, setSortPref] = useState(readSortPref);
  const [manualOrder, setManualOrder] = useState<string[]>(() => readManualOrder(cwd));
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const { projects, children, deliveries } = useMemo(() => indexBoards(threads), [threads]);
  const roots = projects.get(cwd) || [];
  const byId = useMemo(() => new Map(bots.map(bot => [bot.id, bot])), [bots]);
  const matches = useMemo(() => {
    if (!search) return roots;
    const match = (t: TeamThread) => [
      t.title, t.description, t.resultEnvelope?.summary, t.branchName, t.baseBranch, '#' + t.seqNo, projectRecordLabel(t),
      byId.get(t.botPresetId)?.name, ENGINE_META[t.engineId]?.shortName, t.engineId,
    ].some(text => text?.toLocaleLowerCase().includes(search));
    return roots.filter(t => match(t) || children.get(t.id)?.some(match));
  }, [roots, children, byId, search]);
  const visible = useMemo(
    () => sortGalleryBoards(
      matches.filter(t => filter === 'all' || galleryState(t) === filter),
      sortPref.mode,
      sortPref.dir,
      manualOrder,
    ),
    [matches, filter, sortPref.mode, sortPref.dir, manualOrder],
  );

  const reorder = useReorderMotion<HTMLDivElement>();
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
    if (reorder.ref.current) delete reorder.ref.current.dataset.arriving;
  }, [filter, search, reorder.ref]);

  // An initial batch may arrive after the route was painted. Filtering and
  // pagination must never remount the viewport or replay the entrance.
  useLayoutEffect(() => {
    const grid = reorder.ref.current;
    if (!grid || !localMotionEnabled() || grid.closest('.spatial-workspace')?.querySelector('.page-mask[data-loading=true]')) return;
    grid.dataset.arriving = '';
    const done = () => { delete grid.dataset.arriving; };
    const timer = window.setTimeout(done, 240);
    return () => { window.clearTimeout(timer); done(); };
  }, [cwd, loadingBoards, reorder.ref]);

  const updateSortPref = (next: SortPreference) => {
    setSortPref(next);
    try { localStorage.setItem(SORT_PREF_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const commitReorder = (sourceId: string, targetId: string) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const nextOrder = reorderBoardIds(visible.map(t => t.id), manualOrder, sourceId, targetId);
    reorder.record();
    setManualOrder(nextOrder);
    try { localStorage.setItem('studio.gallery.order:' + cwd, JSON.stringify(nextOrder)); } catch { /* ignore */ }
    if (sortPref.mode !== 'manual') {
      updateSortPref({ mode: 'manual', dir: 'desc' });
    }
  };

  const handleDeleteBoard = async (thread: TeamThread) => {
    if (!onDeleteBoard || deletingId) return;
    const ok = await confirmation.confirm({
      title: `永久删除${projectRecordLabel(thread)}「${thread.title}」？`,
      description: isRoom(thread) ? '将停止运行中的任务，并删除工作空间内的全部对话、成员分工和临时代码副本。此操作无法恢复。'
        : '将停止运行中的任务，并删除该记录、子任务与临时代码副本。此操作无法恢复。',
      confirmLabel: '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!ok) return;
    setDeletingId(thread.id);
    try {
      await onDeleteBoard(thread);
      toast.success('已删除' + projectRecordLabel(thread));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setDeletingId(null);
    }
  };

  function renderCard(thread: TeamThread, index: number) {
    const workers = children.get(thread.id) || [];
    const engine = ENGINE_META[thread.engineId]?.shortName || thread.engineId;
    const bot = byId.get(thread.botPresetId);
    const kind = projectRecordLabel(thread);
    const room = isRoom(thread);
    const executor = bot?.name || (room && !thread.botPresetId ? '项目经理' : engine);
    const state = galleryState(thread);
    const count = workers.length > 0 ? (workers.length + 1) + ' 人' : '';
    const members = room ? [...workers].sort((a, b) => a.seqNo - b.seqNo) : [];
    const portraits = members.filter(worker => byId.has(worker.botPresetId)).slice(0, 2);
    let preview = galleryPreview(thread, previews);
    // The room can inherit an attention state from a member or delivery.
    // Surface only the role and status here, never a permission payload.
    if (!preview && room && state === 'needs_you') {
      const member = workers.find(worker => worker.displayState === state);
      const attention = member ?? deliveries.get(thread.id)?.find(item => item.displayState === state);
      if (attention) {
        const name = member ? byId.get(member.botPresetId)?.name || '成员' : '自动交付';
        preview = name + ' · ' + boardStatusLabel(attention, SUBSTATE_LABEL);
      }
    }
    const branch = thread.branchName || thread.baseBranch;
    const status = boardStatusLabel(thread, SUBSTATE_LABEL);
    const roster = members.length ? [executor, ...members.map(worker =>
      byId.get(worker.botPresetId)?.name || ENGINE_META[worker.engineId]?.shortName || '成员')].join('、') : '';
    const teamHint = [roster, state === 'idle' && status].filter(Boolean).join(' · ');
    const updated = formatRelativeTime(thread.updatedAt);
    const isDragging = dragId === thread.id;
    const isDropTarget = dropTargetId === thread.id && dragId !== null && dragId !== thread.id;
    return (
      <article
        key={thread.id}
        draggable
        data-card-state={state}
        style={{ '--card-i': index } as CSSProperties}
        className={`spatial-board-card${isDragging ? ' is-dragging' : ''}${isDropTarget ? ' is-drop-target' : ''}`}
        onDragStart={(e) => {
          setDragId(thread.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', thread.id);
        }}
        onDragOver={(e) => {
          if (!dragId || dragId === thread.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dropTargetId !== thread.id) setDropTargetId(thread.id);
        }}
        onDragLeave={e => {
          if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
          if (dropTargetId === thread.id) setDropTargetId(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          const sourceId = dragId || e.dataTransfer.getData('text/plain');
          commitReorder(sourceId, thread.id);
          setDragId(null);
          setDropTargetId(null);
        }}
        onDragEnd={() => {
          setDragId(null);
          setDropTargetId(null);
        }}
      >
        <button
          type="button"
          className="spatial-board-open"
          data-overflow-hint="fields"
          aria-description={[`#${thread.seqNo}`, roster || executor, count, status, branch, updated, preview].filter(Boolean).join(' · ')}
          aria-label={`打开${kind} ${thread.title}`}
          onClick={() => { if (!dragId) onOpenBoard(thread.id); }}
        >
          <span className="gallery-caption">
            <strong className="gallery-title" data-hint-text="">{thread.title}</strong>
            {state !== 'idle' && <BoardStatus board={thread} compact />}
          </span>
          <span className="gallery-context">
            {preview ? (
              <span className="gallery-summary" data-overflow-hint="" title={branch ? '分支 ' + branch : undefined}>
                <span className="gallery-snippet" data-hint-text="">{preview.slice(0, 180)}</span>
              </span>
            ) : branch ? (
              <span className="gallery-branch">
                <BranchIcon size={13} aria-hidden="true" /><span data-hint-text="">{branch}</span>
              </span>
            ) : <span>#{thread.seqNo}</span>}
            {thread.changedFiles > 0 && <span className="spatial-diff-stat">
              <span className="spatial-diff-add" data-hint-text="">+{thread.addedLines}</span>
              <span className="spatial-diff-del" data-hint-text="">−{thread.removedLines}</span>
            </span>}
          </span>
          <span className="gallery-footer">
            <span className="gallery-team">
              <span className="gallery-lead" aria-hidden="true" data-overflow-hint="" title={teamHint || undefined}>
                {room ? <TeamBotAvatar id={roomLeaderAvatar(thread, bot)} name={bot?.name || '项目经理'} />
                  : <TeamEngineIcon engineId={thread.engineId} size={20} />}
                {portraits.map(worker => {
                  const member = byId.get(worker.botPresetId);
                  return member && <TeamBotAvatar key={worker.id} id={rolePortrait(member)} name={member.name} />;
                })}
              </span>
              {!members.length && <span className="gallery-executor" data-hint-text="">{executor}</span>}
              {!room && <span className="gallery-kind">{kind}</span>}
              {workers.length > portraits.length && <span className="gallery-count">{count}</span>}
            </span>
            <time dateTime={new Date(thread.updatedAt).toISOString()}>{updated}</time>
          </span>
        </button>
        <span className="gallery-actions">
          <GripVertical size={14} className="spatial-board-grip" aria-hidden="true" />
          {onDeleteBoard && (
            <button
              type="button"
              className="spatial-card-delete spatial-board-delete"
              aria-label={`删除${kind} ${thread.title}`}
              title={'删除' + kind}
              draggable={false}
              disabled={deletingId === thread.id}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                void handleDeleteBoard(thread);
              }}
            >
              <Trash2 size={13} />
            </button>
          )}
        </span>
      </article>
    );
  }
  const statusOptions = (Object.keys(filters) as (keyof typeof filters)[]).flatMap<SelectOption>(key => {
    if (key === 'all') return [{ value: key, label: '全部状态' }];
    const count = matches.filter(t => galleryState(t) === key).length;
    return count || filter === key ? [{ value: key, label: filters[key] + ' ' + count }] : [];
  });
  const activeSummary = useMemo(() => {
    let running = 0;
    let needsYou = 0;
    for (const board of roots) {
      if (board.displayState === 'running') running += 1;
      else if (board.displayState === 'needs_you') needsYou += 1;
    }
    return { running, needsYou };
  }, [roots]);
  return (
    <div className="project-gallery" role="main" aria-label={projectName}>
      <div className="project-gallery-stage">
        <header className="gallery-header">
          <div className="gallery-identity">
            {cover && <img src={cover} alt="" width="58" height="48" draggable={false} />}
            <div className="gallery-project-chip">
              <h1><span title={creatingRoom ? undefined : cwd}>{projectName}</span></h1>
              <div className="gallery-summary-line">
                {parent && <span className="gallery-parent">{parent}</span>}
                {!loadingBoards && !!roots.length && <>
                  <span>{search || filter !== 'all'
                    ? `匹配 ${visible.length} 个，共 ${roots.length} 个`
                    : projectContentsLabel(roots)}</span>
                  {activeSummary.needsYou > 0 && (
                    <span className="spatial-folder-pill" data-state="needs_you">
                      <i className="spatial-state-dot" data-state="needs_you" />待处理 {activeSummary.needsYou}
                    </span>
                  )}
                  {activeSummary.running > 0 && (
                    <span className="spatial-folder-pill" data-state="running">
                      <LiveIndicatorGlyph />运行中 {activeSummary.running}
                    </span>
                  )}
                </>}
              </div>
            </div>
          </div>
          <div className="gallery-create-actions">
            <button type="button" className="secondary-button" aria-haspopup="dialog" title="提前组队，选择项目经理和成员" onClick={() => setCreatingRoom(true)}>
              <Users aria-hidden="true" />新建工作空间
            </button>
          </div>
          <ProjectQuestion key={cwd} cwd={cwd} bots={bots} drafts={drafts} excerpts={excerpts} onCreate={onQuickCreate}
            requestChat={requestChat} onChatFocused={onChatFocused} />
          {!!roots.length && (
            <div className="gallery-list-actions">
              <label className="search-field gallery-search">
                <Search size={14} aria-hidden="true" />
                <input ref={searchRef} type="search" aria-label="搜索工作空间" placeholder="搜索工作空间…" autoComplete="off" value={query}
                  onChange={event => setQuery(event.target.value)} />
              </label>
              <div className="gallery-controls">
                <Select label="筛选工作空间状态" value={filter} options={statusOptions}
                  onChange={value => setFilter(value as keyof typeof filters)} />
                <Select label="工作空间排序" value={sortKey(sortPref)} options={sortOptions}
                  onChange={value => {
                    const next = SORT_OPTIONS.find(item => sortKey(item) === value);
                    if (next) updateSortPref({ mode: next.mode, dir: next.dir });
                  }} />
              </div>
            </div>
          )}
        </header>
        <div className="gallery-scroll" ref={viewport}>
          {loadingBoards && !roots.length ? <PageLoading>正在读取工作空间…</PageLoading> : visible.length ? (
            <div ref={reorder.ref} className="spatial-board-grid">
              {visible.map(renderCard)}
            </div>
          ) : roots.length ? (
            <div className="spatial-empty-card spatial-filter-empty">
              <strong>没有匹配的工作空间或对话</strong>
              <span>试试其他关键词，或清除当前筛选。</span>
              <button type="button" className="spatial-secondary-btn" onClick={() => { setQuery(''); setFilter('all'); searchRef.current?.focus(); }}>清除筛选</button>
            </div>
          ) : (
            <section className="spatial-empty-card spatial-gallery-empty" aria-label="空白项目">
              <strong>直接提问，或先组队</strong>
              <span>发送后会自动保存对话，随时可以邀请成员协作。</span>
            </section>
          )}
        </div>
      </div>
      {creatingRoom && <RoomPickerDialog title="新建工作空间" bots={bots} onClose={() => setCreatingRoom(false)}
        create={{ cwd, onCreate: onQuickCreate, hint: drafts.has(cwd) ? '项目首页的文字草稿会带入工作空间，确认发送后再执行。' : '' }} />}
      {confirmation.dialog}
    </div>
  );
}
