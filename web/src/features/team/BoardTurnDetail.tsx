import { interactiveBoard } from './board-reading';
import type { BoardChanges } from './BoardAnswerFiles';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { FileCode2, History, Maximize2, Minimize2, X } from 'lucide-react';
import { Markdown } from '../../shared/markdown/Markdown';
import { Select } from '../../shared/ui/Select';
import { HintButton } from '../../shared/ui/HintButton';
import { JumpToLatestButton } from '../../shared/ui/JumpToLatestButton';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import {
  distanceFromBottom,
  FOLLOW_BOTTOM_THRESHOLD,
  isNearBottom,
  isScrollbarPointerDown,
  nestedScrollableConsumesWheel,
  resolveLiveFollow,
  shouldReleaseFollowOnWheel,
} from '../conversation/transcript/chat-scroll';
import { TurnWhiteboard } from './TurnWhiteboard';
import { BoardCodeReview } from './BoardCodeReview';
import { BoardReading, ReadingOriginals, type BoardReview } from './BoardReading';
import type { LiveSketch } from './board-sketch-model';
import type { ProgressTodo } from './board-progress';
import { formatDisambiguatedFilePills, isReadingDiagramPending, latestReadingDiagram } from './board-reading';
import { BoardImages } from './BoardTools';
import { BoardDiagramViewport } from './BoardDiagramViewport';
import { TeamWorkstreamBlock } from './TeamTraceBlocks';
import { partitionRoomTraceSteps, type RoomToolCallItem, type RoomTraceStep } from './room-trace-text';
import { BOARD_DETAIL_VIEW_ORDER, type BoardDetailView } from './board-detail-view';
import type { BoardRound } from './board';
import { layoutCardScene } from './board-card-layout';
import type { BoardCanvasScene, BoardCardActionEvent, BoardHtmlCard, BoardWidget } from './board-v2';
import type { BoardDrawingRecord, BoardFileRef, TeamThreadEvent } from '../../types/team';

function formatTurnDuration(ms?: unknown): string {
  const n = typeof ms === 'number' && Number.isFinite(ms) ? ms : 0;
  if (n <= 0) return '';
  if (n < 1000) return `${Math.round(n)}ms`;
  if (n < 60_000) return `${(n / 1000).toFixed(1)}s`;
  const m = Math.floor(n / 60_000);
  const s = Math.round((n % 60_000) / 1000);
  return `${m}m ${s}s`;
}

type CardFileItem = BoardFileRef & { removable?: boolean };

const statusLabels: Record<BoardRound['status'], string> = {
  preparing: '正在准备', submitted: '已提交', thinking: '正在思考', working: '正在执行',
  writing: '正在整理回复', running: '正在处理', answered: '已回复', failed: '执行失败',
  stopped: '已停止', interrupted: '已中断', cancelled: '已取消', empty: '本轮没有可绘制的回复',
};

const views: Record<BoardDetailView, string> = { diagram: '图解', full: '对话原文', review: '代码审查' };
type View = BoardDetailView;
type Scene = BoardCanvasScene | BoardWidget | BoardHtmlCard;
function modeName(scene?: Scene | null) {
  if (scene?.kind === 'html') return 'HTML 图解';
  return scene?.kind === 'widget' ? '交互演示' : scene?.imageSlot ? '插画' : '手绘图解';
}

function timeLabel(ms?: number) {
  return ms ? new Date(ms).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }) : '';
}

