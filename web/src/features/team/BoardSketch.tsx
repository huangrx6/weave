import { ChevronDown, History } from 'lucide-react';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { readableComposerReferences } from '../conversation/composer/references';
import { frameMarkdown } from './board-local';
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
import { useBoardPassageLinks } from './useBoardPassageLinks';
import { BoardFlow } from './BoardFlow';
import { BoardChecks } from './BoardChecks';
import { BoardDoodle } from './BoardDoodle';
import { NotebookStatus } from './BoardNotebook';
import { InkMark } from './BoardMarks';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { SymbolMark } from './BoardSymbol';
import { useBoardCast } from './BoardCast';
import type { Story } from './board-cast';
import { BoardQuestionMap, questionHeading } from './BoardQuestionMap';
import { RevisedBadge, Revision } from './BoardInk';
import {
  buildBoardZones,
  resolveBoardStage,
  type BoardLifecycleStage,
  type LiveSketch,
  type SketchSubject,
} from './board-sketch-model';

export type { LiveSketch };

const STAGE_LABELS: Record<BoardLifecycleStage, string> = {
  frame: '框架',
  draft: '草稿',
  final: '已定稿',
  partial: '部分',
  draft_unfinalized: '草稿（未定稿）',
};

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

function OpeningQuestion({ source, question }: { source: string; question?: string }) {
  const [expanded, setExpanded] = useState(false);
  return <>
    {question && !expanded && <Markdown>{question}</Markdown>}
    <details className="sketch-question-full" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary><ChevronDown size={13} aria-hidden="true" />完整提问</summary>
      {expanded && <Markdown>{source}</Markdown>}
    </details>
  </>;
}

