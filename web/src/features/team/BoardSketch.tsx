import { ChevronDown } from 'lucide-react';
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { readableComposerReferences } from '../conversation/composer/references';
import { orderSketchRows } from './board-reading';
import { Markdown } from '../../shared/markdown/Markdown';
import { PencilGlyph } from './BoardDrawingPen';
import { BoardReport, ReportTitle } from './BoardReport';
import { BoardFlow, type BoardFlowData } from './BoardFlow';
import { BoardChecks, type SketchCheck } from './BoardChecks';
import { NotebookStatus, Paper, SectionTitle } from './BoardNotebook';
import { InkMark, InkOutline, SketchBadge } from './BoardMarks';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { inkConnector, Revision } from './BoardInk';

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
  group: 'M29 7 C18 6 17 25 29 25 C40 25 41 7 29 7 M13 47 Q14 29 29 29 Q45 29 45 47 M42 11 Q55 13 46 25 M46 29 Q56 30 57 43 M15 12 Q5 15 12 24 M12 29 Q4 31 3 44',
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
type Subject = { id: string; text: string; detail: string; icon: keyof typeof marks; link?: string; before?: string; oldDetail?: string };
export type LiveSketch = {
  checks?: SketchCheck[];
  finishing?: boolean; finalized?: boolean; finalIssue?: 'length';
  layout?: 'steps' | 'compare' | 'outline' | 'report';
  flow?: Pick<BoardFlowData, 'nodes' | 'edges'>;
  points?: { id: string; kind?: 'finding' | 'change' | 'check' | 'next'; heading: string; text: string; quote: string }[];
  conclusion?: { text: string; quote: string };
  probes?: string[];
  sourceOnly?: boolean; opening?: boolean; revisionPending?: boolean;
  columns?: string[]; rows?: { id: string; cells: string[]; before?: string[] }[]; crossed?: string[];
  title?: string; nodes: Subject[]; focus?: string; notes: { id: string; text: string; before?: string }[]; question?: string; fromAnswer: boolean;
};

const SymbolMark = memo(function SymbolMark({ icon }: Pick<Subject, 'icon'>) {
  const path = Object.hasOwn(marks, icon) ? marks[icon] : marks.box;
  if (useCanvasStyle() === 'sketch') {
    return <svg className="sketch-symbol sketch-glyph" viewBox="0 0 76 72" aria-hidden="true">
      <path fill="var(--glyph-wash)" d="M9 26Q6 17 28 11T63 14Q74 33 60 48T22 59Q6 59 9 26Z" />
      <path className="ink-contour" pathLength="1" d={inkConnector(path, 67)} transform="translate(8 8)" />
      <path className="ink-contour" pathLength="1" d="M57 8l3 -6 M62 12l7 -5" />
    </svg>;
  }
  return <svg className="sketch-symbol" viewBox="0 0 60 56" aria-hidden="true">
    <path className="ink-contour" pathLength="1" d={inkConnector(path, 18)} />
  </svg>;
});

