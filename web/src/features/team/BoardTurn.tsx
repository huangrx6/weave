import { interactiveBoard } from './board-reading';
import { finishFollowing, followStep, readingAnchor, restoreReading, type ReadingAnchor } from './board-reading-anchor';
import type { BoardChanges } from './BoardAnswerFiles';
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity, ArrowDown, ArrowUp, BookOpenText, Copy, GitFork, Layers, Maximize2,
  Paperclip, PencilLine, Play, Quote, Settings2, Sparkles, Square, Trash2,
} from 'lucide-react';
import { BoardReading, type BoardReview } from './BoardReading';
import type { ProgressTodo } from './board-progress';
import { isReadingDiagramPending, latestReadingDiagram } from './board-reading';
import { EmptyDrawing } from './BoardDrawingPen';
import { BoardTurnDetail } from './BoardTurnDetail';
import { resolveBoardDetailInitialView, type BoardDetailView } from './board-detail-view';
import { outlineScene } from './board-outline';
import { useToast } from '../../shared/ui/Toast';
import { canDrawRound, canReferenceRound, drawingNotice, type BoardRound } from './board';
import { boardTurnTitle, localDrawing } from './board-local';
import { attachPicture } from './board-attachments';
import { BoardAttachDialog } from './BoardTools';
import { BoardCanvasV2 } from './BoardCanvasV2';
import { layoutCardScene } from './board-card-layout';
import { BoardHtmlCardFrame } from './BoardHtmlCardFrame';
import { BoardWidgetFrame } from './BoardWidgetFrame';
import type { BoardCardActionEvent } from './board-v2';
import type { BoardFileRef, TeamThreadEvent } from '../../types/team';

type CardFileItem = BoardFileRef & { removable?: boolean };

function mergeExplicitCardFiles(
  referenced: readonly BoardFileRef[] | undefined,
  attached: readonly BoardFileRef[] | undefined,
): CardFileItem[] {
  const map = new Map<string, CardFileItem>();
  for (const item of referenced || []) {
    map.set(`${item.kind}:${item.path}`, { ...item });
  }
  for (const item of attached || []) {
    const key = `${item.kind}:${item.path}`;
    const existing = map.get(key);
    map.set(key, existing ? { ...existing, removable: true } : { ...item, removable: true });
  }
  return Array.from(map.values());
}

type CardMenuState = {
  x: number;
  y: number;
  element?: { id: string; label: string };
};

