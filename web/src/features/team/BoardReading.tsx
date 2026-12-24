import { boardTurnTitle } from './board-local';
import { BoardDoodle } from './BoardDoodle';
import { BoardWriting } from './BoardWriting';
import { interactiveBoard } from './board-reading';
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronRight, FileCode2, RotateCcw, ShieldAlert, StickyNote } from 'lucide-react';
import { CodeReviewPreview } from './BoardCodeReview';
import { isReportSketch } from './BoardReport';
import { BoardSketch, SketchStatus, type LiveSketch } from './BoardSketch';
import { BoardInkPen } from './BoardInk';
import { BoardPaper, OpenCitations } from './BoardPaper';
import { BoardCast } from './BoardCast';
import { liveSectionReader, writingBoundary } from './board-sections';
import { openingSlide, storyForTurn } from './board-cast';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { partitionRoomTraceSteps, type RoomTraceStep } from './room-trace-text';
import { readableComposerReferences } from '../conversation/composer/references';
import { BoardProgressDiagram } from './BoardProgressDiagram';
import type { ProgressTodo } from './board-progress';
import { resolveRoundProgressTodos } from './thread-todo';
import { ActiveQuestionTerm, QuestionRibbon } from './BoardQuestionMap';
import { BoardThought, useThoughtCues } from './BoardThought';
import { BoardAnswerDrawing, OpenAnswerSources } from './BoardAnswerDrawing';
import type { GraphSelection } from './board-graph-reading';
import { BoardAnswerMap, useAnswerGuide } from './BoardAnswerMap';
import { MarkdownAnswer } from './BoardAnswerPanels';
import { BoardAnswerFiles, type BoardChanges } from './BoardAnswerFiles';
import { Markdown } from '../../shared/markdown/Markdown';
import type { TeamThreadEvent } from '../../types/team';
import { BoardHtmlCardFrame } from './BoardHtmlCardFrame';
import { DocumentReading } from './DocumentReading';
import { WhiteboardBlock } from './WhiteboardBlock';
import type { BoardCardActionEvent, BoardCardState } from './board-v2';
import { stepDependencyLabel, type BoardModel, type BoardRound } from './board';
import {
  boardToolFiles,
  extractPublicFinalText,
  hasBoardQuestion,
  isReadingDiagramPending,
  latestBoardRemark,
  previousPublicPassage,
  latestReadingDiagram,
  readingEdits,
  readingToolLabel,
  readingTools,
  scheduleBoardRemark,
  boardProse,
  type Delivery,
  type ReadingEdit,
} from './board-reading';
import './styles/board-reading.css';
import './styles/board-notebook.css';
import './styles/board-tables.css';
import './styles/board-illustration.css';

type Jump = (id: string) => void;
const localQuestion: LiveSketch = { opening: true, stage: 'frame', nodes: [], notes: [], fromAnswer: false };
const label = (e: TeamThreadEvent) => e.kind === 'plan_proposal' ? '任务计划'
  : e.kind === 'child_receipt' ? '任务回执' : e.payload.delivery ? '合并记录'
    : e.kind === 'agent_turn' ? '回答' : '执行记录';
const time = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
const phases: Record<string, string> = { stopped: '已停止', interrupted: '执行中断', failed: '执行失败', cancelled: '已取消',
  preparing: '准备执行', submitted: '等待执行', thinking: '正在分析', working: '正在执行', writing: '正在整理回答', running: '正在处理' };

function attemptState(e: TeamThreadEvent) {
  return e.payload.stopped ? '已停止' : e.payload.interrupted ? '已中断' : e.payload.cancelled ? '已取消' : e.payload.error ? '失败'
    : e.resolved ? '已结束' : '执行中';
}

// Show the first public update immediately. Bursts replace the pending note
// without postponing it, and a silent model never starts a polling loop.
function useRemark(latest: string, attempt: string) {
  const [note, setNote] = useState(() => ({ attempt, text: latest, at: Date.now() }));
  useEffect(() => {
    if (note.attempt === attempt && note.text === latest) return;
    const publish = () => setNote({ attempt, text: latest, at: Date.now() });
    if (note.attempt !== attempt || !note.text || !latest) return publish();
    return scheduleBoardRemark(note.at, publish);
  }, [latest, note, attempt]);
  return note.attempt !== attempt || !note.text || !latest ? latest : note.text;
}