function SubjectMark({ node, focus }: { node: Subject; focus: boolean }) {
  return <div className="sketch-subject" data-focus={focus || undefined}>
    <SymbolMark icon={node.icon} />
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
      // Blink splits inline text into separate rectangles at font changes
      // (Latin, arrows, CJK). Follow the whole first baseline, not one glyph.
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
    // Reload can mount the lazy Markdown renderer after the board itself.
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

// Only quote the visible user question while the first command is in flight.
// This is not an artist event, and never becomes part of the saved answer.
function Opening({ prompt }: { prompt: string }) {
  const source = readableComposerReferences(prompt).split(/```|~~~/, 1)[0].trim();
  const lines = source.split(/(?<=[。！？?!])|\n/u).map(s => s.trim()).filter(Boolean);
  const question = lines.find(s => /[？?]$/.test(s) && s.length < 64);
  const rest = lines.filter(s => s !== question).join(' ');
  return <div className="sketch-brief">
    <Paper taped />
    <strong><InkMark kind="highlight">{question || '本轮问题'}</InkMark></strong>
    <div>{rest.length > 220 ? rest.slice(0, 220) + '…' : rest}</div>
  </div>;
}

function Annotation({ quote, children }: { quote: string; children: ReactNode }) {
  return <details className="sketch-point">
    <summary>{children}<span className="sketch-ref" aria-label="查看原文依据">↘</span></summary>
    <blockquote className="sketch-cite"><InkMark kind="bracket">{quote}</InkMark></blockquote>
  </details>;
}

function Story({ scene }: { scene: LiveSketch }) {
  const sketch = useCanvasStyle() === 'sketch';
  return <div className="sketch-story" data-layout={scene.layout}>
    {scene.points?.map(({ id, heading, text, quote }, i) =>
      <Annotation key={id} quote={quote}>
        <strong>{sketch ? scene.layout === 'steps' && <SketchBadge number={i + 1} /> : <i>{i + 1}</i>}
          {heading}</strong>
        <span>{text}</span>
      </Annotation>)}
  </div>;
}

function Takeaway({ scene }: { scene: LiveSketch }) {
  return scene.conclusion && <div className="sketch-conclusion">
      <Annotation quote={scene.conclusion.quote}>
        <svg viewBox="0 0 36 32" aria-hidden="true">
          <path className="ink-contour" pathLength="1" d="M6 5 Q3 26 30 20 M22 13 L32 20 24 28"/>
        </svg>
        <b><InkMark kind="highlight">{scene.conclusion.text}</InkMark></b>
      </Annotation>
    </div>;
}

export function SketchStatus({ scene, live, directed, writing, completed, status, compact }: {
  scene: LiveSketch; live: boolean; directed: boolean; writing: boolean;
  completed: boolean; status: string; compact?: boolean;
}) {
  const state = scene.revisionPending ? (live ? '已收到补充' : '图中尚未同步补充')
    : scene.finalized ? '已定稿'
    : scene.finishing ? (compact ? '画板定稿中' : '回答已完成 · 继续绘图')
    : live && directed && writing ? '正在编排'
    : completed ? directed ? '草图未定稿' : '已完成'
    : !live ? status
    : writing ? '正在写入回答'
    : scene.opening || scene.sourceOnly ? '等待绘图模型'
    : scene.checks?.length ? '已试算 ' + scene.checks.length + ' 项'
    : '梳理已知条件';
  return <NotebookStatus writing={live || !!scene.finishing} complete={!!scene.finalized && !scene.revisionPending}>
    {state}
  </NotebookStatus>;
}

export function BoardSketch({ scene: target, live, status, completed, directed, report, children, prompt, prose, ask, onRegenerate }: {
  scene: LiveSketch; live: boolean; report?: boolean; status?: ReactNode; completed: boolean; directed: boolean;
  children: ReactNode; prompt: string; prose: string; ask?: (prompt: string) => void;
  onRegenerate?: () => void;
}) {
  const scene = useInkSteps(target, live);
  const [startedLive] = useState(live);
  const rows = scene.rows || [];
  const ordered = orderSketchRows(rows, prose);
  const hasTable = Boolean(scene.columns && rows.length);
  const hasNotes = Boolean(scene.notes.length || scene.crossed?.length);
  const writing = Boolean(children);
  const checking = Boolean(scene.checks?.length);
  const composed = (scene.finishing || scene.finalized || (directed && live && writing && !!prose));
  // A one-line answer can be identical to the takeaway already visible above.
  const repeated = completed && scene.finalized && prose.trim() === scene.conclusion?.text;
  const fallback = completed && directed && !composed && writing;
  // Only the new partial snapshot is grounded in the final answer. Older
  // saved sketches can still contain annotations about a superseded step.
  const partial = fallback && scene.finalIssue === 'length';
  const hasStory = (composed || partial || (directed && !completed)) && !!(scene.flow || scene.points?.length || scene.conclusion);
  const split = writing && !composed && !fallback && (hasTable || hasNotes) && prose.length <= 480
    && !/```|~~~|\n\s*\||!\[|(?:^|\n)#{1,4}\s.*\n[\s\S]*\n#{1,4}\s/.test(prose);
  const ref = useReflow(JSON.stringify([scene.nodes.map(n => n.id), ordered.map(r => r.id), split, hasNotes, writing, checking, scene.layout, scene.points?.length, scene.flow?.nodes.length]));
  const subjects = <>
    {scene.opening && <Opening prompt={prompt} />}
    {scene.nodes.length > 0 && <div className="sketch-subjects" data-count={scene.nodes.length}>
      {scene.nodes.map(node => <SubjectMark key={node.id} node={node} focus={scene.focus === node.id} />)}
    </div>}
  </>;
  const materials = <>
      {hasTable && <div className="sketch-data board-table-grid" data-ordered={ordered !== rows || undefined}>
        <InkOutline shape="table" seed={62} />
        <table aria-label="题面数据">
          <thead><tr>{scene.columns?.map((name, index) =>
            <th key={index} scope="col">{name}</th>)}</tr></thead>
          <tbody>{ordered.map(row => <tr key={row.id}>
            {row.cells.map((value, index) => <td key={index}><Revision before={row.before?.[index]} value={value} /></td>)}
          </tr>)}</tbody>
        </table>
      </div>}
      {(hasNotes || (!writing && scene.question)) && <div className="sketch-aside">
        <Paper taped />
        {scene.crossed?.map((text, i) => <div key={i}><Revision before={text} /></div>)}
        {scene.notes.map(note => <div key={note.id} className="sketch-note">
          <svg viewBox="0 0 26 18" aria-hidden="true"><path className="ink-contour" pathLength="1" d="M3 2 Q1 16 23 12 M16 7 L23 12 L17 17" /></svg>
          <div><Revision before={note.before} value={note.text} /></div>
        </div>)}
        {!writing && scene.question && <div className="sketch-question"><strong><InkMark kind="underline">待解</InkMark></strong>{scene.question}</div>}
      </div>}
      {checking && <BoardChecks checks={scene.checks!} />}
      {!writing && scene.probes?.map(probe => <div key={probe} className="sketch-question"><strong><InkMark kind="underline">想一想</InkMark></strong>{probe}</div>)}
      {hasStory && scene.flow && <BoardFlow title="流程关系" {...scene.flow} ask={ask} streaming={live || !!scene.finishing} />}
  </>;
  const hasDraft = (scene.nodes.length || hasTable || hasNotes || checking || (hasStory && scene.flow))
    && (!live || scene.fromAnswer || hasTable || hasNotes || checking);
  return <section className="board-sketch" ref={ref} data-report={report || undefined} data-writing={writing || undefined}
    data-source-only={scene.sourceOnly || undefined} data-settled={(!live && !scene.finishing) || undefined}
    data-story={hasStory || undefined}
    data-finishing={scene.finishing || undefined} data-finalized={scene.finalized || undefined} aria-label="本轮画板">
    <header>
      <strong>{report ? <ReportTitle scene={scene} live={live} completed={completed} /> : <SectionTitle>{scene.title || (scene.opening ? '你的提问' : '已知条件')}</SectionTitle>}</strong>
      {status}
    </header>
    {!report && hasStory && <Takeaway scene={scene} />}
    {report ? <BoardReport scene={scene} live={live} completed={completed} hasBody={writing} /> : subjects}
    <div className="sketch-details" data-split={(!report && split) || undefined} data-table={(!report && hasTable) || undefined} data-checking={checking || undefined}>
      {!report && materials}
      {!report && hasStory && !!scene.points?.length && <Story scene={scene} />}
      {!report && composed && !completed && !hasStory && prose && <div className="sketch-excerpt">
        <Markdown streaming>{prose.replace(/^#{1,6}[^\n]*\n+/, '').slice(0, 120) + (prose.length > 120 ? '…' : '')}</Markdown>
      </div>}
      {writing && composed && <details className="sketch-full" open={(completed && !repeated) || (report && live)}>
        <summary><ChevronDown size={14} aria-hidden="true" />{completed && !repeated ? '回答详情' : '回答原文'}</summary>
        <div className="sketch-answer">{children}</div>
      </details>}
      {writing && !composed && <div className="sketch-answer">
        {fallback && <div className="sketch-answer-source">
          <span>{partial ? '画板定稿达到输出上限' : '画板未定稿'} · 以下为主模型原文</span>
          {onRegenerate && <button type="button" onClick={onRegenerate}
            title="用当前绘图模型重新生成图解，保留主模型原文">重新生成图解</button>}
        </div>}
        {children}
        {completed && !report && <ConclusionStroke animate={startedLive} />}
      </div>}
      {report && !!hasDraft && <details className="report-draft">
        <summary><ChevronDown size={14} aria-hidden="true" />过程草图<span>含提问和中间记录</span></summary>
        {subjects}
        <div className="sketch-details">{materials}</div>
      </details>}
    </div>
  </section>;
}
