import { ChevronDown, History } from 'lucide-react';
import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { readableComposerReferences } from '../conversation/composer/references';
import { orderSketchRows } from './board-reading';
import { Markdown } from '../../shared/markdown/Markdown';
import { PencilGlyph } from './BoardDrawingPen';
import {
  BoardStatusBadge,
  ClaimCardsZone,
  ConclusionMetricsStrip,
  EvidenceTableZone,
  ReportTitle,
  TodoZone,
} from './BoardReport';
import { BlockLayout } from './WhiteboardBlock';
import { BoardFlow } from './BoardFlow';
import { BoardChecks } from './BoardChecks';
import { NotebookStatus, Paper, SectionTitle } from './BoardNotebook';
import { InkMark } from './BoardMarks';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { inkConnector, RevisedBadge, Revision } from './BoardInk';
import {
  buildBoardZones,
  resolveBoardStage,
  type BoardLifecycleStage,
  type LiveSketch,
  type SketchSubject,
} from './board-sketch-model';

export type { LiveSketch };

// Small, local vocabulary. The model never supplies SVG, coordinates or markup.
const marks = {
  angle: 'M47 30A19 19 0 1 1 9 30A19 19 0 1 1 47 30 M2 30H57 M28 3V54 M28 30L40 15V30 M36 30Q36 25 33 24',
  vector: 'M7 48L39 6L38 17M39 6L29 10 M7 48L54 36L47 44M54 36L44 32 M17 35Q23 37 23 44',
  bell: 'M3 47H57 M5 43C23 42 22 6 30 6S37 42 55 43 M30 51V44M30 36V30M30 22V17',
  cut: 'M25 33 C22 21 3 24 6 39 C8 52 26 50 25 33 M34 34 Q33 49 45 48 C62 48 57 22 43 27 Q33 28 34 34 M23 30 L50 4 M38 29 L12 4',
  palette: 'M31 4 C-1 4 -5 50 25 51 C41 52 27 37 42 35 C68 34 56 4 31 4 M14 27 Q15 21 19 26 Q20 32 14 27 M23 15 Q28 10 29 16 Q28 21 23 15 M38 14 Q43 10 44 17 Q40 21 38 14',
  export: 'M9 31 L9 47 L51 47 L51 31 M30 36 L30 4 M17 16 L30 4 L43 17',
  clock: 'M31 6 C2 4 1 49 30 50 C60 51 61 7 31 6 M30 13 L30 28 L41 33 M26 2 L35 2',
  person: 'M31 5 C17 4 17 25 31 25 C44 25 44 5 31 5 M13 49 Q12 29 30 29 Q49 29 48 49',
  group: 'M29 7 C18 6 17 25 29 25 C40 25 41 7 29 7 M13 47 Q14 29 29 29 Q45 29 45 47 M42 11 Q55 13 46 25 M46 29 Q56 30 57 43 M15 12 Q15 15 12 24 M12 29 Q4 31 3 44',
  box: 'M5 15 L29 5 L55 14 L55 39 L31 51 L6 40 L5 15 L31 25 L55 14 M31 25 L31 51 M18 10 L44 20 L44 29',
  document: 'M12 49 L11 4 L38 4 L49 15 L48 50 L12 49 M37 6 L37 16 L47 16 M19 23 L40 23 M19 31 L39 31 M19 39 L31 39',
  screen: 'M5 7 L55 7 L54 39 L6 38 L5 7 M30 39 L30 47 M18 48 L43 48 M12 14 L16 14 M21 14 L24 14 M15 23 L43 23 M15 29 L32 29',
  cloud: 'M15 42 C0 41 0 23 12 21 C14 4 37 4 41 18 C57 13 64 42 46 42 L15 42',
  server: 'M8 5 L51 5 L52 18 L8 18 Z M8 21 L52 21 L52 34 L8 34 Z M8 37 L51 37 L51 49 L8 49 Z M14 12 L18 12 M14 27 L18 27 M14 43 L18 43',
  route: 'M8 37 C0 37 0 50 8 50 C17 49 17 37 8 37 M16 43 L42 43 Q55 35 42 28 L18 27 Q4 19 18 11 L50 11 M43 3 L52 11 L44 19',
  flag: 'M13 52 L12 5 C23 0 33 16 49 5 L47 29 C31 40 25 21 14 29 M6 51 L24 51',
  tool: 'M49 6 L39 16 L31 10 L39 2 Q19 1 23 21 L4 41 L13 50 L32 30 Q54 31 49 6',
  search: 'M24 5 C-1 5 0 40 24 40 C48 40 48 5 24 5 M37 35 L53 50 M13 22 Q13 15 21 12',
  light: 'M23 40 C23 33 12 30 14 18 C16 1 43 1 46 18 C47 31 38 32 37 40 L23 40 M24 45 L36 45 M27 50 L33 50 M4 20 L8 20 M51 19 L57 18',
  lock: 'M10 23 L49 23 L49 49 L10 49 Z M18 22 C14 -2 45 -2 41 22 M30 32 L30 40',
};