// Restart only on a public change. No simulated progress when a model is idle.
export function Brush({ revision }: { revision: string }) {
  const [moving, setMoving] = useState(true);
  useEffect(() => {
    setMoving(true);
    const timer = setTimeout(() => setMoving(false), 1400);
    return () => clearTimeout(timer);
  }, [revision]);
  return (
    <span className="reading-brush" data-moving={moving} aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24">
        <path d="M3 21l2.2-7.2L16.4 2.6a2.1 2.1 0 0 1 3 0l2 2a2.1 2.1 0 0 1 0 3L10.2 18.8 3 21Z" stroke="var(--surface)" strokeWidth="1.8" fill="var(--accent)" strokeLinejoin="round" />
        <path d="M5.2 13.8 10.2 18.8 3 21Z" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.2" strokeLinejoin="round" />
        <path d="M4.2 18.2 5.8 19.8 3 21Z" fill="var(--accent)" />
        <path d="M14.5 4.8 19.2 9.5M8.2 14.2 15.2 7.2" stroke="var(--surface)" strokeWidth="1.2" strokeLinecap="round" />
      </svg>
    </span>
  );
}

function Formatted({ edit, children }: { edit?: ReadingEdit; children: ReactNode }) {
  const [oversized, setOversized] = useState(false);
  if (!edit?.scene || oversized) return <>{children}</>;
  if (interactiveBoard(edit.scene)) {
    return <DocumentReading scene={edit.scene} fallback={children} />;
  }
  return <BoardHtmlCardFrame card={edit.scene} fallback={children} inlineReading
    onMeasureHeight={height => { if (height >= 12000) setOversized(true); }} />;
}

// Long answers already have their facts and intervening paragraphs on
// the page. Build the second Markdown tree only when the reader asks.
function CompleteAnswer({ prose, preview }: { prose: string; preview?: boolean }) {
  const [requested, request] = useState(false);
  return <details className="paper-original nodrag nopan" onPointerDown={e => e.stopPropagation()}
    onClick={e => e.stopPropagation()} onToggle={e => { if (e.currentTarget.open) request(true); }}>
    <summary><ChevronRight size={14} aria-hidden="true" />阅读完整原文</summary>
    {requested && <Markdown codeChrome={!preview}>{prose}</Markdown>}
  </details>;
}

// When a new answer follows a long explanation, append below the old
// passage instead of clamping the viewport back to the top. Only one
// prior passage is kept, with its own sources and no active chapter links.
const PriorPassage = memo(function PriorPassage({ text }: { text: string }) {
  const story = useMemo(() => storyForTurn({
    live: true, steps: [], prose: text, ready: true, writingAnswer: true, remark: '',
  }), [text]);
  return <details open className="board-prior">
    <summary>过程说明</summary>
    <OpenAnswerSources.Provider value={undefined}>
      {story.sheet.drawings.length > 0 && <BoardPaper story={story} live />}
      {!story.sheet.passages && <div className="reading-paragraph"><BoardAnswerDrawing text={text} codeChrome={false} /></div>}
    </OpenAnswerSources.Provider>
  </details>;
});

function Result({ delivery, showFiles }: { delivery: Delivery; showFiles?: boolean }) {
  const files = delivery.files;
  return <section className="reading-result">
    <div><strong>{delivery.branch}</strong> <code>{delivery.sha}</code>
      {delivery.verified && <span>测试通过</span>}{delivery.review === 'approved' && <span>审查通过</span>}
    </div>
    {files && <><div>合入 {files.length} 个文件
      <b>+{files.reduce((n, f) => n + f.added, 0)}</b>
      <em>−{files.reduce((n, f) => n + f.removed, 0)}</em></div>
      {showFiles && files.map(file => <div key={file.name}><FileCode2 size={14} />
        <code>{file.name}</code><b>+{file.added}</b><em>−{file.removed}</em></div>)}</>}
  </section>;
}

type BoardEvolutionState = {
  snapshot: {
    revision?: number;
    blocks?: Record<string, {
      id: string;
      kind: string;
      placement?: string;
      status?: string;
      archiveReason?: string;
      props?: { title?: string; body?: string; code?: string; latex?: string };
      correction?: { summary?: string };
    }>;
  } | null;
  canUndo: boolean;
  commitSummary: Record<string, number> | null;
  pendingProposal: { summary: Record<string, number>; at: number } | null;
};

