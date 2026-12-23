import { BookOpen, ChevronDown, Play } from 'lucide-react';
import { createContext, memo, useContext, useState } from 'react';
import { Markdown } from '../../shared/markdown/Markdown';
import { BlockLayout } from './WhiteboardBlock';
import { BoardAnswerDrawing, Fan } from './BoardAnswerDrawing';
import { chapterPrefix } from './board-sentence';
import { BoardDoodle } from './BoardDoodle';
import { connectsSteps } from './board-step-table';
import { StepTable } from './CastSections';
import { CastDrawing } from './CastDrawing';
import { CastRoutes } from './CastRoutes';
import { paperInk, type Slide, type CastNode, type Story } from './board-cast';

// A local question and its completed answer can have different wrappers.
// Keep open citations in the reading turn across that hand-off.
export const OpenCitations = createContext<Set<string> | undefined>(undefined);

export type BoardActions = {
  onSource?: (id: number) => void;
  passages?: readonly { id: number; text: string }[];
  ask?: (prompt: string) => void;
  explain?: (part: Slide, target: HTMLButtonElement) => void;
};

export function ActivityStrip({ items }: { items: CastNode[] }) {
  return <div className="cast-activity">
    {items.map(item => <span key={item.id} data-state={item.status}>
      <i aria-hidden="true">{item.status === 'completed' ? '✓' : item.status === 'failed' ? '×' : item.status === 'running' ? '◷' : '·'}</i>
      {item.label}{(item.count || 0) > 1 && ' ×' + item.count}
    </span>)}
  </div>;
}

// Public drawings depend solely on the completed quotation. Keep the
// rendered ink intact during unrelated token updates. The citation, actions
// and any new qualifications remain live outside this memoized subtree.
const PublicFigure = memo(function PublicFigure({ part }: { part: Slide }) {
  if (part.fork) return <div className="answer-drawing"><Fan branch={part.fork} /></div>;
  const shot = paperInk(part);
  return <CastDrawing paper slide={part} shot={shot} time={shot.end} select={() => {}} />;
}, (a, b) => a.part.beat?.quote === b.part.beat?.quote && a.part.phase === b.part.phase);

// One region per relationship. Selection stays inside the drawing whose
// evidence was opened, even when another drawing has the same local node ids.
function Region({ part, index, onSource, passages, ask, explain, steps }: BoardActions & { part: Slide; index: number; steps?: Slide }) {
  const opened = useContext(OpenCitations);
  const [expanded, expand] = useState(() => opened?.has(part.key) ?? false);
  const [selected, select] = useState<string>();
  const drawing = () => {
    const shot = paperInk(part);
    return { slide: part, shot, time: shot.end, selected, select };
  };
  const source = part.nodes.find(n => n.id === (selected || part.direction?.focus))?.source;
  // Only pair short, independent readings. A route owns the entire width.
  const compact = part.beat && !part.change && part.nodes.length <= 3 &&
    (part.view === 'bars' || (part.view === 'cluster' && part.nodes.every(n => n.statusText)));
  return <div className="paper-region" data-diagram={part.view} data-compact={compact || undefined}
    data-path-start={part.view === 'trail' && !part.graph && !part.limits?.length && part.nodes.length === 2
      && part.beat?.quote.includes('→') ? part.beat.start : undefined}>
    {part.beat && !part.fork && <span className="paper-index" data-chapter={part.headingDepth} aria-hidden="true">
      {!part.headingDepth && String(index + 1).padStart(2, '0')}
      <svg viewBox="0 0 42 12" fill="none">
        <path d="M2 7Q14 4 25 7C39 11 31 -3 26 4Q23 10 40 6" />
      </svg>
    </span>}
    {part.graph ? <CastRoutes paper {...drawing()} graph={part.graph} caption={part.view === 'uncertain' ? part.say : ''}
      ask={ask} passages={passages} onSource={onSource} /> : part.stepColumns ? <StepTable slide={part} steps={steps} /> : part.beat ? <PublicFigure part={part} /> : <CastDrawing {...drawing()} />}
    {part.limits?.map(limit => <div key={limit.start} className="paper-limit"><Markdown>{limit.quote}</Markdown></div>)}
    {part.beat && <details className="cast-quote nodrag nopan" open={expanded}
      onToggle={e => {
        expand(e.currentTarget.open);
        if (e.currentTarget.open) opened?.add(part.key);
        else opened?.delete(part.key);
      }} onClick={e => e.stopPropagation()}
      onPointerDown={e => e.stopPropagation()}>
      <summary><BookOpen aria-hidden="true" />{part.beat.quote.includes('\n') ? '查看原段' : '查看原句'}<ChevronDown aria-hidden="true" /></summary>
      {expanded && <Markdown>{[part.beat.quote, ...(part.limits?.map(l => l.quote) ?? [])].join('\n')}</Markdown>}
      {explain && <button type="button" onClick={e => explain(part, e.currentTarget)}>
        <Play aria-hidden="true" />从这里播放
      </button>}
      {ask && <button type="button" onClick={() => ask('请结合原文进一步解释这处图解「' + part.say + '」的依据。')}>追问这处</button>}
    </details>}
    {!part.graph && source && onSource && <button className="paper-source nodrag nopan" type="button"
      onClick={e => { e.stopPropagation(); onSource(source); }}>§{source} 查看原文</button>}
  </div>;
}