const STAGE_LABELS: Record<BoardLifecycleStage, string> = {
  frame: '框架',
  draft: '草稿',
  final: '已定稿',
  partial: '部分',
  draft_unfinalized: '草稿（未定稿）',
};

const SymbolMark = memo(function SymbolMark({ icon, precision }: { icon: string; precision: boolean }) {
  const path = Object.hasOwn(marks, icon) ? marks[icon as keyof typeof marks] : marks.box;
  if (useCanvasStyle() === 'sketch' && !precision) {
    return <svg className="sketch-symbol sketch-glyph" viewBox="0 0 76 72" aria-hidden="true">
      <path fill="var(--glyph-wash)" d="M9 26Q6 17 28 11T63 14Q74 33 60 48T22 59Q6 59 9 26Z" />
      <path className="ink-contour" pathLength="1" d={inkConnector(path, 67)} transform="translate(8 8)" />
      <path className="ink-contour" pathLength="1" d="M57 8l3 -6 M62 12l7 -5" />
    </svg>;
  }
  return <svg className="sketch-symbol" viewBox="0 0 60 56" aria-hidden="true">
    <path className="ink-contour" pathLength="1" d={precision ? path : inkConnector(path, 18)} />
  </svg>;
});

function SubjectMark({ node, focus, precision }: { node: SketchSubject; focus: boolean; precision: boolean }) {
  return <div className="sketch-subject" data-focus={focus || undefined}>
    <SymbolMark icon={node.icon} precision={precision} />
    <strong>{focus && !node.before ? <InkMark kind="circle">{node.text}</InkMark>
      : <Revision before={node.before} value={node.text} />}</strong>
    {(node.detail || node.oldDetail) && <span><Revision before={node.oldDetail} value={node.detail} /></span>}
    {node.link !== undefined && <div className="sketch-link">
      {node.link}
      <svg viewBox="0 0 100 28" aria-hidden="true" preserveAspectRatio="none">
        <path className="ink-contour" pathLength="1" d="M2 20 Q50 3 97 17 M85 7 L97 17 L83 22" />
      </svg>
    </div>}
  </div>;
}

// A burst can contain multiple complete commands. Give each newly drawn
// shape one stroke, always picking up edits from the latest snapshot.
function useInkSteps(target: LiveSketch, live: boolean) {
  const [shown, setShown] = useState(target);
  const nextStroke = useRef(0);
  useLayoutEffect(() => {
    if (target === shown) return;
    if (!live || target.revisionPending || reducedMotion() || shown.opening || target.fromAnswer || shown.nodes.some((n, i) => target.nodes[i]?.id !== n.id)) {
      setShown(target);
      return;
    }
    const timer = window.setTimeout(() => {
      const count = shown.nodes.length;
      const rows = shown.rows?.length || 0;
      const checks = shown.checks?.length || 0;
      if (count < target.nodes.length) {
        setShown({ ...shown, nodes: target.nodes.slice(0, count + 1) });
      } else if (target.rows && rows < target.rows.length) {
        setShown({ ...shown, nodes: target.nodes, focus: target.focus, columns: target.columns, rows: target.rows.slice(0, rows + 1) });
      } else if (target.checks && checks < target.checks.length) {
        setShown({ ...target, checks: target.checks.slice(0, checks + 1) });
      } else {
        setShown(target);
      }
      nextStroke.current = performance.now() + (count < target.nodes.length || checks < (target.checks?.length || 0) ? 420 : 240);
    }, Math.max(0, nextStroke.current - performance.now()));
    return () => window.clearTimeout(timer);
  }, [target, shown, live]);
  return live ? shown : target;
}