function BoardCardMenu({
  menu,
  ready,
  live,
  inContext,
  hasAnswer,
  onClose,
  onQuoteElement,
  onContinue,
  onExpand,
  onSource,
  onInspectRequests,
  onToggleContext,
  onStop,
  onRetry,
  retryLabel,
  onRegenerate,
  onCancelDraw,
  hasDiagram,
  drawingBusy,
  onSettings,
  onAttach,
  needsAttention,
  onCopy,
  onDelete,
}: {
  menu: CardMenuState;
  ready: boolean;
  live: boolean;
  inContext?: boolean;
  hasAnswer: boolean;
  onClose: () => void;
  onQuoteElement?: (id: string, label: string) => void;
  onContinue?: () => void;
  onExpand: () => void;
  onSource: () => void;
  onInspectRequests?: () => void;
  onToggleContext?: () => void;
  onStop?: () => void;
  onRetry?: () => void;
  retryLabel?: string;
  onRegenerate?: () => void;
  onCancelDraw?: () => void;
  hasDiagram?: boolean;
  drawingBusy?: boolean;
  onSettings: (point: { x: number; y: number }) => void;
  onAttach: () => void;
  needsAttention?: boolean;
  onCopy: () => void;
  onDelete?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 10;
    const left = Math.max(pad, Math.min(menu.x, window.innerWidth - rect.width - pad));
    const top = Math.max(pad, Math.min(menu.y, window.innerHeight - rect.height - pad));
    setPos({ left, top });
    el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
  }, [menu.x, menu.y]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const closeNow = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', closeNow, { passive: true });
    window.addEventListener('resize', closeNow);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', closeNow);
      window.removeEventListener('resize', closeNow);
    };
  }, [onClose]);

  const elLabel = menu.element?.label?.trim();
  const shortEl = elLabel && elLabel.length > 12 ? `${elLabel.slice(0, 12)}…` : elLabel;

  return createPortal(
    <div
      ref={ref}
      className="board-card-menu"
      role="menu"
      aria-label="画板节点操作"
      style={{ left: pos.left, top: pos.top }}
      onClick={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
      onContextMenu={e => { e.preventDefault(); e.stopPropagation(); }}
      onKeyDown={e => {
        if ((e.target as Element).closest('textarea') || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(index + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length]?.focus();
      }}
    >
      {menu.element && elLabel && ready && onQuoteElement && (
        <>
          <button
            type="button"
            role="menuitem"
            className="board-card-menu-item is-accent"
            onClick={() => {
              onClose();
              onQuoteElement(menu.element!.id, elLabel);
            }}
          >
            <Quote size={13} />
            <span>引用「{shortEl}」</span>
          </button>
          <div className="board-card-menu-sep" role="separator" />
        </>
      )}

      {onStop && <button type="button" role="menuitem" className="board-card-menu-item is-danger"
        onClick={() => { onClose(); onStop(); }}>
        <Square size={13} /><span>停止回答</span>
      </button>}

      {!live && !ready && onRetry && (
        <button type="button" role="menuitem" className="board-card-menu-item is-accent" onClick={() => { onClose(); onRetry(); }}>
          <Play size={13} />
          <span>{retryLabel || '继续执行'}</span>
        </button>
      )}

      {onContinue && (
        <button type="button" role="menuitem" className="board-card-menu-item"
          title={ready ? '从此节点派生分支继续提问' : '带着当前执行现场继续提问'}
          onClick={() => { onClose(); onContinue(); }}>
          <GitFork size={13} />
          <span>{ready ? '继续提问' : '基于现场追问'}</span>
        </button>
      )}

      <button type="button" role="menuitem" className="board-card-menu-item" onClick={() => { onClose(); onExpand(); }}>
        <Maximize2 size={13} />
        <span>{needsAttention ? '处理待办' : '查看详情'}</span>
      </button>

      <button type="button" role="menuitem" className="board-card-menu-item" title="跳转到对话页查看原文" onClick={() => { onClose(); onSource(); }}>
        <BookOpenText size={13} />
        <span>查看对话</span>
      </button>

      {onInspectRequests && (
        <button type="button" role="menuitem" className="board-card-menu-item" title="查看本轮网络与模型调用详情" onClick={() => { onClose(); onInspectRequests(); }}>
          <Activity size={13} />
          <span>调用记录</span>
        </button>
      )}

      {onToggleContext && (
        <button type="button" role="menuitem" className="board-card-menu-item" title={inContext ? '下次提问不再携带本轮上下文' : '下次提问携带本轮上下文'} onClick={() => { onClose(); onToggleContext(); }}>
          <Layers size={13} />
          <span>{inContext ? '移出上下文' : '加入上下文'}</span>
        </button>
      )}

      {drawingBusy && onCancelDraw ? (
        <button
          type="button"
          role="menuitem"
          className="board-card-menu-item is-danger"
          onClick={() => { onClose(); onCancelDraw(); }}
        >
          <Square size={13} />
          <span>停止生成图解</span>
        </button>
      ) : ready && hasAnswer && onRegenerate && (
        <button
          type="button"
          role="menuitem"
          className="board-card-menu-item"
          onClick={() => { onClose(); onRegenerate(); }}
        >
          <Sparkles size={13} />
          <span>{hasDiagram ? '重新生成图解' : '生成图解'}</span>
        </button>
      )}

      <button type="button" role="menuitem" aria-haspopup="menu" className="board-card-menu-item" onClick={() => { onClose(); onSettings({ x: pos.left, y: pos.top }); }}>
        <Settings2 size={13} /><span>图解设置</span>
      </button>

      {(ready || hasAnswer || onDelete) && <div className="board-card-menu-sep" role="separator" />}

      {ready && (
        <button type="button" role="menuitem" className="board-card-menu-item" title="为本轮挂载文件或配图" onClick={() => { onClose(); onAttach(); }}>
          <Paperclip size={13} /><span>添加附件</span>
        </button>
      )}
      {hasAnswer && (
        <button type="button" role="menuitem" className="board-card-menu-item" onClick={() => { onClose(); onCopy(); }}>
          <Copy size={13} />
          <span>复制回答</span>
        </button>
      )}

      {onDelete && (
        <>
          {(ready || hasAnswer) && <div className="board-card-menu-sep" role="separator" />}
          <button type="button" role="menuitem" className="board-card-menu-item is-danger" title="删除本轮问答及其后续分支" onClick={() => { onClose(); onDelete(); }}>
            <Trash2 size={13} />
            <span>删除</span>
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

export function BoardTurn({
  round,
  onLocateReview,
  reviewProgress,
  threadId,
  cwd,
  title,
  live,
  liveTodos,
  turnEvent,
  selectedId,
  inContext,
  onSelect,
  onCardAction,
  onQuoteElement,
  onToggleContext,
  onSource,
  onInspectRequests,
  onContinue,
  onSettings,
  onOpenFile,
  onStop,
  onRetry,
  retryLabel,
  attentionLabel,
  onDelete,
  children,
  review,
  planPreview,
  changes,
  footer,
  blueprint,
  needsAttention,
}: {
  round: BoardRound;
  onLocateReview?: () => void;
  reviewProgress?: import('../../types/team').TeamReviewProgress;
  threadId: string;
  cwd?: string;
  title: string;
  live: boolean;
  liveTodos?: ProgressTodo[];
  turnEvent?: TeamThreadEvent;
  selectedId?: string;
  inContext?: boolean;
  onSelect: (id: string, label: string) => void;
  onCardAction?: (event: BoardCardActionEvent) => void;
  onQuoteElement?: (id: string, label: string) => void;
  onToggleContext?: () => void;
  onSource: () => void;
  onInspectRequests?: () => void;
  onContinue: () => void;
  onSettings: (point: { x: number; y: number }) => void;
  onOpenFile?: (path: string) => void;
  onStop?: () => Promise<void>;
  onRetry?: () => void;
  retryLabel?: string;
  attentionLabel?: string;
  onDelete?: () => Promise<void>;
  children?: ReactNode;
  review?: BoardReview;
  planPreview?: ReactNode;
  changes?: BoardChanges;
  footer?: ReactNode | ((close: () => void) => ReactNode);
  blueprint?: boolean;
  needsAttention?: boolean;
}) {
  const toast = useToast();
  const [images, setImages] = useState<Record<string, string>>({});
  const [attaching, setAttaching] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [requestedView, setRequestedView] = useState<BoardDetailView>();
  const report = round.codeReviews?.at(-1);
  const reviewLabel = reviewProgress ? (reviewProgress.stage === 'failed' ? '审查未完成' : '审查中')
    : report?.mustFix ? '审查 · ' + report.mustFix + ' 项必改'
      : report?.verdict === 'approved' ? '审查通过' : '审查 · ' + report?.label;
  const [regenerating, setRegenerating] = useState(false);
  const [menu, setMenu] = useState<CardMenuState | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedToBottomRef = useRef(true);
  const readingMark = useRef<ReadingAnchor | undefined>(undefined);
  const followedTop = useRef(0);
  const followMark = useRef<ReturnType<typeof readingAnchor>>(undefined);
  const [showOverview, setShowOverview] = useState(false);
  const [guideEpoch, setGuideEpoch] = useState(0);
  const [readingBack, setReadingBack] = useState(false);
  const ready = canDrawRound(round);
  const referenceable = canReferenceRound(round);
  const source = useDeferredValue(round.source);
  const savedScene = round.drawing?.scene;
  const needsOutline = Boolean(savedScene && ((savedScene.kind === 'widget' || savedScene.kind === 'html') && !round.drawing?.fallbackScene));
  const { blocks, paths } = useMemo(() => localDrawing({ source: expanded || needsOutline ? source : '' }),
    [source, expanded, needsOutline]);
  const outline = useMemo(() => needsOutline ? outlineScene(blocks) : undefined, [blocks, needsOutline]);
  const explicitFiles = useMemo(
    () => mergeExplicitCardFiles(round.referencedFiles, round.attachedFiles),
    [round.referencedFiles, round.attachedFiles],
  );
  const explicitWorkspaceSet = useMemo(
    () => new Set(explicitFiles.filter(f => f.kind === 'workspace').map(f => f.path)),
    [explicitFiles],
  );
  const extractedPaths = useMemo(
    () => paths.filter(p => !explicitWorkspaceSet.has(p)),
    [paths, explicitWorkspaceSet],
  );
  const removeAttachedFile = async (filePath: string) => {
    if (!round.turnId || !window.piApi?.teamBoardRemoveFile) return;
    try {
      await window.piApi.teamBoardRemoveFile(threadId, { answerEventId: round.turnId, path: filePath });
    } catch (e) {
      toast.error(e);
    }
  };
  const copyAnswer = async () => {
    const text = round.source.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast.info('已复制回答内容');
    } catch {
      toast.error('复制失败');
    }
  };
  const latestAttempt = round.attempts?.at(-1);
  const latestReading = latestReadingDiagram(latestAttempt);
  const preferDocument = interactiveBoard(latestReading?.scene);
  const hasDiagram = Boolean(savedScene || latestReading);
  const regenerateDiagram = async () => {
    if (!round.turnId || regenerating || !window.piApi?.teamBoardDraw) return;
    setRegenerating(true);
    try {
      const result = await window.piApi.teamBoardDraw(threadId, {
        answerEventId: round.turnId,
      });
      if (result?.reason === 'local') {
        toast.info('当前未开启 AI 图解，请先在「图解设置」中选择模型');
      } else if (result?.reason === 'no_model') {
        toast.info('未找到可用的图解模型，请在「图解设置」中选择模型');
      } else if (result?.reason === 'timeout') {
        toast.error('图解生成超时，已保留当前内容');
      } else if (result?.reason === 'invalid_board') {
        toast.error('模型返回的图解格式不完整，已保留当前内容');
      } else if (result?.reason === 'rejected') {
        toast.info('本次建议与当前画板冲突，已保留当前内容');
      } else if (result?.reason === 'incomplete') {
        toast.info(result.completedBlocks
          ? '生成中断，已保留 ' + result.completedBlocks + ' 个完整图块'
          : '模型停止输出，未收到完整图块');
      } else if (result?.reason && !['skipped', 'stale', 'cancelled'].includes(result.reason)) {
        toast.error('图解生成未能完成，已保留当前内容');
      }
    } catch (err) {
      toast.error(err);
    } finally {
      setRegenerating(false);
    }
  };
  const cancelDiagram = async () => {
    if (!round.turnId || !window.piApi?.teamBoardCancelDraw) return;
    try {
      await window.piApi.teamBoardCancelDraw(threadId, { answerEventId: round.turnId });
    } catch (err) {
      toast.error(err);
    } finally {
      setRegenerating(false);
    }
  };
  const frame = round.drawing?.drawingProgress?.preview || savedScene;
  const scene = useMemo(() => frame?.kind === 'canvas' ? layoutCardScene(frame) : frame || outline, [frame, outline]);
  const fallback = useMemo(() => round.drawing?.fallbackScene
    ? layoutCardScene(round.drawing.fallbackScene) : outline, [round.drawing?.fallbackScene, outline]);
  const imagePending = round.drawing?.imageStatus === 'generating';
  const isGenerating = round.drawing?.drawingStatus === 'generating';
  const readingPending = isReadingDiagramPending(round.attempts?.at(-1));
  const drawingBusy = regenerating || isGenerating || imagePending || readingPending;
  const sketch = round.attempts?.at(-1)?.payload.boardSketch as { finishing?: boolean } | undefined;
  const busy = live || drawingBusy || !!sketch?.finishing;
  const showReading = !!review || !frame || preferDocument;
  const reviewId = review?.gate.eventId;
  useEffect(() => {
    pinnedToBottomRef.current = true;
    readingMark.current = undefined;
    followedTop.current = 0;
    followMark.current = undefined;
    setShowOverview(false);
    setReadingBack(false);
  }, [round.turnId]);
  const previouslyBusy = useRef(false);
  useLayoutEffect(() => {
    const settled = previouslyBusy.current && !busy;
    previouslyBusy.current = busy;
    if (busy || reviewId) setShowOverview(false);
    if (settled) {
      if (!pinnedToBottomRef.current && showReading && scrollRef.current) {
        restoreReading(scrollRef.current, readingMark.current);
      }
      readingMark.current = undefined;
    }
    if (reviewId) {
      if (scrollRef.current && pinnedToBottomRef.current) scrollRef.current.scrollTop = 0;
      return;
    }
    if (!settled || !showReading || !pinnedToBottomRef.current) return;
    // Don't rewind a long answer on the last token. Preserve the same
    // public passage even as the pinned miniature expands above it.
    const el = scrollRef.current;
    if (!el) return;
    const release = restoreReading(el, followMark.current, true);
    const overview = el.querySelector('.board-wave, .answer-map, .board-outline:not([hidden]), .paper-region[data-diagram], .answer-drawing');
    setShowOverview(!!overview && el.scrollTop > 16);
    const stop = followMark.current && el.scrollTop > 16 ? finishFollowing(el) : undefined;
    return () => { stop?.(); release?.(); };
  }, [busy, showReading, reviewId, round.turnId]);
  useLayoutEffect(() => {
    if (reviewId || !showReading || !busy) return;
    const el = scrollRef.current;
    const page = el?.firstElementChild;
    if (!el || !(page instanceof HTMLElement)) return;
    // A diagram can be shorter than its Markdown. Keep just the space the
    // reader has reached until the next lines fill it. Otherwise Chromium
    // clamps scrollTop before we can restore the visible passage.
    const rememberPosition = () => {
      followedTop.current = el.scrollTop;
      const lane = page.querySelector('.board-writing');
      // A replacement answer must not leave a viewport of empty space.
      const available = lane ? parseFloat(getComputedStyle(lane).marginTop) : 0;
      if (el.scrollTop && available < el.clientHeight / 2 && (lane || page.querySelector('.board-guide'))) {
        page.style.setProperty('--board-reached', Math.ceil(el.scrollTop + el.clientHeight) + 'px');
      } else page.style.removeProperty('--board-reached');
    };
    let frame = 0;
    let previous = 0;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.reducedMotion === 'true';
    const advance = (now: number) => {
      frame = 0;
      if (!pinnedToBottomRef.current) return;
      const elapsed = Math.min(32, Math.max(8, now - previous));
      previous = now;
      const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (gap > 0.5) {
        el.scrollTop += reduce ? gap : followStep(gap, elapsed);
        rememberPosition();
        if (!reduce && gap > 2) frame = requestAnimationFrame(advance);
      }
      followMark.current = readingAnchor(el);
    };
    const follow = () => {
      // Collapsing the question or replacing a long draft can remove all
      // overflow without a scroll event. Resume following on the next addition.
      if (!pinnedToBottomRef.current && el.scrollHeight <= el.clientHeight + 1 &&
          !el.querySelector('.cast-return:focus, .cast-walk .cast-entry-text > strong:focus, .answer-map .map-proof, .answer-graph[data-fit], :is(.reading-previous, .sketch-question-full, .cast-quote, .paper-original, .answer-reference)[open]')) {
        pinnedToBottomRef.current = true;
        setReadingBack(false);
      }
      if (pinnedToBottomRef.current) {
        // Compensate layout ABOVE the reader immediately. Only the new
        // content below the last visible passage needs to be followed.
        restoreReading(el, followMark.current);
        rememberPosition();
        if (!frame) {
          previous = performance.now();
          frame = requestAnimationFrame(advance);
        }
      } else {
        restoreReading(el, readingMark.current);
        setReadingBack(el.scrollHeight > el.clientHeight + 1 || !!el.querySelector('.map-proof'));
      }
    };
    follow();
    const resize = new ResizeObserver(follow);
    resize.observe(page);
    resize.observe(el);
    // ResizeObserver runs after animation-frame callbacks. Reconcile a
    // replaced paragraph before those callbacks and cover same-height swaps.
    const changes = new MutationObserver(() => {
      if (pinnedToBottomRef.current && followMark.current && el.scrollTop === followedTop.current) {
        restoreReading(el, followMark.current);
        rememberPosition();
      }
      const mark = readingMark.current;
      if (mark && !pinnedToBottomRef.current && (el.scrollTop === mark.top ||
        el.scrollTop + el.clientHeight >= el.scrollHeight - 1)) restoreReading(el, mark);
    });
    changes.observe(page, { subtree: true, childList: true, characterData: true });
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      changes.disconnect();
      page.style.removeProperty('--board-reached');
    };
  }, [showReading, busy, reviewId, round.turnId]);
  const allAssets = useMemo(() => {
    const list = [...(round.userImages || []), ...(round.drawing?.assets || [])];
    const seen = new Set<string>();
    return list.filter(a => {
      if (seen.has(a.assetId)) return false;
      seen.add(a.assetId);
      return true;
    });
  }, [round.userImages, round.drawing?.assets]);
  const ids = allAssets.map(a => `${a.ownerEventId || round.turnId || ''}:${a.assetId}`).join(',');

  useEffect(() => {
    setImages({});
    if (!ids || !surface.current) return;
    let disposed = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      void Promise.all(allAssets.map(async asset => {
        const eventId = asset.ownerEventId || round.turnId;
        if (!eventId) return [asset.assetId, ''] as const;
        const src = await window.piApi.teamBoardImage(threadId, { assetId: asset.assetId, answerEventId: eventId }).catch(() => null);
        return [asset.assetId, src || ''] as const;
      })).then(pairs => { if (!disposed) setImages(Object.fromEntries(pairs)); });
    }, { rootMargin: '400px' });
    observer.observe(surface.current);
    return () => { disposed = true; observer.disconnect(); };
  }, [threadId, round.turnId, ids]);

  const singleLineTitle = useMemo(() => boardTurnTitle(title || round.prompt || '未命名节点') || title, [title, round.prompt]);

  // Only the page scrolls. Keep the same scroll host (and reading position)
  // when the solver finishes before the artist or a decision takes over.
  const renderViewport = (page: ReactNode, activity: ReactNode) => {
    const latest = busy && !review && readingBack && <button type="button" className="ink-latest" onClick={() => {
      pinnedToBottomRef.current = true;
      readingMark.current = undefined;
      followMark.current = undefined;
      setReadingBack(false);
      setGuideEpoch(value => value + 1);
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        followedTop.current = scrollRef.current.scrollTop;
      }
    }}><ArrowDown size={14} />回到最新</button>;
    return <>
      <div ref={scrollRef} className="turn-content-scroll" data-scroll="" data-follow={busy && !readingBack || undefined}
        onFocusCapture={e => {
          if (!busy) return;
          if (!e.target.matches('h1,h2,h3,[data-chapter-level],.answer-graph button:focus-visible, .cast-return:focus-visible, .cast-walk .cast-entry-text > strong')) return;
          pinnedToBottomRef.current = false;
          readingMark.current = readingAnchor(e.currentTarget, e.target);
          setReadingBack(true);
        }}
        onClickCapture={e => {
          const readingControl = (e.target as Element).closest('.answer-graph button, .cast-return');
          if (busy && readingControl) {
            pinnedToBottomRef.current = false;
            followMark.current = undefined;
            readingMark.current = undefined;
            setReadingBack(true);
            return;
          }
          const source = (e.target as Element).closest<HTMLElement>('.answer-reference:not([open]) > summary');
          if (busy && source) {
            pinnedToBottomRef.current = false;
            readingMark.current = readingAnchor(e.currentTarget, source);
            setReadingBack(true);
            return;
          }
          if (busy && (e.target as Element).closest(':is(.answer-map,.board-wave) button')) {
            // A click on the pinned miniature opens the full map in place.
            e.currentTarget.scrollTop = 0;
          }
          if ((e.target as Element).closest(':is(.board-wave,.answer-map,.answer-pages,.answer-table-link,.board-outline,.paper-chapters) button, :is(.reading-previous, .sketch-question-full, .cast-quote, .paper-original, .answer-reference):not([open]) > summary')) {
            pinnedToBottomRef.current = false;
            readingMark.current = undefined;
            setReadingBack(e.currentTarget.scrollHeight > e.currentTarget.clientHeight + 1 ||
              !!(e.target as Element).closest('.answer-map button[aria-expanded=false]'));
          }
        }}
        onScroll={e => {
          const el = e.currentTarget;
          if (!busy && el.scrollTop <= 16) setShowOverview(false);
          // A streamed paragraph may grow again before the scroll event
          // for our previous follow. Only the reader can unpin that scroll.
          if (busy && pinnedToBottomRef.current && el.scrollTop === followedTop.current) return;
          if (busy && readingMark.current?.top === el.scrollTop) return;
          followMark.current = undefined;
          pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 28 &&
            !el.querySelector('.answer-map .map-proof, .answer-graph[data-fit]');
          readingMark.current = busy && !pinnedToBottomRef.current ? readingAnchor(el) : undefined;
          setReadingBack(!pinnedToBottomRef.current);
        }}>
        {page}
      </div>
      {activity ? <div className="turn-activity">{activity}{latest}</div> : latest}
    </>;
  };

  const openContextMenuAt = (x: number, y: number, targetEl?: Element | null) => {
    const hit = targetEl?.closest<HTMLElement>('[data-scene-element]');
    const hitId = hit?.dataset.sceneElement;
    const hitLabel = hit?.dataset.sceneLabel || hit?.getAttribute('aria-label') || hit?.textContent?.trim();
    if (hitId && hitLabel) {
      onSelect(hitId, hitLabel);
      setMenu({ x, y, element: { id: hitId, label: hitLabel } });
    } else {
      setMenu({ x, y });
    }
  };

  return <div className="turn-surface" ref={surface}
    data-drawing={busy || undefined} aria-busy={busy} role="group" tabIndex={0}
    aria-label={singleLineTitle} aria-haspopup="menu" aria-keyshortcuts="Enter Shift+F10"
    onKeyDown={e => {
      if (!e.currentTarget.contains(e.target as Node)) return;
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        e.stopPropagation();
        const rect = (e.target as Element).getBoundingClientRect();
        openContextMenuAt(rect.left + 16, rect.top + 36, e.target as Element);
      } else if (e.key === 'Enter' && e.target === e.currentTarget) {
        e.preventDefault();
        setExpanded(true);
      }
    }}
    onDoubleClick={e => {
      e.stopPropagation();
      const target = e.target as Element;
      if (e.currentTarget.contains(target) && !target.closest('button, input, textarea, select, label, a, summary, [role="button"], [role="tab"], [role="slider"]')) setExpanded(true);
    }}
    onContextMenu={e => {
      if (!e.currentTarget.contains(e.target as Node) || (e.target as Element).closest('input,textarea')) return;
      e.preventDefault();
      e.stopPropagation();
      openContextMenuAt(e.clientX, e.clientY, e.target as Element);
    }}
    onDragOver={e => {
      if (ready && e.dataTransfer.types.includes('Files')) e.preventDefault();
    }} onDrop={e => {
      e.preventDefault();
      const file = e.dataTransfer.files[0];
      if (!file || !round.turnId || !ready) return;
      if (['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
        void attachPicture(threadId, round.turnId, file).catch(err => toast.error(err));
      } else if (window.piApi?.saveUpload && window.piApi?.teamBoardAttachFiles) {
        const reader = new FileReader();
        reader.onload = () => {
          const raw = String(reader.result || '');
          const idx = raw.indexOf(',');
          const data = idx >= 0 ? raw.slice(idx + 1) : raw;
          void window.piApi.saveUpload({ name: file.name, mime: file.type || 'application/octet-stream', data })
            .then(saved => window.piApi.teamBoardAttachFiles(threadId, {
              answerEventId: round.turnId!,
              files: [{ kind: 'attachment', path: saved.path, name: saved.name || file.name, marker: saved.marker }],
            }))
            .then(() => toast.success(`已挂载文件「${file.name}」`))
            .catch(err => toast.error(err));
        };
        reader.readAsDataURL(file);
      }
    }}>
    <header className="turn-header">
      <h3 className="turn-heading" title={singleLineTitle} onClick={() => setExpanded(true)}>
        <svg className="turn-heading-icon" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="currentColor" d="M2 11C2 5 6 2.5 12 2.5S22 5 22 11s-4 9-10 9l-2-.2-5 2 .6-4C3.2 16.4 2 14 2 11Z" />
          <path fill="none" stroke="var(--shuttle-paper)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" d="m6.5 7.8 2.6 6.7L12 9l2.8 5.5 2.7-6.7" />
        </svg>
        <span className="turn-heading-text">{singleLineTitle}</span>
      </h3>
      {round.turnId && (!frame || preferDocument) && (
        <button type="button" className="turn-whiteboard-link" title="打开白板，写字或画图"
          onClick={e => { e.stopPropagation(); setRequestedView('diagram'); setExpanded(true); }}>
          <PencilLine size={13} />白板
        </button>
      )}
      {onLocateReview && <button className="turn-code-review" type="button" data-verdict={reviewProgress ? 'running' : report?.verdict}
        title="定位 AI 代码审查节点" onClick={onLocateReview}>
        <span aria-hidden />{reviewLabel}
      </button>}
      {showOverview && !busy && !review && showReading && (
        <button type="button" className="turn-status-badge is-clickable" onClick={event => {
          event.stopPropagation();
          const el = scrollRef.current;
          if (!el) return;
          el.scrollTop = 0;
          setShowOverview(false);
          el.querySelector<HTMLElement>(':is(.board-wave,.board-outline:not([hidden]),.answer-map) button, .answer-reference summary, .cast-quote summary')?.focus({ preventScroll: true });
        }}><ArrowUp size={14} />回看图解</button>
      )}
      {(drawingBusy || attentionLabel) && (
        <div className="turn-status-group">
          {drawingBusy && (
            <button
              type="button"
              className="turn-status-badge is-clickable"
              data-tone="running"
              role="status"
              aria-live="polite"
              title="点击查看绘图进度"
              onClick={e => { e.stopPropagation(); setExpanded(true); }}
            >
              <span className="turn-status-dot is-pulse" aria-hidden="true" />
              <span>{imagePending ? '生成配图中' : '生成图解中'}</span>
            </button>
          )}
          {attentionLabel && (
            <button type="button" className="turn-status-badge is-clickable" data-tone="warning" onClick={() => {
              if (review?.decision && scrollRef.current) {
                scrollRef.current.scrollTop = 0;
                scrollRef.current.querySelector<HTMLElement>('.ink-decision button, .ink-decision input')?.focus({ preventScroll: true });
              } else setExpanded(true);
            }}>
              <span className="turn-status-dot" aria-hidden="true" />
              <span>{attentionLabel}</span>
            </button>
          )}
        </div>
      )}
    </header>
    <div className="turn-content" data-streaming={busy || undefined}>
      {!showReading && <svg className="turn-content-frame" aria-hidden="true">
        <rect className="turn-content-frame-rect" x="0.75" y="0.75" rx="8" ry="8" />
      </svg>}
      {showReading ? (
        <BoardReading guideEpoch={guideEpoch} turnEvent={turnEvent} cwd={cwd} changes={changes} round={round} images={images} live={live} liveTodos={liveTodos} preview plan={planPreview}
          renderViewport={renderViewport} review={review} onReview={() => setExpanded(true)}
          onSource={onSource} onOpenFile={onOpenFile} onCardAction={onCardAction} regenerating={regenerating}
          onRegenerate={round.turnId ? () => void regenerateDiagram() : undefined} cardState={round.drawing?.cardState} />
      ) : scene?.kind === 'html'
        ? <BoardHtmlCardFrame
            card={scene}
            cardState={round.drawing?.cardState}
            live={busy}
            fitWidth={840}
            onSelect={savedScene ? onSelect : undefined}
            onAction={onCardAction}
            fallback={fallback
              ? <BoardCanvasV2 scene={fallback} images={images} /> : <EmptyDrawing busy={false} label="智能卡片未能加载" />}
          />
        : scene?.kind === 'widget'
        ? <BoardWidgetFrame widget={scene} fitWidth={840} fallback={fallback
          ? <BoardCanvasV2 scene={fallback} images={images} /> : <EmptyDrawing busy={false} label="交互演示未能加载" />} />
        : scene ? <BoardCanvasV2 scene={scene} selectedId={selectedId} onSelect={savedScene ? onSelect : undefined}
          images={images} live={busy} />
        : <EmptyDrawing busy={busy} label={busy ? '正在绘制' : drawingNotice(round.drawing) || '本轮未生成图解'} />}
    </div>
    {menu && (
      <BoardCardMenu
        menu={menu}
        ready={ready}
        live={live}
        inContext={inContext}
        hasAnswer={Boolean(round.source.trim())}
        onClose={() => setMenu(null)}
        onQuoteElement={savedScene && referenceable ? onQuoteElement : undefined}
        onContinue={referenceable ? onContinue : undefined}
        onStop={onStop}
        onRetry={onRetry}
        retryLabel={retryLabel}
        onRegenerate={round.turnId ? () => void regenerateDiagram() : undefined}
        onCancelDraw={round.turnId ? () => void cancelDiagram() : undefined}
        hasDiagram={hasDiagram}
        drawingBusy={drawingBusy}
        onSettings={onSettings}
        onAttach={() => setAttaching(true)}
        needsAttention={needsAttention}
        onExpand={() => setExpanded(true)}
        onSource={onSource}
        onInspectRequests={onInspectRequests}
        onToggleContext={onToggleContext}
        onCopy={() => void copyAnswer()}
        onDelete={onDelete ? () => void onDelete() : undefined}
      />
    )}
    {attaching && <BoardAttachDialog threadId={threadId} round={round} cwd={cwd} close={() => setAttaching(false)} />}
    {expanded && (
      <BoardTurnDetail changes={changes} title={singleLineTitle} plan={planPreview} review={review} round={round} turnEvent={turnEvent} threadId={threadId}
        cwd={cwd} live={live} liveTodos={liveTodos} explicitFiles={explicitFiles} extractedPaths={extractedPaths} images={images}
        initialView={requestedView ?? resolveBoardDetailInitialView({
          needsAttention,
          blueprint: blueprint && !planPreview,
          hasVisual: true,
          isDrawing: Boolean(isGenerating || imagePending),
        })}
        scene={scene} fallback={fallback} selectedId={selectedId} onSelect={onSelect}
        onCardAction={onCardAction}
        onQuoteElement={ready && savedScene ? onQuoteElement : undefined}
        onOpenFile={onOpenFile} onRemoveFile={removeAttachedFile}
        onRegenerate={round.turnId ? () => void regenerateDiagram() : undefined}
        regenerating={drawingBusy}
        footer={footer} close={() => { setExpanded(false); setRequestedView(undefined); }}>
        {children}
      </BoardTurnDetail>
    )}
  </div>;
}