function EvolutionBar({ threadId, answerId, refreshKey }: { threadId: string; answerId: string; refreshKey: string }) {
  const [state, setState] = useState<BoardEvolutionState | null>(null);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => {
    if (!window.piApi?.teamBoardSnapshot) return;
    void window.piApi.teamBoardSnapshot(threadId, answerId)
      .then(res => setState({
        snapshot: res.snapshot as BoardEvolutionState['snapshot'],
        canUndo: res.canUndo,
        commitSummary: res.commitSummary,
        pendingProposal: res.pendingProposal,
      }))
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, [threadId, answerId, refreshKey]);

  const blocks = Object.values(state?.snapshot?.blocks || {});
  const archived = blocks.filter(b => b.placement === 'detail' || b.placement === 'history');
  const corrected = blocks.filter(b => b.status === 'corrected');
  const summary = state?.commitSummary;
  const summaryLabel = !summary ? '' : summary.replaced
    ? '已重新生成图解（可撤回上一版）'
    : [
      summary.highlighted ? `强调 ${summary.highlighted} 项` : '',
      summary.added ? `新增 ${summary.added} 项` : '',
      summary.updated ? `更新 ${summary.updated} 项` : '',
      summary.archived ? `收纳 ${summary.archived} 项` : '',
      summary.merged ? `合并 ${summary.merged} 项` : '',
    ].filter(Boolean).join(' · ');

  if (!failure && !state?.pendingProposal && !(state?.canUndo && summaryLabel) && !archived.length && !corrected.length) return null;

  const runAction = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      setFailure('');
      const result = await fn() as { ok?: boolean };
      if (!result?.ok) setFailure('画板内容已变化，本次操作未应用');
      load();
    } catch {
      setFailure('未能更新画板，请重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="reading-evolution-stack">
      {failure && <div role="alert" className="reading-evolution-bar is-warn">{failure}</div>}
      {state?.pendingProposal && (
        <div className="reading-evolution-bar is-pending" role="status">
          <span>定稿已就绪（{state.pendingProposal.summary?.count || 0} 项建议）</span>
          <div className="reading-evolution-actions">
            <button type="button" className="reading-action-btn is-accent" disabled={busy}
              onClick={() => void runAction(() => window.piApi.teamBoardApplyProposal(threadId, answerId, 'apply'))}>
              应用定稿
            </button>
            <button type="button" className="reading-action-btn" disabled={busy}
              onClick={() => void runAction(() => window.piApi.teamBoardApplyProposal(threadId, answerId, 'dismiss'))}>
              保持当前布局
            </button>
          </div>
        </div>
      )}
      {state?.canUndo && summaryLabel && (
        <div className="reading-evolution-bar">
          <span>{summaryLabel}</span>
          <div className="reading-evolution-actions">
            <button type="button" className="reading-action-btn" disabled={busy}
              onClick={() => void runAction(() => window.piApi.teamBoardUndo(threadId, answerId))}>
              <RotateCcw size={12} />
              <span>撤销</span>
            </button>
          </div>
        </div>
      )}
      {corrected.map(blk => (
        <div key={blk.id} className="reading-evolution-bar is-warn">
          <span>已修正：{blk.props?.title || blk.kind}{blk.correction?.summary ? ` · 当前确认：${blk.correction.summary.slice(0, 60)}` : ''}</span>
          <div className="reading-evolution-actions">
            <button type="button" className="reading-action-btn is-accent" disabled={busy}
              onClick={() => void runAction(() => window.piApi.teamBoardAdoptCorrection(threadId, answerId, blk.id))}>
              采用更正
            </button>
          </div>
        </div>
      ))}
      {archived.length > 0 && (
        <details className="reading-archived-drawer">
          <summary>推导与已收纳依据（{archived.length}）</summary>
          <ul className="reading-archived-list">
            {archived.map(blk => (
              <li key={blk.id}>
                <details>
                  <summary>{blk.props?.title || blk.kind}</summary>
                  <pre>{blk.props?.body || blk.props?.code || blk.props?.latex ||
                    Object.values(blk.props || {}).filter(Array.isArray).flat()
                      .map(row => Array.isArray(row) ? row.join(' · ') : row).join('\n')}</pre>
                </details>
                <button type="button" className="reading-action-btn" disabled={busy}
                  onClick={() => void runAction(() => window.piApi.teamBoardRestoreBlock(threadId, answerId, blk.id))}>
                  恢复到主板
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export type BoardReview = Pick<BoardModel, 'gate' | 'steps'> & { decision?: ReactNode };

function ReviewPreview({ review: { gate, steps }, onReview }: { review: BoardReview; onReview: () => void }) {
  const plan = gate.kind === 'plan';
  const skipped = steps.filter(step => step.struckOut).length;
  return <section className="reading-review" aria-label={gate.title}>
    <header>
      <ShieldAlert size={19} aria-hidden="true" />
      <strong>{gate.title}</strong>
      {plan && <span>{steps.length} 步{skipped > 0 && ` · 跳过 ${skipped} 步`}</span>}
      <button type="button" onClick={onReview}>
        {plan ? '审阅计划' : gate.kind === 'permission' ? '查看权限' : '查看并回复'}<ArrowRight size={14} />
      </button>
    </header>
    {steps.length ? <ol>{steps.map((step, index) => {
      const meta = [step.planNode?.assigneeName, stepDependencyLabel(step, steps)].filter(Boolean).join(' · ');
      return <li key={step.id} data-skipped={step.struckOut}>
        <span className="reading-review-number">{index + 1}</span>
        <div>
          <strong>{step.struckOut ? <s>{step.title}</s> : step.title}</strong>
          {step.description && step.description !== step.title && <p>{step.description}</p>}
          {step.stickyNote && <small><StickyNote size={13} />{step.stickyNote}</small>}
        </div>
        <span>{step.struckOut ? '已划掉' : meta}</span>
      </li>;
    })}</ol> : <p>{plan ? '暂无可执行的步骤，请查看计划详情。' : gate.detail}</p>}
  </section>;
}

function PreviousAttempt({ event, index, prompt }: { event: TeamThreadEvent; index: number; prompt: string }) {
  const [open, setOpen] = useState(false);
  const saved = event.payload.boardSketch as LiveSketch | undefined;
  const prose = boardProse(extractPublicFinalText(event), false);
  const state = attemptState(event);
  const action = saved ? '查看当时的画板' : '查看执行记录';
  const tools = open ? readingTools([event]) : [];
  return <details className="reading-previous" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><ChevronRight aria-hidden="true" size={14} />第 {index + 1} 次执行 · {state} · {open ? '收起' : action}</summary>
    {open && <>
      {saved && <BoardSketch scene={saved} live={false} directed={!!event.payload.boardDirected}
        completed={false} status={state} prompt={prompt} prose={prose}>{null}</BoardSketch>}
      {prose && <Markdown>{prose}</Markdown>}
      <BoardProgressDiagram live={false} tools={tools} />
      {!saved && !prose && !tools.length && <p>这次执行没有留下画板或公开回答。</p>}
    </>}
  </details>;
}

export function BoardReading({
  threadId,
  round,
  live,
  liveTodos,
  preview = false,
  guideEpoch,
  renderViewport,
  changes,
  images,
  plan,
  review,
  onReview,
  onCodeReview,
  cardState,
  onSource,
  onOpenFile,
  onCardAction,
  turnEvent, cwd,
  onRegenerate,
  regenerating = false,
}: {
  threadId?: string;
  turnEvent?: TeamThreadEvent;
  cwd?: string;
  round: BoardRound;
  live: boolean;
  liveTodos?: ProgressTodo[];
  preview?: boolean;
  guideEpoch?: number;
  renderViewport?: (page: ReactNode, activity: ReactNode) => ReactNode;
  changes?: BoardChanges;
  images?: Record<string, string>;
  plan?: ReactNode;
  review?: BoardReview;
  onReview?: () => void;
  onCodeReview?: () => void;
  cardState?: BoardCardState;
  onSource?: Jump;
  onOpenFile?: (path: string) => void;
  onCardAction?: (event: BoardCardActionEvent) => void;
  onRegenerate?: () => void;
  regenerating?: boolean;
}) {
  const [processExpandSeq, setProcessExpandSeq] = useState(0);
  const picture = [...(round.userImages || []), ...(round.drawing?.assets || [])].find(asset => images?.[asset.assetId]);
  const image = picture && images?.[picture.assetId];
  const events = round.attempts || [];
  const report = round.codeReviews?.at(-1);
  const answer = events.at(-1);
  const evidence = (round.evidence || []).filter(e => !review || e.id !== review.gate.eventId);
  const delivered = evidence.slice().reverse().find(e => e.payload.delivery);
  const edits = events.flatMap(readingEdits);
  const latestTools = answer ? readingTools([answer]) : [];
  const tools = events.length > 1 ? [...readingTools(events.slice(0, -1)), ...latestTools] : latestTools;
  const activeTool = live ? latestTools.slice().reverse().find(tool => tool.status === 'running') : undefined;
  const todos = resolveRoundProgressTodos({
    live,
    status: round.status,
    attempts: events,
    liveTodos,
  });
  const activity = activeTool ? readingToolLabel(activeTool) : phases[round.status];
  const work = live || Boolean(phases[round.status]);
  const recent = evidence.at(-1);
  const earlier = events.slice(0, -1);
  // Use the same public text boundary as the transcript. A resumed run gets
  // its own opening and remarks; interrupted attempts remain in the history.
  const handDrawn = useCanvasStyle() === 'sketch';
  const steps = turnEvent?.id === answer?.id ? turnEvent?.payload.steps : undefined;
  const stream = useMemo(() => handDrawn && Array.isArray(steps)
    ? partitionRoomTraceSteps(steps as RoomTraceStep[], round.source, {
      settled: !live, finalContent: live ? undefined : answer?.payload.finalContent,
    }) : undefined, [handDrawn, steps, round.source, live, answer?.payload.finalContent]);
  const displayText = live && stream ? stream.trailingText
    : !live && answer ? extractPublicFinalText(answer, round.source) : round.source;
  const latestDiagram = latestReadingDiagram(answer);
  const observing = regenerating || isReadingDiagramPending(answer);
  const revision = [
    round.turnId,
    displayText?.length,
    latestDiagram?.revision, latestDiagram?.pendingAt, observing,
    interactiveBoard(latestDiagram?.scene) ? latestDiagram.scene.response.length : 0,
    tools.length,
    activeTool?.name,
    activeTool?.file,
    recent?.id,
    JSON.stringify(todos),
  ].join(':');
  const diagramStreaming = Boolean(live || observing || latestDiagram?.outcome === 'pending');

  const lastEdit = readingEdits(answer).slice().reverse().find(edit => edit.kind === 'diagram');
  const drawingStatus = lastEdit?.stage === 'thinking' ? '绘图模型正在分析'
    : lastEdit?.stage === 'drawing' ? '正在绘制图块' : '正在生成图解';
  const pending = live || observing;
  const prose = boardProse(displayText || '', live);
  const drawing = answer?.payload.boardSketch as LiveSketch | undefined;
  // A legacy presentation or an explicit redraw already owns the whole
  // scene. Never append it to a second title, intro and set of subjects.
  const showIntent = live && handDrawn && !review && !observing && hasBoardQuestion(round.prompt);
  const sketch = plan || delivered || latestDiagram?.scene ? undefined
    : drawing && !drawing.opening ? drawing
    : showIntent ? drawing || localQuestion : undefined;
  const useReport = !!sketch && isReportSketch(sketch, round.prompt);
  const completed = !live && round.status === 'answered';
  const latestRemark = useRemark(live && stream ? latestBoardRemark(stream.processSteps) : '', answer?.id || round.id);
  // Asking for clarification is compatible with an already completed
  // answer. Its decision remains first, with the same paper underneath.
  const keepAnswer = completed && review?.gate.kind === 'escalation' && !!prose;
  const canCast = handDrawn && !plan && (!review || keepAnswer) && !delivered && !latestDiagram?.scene && !observing
    && !sketch?.finishing && (live ? showIntent : completed) && hasBoardQuestion(round.prompt);
  const tail = live && canCast && !prose ? stream?.processSteps.at(-1) : undefined;
  const opener = useMemo(() => canCast ? openingSlide(readableComposerReferences(round.prompt)) : undefined, [canCast, round.prompt]);
  const cues = useThoughtCues(round.prompt, tail, answer?.id, opener?.map);
  const readLive = useMemo(() => liveSectionReader(), [round.id, answer?.id, live]);
  const localPaper = canCast && (!sketch || sketch.opening);
  const line = live && localPaper ? writingBoundary(prose, stream?.trailingLineClosed ?? /\n[ \t]*$/u.test(displayText || '')) : undefined;
  // A tool changes the ownership of a passage in the trace, not the
  // reader's place. Keep a committed page until the next one has ink.
  // One-line asides stay with the opening sketch as before.
  const previous = live && localPaper && stream ? previousPublicPassage(stream.processSteps) : undefined;
  const committed = previous && writingBoundary(previous.text, previous.closed)?.paper ? previous : undefined;
  // A fence opens before its first public line is complete. Keep the
  // question on screen and let the pen write that line. The pen still
  // needs the literal header to distinguish code from ordinary prose.
  const waitingForInk = line && /^(?:`{3,}|~{3,})[^\n]*$/u.test(line.paper);
  // The pen needs the header, but showing an empty code block between
  // earlier prose and the first relation flashes a placeholder.
  const currentPaper = waitingForInk ? '' : line?.paper.replace(/\n {0,3}(?:`{3,}|~{3,})weave[ \t]*$/iu, '').trimEnd() ?? prose;
  const held = !currentPaper ? committed : undefined;
  const prior = preview && !held && committed && !prose.startsWith(committed.text) ? committed : undefined;
  const workEnd = (held ?? prior)?.start;
  const paper = held?.text ?? currentPaper;
  const remark = prose || held ? '' : latestRemark;
  const ready = !!line || !!held;
  // Keep the opening drawing beside the first unfinished line. Only
  // committed content needs the answer layout. Retire the previous
  // progress caption even if the new paragraph has no drawing yet.
  const writingAnswer = localPaper && !!paper;
  const showSketch = sketch && !writingAnswer;
  const overview = useAnswerGuide(localPaper ? paper : '', live, ready);
  const story = useMemo(() => canCast ? storyForTurn({
    opener, live, remark, steps: workEnd !== undefined && stream ? stream.processSteps.slice(0, workEnd) : stream?.processSteps || [],
    todos: resolveRoundProgressTodos({ live, status: round.status, attempts: answer ? [answer] : [], liveTodos }),
    scene: sketch, prose: paper, ready, writingAnswer, tables: overview.tables,
  }, readLive) : undefined, [canCast, opener, live, remark, stream, workEnd, answer, sketch, paper, ready, writingAnswer, liveTodos, round.status, readLive, overview.tables]);
  const cast = story && story.slides.length && (live || story.sheet.passages || story.slides.length > 1 || story.slides[0].nodes.length)
    ? story : undefined;
  const compactThought = localPaper && (held || cast?.sheet.note) && cues;
  const openCitations = useMemo(() => new Set<string>(), [answer?.id, round.id]);
  const openSources = useMemo(() => ({
    sources: new Map<number, string>(), graphs: new Map<number, GraphSelection>(),
  }), [answer?.id, round.id]);
  const answerBlock = paper ? (
    <WhiteboardBlock id={'answer-' + (answer?.id || round.id)} className="reading-answer">
      <div className="reading-answer-body">
        {localPaper
          ? <div className="reading-paragraph"><BoardAnswerDrawing text={paper} tables={overview.tables} streaming={live} live={live && !ready} codeChrome={!preview} /></div>
          : <MarkdownAnswer report={useReport} text={prose} preview={preview} live={live} executed={Boolean(latestTools.length || todos?.length)} />}
      </div>
    </WhiteboardBlock>
  ) : null;
  const fallback = answerBlock || (
    <div className="reading-visual-state">
      <strong>图解暂时无法显示</strong>
    </div>
  );
  const blockCount = interactiveBoard(latestDiagram?.scene)
    ? Object.keys(latestDiagram.scene.revisions || {}).length : 0;

  const diagramBrush = diagramStreaming && !activeTool ? <>
    <Brush revision={revision} />
    <span>{observing ? drawingStatus : '正在绘制图解'}{blockCount ? ' · ' + blockCount + ' 个图块' : ''}</span>
  </> : undefined;
  const result = latestDiagram?.scene ? (
    preview ? (
      interactiveBoard(latestDiagram.scene) ? (
        <div className="reading-document-preview">
          <DocumentReading
            turnId={round.turnId}
            question={round.prompt}
            image={image}
            scene={latestDiagram.scene}
            fallback={fallback}
            preview
            streaming={diagramStreaming}
            tailBrush={observing && !live ? diagramBrush : undefined}
            cardState={cardState}
            onOpenFile={onOpenFile}
            onCardAction={onCardAction}
          />
        </div>
      ) : (
        <div className="reading-diagram-preview">
          <BoardHtmlCardFrame
            card={latestDiagram.scene}
            fitWidth={840}
            live={live}
            fallback={fallback}
          />
        </div>
      )
    ) : (
      <section className="reading-diagram-stage" aria-label={latestDiagram.alt || '内容图解'}>
        {interactiveBoard(latestDiagram.scene) ? (
          <DocumentReading
            turnId={round.turnId}
            question={round.prompt}
            image={image}
            scene={latestDiagram.scene}
            fallback={fallback}
            streaming={diagramStreaming}
            tailBrush={diagramBrush}
            cardState={cardState}
            onOpenFile={onOpenFile}
            onCardAction={onCardAction}
          />
        ) : (
          <BoardHtmlCardFrame
            card={latestDiagram.scene}
            inlineReading
            live={live}
            fallback={fallback}
          />
        )}
      </section>
    )
  ) : !plan && !delivered ? (
    answerBlock || (round.status === 'failed' && typeof answer?.payload?.error === 'string' && answer.payload.error.trim()
      ? <div className="reading-terminal-error" role="alert">{answer.payload.error.trim()}</div>
      : null)
  ) : null;
  const directed = !!answer?.payload.boardDirected;
  const docked = !!renderViewport && !review && !plan && !delivered && (live || !!sketch?.finishing);
  const sketchStatus = sketch && !sketch.opening && <SketchStatus scene={sketch} live={live} directed={directed} writing={!!prose}
    completed={completed} status={phases[round.status] || '未完成'} compact={docked} />;
  const inlineActivity = review || (live && prose && !activeTool && !latestDiagram) ? undefined
    : observing && !latestDiagram ? drawingStatus : latestDiagram && diagramBrush && !activeTool
      ? undefined : activity || (live ? '正在处理' : undefined);
  const hasProcessPanel = earlier.length > 0 || (!plan && !delivered && (docked || !sketch || tools.length > 0 || Boolean(todos?.length)));
  const historyContent = earlier.length > 0
    ? <>{earlier.map((a, i) => <PreviousAttempt key={a.id} event={a} index={i} prompt={round.prompt} />)}</>
    : undefined;
  const progress = hasProcessPanel &&
    <BoardProgressDiagram key={'progress-' + answer?.id}
      todos={interactiveBoard(latestDiagram?.scene) && latestDiagram.scene.hasTodos ? undefined : todos}
      tools={tools} live={live} docked={docked} showTrail={preview && live && !latestDiagram && !review}
      startedAt={docked && sketch?.opening ? answer?.createdAt : undefined}
      historyCount={earlier.length}
      historyContent={historyContent}
      expandSignal={processExpandSeq}
      activityFile={!docked && observing && !latestDiagram ? undefined : activeTool?.file}
      activity={docked ? activity || (completed ? '回答已完成' : '正在处理') : inlineActivity} />;

  const page = <article className="board-reading" data-preview={preview} data-round={round.id} data-live={live || undefined}>
    {preview && review?.decision ? review.decision : review && onReview && <ReviewPreview review={review} onReview={onReview} />}
    {delivered && <Result delivery={delivered.payload.delivery as Delivery} showFiles={Boolean(onSource)} />}
    {plan}
    {(overview.text || writingAnswer) && <div className="board-guide" data-hold={held ? true : undefined}>
      {live && <div className="guide-intent" aria-hidden="true">
        {opener?.map?.kind === 'focus' ? <QuestionRibbon points={opener.map.points} /> : <>
          <BoardDoodle subject="write" />
          <span>{opener?.say || boardTurnTitle(readableComposerReferences(round.prompt))}</span>
        </>}
      </div>}
      <BoardAnswerMap key={guideEpoch} {...overview} />
    </div>}
    {prior && <PriorPassage key={answer?.id + '/' + prior.start} text={prior.text} />}
    <OpenCitations.Provider value={openCitations}>
      {showSketch && sketch && (
        <BoardSketch key={'sketch-' + (answer?.id || round.id)} scene={sketch} live={live} report={useReport}
          directed={directed} story={cast}
          versionNumber={earlier.length + 1}
          onOpenProcess={hasProcessPanel ? () => setProcessExpandSeq(s => s + 1) : undefined}
          onRegenerate={!observing && !review ? onRegenerate : undefined}
          ask={onCardAction && (prompt => onCardAction({ action: 'branch', label: prompt, prompt }))}
          completed={completed} status={!docked && sketchStatus}
          prompt={round.prompt} prose={sketch.opening ? '' : prose}>
          {!sketch.opening && result}
        </BoardSketch>
      )}
      {!showSketch && cast && <BoardCast key={'cast-' + answer?.id} story={cast} live={live}
        ask={onCardAction && (prompt => onCardAction({ action: 'branch', label: prompt, prompt }))} />}
    </OpenCitations.Provider>
    {cues && !compactThought && <BoardThought {...cues} />}
    {(!sketch || sketch.opening) && (cast?.sheet.passages
      ? !live && <CompleteAnswer key={answer?.id || round.id} preview={preview} prose={prose} />
      : result)}
    {compactThought
      ? <div className="board-writing board-writing-thought"><BoardThought {...compactThought} /></div>
      : ready && <BoardWriting text={line?.writing ?? ''} literal={line?.literal} paper={line?.paper ?? ''} />}
    {preview && live && interactiveBoard(latestDiagram?.scene) && prose &&
      <div className="ink-caption"><Markdown streaming>{prose.split(/\n\s*\n/).at(-1) || ''}</Markdown></div>}
    {round.supplements?.map(note => <aside key={note.id} className="ink-supplement">
      <strong>{note.queued ? '已排队 · 本轮后继续' : '你补充'}</strong>
      <span>{readableComposerReferences(note.text)}</span>
    </aside>)}
    {preview && !review && (sketch?.finishing || observing || (live && (latestDiagram?.scene || (sketch && !sketch.opening)))) && <BoardInkPen />}
    {report && onCodeReview && <CodeReviewPreview report={report} onOpen={onCodeReview} />}
    {!plan && !delivered && !(live && preview && localPaper) && <BoardAnswerFiles targets={changes?.targets ?? boardToolFiles(turnEvent, cwd || '')} onOpenFile={onOpenFile} changes={changes} tools={tools} preview={preview} />}

    {!preview && threadId && answer?.id && !live && (
      <EvolutionBar threadId={threadId} answerId={answer.id} refreshKey={revision} />
    )}
    {!review && !displayText && !latestDiagram && !work && !plan && !evidence.length && !pending && <p>本轮没有公开回答。</p>}
    {!docked && progress}
    {(preview ? delivered || latestDiagram ? [] : evidence.slice(-1) : evidence).map(e => <section className="reading-evidence" key={e.id} data-source={e.id}>
      <header><strong>{label(e)}</strong><time>{time(e.createdAt)}</time></header>
      <Formatted edit={edits.find(r => r.ids[0] === e.id && r.texts?.[0] === e.content)}>{null}</Formatted>
      {!preview && e.kind === 'plan_proposal' && Array.isArray(e.payload.nodes) &&
        e.payload.nodes.map((n, i) => <details key={i}><summary>{n.title}</summary><p>{n.description}</p></details>)}
    </section>)}
  </article>;
  return <ActiveQuestionTerm.Provider value={cues?.anchor}>
    <OpenAnswerSources.Provider value={openSources}>
      {renderViewport ? renderViewport(page, docked && <>{progress}{sketchStatus}</>) : page}
    </OpenAnswerSources.Provider>
  </ActiveQuestionTerm.Provider>;
}

export function ReadingOriginals({ events }: { events?: TeamThreadEvent[] }) {
  return <>{events?.map(e => <section key={e.id} data-original={e.id} tabIndex={-1} className="reading-original">
    <strong>{label(e)} · {time(e.createdAt)} {e.kind === 'agent_turn' && attemptState(e)}</strong>
    <Markdown codeChrome>{e.content}</Markdown>
    {Boolean(e.payload.delivery) && <Result delivery={e.payload.delivery as Delivery} />}
  </section>)}</>;
}