function reducedMotion() {
  return document.documentElement.dataset.reducedMotion === 'true'
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Measure in local layout pixels, not screen pixels. Panning the infinite
// canvas, or zooming out mid-stroke, must not move the ink a second time.
function useReflow(order: string) {
  const sheet = useRef<HTMLElement>(null);
  const positions = useRef(new Map<HTMLElement, { x: number; y: number }>());
  useLayoutEffect(() => {
    const root = sheet.current;
    if (!root || reducedMotion()) {
      positions.current.clear();
      return;
    }
    const next = new Map<HTMLElement, { x: number; y: number }>();
    for (const el of root.querySelectorAll<HTMLElement>('.sketch-subject, .sketch-aside, .sketch-data tbody tr, .sketch-point, .sketch-experiment')) {
      const old = positions.current.get(el);
      const x = el.offsetLeft;
      const y = el.offsetTop;
      next.set(el, { x, y });
      if (old && (old.x !== x || old.y !== y)) {
        el.animate([
          { translate: (old.x - x) + 'px ' + (old.y - y) + 'px' },
          { translate: '0 0' },
        ], { duration: 480, easing: 'cubic-bezier(.2,.74,.27,1)' });
      }
    }
    positions.current = next;
  }, [order]);
  return sheet;
}

// Mark the actual opening claim, including answers delivered as a single
// final chunk. Geometry follows wrapping without rewriting the Markdown.
function ConclusionStroke({ animate }: { animate: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const mark = ref.current;
    const parent = mark?.parentElement;
    if (!mark || !parent) return;
    const update = () => {
      const lead = parent.querySelector<HTMLElement>(
        '.reading-paragraph .markdown > p:first-child > strong:first-child, .reading-paragraph .markdown > :is(h1,h2,h3):first-child');
      if (!lead) {
        mark.hidden = true;
        return;
      }
      const range = document.createRange();
      range.selectNodeContents(lead);
      const rects = Array.from(range.getClientRects()).filter(r => r.width && r.height);
      const box = parent.getBoundingClientRect();
      if (!rects.length || !box.width) return;
      const baseline = rects[0].top + rects[0].height / 2;
      const line = rects.filter(r => r.top <= baseline && r.bottom >= baseline);
      const left = Math.min(...line.map(r => r.left));
      const right = Math.max(...line.map(r => r.right));
      const bottom = Math.max(...line.map(r => r.bottom));
      const factor = parent.offsetWidth / box.width;
      mark.style.left = (left - box.left) * factor + 'px';
      mark.style.top = (bottom - box.top) * factor - 3 + 'px';
      mark.style.width = (right - left) * factor + 'px';
      mark.hidden = false;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    const content = new MutationObserver(update);
    content.observe(parent, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); content.disconnect(); };
  }, []);
  return <span ref={ref} hidden className="sketch-finish" aria-hidden="true" data-animate={animate || undefined}>
    <svg viewBox="0 0 180 9" preserveAspectRatio="none">
      <path className="ink-contour" pathLength="1" d="M1 6 Q73 1 179 4" />
    </svg>
    {animate && <span className="ink-pen"><PencilGlyph /></span>}
  </span>;
}