// A local jump must respect both the whiteboard camera and the scaled
// preview. Native scrollIntoView can pan the parent graph at high zoom.
function ChapterLinks({ drawings }: { drawings: readonly Slide[] }) {
  const camera = useContext(BlockLayout);
  const jump = (link: HTMLElement, index: number) => {
    const paper = link.closest('.board-paper');
    const target = paper?.querySelectorAll<HTMLElement>('.paper-region')[index];
    if (!target) return;
    const host = target.closest<HTMLElement>('.turn-content-scroll');
    target.querySelector('summary')?.focus({ preventScroll: true });
    if (camera) camera.reveal(target);
    else if (host) {
      const viewport = host.getBoundingClientRect();
      if (viewport.height) host.scrollTop += (target.getBoundingClientRect().top - viewport.top)
        * host.offsetHeight / viewport.height - (link.parentElement?.offsetHeight ?? 0) - 8;
    } else target.scrollIntoView({ block: 'start' });
  };
  return <nav className="paper-chapters nodrag nopan" aria-label="图解目录" onPointerDown={e => e.stopPropagation()}
    onClick={e => e.stopPropagation()}>
    {drawings.map((part, i) => {
      // Several untitled lists may share the same generic caption.
      const subject = !part.headingDepth && part.title === '要点' ? part.nodes[0]?.label : undefined;
      const label = subject || part.title || part.nodes[0]?.label;
      return <button key={part.key} type="button" title={label} onClick={e => jump(e.currentTarget, i)}>
        {!chapterPrefix.test(label ?? '') && <b>{String(i + 1).padStart(2, '0')}</b>}
        <span>{label}</span>
      </button>;
    })}
  </nav>;
}

export function BoardPaper({ story, live, drawings = story.sheet.drawings, ...actions }: BoardActions & {
  story: Story; live: boolean; drawings?: readonly Slide[];
}) {
  const { activity, note, question, passages, offsets, tables } = story.sheet;
  const latest = story.slides.at(-1)!;
  return <section className="board-cast board-paper" data-phase={latest.phase} data-view={latest.view}
    data-writing={live || undefined} aria-label="手绘图解">
    {question && <div className="cast-context">
      <BoardDoodle subject={activity?.length ? 'write' : 'inspect'} />
      <span>{question.title || question.say}</span>
    </div>}
    {!live && passages && drawings.length >= 4 && <ChapterLinks drawings={drawings} />}
    {(drawings.length > 0 || passages) && <div className="paper-illustrations">
      {Array.from({ length: drawings.length + 1 }, (_, index) => {
        const part = drawings[index];
        const text = passages?.[index];
        const tail = !part && live;
        const previous = drawings[index - 1];
        const steps = part?.stepColumns && previous?.view === 'steps' && previous.beat && !previous.frames &&
          part.beat && text !== undefined && previous.beat.end <= part.beat.start && connectsSteps(text) ? previous : undefined;
        // A tail becomes a middle passage when a new illustration arrives.
        // Its key belongs to its own source, never the following figure.
        return [
          text && <div key={'passage-' + offsets?.[index]} className="paper-paragraph">
            <BoardAnswerDrawing text={text} offset={offsets?.[index]} tables={tables} streaming={tail} live={tail && !story.sheet.ready} />
          </div>,
          part && <Region key={part.graph ? 'routes' : part.key} index={index} part={part} steps={steps} {...actions} ask={live ? undefined : actions.ask} />,
        ];
      }).flat()}
    </div>}
    {note && <aside className="board-narration" aria-label="进展旁白" aria-live="polite" aria-atomic="true">
      {!question && <BoardDoodle subject={activity?.some(n => n.icon === 'pencil') ? 'write' : 'read'} />}
      <div className="board-narration-text"><Markdown>{note}</Markdown></div>
    </aside>}
  </section>;
}