export function BoardTurnDetail({
  title, plan, review, round, changes, turnEvent, threadId, cwd, live, liveTodos, explicitFiles, extractedPaths, images, scene, fallback,
  selectedId, onSelect, onCardAction, onQuoteElement, onOpenFile, onRemoveFile, onRegenerate, regenerating = false, close, children, footer, initialView,
}: {
  title: string;
  plan?: ReactNode;
  review?: BoardReview;
  round: BoardRound;
  changes?: BoardChanges;
  turnEvent?: TeamThreadEvent;
  threadId: string;
  cwd?: string;
  live: boolean;
  liveTodos?: ProgressTodo[];
  explicitFiles: CardFileItem[];
  extractedPaths: string[];
  images: Record<string, string>;
  scene?: Scene;
  fallback?: BoardCanvasScene;
  selectedId?: string;
  onSelect: (id: string, label: string) => void;
  onCardAction?: (event: BoardCardActionEvent) => void;
  onQuoteElement?: (id: string, label: string) => void;
  onOpenFile?: (path: string) => void;
  onRemoveFile: (path: string) => Promise<void>;
  onRegenerate?: () => void;
  regenerating?: boolean;
  close: () => void;
  children?: ReactNode;
  footer?: ReactNode | ((close: () => void) => ReactNode);
  initialView: View;
}) {
  const { dialogRef, onKeyDown } = useModalDialog();
  const [requested, setView] = useState<View>(initialView);
  const reports = round.codeReviews;
  const view = requested === 'review' && !reports?.length ? 'diagram' : requested;
  const [fullscreen, setFullscreen] = useState(false);
  const id = useId();
  const fullScrollRef = useRef<HTMLDivElement>(null);
  const fullReadingRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(live);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const programmaticClearRafRef = useRef(0);
  const pendingJumpRef = useRef(false);
  const prevLiveRef = useRef(live);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  const syncJumpButton = useCallback((el: HTMLDivElement | null, isLive: boolean, following: boolean) => {
    const next = Boolean(isLive && !following && el && distanceFromBottom(el) > FOLLOW_BOTTOM_THRESHOLD);
    setShowJumpToLatest(prev => (prev === next ? prev : next));
  }, []);

  const setFollowing = useCallback((next: boolean) => {
    followingRef.current = next;
    syncJumpButton(fullScrollRef.current, live, next);
  }, [live, syncJumpButton]);

  const scrollFullToBottom = useCallback((smooth = false) => {
    const el = fullScrollRef.current;
    if (!el) return;
    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (!smooth && Math.abs(el.scrollTop - targetTop) <= 0.5) {
      lastScrollTopRef.current = el.scrollTop;
      return;
    }
    programmaticScrollRef.current = true;
    if (programmaticClearRafRef.current) {
      cancelAnimationFrame(programmaticClearRafRef.current);
      programmaticClearRafRef.current = 0;
    }
    const reduced = document.documentElement.dataset.reducedMotion === 'true'
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (smooth && !reduced) {
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
      el.scrollTop = targetTop;
    }
    lastScrollTopRef.current = el.scrollTop;
    programmaticClearRafRef.current = requestAnimationFrame(() => {
      programmaticClearRafRef.current = 0;
      programmaticScrollRef.current = false;
      if (fullScrollRef.current) lastScrollTopRef.current = fullScrollRef.current.scrollTop;
    });
  }, []);

  useEffect(() => () => {
    if (programmaticClearRafRef.current) cancelAnimationFrame(programmaticClearRafRef.current);
  }, []);

  const jump = (eventId: string) => {
    pendingJumpRef.current = true;
    setFollowing(false);
    setView('full');
    requestAnimationFrame(() => {
      pendingJumpRef.current = false;
      const dest = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('[data-original]') || [])
        .find(el => el.dataset.original === eventId);
      dest?.scrollIntoView({ block: 'start' });
      dest?.focus({ preventScroll: true });
      if (fullScrollRef.current) {
        lastScrollTopRef.current = fullScrollRef.current.scrollTop;
        syncJumpButton(fullScrollRef.current, live, followingRef.current);
      }
    });
  };
  const [records, setRecords] = useState<BoardDrawingRecord[]>([]);
  const [selected, setSelected] = useState('');
  const revision = round.drawing?.revisionId;
  useEffect(() => {
    if (!round.turnId || !revision || live || !window.piApi?.teamBoardHistory) return;
    let disposed = false;
    void window.piApi.teamBoardHistory(threadId, round.turnId)
      .then(list => { if (!disposed) setRecords(list); })
      .catch(() => { if (!disposed) setRecords([]); });
    return () => { disposed = true; };
  }, [threadId, round.turnId, revision, live, round.drawing?.imageStatus]);
  const record = records.find(r => r.revisionId === (selected || revision));
  const active = !record || record.revisionId === revision;
  const visible = useMemo(() => active || !record ? scene
    : record.scene.kind === 'canvas' ? layoutCardScene(record.scene) : record.scene, [scene, active, record]);
  const latestReading = latestReadingDiagram(round.attempts?.at(-1));
  const preferDocument = active && interactiveBoard(latestReading?.scene);
  const drawingActive = regenerating
    || isReadingDiagramPending(round.attempts?.at(-1))
    || round.drawing?.drawingStatus === 'generating'
    || round.drawing?.imageStatus === 'generating';
  const busy = live || drawingActive;
  const fullPrompt = round.prompt?.trim() || title;
  const payload = turnEvent?.payload;
  const modelRaw = typeof payload?.model === 'string' ? payload.model.trim() : '';
  const modelLabel = modelRaw ? (modelRaw.split('/').pop() || modelRaw) : '';
  const artist = typeof payload?.boardArtist === 'string' ? payload.boardArtist.split('/').at(-1) : '';
  const boardSketch = payload?.boardSketch as LiveSketch | undefined;
  const diagramSource = latestReading?.phase === 'manual' ? '绘图模型 · 手动重绘'
    : latestReading && latestReading === payload?.boardPresentation && !payload?.boardDirected
      ? '旧版图解 · 主模型生成'
      : !latestReading && !live && payload?.boardDirected && artist && boardSketch && !boardSketch.opening
        ? '绘图模型 · ' + artist : !latestReading && Number(payload?.readingVersion) >= 2 ? '本地图解' : '';
  const durationLabel = formatTurnDuration(payload?.durationMs);
  const thinking = typeof payload?.thinking === 'string' ? payload.thinking : '';
  const rawToolCalls = Array.isArray(payload?.toolCalls) ? (payload.toolCalls as Array<{
    id: string;
    name: string;
    summary: string;
    arguments?: Record<string, unknown>;
    patch?: string;
    status: string;
    output?: string;
  }>) : [];
  const toolCalls: RoomToolCallItem[] = rawToolCalls.map((item) => ({
    id: item.id,
    name: item.name,
    summary: item.summary,
    arguments: item.arguments,
    patch: item.patch,
    output: item.output,
    status: item.status === 'done' || item.status === 'completed'
      ? 'completed'
      : item.status === 'error' || item.status === 'failed'
        ? 'failed'
        : 'running',
  }));
  const rawSteps = Array.isArray(payload?.steps) ? (payload.steps as RoomTraceStep[]) : undefined;
  const { processSteps, trailingText } = partitionRoomTraceSteps(rawSteps, round.source, { settled: !live, finalContent: payload?.finalContent });
  const hasTrace = Boolean(
    thinking.trim()
    || toolCalls.length > 0
    || processSteps.length > 0,
  );
  const answerText = (
    typeof payload?.finalContent !== 'string' && (Boolean(payload?.error) || (rawSteps?.some(s => s.kind === 'text' && !s.id) && !live))
      ? round.source
      : trailingText
  ).trim();
  const mentionedFiles = useMemo(() => formatDisambiguatedFilePills(extractedPaths), [extractedPaths]);
  const showEmptyStatus = !review && !answerText && !live && !hasTrace;

  const stepsScore = processSteps.reduce((sum, step) => {
    if (step.kind === 'tool') {
      return sum
        + (step.summary?.length ?? 0)
        + (step.output?.length ?? 0)
        + (step.status?.length ?? 0);
    }
    return sum + (step.text?.length ?? 0);
  }, processSteps.length * 17);
  const streamSig = `${live ? 1 : 0}:${answerText.length}:${thinking.length}:${stepsScore}:${toolCalls.map(t => `${t.id}:${t.status}:${t.summary?.length ?? 0}:${t.output?.length ?? 0}`).join(',')}`;

  // When a turn begins streaming while the modal is already open, resume auto-follow
  // unless the user is scrolled up reading earlier content.
  useEffect(() => {
    const wasLive = prevLiveRef.current;
    prevLiveRef.current = live;
    if (live && !wasLive && !pendingJumpRef.current) {
      const el = fullScrollRef.current;
      if (!el || isNearBottom(el, FOLLOW_BOTTOM_THRESHOLD * 2)) {
        followingRef.current = true;
      }
    }
    if (!live) {
      setShowJumpToLatest(false);
    } else {
      syncJumpButton(fullScrollRef.current, live, followingRef.current);
    }
  }, [live, syncJumpButton]);

  // Keep the full transcript view pinned to the live streaming tail synchronously before paint.
  useLayoutEffect(() => {
    if (view !== 'full' || !live || pendingJumpRef.current) return;
    const el = fullScrollRef.current;
    if (!el) return;
    if (followingRef.current) {
      scrollFullToBottom(false);
    } else {
      syncJumpButton(el, true, false);
    }
  }, [view, live, streamSig, fullscreen, scrollFullToBottom, syncJumpButton]);

  // Pin synchronously inside ResizeObserver (which runs pre-paint) so layout reflows
  // never paint a stale frame and snap one frame later.
  useEffect(() => {
    if (view !== 'full' || !live) return;
    const inner = fullReadingRef.current;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pendingJumpRef.current) return;
      if (!followingRef.current) {
        syncJumpButton(fullScrollRef.current, true, false);
        return;
      }
      scrollFullToBottom(false);
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [view, live, scrollFullToBottom, syncJumpButton]);

  const handleFullWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    if (!live || !followingRef.current) return;
    const el = fullScrollRef.current;
    if (!el) return;
    const nested = nestedScrollableConsumesWheel(event.target, el, event.deltaY);
    if (shouldReleaseFollowOnWheel({ deltaX: event.deltaX, deltaY: event.deltaY, nestedScrollable: nested })) {
      programmaticScrollRef.current = false;
      setFollowing(false);
    }
  }, [live, setFollowing]);

  const handleFullPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!live || !followingRef.current) return;
    const el = fullScrollRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (isScrollbarPointerDown({
      targetIsContainer: event.target === el,
      clientX: event.clientX,
      containerLeft: rect.left,
      clientWidth: el.clientWidth,
      offsetWidth: el.offsetWidth,
    })) {
      programmaticScrollRef.current = false;
      setFollowing(false);
    }
  }, [live, setFollowing]);

  const handleFullScroll = useCallback(() => {
    const el = fullScrollRef.current;
    if (!el) return;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    if (!live || programmaticScrollRef.current) return;
    const nextFollowing = resolveLiveFollow(followingRef.current, prevTop, el);
    if (nextFollowing !== followingRef.current) {
      followingRef.current = nextFollowing;
    }
    syncJumpButton(el, true, followingRef.current);
  }, [live, syncJumpButton]);

  const jumpToFullBottom = useCallback(() => {
    setFollowing(true);
    scrollFullToBottom(true);
  }, [scrollFullToBottom, setFollowing]);

  return createPortal(
    <dialog ref={dialogRef} className="board-modal board-detail-modal" aria-label={title}
      data-fullscreen={fullscreen || undefined}
      onKeyDown={onKeyDown} onContextMenu={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) close(); }}
      onCancel={e => {
        e.preventDefault();
        const toggle = e.currentTarget.querySelector<HTMLButtonElement>(
          '.board-detail-body:not([hidden]) > .turn-activity .progress-toggle[aria-expanded=true]',
        );
        if (toggle) toggle.click();
        else if (fullscreen) setFullscreen(false);
        else close();
      }}>
      <div className="board-detail-shell">
        <header className="board-detail-header">
          <strong className="board-detail-title" title={fullPrompt}>{title}</strong>
          {view === 'diagram' && active && diagramSource && !drawingActive &&
            <span className="board-detail-source" title={diagramSource}>{diagramSource}</span>}
          {drawingActive && (
            <span className="turn-status-badge" data-tone="running" role="status" aria-live="polite">
              <span className="turn-status-dot is-pulse" aria-hidden="true" />
              <span>{round.drawing?.imageStatus === 'generating' ? '生成配图中' : '生成图解中'}</span>
            </span>
          )}
          {view === 'diagram' && records.length > 1 && (
            <Select className="board-revisions" label="绘图历史" leadingIcon={<History size={14} />}
              value={active ? '' : selected} onChange={setSelected}
              options={[
                { value: '', label: '当前版本', description: modeName(scene) },
                ...records.filter(r => r.revisionId !== revision).map(r => ({
                  value: r.revisionId, label: modeName(r.scene) + ' · ' + (timeLabel(r.trace?.completedAt) || '历史版本'),
                  description: r.trace?.model,
                })),
              ]} />
          )}
          <div className="board-detail-view-tabs" role="tablist" aria-label="本轮内容">
            {BOARD_DETAIL_VIEW_ORDER.filter(key => key !== 'review' || reports?.length).map(key => <button key={key} type="button" role="tab"
              aria-selected={view === key} tabIndex={view === key ? 0 : -1}
              id={id + key} aria-controls={id + key + '-panel'} onClick={() => setView(key)}
              onKeyDown={e => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                e.preventDefault();
                const tabs = Array.from(e.currentTarget.parentElement!.querySelectorAll('button'));
                const tab = tabs[(tabs.indexOf(e.currentTarget) + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length];
                tab.focus();
                tab.click();
              }}>{views[key]}</button>)}
          </div>
          <div className="board-detail-actions">
            <button
              type="button"
              className="board-detail-icon-btn board-detail-fullscreen"
              aria-label={fullscreen ? '退出全屏' : '全屏'}
              title={fullscreen ? '退出全屏' : '全屏'}
              aria-pressed={fullscreen}
              onClick={() => setFullscreen(v => !v)}
            >
              {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <button type="button" className="board-detail-icon-btn board-detail-close" aria-label="关闭" title="关闭" onClick={close}>
              <X size={17} />
            </button>
          </div>
        </header>
        <div hidden={view !== 'diagram'} role="tabpanel" id={id + 'diagram-panel'} aria-labelledby={id + 'diagram'}
          className="board-detail-body" data-view="diagram">
          {(!visible || preferDocument) ? <BoardReading turnEvent={turnEvent} cwd={cwd}
              changes={changes && { ...changes, open: path => { close(); changes.open(path); } }}
              threadId={threadId}
              images={images}
              round={round}
              live={live}
              liveTodos={liveTodos}
              plan={plan}
              review={review}
              onReview={() => setView('full')}
              onCodeReview={() => setView('review')}
              cardState={active ? round.drawing?.cardState : undefined}
              onSource={jump}
              onOpenFile={onOpenFile ? (path) => { close(); onOpenFile(path); } : undefined}
              onCardAction={active && onCardAction ? (ev) => {
                if (ev.action === 'branch' || ev.action === 'quote') close();
                onCardAction(ev);
              } : undefined}
              onRegenerate={onRegenerate}
              regenerating={regenerating}
              renderViewport={(page, activity) => <>
                <TurnWhiteboard
                  key={round.turnId || round.id}
                  threadId={threadId}
                  answerId={round.turnId}
                  hasDiagram={Boolean(latestReading)}
                  generating={drawingActive}
                  onRegenerate={!live && !drawingActive ? onRegenerate : undefined}
                >
                  {page}
                </TurnWhiteboard>
                {activity && <div className="turn-activity">{activity}</div>}
              </>}
            />
            : <div className="board-detail-diagram-stage">
            <BoardDiagramViewport
              key={selected || revision || visible.kind}
              scene={visible.kind === 'canvas' ? visible : undefined}
              widget={visible.kind === 'widget' ? visible : undefined}
              htmlCard={visible.kind === 'html' ? visible : undefined}
              cardState={active ? round.drawing?.cardState : undefined}
              fallback={active ? fallback : undefined}
              images={images}
              live={active && busy}
              selectedId={active ? selectedId : undefined}
              onSelect={active ? onSelect : () => {}}
              onCardAction={active && onCardAction ? (ev) => {
                if (ev.action === 'branch' || ev.action === 'quote') close();
                onCardAction(ev);
              } : undefined}
              onQuoteElement={active && onQuoteElement ? (elementId, label) => { close(); onQuoteElement(elementId, label); } : undefined}
            />
          </div>}
        </div>
        {!!reports?.length && <div hidden={view !== 'review'} role="tabpanel" id={id + 'review-panel'}
          aria-labelledby={id + 'review'} className="board-detail-body" data-view="review">
          <BoardCodeReview reports={reports} changes={changes && { ...changes, open: path => { close(); changes.open(path); } }} />
        </div>}
        <div hidden={view !== 'full'} role="tabpanel" id={id + 'full-panel'} aria-labelledby={id + 'full'}
          className="board-detail-full-stage">
          <div
            ref={fullScrollRef}
            className="board-detail-body"
            data-view="full"
            onWheel={handleFullWheel}
            onPointerDown={handleFullPointerDown}
            onScroll={handleFullScroll}
          >
            <div ref={fullReadingRef} className="board-detail-reading">
            <section className="board-detail-prompt" aria-label="提问内容">
              <span className="board-detail-section-label">提问</span>
              <p>{fullPrompt}</p>
            </section>
            <ReadingOriginals events={round.attempts?.slice(0, -1)} />
            {children}
            <div className="board-detail-meta" data-original={round.turnId} tabIndex={-1}>
              {[modelLabel, durationLabel, !review && !showEmptyStatus && (live || round.status !== 'answered') ? statusLabels[round.status] : ''].filter(Boolean).join(' · ')}
            </div>
            {hasTrace && (
              <section className="board-detail-trace" aria-label="思考与工具执行过程">
                <TeamWorkstreamBlock
                  steps={processSteps}
                  thinking={thinking}
                  toolCalls={toolCalls}
                  isStreaming={live}
                  hasText={Boolean(answerText)}
                  cwd={cwd}
                />
              </section>
            )}

            {answerText ? (
              <section className="board-detail-answer" aria-label="完整回答">
                <Markdown codeChrome streaming={live}>{answerText}</Markdown>
              </section>
            ) : showEmptyStatus && (
              <div className="board-detail-empty">{statusLabels[round.status]}</div>
            )}

            <ReadingOriginals events={round.evidence} />
            <BoardImages
              threadId={threadId}
              cwd={cwd}
              round={round}
              images={images}
              files={explicitFiles}
              onOpenFile={path => { close(); onOpenFile?.(path); }}
              onRemoveFile={onRemoveFile}
              portalRoot={dialogRef.current}
            />

            {typeof footer === 'function' ? footer(close) : footer}

            {mentionedFiles.length > 0 && onOpenFile && (
              <section className="board-detail-files" aria-label="回答提及的文件">
                <span className="board-detail-section-label">回答中提及的文件</span>
                <div className="board-files">
                  {mentionedFiles.map(({ path, label }) => (
                    <HintButton
                      key={path}
                      hint={path}
                      placement="above"
                      className="board-file-pill"
                      onClick={() => { close(); onOpenFile(path); }}
                    >
                      <FileCode2 size={13} aria-hidden="true" />
                      <span>{label}</span>
                    </HintButton>
                  ))}
                </div>
              </section>
            )}
            </div>
          </div>
          {showJumpToLatest && (
            <JumpToLatestButton label="回到底部" onClick={jumpToFullBottom} />
          )}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