// 0-second deterministic frame shown immediately while reasoning or awaiting prose.
function FrameSkeleton({ prompt, scene }: { prompt: string; scene: LiveSketch }) {
  const source = readableComposerReferences(prompt).split(/```|~~~/, 1)[0].trim();
  const lines = source.split(/(?<=[。！？?!])|\n/u).map(s => s.trim()).filter(Boolean);
  const question = lines.find(s => /[？?]$/.test(s) && s.length < 64);
  const rest = lines.filter(s => s !== question).join(' ');
  const conditions = scene.knownConditions?.length ? scene.knownConditions : undefined;
  return (
    <div className="sketch-brief" data-stage="frame">
      <Paper taped />
      <strong><InkMark kind="highlight">{question || scene.title || '待解框架'}</InkMark></strong>
      {conditions ? (
        <ul className="sketch-frame-conditions" aria-label="已知条件">
          {conditions.map((item, i) => <li key={i}>{item}</li>)}
        </ul>
      ) : rest && (
        <div>{rest.length > 220 ? rest.slice(0, 220) + '…' : rest}</div>
      )}
    </div>
  );
}

export function SketchStatus({ scene, live, directed, writing, completed, status, compact }: {
  scene: LiveSketch; live: boolean; directed: boolean; writing: boolean;
  completed: boolean; status: string; compact?: boolean;
}) {
  const stage = resolveBoardStage(scene, live, completed);
  const startAnchor = useRef(scene.startedAt || Date.now());
  const [elapsedSec, setElapsedSec] = useState(() => Math.max(0, Math.floor((Date.now() - startAnchor.current) / 1000)));

  useEffect(() => {
    if (scene.startedAt) startAnchor.current = scene.startedAt;
  }, [scene.startedAt]);

  useEffect(() => {
    if (!live || writing) return;
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - startAnchor.current) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [live, writing]);

  const state = scene.revisionPending ? (live ? '已收到补充' : '图中尚未同步补充')
    : stage === 'final' ? '已定稿'
    : stage === 'partial' ? (scene.coverage ? `部分 · 已处理 ${scene.coverage.covered}/${scene.coverage.total} 段` : '部分')
    : scene.finishing ? (compact ? '画板定稿中' : '回答已完成 · 对齐定稿')
    : stage === 'draft_unfinalized' ? '草稿（未定稿）'
    : live && directed && writing ? (scene.draftFrozen ? '草稿（已冻结）' : '画板编排中')
    : completed ? (directed ? '草稿（未定稿）' : '已完成')
    : !live ? status
    : writing ? '正在写入回答'
    : scene.checks?.length ? `已试算 ${scene.checks.length} 项`
    : elapsedSec > 0 ? `推理中 · 已 ${elapsedSec} 秒` : '框架就绪 · 推理中';

  return (
    <NotebookStatus writing={live || !!scene.finishing} complete={stage === 'final' && !scene.revisionPending}>
      {state}
    </NotebookStatus>
  );
}

export function BoardSketch({
  scene: target,
  live,
  status,
  completed,
  directed,
  report,
  children,
  prompt,
  prose,
  ask,
  onRegenerate,
  versionNumber,
  onOpenProcess,
}: {
  scene: LiveSketch;
  live: boolean;
  report?: boolean;
  status?: ReactNode;
  completed: boolean;
  directed: boolean;
  children: ReactNode;
  prompt: string;
  prose: string;
  ask?: (prompt: string) => void;
  onRegenerate?: () => void;
  versionNumber?: number;
  onOpenProcess?: () => void;
}) {
  const scene = useInkSteps(target, live);
  const [startedLive] = useState(live);
  const [activePassageId, setActivePassageId] = useState<number | null>(null);
  const [sourceChoice, setSourceOpen] = useState<boolean>();
  const [indexed, setIndexed] = useState(false);
  const [locatedId, setLocatedId] = useState<number>();
  const whiteboard = useContext(BlockLayout);
  const sourceSectionRef = useRef<HTMLDetailsElement>(null);

  const ordered = useMemo(() => orderSketchRows(scene.rows || [], prose), [scene.rows, prose]);
  const zones = useMemo(
    () => buildBoardZones(scene, prose, { live, completed, report: !!report, orderedRows: ordered }),
    [scene, prose, live, completed, report, ordered],
  );

  const writing = Boolean(children);
  const precision = zones.stage === 'final';
  const composed = zones.stage === 'final' || zones.stage === 'partial' || zones.stage === 'draft_unfinalized'
    || Boolean(scene.finishing) || (directed && live && writing && Boolean(prose));
  const fallback = completed && directed && writing && (!composed ||
    (zones.stage === 'draft_unfinalized' && !scene.finalIssue && !scene.finishing));
  const partial = zones.stage === 'partial';
  const timeoutDraft = zones.stage === 'draft_unfinalized' && scene.finalIssue === 'timeout';
  const hasStory = zones.hasStructuredContent;
  const displayVersion = versionNumber || 1;
  const sourceOpen = sourceChoice ?? (completed && prose.trim() !== zones.conclusion?.text.trim());

  const hasNotes = Boolean(scene.notes.length);
  const split = writing && !composed && !fallback && !zones.hasStructuredContent && (Boolean(zones.evidenceTable) || hasNotes)
    && prose.length <= 480
    && !/```|~~~|\n\s*\||!\[|(?:^|\n)#{1,4}\s.*\n[\s\S]*\n#{1,4}\s/.test(prose);

  const ref = useReflow(JSON.stringify([
    scene.nodes.map(n => n.id),
    ordered.map(r => r.id),
    split,
    hasNotes,
    writing,
    zones.checks.length,
    scene.layout,
    zones.claims.length,
    zones.flow?.nodes.length,
  ]));

  const locatePassage = (passageId: number) => {
    setSourceOpen(true);
    setIndexed(true);
    setLocatedId(passageId);
    window.requestAnimationFrame(() => {
      const el = sourceSectionRef.current?.querySelector<HTMLElement>(`[data-passage-id="${passageId}"]`);
      if (el && whiteboard) whiteboard.reveal(el);
      else el?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
    });
  };

  const coverageText = zones.coverage
    ? `已处理 ${zones.coverage.covered}/${zones.coverage.total} 段`
    : undefined;

  const showFrameBrief = zones.stage === 'frame' && !zones.claims.length && !zones.conclusion && !zones.showSubjects && !zones.hasFlow;
  const evidence = zones.evidenceTable && (
    <EvidenceTableZone table={zones.evidenceTable} activePassageId={activePassageId} onHoverPassage={setActivePassageId} />
  );
  const showRawInlineFallback = writing && (!hasStory || fallback) && !timeoutDraft && !partial;

  return (
    <section
      className="board-sketch"
      ref={ref}
      data-report={report || undefined}
      data-writing={writing || undefined}
      data-stage={zones.stage}
      data-precision={precision || undefined}
      data-source-only={scene.sourceOnly || undefined}
      data-settled={(!live && !scene.finishing) || undefined}
      data-story={hasStory || undefined}
      data-finishing={scene.finishing || undefined}
      data-finalized={scene.finalized || undefined}
      aria-label="本轮画板"
    >
      {/* Zone A: Conclusion */}
      <header className="board-zone board-zone-conclusion" data-zone="conclusion">
        <div className="board-conclusion-top">
          <div className="board-conclusion-heading">
            <strong>
              {report ? <ReportTitle scene={scene} live={live} completed={completed} />
                : <SectionTitle>{scene.title || (zones.stage === 'frame' ? '待解框架' : '已知条件')}</SectionTitle>}
            </strong>
            {!status && <span className="board-stage-chip" data-stage={zones.stage}>
              {STAGE_LABELS[zones.stage]}
            </span>}
          </div>
          <div className="board-conclusion-meta">
            {status}
            {onOpenProcess ? (
              <button
                type="button"
                className="board-version-btn"
                onClick={onOpenProcess}
                title="查看执行过程与历史记录"
              >
                <History size={12} aria-hidden="true" />
                <span>执行记录 · {displayVersion} 次</span>
              </button>
            ) : null}
          </div>
        </div>

        {!fallback && zones.conclusion && (
          <details
            className="board-conclusion-card"
            data-linked={activePassageId != null && zones.conclusion.source === activePassageId || undefined}
            onMouseEnter={() => setActivePassageId(zones.conclusion!.source ?? null)}
            onMouseLeave={() => setActivePassageId(null)}
          >
            <summary>
              <b className="board-conclusion-text">
                {precision ? zones.conclusion.text : <InkMark kind="highlight">{zones.conclusion.text}</InkMark>}
              </b>
              {zones.conclusion.before && <RevisedBadge before={zones.conclusion.before} />}
              <span className="board-conclusion-cite-toggle">
                {zones.conclusion.source != null && (
                  <span className="board-cite-tag" title={`对应原文第 ${zones.conclusion.source} 段`}>§{zones.conclusion.source}</span>
                )}
                原文依据<ChevronDown size={13} aria-hidden="true" />
              </span>
            </summary>
            <blockquote className="sketch-cite">
              <InkMark kind="bracket">{zones.conclusion.quote}</InkMark>
              {zones.conclusion.source != null && (
                <button
                  type="button"
                  className="board-cite-jump"
                  onClick={e => { e.stopPropagation(); locatePassage(zones.conclusion!.source!); }}
                >
                  定位原文第 {zones.conclusion.source} 段
                </button>
              )}
            </blockquote>
          </details>
        )}

        <ConclusionMetricsStrip metrics={zones.metrics} />
      </header>

      {/* 0-second Frame Skeleton when waiting for prose */}
      {showFrameBrief && <FrameSkeleton prompt={prompt} scene={scene} />}

      {/* Subjects strip: shown ONLY when there is no real dependency flow (二选一) and not report */}
      {zones.showSubjects && (
        <div className="sketch-subjects" data-count={scene.nodes.length}>
          {scene.nodes.map(node => (
            <SubjectMark key={node.id} node={node} focus={scene.focus === node.id} precision={precision} />
          ))}
        </div>
      )}

      <div
        className="sketch-details"
        data-split={(!report && split) || undefined}
        data-table={(!report && Boolean(zones.evidenceTable)) || undefined}
        data-checking={zones.checks.length > 0 || undefined}
      >
        {/* Zone B: Claim Cards (prioritize unresolved items) */}
        {!fallback && zones.claims.length > 0 && (
          <ClaimCardsZone
            claims={zones.claims}
            layout={scene.layout}
            report={!!report}
            precision={precision}
            activePassageId={activePassageId}
            onHoverPassage={setActivePassageId}
            onLocatePassage={locatePassage}
          />
        )}

        {/* Zone C: Dependency Graph (only when real dependencies exist; <= 6 nodes or list fallback) */}
        {!fallback && zones.hasFlow && zones.flow && (
          <section className="board-zone board-zone-dependencies" data-zone="dependencies" aria-label="依赖关系">
            <BoardFlow
              title="依赖关系"
              nodes={zones.flow.nodes}
              edges={zones.flow.edges}
              ask={ask}
              streaming={live || !!scene.finishing}
              precision={precision}
              activePassageId={activePassageId}
              onHoverPassage={setActivePassageId}
            />
          </section>
        )}

        {/* Zone D: Evidence Table (with status labels) & Async Desktop Checks */}
        {report && evidence && !scene.evidenceRows?.length && !scene.evidenceTable && scene.fromAnswer ? (
          <details className="board-zone board-input-table">
            <summary>提问中的表格</summary>
            {evidence}
          </details>
        ) : evidence}

        {(zones.checks.length > 0 || zones.checkPending) && (
          <section className="board-zone board-zone-checks" data-zone="checks" aria-label="桌面核验">
            {zones.checkPending && (
              <div className="board-check-pending">
                <BoardStatusBadge status="running" label="核验中" note="桌面复算完成后自动回填" />
              </div>
            )}
            {zones.checks.length > 0 && <BoardChecks checks={zones.checks} />}
          </section>
        )}

        {/* Key constraints (only non-process notes when present) */}
        {hasNotes && !report && (
          <div className="sketch-aside">
            {!precision && <Paper taped />}
            {scene.notes.map(note => (
              <div key={note.id} className="sketch-note">
                <svg viewBox="0 0 26 18" aria-hidden="true">
                  <path className="ink-contour" pathLength="1" d="M3 2 Q1 16 23 12 M16 7 L23 12 L17 17" />
                </svg>
                <div><Revision before={note.before} value={note.text} /></div>
              </div>
            ))}
          </div>
        )}

        {/* Zone E: Todos / Open Questions / Retracted items */}
        <TodoZone
          todos={zones.todos}
          retracted={zones.retracted}
          activePassageId={activePassageId}
          onHoverPassage={setActivePassageId}
          onLocatePassage={locatePassage}
        />

        {/* Streaming excerpt before any structured card arrives */}
        {!report && !showRawInlineFallback && composed && !completed && !hasStory && prose && (
          <div className="sketch-excerpt">
            <Markdown streaming>{prose.replace(/^#{1,6}[^\n]*\n+/, '').slice(0, 120) + (prose.length > 120 ? '…' : '')}</Markdown>
          </div>
        )}

        {/* Notice banner for partial coverage or timeout draft preservation */}
        {(timeoutDraft || partial) && !live && (
          <div className="sketch-answer-source" role="status">
            <span>
              {timeoutDraft
                ? '草稿（未定稿）· 单次编排超时，已保留最近有效草稿'
                : scene.finalIssue === 'length'
                  ? '部分 · 画板定稿达到输出上限'
                  : '部分 · 尚未覆盖全部正文段落'}
              {coverageText ? ` · ${coverageText}` : ''}
            </span>
            {onRegenerate && (
              <button
                type="button"
                onClick={onRegenerate}
                title="用当前绘图模型重新生成图解，保留主模型原文"
              >
                重新生成图解
              </button>
            )}
          </div>
        )}

        {/* Zone F: Render the formatted answer or the citation index, never both */}
        {writing && !showRawInlineFallback && (
          <details
            ref={sourceSectionRef}
            className="sketch-full board-zone"
            data-zone="sources"
            open={sourceOpen}
          >
            <summary onClick={e => {
              e.preventDefault();
              if (sourceOpen) setIndexed(false);
              setSourceOpen(!sourceOpen);
            }}>
              <ChevronDown size={14} aria-hidden="true" />
              <span>回答原文</span>
              {coverageText && !partial && !timeoutDraft && (
                <span
                  className="board-coverage-badge"
                  data-incomplete={zones.coverage && zones.coverage.covered < zones.coverage.total || undefined}
                >
                  {coverageText}
                </span>
              )}
              {!coverageText && zones.passages.length > 1 && (
                <span className="board-passage-count">共 {zones.passages.length} 段</span>
              )}
            </summary>
            {sourceOpen && (
              <div className="sketch-answer">
                {(indexed || zones.passages.length > 1) && (
                  <button type="button" className="board-cite-jump" onClick={() => setIndexed(value => !value)}>
                    {indexed ? '阅读完整回答' : '按段落查看'}
                  </button>
                )}
                {indexed ? (
                  <ol className="board-passages-index" aria-label="原文段落对照">
                    {zones.passages.map(p => (
                      <li
                        key={p.id}
                        data-passage-id={p.id}
                        data-linked={activePassageId === p.id || undefined}
                        data-located={locatedId === p.id || undefined}
                        onMouseEnter={() => setActivePassageId(p.id)}
                        onMouseLeave={() => setActivePassageId(null)}
                      >
                        <span className="board-passage-num">§{p.id}</span>
                        <span className="board-passage-text">{p.text}</span>
                      </li>
                    ))}
                  </ol>
                ) : <>
                  {children}
                  {completed && !report && <ConclusionStroke animate={startedLive} />}
                </>}
              </div>
            )}
          </details>
        )}

        {/* Unstructured fallback when board has no structured zones yet */}
        {showRawInlineFallback && (
          <div className="sketch-answer">
            {fallback && (
              <div className="sketch-answer-source">
                <span>画板未定稿 · 以下为主模型原文</span>
                {onRegenerate && (
                  <button
                    type="button"
                    onClick={onRegenerate}
                    title="用当前绘图模型重新生成图解，保留主模型原文"
                  >
                    重新生成图解
                  </button>
                )}
              </div>
            )}
            {children}
            {completed && !report && <ConclusionStroke animate={startedLive} />}
          </div>
        )}
      </div>
    </section>
  );
}