function FrameConditions({ source, scene }: { source: string; scene: LiveSketch }) {
  const lines = source.split(/(?<=[。！？?!])|\n/u).map(s => s.trim()).filter(Boolean);
  const question = lines.find(s => /[？?]$/.test(s) && s.length < 64);
  const rest = lines.filter(s => s !== question).join('\n');
  const conditions = scene.knownConditions?.length ? scene.knownConditions : undefined;
  return (
    <>
      <strong>{question || scene.title || '待解框架'}</strong>
      {conditions ? (
        <ul className="sketch-frame-conditions" aria-label="已知条件">
          {conditions.map((item, i) => <li key={i}><Markdown>{item}</Markdown></li>)}
        </ul>
      ) : rest && (
        <Markdown>{rest}</Markdown>
      )}
    </>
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
    : live && directed && writing && !scene.opening ? (scene.draftFrozen ? '草稿（已冻结）' : '画板编排中')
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
  story,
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
  story?: Story;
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
  const sketch = useCanvasStyle() === 'sketch';
  const [startedLive] = useState(live);
  const { linkPassage, active } = useBoardPassageLinks();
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
  const completeDiagram = scene.stage === 'final' && precision && hasStory;
  const sourceOpen = sourceChoice ?? (completed && !completeDiagram && prose.trim() !== zones.conclusion?.text.trim());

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

  // Avoid an extra cluster above an illustrated report or subject diagram.
  // Keep authored scenes and the complete narration for playback.
  const presentPoints = (report || zones.showSubjects) && !fallback && !scene.cues?.length && zones.claims.length > 0;
  const cast = useBoardCast(story, live, { onSource: locatePassage, passages: zones.passages, ask },
    presentPoints ? [...zones.claims, ...zones.todos].map(item => item.id) : undefined);
  const castHasGuide = !!(scene.opening && cast.content &&
    (story?.sheet.question || story?.sheet.drawings[0]?.map?.kind === 'focus' || story?.sheet.drawings[0]?.title || story?.sheet.note));
  const mapped = cast.content && story?.slides.some(s => s.graph);
  const compared = cast.content && story?.slides.some(s => s.series) && scene.evidenceTable;
  const dependencies = !fallback && zones.hasFlow && zones.flow && (
    <section className="board-zone board-zone-dependencies" data-zone="dependencies" aria-label="依赖关系">
      <BoardFlow title="依赖关系" nodes={zones.flow.nodes} edges={zones.flow.edges} ask={ask}
        streaming={live || !!scene.finishing} precision={precision} linkPassage={linkPassage} />
    </section>
  );
  const coverageText = zones.coverage
    ? `已处理 ${zones.coverage.covered}/${zones.coverage.total} 段`
    : undefined;

  const showFrameBrief = zones.stage === 'frame' && !zones.claims.length && !zones.conclusion && !zones.showSubjects && !zones.hasFlow;
  const frameSource = useMemo(() => showFrameBrief ? readableComposerReferences(prompt).trim() : '', [showFrameBrief, prompt]);
  const richPrompt = useMemo(() => frameSource ? frameMarkdown(frameSource) : undefined, [frameSource]);
  const map = scene.opening && sketch && richPrompt?.map;
  const questionTitle = map && map.kind === 'focus' && map.question ? map.question
    : story?.slides.at(-1)?.phase === 'progress' ? '现场进展'
    : map && map.kind === 'compare' && /^如何(?:兼顾|平衡)$/u.test(map.axis)
    ? '两边都要兼顾' : map ? questionHeading[map.kind] : '你的问题';
  const disclosureOnly = scene.opening && showFrameBrief && !richPrompt;
  const repeatedInput = richPrompt && !scene.evidenceTable && !scene.evidenceRows?.length && scene.columns && scene.rows
    && richPrompt.containsTable(scene.columns, scene.rows);
  const evidence = !scene.opening && !repeatedInput && zones.evidenceTable && (
    <EvidenceTableZone table={zones.evidenceTable} linkPassage={linkPassage} />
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
        <div className="board-conclusion-top" data-guided={(castHasGuide && !disclosureOnly) || undefined}>
          <div className="board-conclusion-heading">
            {sketch && !castHasGuide && <BoardDoodle subject={scene.doodle || (zones.stage === 'frame' ? 'idea' : precision ? 'export' : 'write')} />}
            {disclosureOnly ? <OpeningQuestion source={frameSource} /> : <strong>
              {scene.opening ? <span>{questionTitle}</span>
                : report ? <ReportTitle scene={scene} live={live} completed={completed} />
                : <span>{scene.title || (scene.finishing ? '正在整理图解' : zones.stage === 'frame' ? '你的问题' : '本轮回答')}</span>}
            </strong>}
            {!status && !scene.opening && <span className="board-stage-chip" data-stage={zones.stage}>
              {STAGE_LABELS[zones.stage]}
            </span>}
          </div>
          <div className="board-conclusion-meta">
            {status}
            {cast.button}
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
            {...linkPassage(zones.conclusion.source, 'conclusion')}
          >
            <summary>
              <b className="board-conclusion-text">
                {zones.conclusion.text}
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

      {cast.content ? (
        <div className="board-opening-map">
          {cast.content}
          {scene.opening && !disclosureOnly && <OpeningQuestion source={frameSource} />}
        </div>
      ) : map ? (
        <div className="board-opening-map">
          <BoardQuestionMap map={map} />
          <OpeningQuestion source={frameSource} />
        </div>
      ) : showFrameBrief && !disclosureOnly && (
        <div className="sketch-brief" data-stage="frame">
          {scene.opening && richPrompt?.question ? <OpeningQuestion source={frameSource} question={richPrompt.question} />
            : scene.opening ? <Markdown>{frameSource || scene.question || scene.title || ''}</Markdown>
            : richPrompt ? <Markdown>{richPrompt.source}</Markdown> : <FrameConditions source={frameSource} scene={scene} />}
        </div>
      )}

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
        {/* Zone B: Claim cards keep their positions as statuses change */}
        {!fallback && zones.claims.length > 0 && (
          <ClaimCardsZone
            claims={zones.claims}
            layout={scene.layout}
            report={!!report}
            precision={precision}
            linkPassage={linkPassage}
            onLocatePassage={locatePassage}
          />
        )}

        {/* Zone C: Dependency Graph (only when real dependencies exist; <= 6 nodes or list fallback) */}
        {mapped && dependencies ? <details className="board-zone board-input-table cast-details">
          <summary>查看依赖明细</summary>
          {dependencies}
        </details> : dependencies}

        {/* Zone D: Evidence Table (with status labels) & Async Desktop Checks */}
        {compared && evidence ? <details className="board-zone board-input-table cast-details">
          <summary>查看原始表格</summary>
          {evidence}
        </details> : report && evidence && !scene.evidenceRows?.length && !scene.evidenceTable && scene.fromAnswer ? (
          <details className="board-zone board-input-table">
            <summary><ChevronDown size={14} aria-hidden="true" />提问中的表格</summary>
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
          linkPassage={linkPassage}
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
              {sketch && sourceOpen && <BoardDoodle subject="read" />}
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
                        {...linkPassage(p.id)}
                        data-located={!active && locatedId === p.id || undefined}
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
