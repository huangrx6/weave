import { pressureStroke } from 'weave-ink';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { arrowCourse, exposure, position, reveal, type Pt, type Shot } from 'weave-cast';
import { CastExplanation } from './CastExplanation';
import { CastProjection } from './CastProjection';
import { CastTrend } from './CastTrend';
import { CastSections } from './CastSections';
import { Altitude, Collection, Timetable } from './CastScenes';
import { BoardDoodle } from './BoardDoodle';
import { SymbolMark } from './BoardSymbol';
import { BoardQuestionMap } from './BoardQuestionMap';
import type { CastNode, Slide } from './board-cast';

const state: Record<string, string> = {
  failed: '失败', completed: '完成', passed: '通过', interrupted: '中断', pending: '待确认', running: '进行中',
};

type Line = { id: string; points: Pt[] };

// Layout is measured in board units. Screen coordinates include both camera transforms.
function useConnections(slide: Slide, connect: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const shape = slide.nodes.map(n => n.id).join(',');
  const view = slide.view;
  useLayoutEffect(() => {
    const panel = root.current;
    if (!panel || !connect) return;
    const nodes = Array.from(panel.querySelectorAll<HTMLElement>('[data-cast-node]'));
    const measure = () => {
      if (!panel.offsetWidth) return;
      // Connect the illustrations, not the edges of their (often much wider)
      // label columns. Stacked, narrow paths need the full row for clearance.
      const inline = view === 'trail' && getComputedStyle(panel).flexDirection === 'row';
      const boxes = nodes.map(el => {
        const icon = inline && el.querySelector<HTMLElement>('.cast-picture');
        const target = icon || el;
        return {
          type: 'rectangle', x: el.offsetLeft + (icon ? icon.offsetLeft : 0),
          y: el.offsetTop + (icon ? icon.offsetTop : 0), width: target.offsetWidth, height: target.offsetHeight,
        };
      });
      const result: Line[] = [];
      boxes.forEach((end, i) => {
        const id = nodes[i].dataset.castNode!;
        if (view === 'cluster') {
          const offset = (i - (boxes.length - 1) / 2) * 7;
          const top = { x: panel.offsetWidth / 2 + offset, y: 6 };
          const bottom = { x: end.x + end.width / 2, y: end.y - 3 };
          const via = { x: top.x * 0.38 + bottom.x * 0.62, y: bottom.y * 0.46 };
          result.push({ id, points: arrowCourse(top, bottom, [via], true) });
        } else if (i) {
          const start = boxes[i - 1];
          const x = (start.x + end.x + (start.width + end.width) / 2) / 2;
          const y = (start.y + end.y + (start.height + end.height) / 2) / 2;
          result.push({ id, points: arrowCourse(start, end, [{ x: x + 2, y: y - (inline ? 8 : 3) }], true) });
        }
      });
      setLines(result);
    };
    measure();
    const observer = new ResizeObserver(measure);
    [panel, ...nodes, ...panel.querySelectorAll('.cast-picture')].forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, [shape, view, connect]);
  return { root, lines };
}

function Connector({ line, amount, send, branch }: { line: Line; amount: number; send?: number; branch: boolean }) {
  const { points } = line;
  const stroke = useMemo(() => pressureStroke(points, line.id.charCodeAt(line.id.length - 1), branch ? 1.9 : 2.35),
    [points, line.id, branch]);
  const tail = points.at(-2)!;
  const tip = points.at(-1)!;
  const angle = Math.atan2(tip.y - tail.y, tip.x - tail.x) * 180 / Math.PI;
  const dot = send !== undefined && position(points, send);
  return <g>
    <path data-ink-stroke="" d={stroke(amount) || undefined} fill="var(--wb-blue)" stroke="none" />
    {!branch && <path transform={'translate(' + tip.x + ' ' + tip.y + ') rotate(' + angle + ')'}
      opacity={Math.max(0, amount * 4 - 3)} d="M-11 -6Q-5 -2 0 0L-9 6" />}
    {dot && <circle cx={dot.x} cy={dot.y} r="4" fill="var(--wb-apricot)" stroke="var(--wb-paper)" />}
  </g>;
}

export function Mark({ kind, progress }: { kind: string; progress: number }) {
  const stroke = useRef<SVGPathElement>(null);
  const tip = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    if (!stroke.current || !tip.current) return;
    const p = stroke.current.getPointAtLength(stroke.current.getTotalLength() * progress);
    tip.current.setAttribute('transform', 'translate(' + p.x + ' ' + p.y + ')');
  }, [kind, progress]);
  if (!progress || kind === 'pulse') return null;
  return <svg className="cast-mark" aria-hidden="true" viewBox="0 0 140 50" preserveAspectRatio="none">
    <path ref={stroke} vectorEffect="non-scaling-stroke" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - progress}
      d={kind === 'circle' ? 'M115 6C80 -1 8 4 5 26C2 51 129 51 135 24Q139 4 68 2'
        : kind === 'point' ? 'M136 2Q126 6 118 14M119 6L117 15 127 14'
        : 'M8 42 Q62 38 133 42 M32 46Q69 43 86 45'} />
    {progress < 1 && <g ref={tip} stroke="var(--wb-navy)" strokeWidth="1.7" strokeLinejoin="round">
      <path fill="var(--wb-paper)" d="M0 0L3 -10 10 -5Z" />
      <path fill="var(--wb-apricot)" d="M3 -10L16 -28Q19 -31 23 -23L10 -5Z" />
      <path d="M15 -23L20 -19M0 0L3 -3" />
    </g>}
  </svg>;
}

// Hand-lettered outcome stamps make checks readable without relying on colour.
const stampPaths: Record<string, string> = {
  passed: 'M16 31Q22 36 27 42L46 18',
  completed: 'M16 31Q22 36 27 42L46 18',
  running: 'M30 15L30 31L40 38',
  failed: 'M19 19L42 41M41 18L18 42',
  pending: 'M22 22C23 11 43 14 38 26Q37 29 31 32L30 35M30 43v1',
};

function Node({ node, amount, shot, time, bars, checks }: {
  node: CastNode; amount: number; shot: Shot; time: number; bars: boolean; checks: boolean;
}) {
  const mark = shot.tracks.find(t => t.target === node.id && t.gesture !== 'add' && t.gesture !== 'send');
  const progress = mark ? exposure(mark, time).amount : 0;
  const pulse = mark?.gesture === 'pulse' ? 1 + 0.1 * Math.sin(Math.PI * progress) : 1;
  return <div className="cast-node" data-cast-node={node.id} data-state={node.status}
    style={{ opacity: Math.min(1, amount * 3), transform: 'translateY(' + (1 - amount) * 6 + 'px) scale(' + pulse + ')' }}>
    {!bars && <span className="cast-picture" style={{ '--cast-stroke': 1 - amount } as CSSProperties}>
      {checks ? <svg className="cast-stamp" viewBox="0 0 60 60" aria-hidden="true">
        <path d="M45 10C22 -5 -3 22 10 43C21 60 52 56 54 32Q55 17 39 7" />
        <path className="ink-contour" pathLength="1" d={stampPaths[node.status!]} />
      </svg> : node.doodle ? <BoardDoodle subject={node.doodle} /> : <SymbolMark icon={node.icon} precision={false} />}
      {(node.count ?? 0) > 1 && <small>×{node.count}</small>}
    </span>}
    <span className="cast-name">{node.label}{!bars && mark && <Mark kind={mark.gesture} progress={progress} />}</span>
    {node.detail && <span className="cast-detail">{node.detail}</span>}
    {bars && <>
      <svg className="cast-bar" viewBox="0 0 240 28" preserveAspectRatio="none" aria-hidden="true">
        <g transform={'scale(' + (node.ratio || 0) * amount + ' 1)'}>
          <path d="M2 4 Q100 6 237 3 L239 24 Q101 22 1 25Z" fill="currentColor" opacity=".78" />
          <path d="M4 19Q116 16 237 18M13 21L168 21M2 8Q90 10 226 6" opacity=".32" stroke="var(--wb-paper)" fill="none" />
          <path d="M2 4 Q100 6 237 3 L239 24 Q101 22 1 25Z M5 24L4 5" stroke="currentColor" vectorEffect="non-scaling-stroke" fill="none" />
        </g>
      </svg>
      <span className="cast-name">{node.value}{mark && <Mark kind={mark.gesture} progress={progress} />}</span>
    </>}
    {node.status && state[node.status] && <span className="cast-state">{node.statusText || state[node.status]}</span>}
  </div>;
}

type DrawingProps = { paper?: boolean; slide: Slide; shot: Shot; time: number; selected?: string; select: (id?: string) => void };

function Comparison({ slide, shot, time, selected, select }: DrawingProps) {
  const picked = slide.nodes.find(n => n.id === selected);
  return <figure className="cast-comparison nodrag nopan" onPointerDown={e => e.stopPropagation()}
    onClick={e => e.stopPropagation()} onKeyDown={e => {
      if (e.key === 'Escape' && picked) {
        e.stopPropagation();
        select();
      } else if (e.key !== 'Escape') e.stopPropagation();
    }}>
    <figcaption>
      {slide.series!.map((name, i) => <span key={name} data-ink={i}>{name}</span>)}
      <small>每行独立刻度</small>
    </figcaption>
    {slide.nodes.map(n => {
      const amount = reveal(shot, n.id, time);
      return <div className="cast-metric" key={n.id} style={{ opacity: Math.min(amount * 4, 1) }}
        aria-hidden={!amount} data-picked={selected === n.id || undefined}>
        <button type="button" className="cast-metric-name" disabled={!amount}
          aria-label={'比较' + n.label + '差值'} aria-pressed={selected === n.id} title="查看差值"
          onClick={() => select(selected === n.id ? undefined : n.id)}>
          <SymbolMark icon={n.icon} precision={false} />{n.label}
        </button>
        <div>{n.values!.map(({ text, ratio }, i) => <div key={i} data-ink={i} className="cast-comparison-bar">
          <svg viewBox="0 0 240 20" preserveAspectRatio="none" aria-hidden="true">
            {ratio > 0 && <g transform={'scale(' + ratio * amount + ' 1)'}>
              <path d="M1 3 Q99 5 237 2 L239 17 Q112 16 1 18Z" fill="currentColor" fillOpacity=".23"
                stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth="1.5" />
              <path d="M4 14L11 6M11 14L19 6M19 14L26 6" stroke="currentColor" />
            </g>}
          </svg>
          <span aria-label={slide.series![i] + ' ' + text}>{text}</span>
        </div>)}</div>
      </div>;
    })}
    {picked && <div role="status" className="cast-route-note">
      <BoardDoodle subject="inspect" />
      <div>{picked.label}，{picked.gap}</div>
    </div>}
  </figure>;
}

export function CastDrawing({ slide, shot, time, selected, select, paper = false }: DrawingProps) {
  const { view, nodes } = slide;
  const checks = !!slide.beat && view === 'cluster' && nodes.every(n => n.statusText && n.status && Object.hasOwn(stampPaths, n.status));
  const timeline = view === 'trail' && nodes.length > 0 && nodes.every(n => n.time);
  const { root, lines } = useConnections(slide, !checks && !timeline && !slide.composition && (view === 'trail' || view === 'cluster'));
  const title = slide.composition ? '组成' : slide.title || (slide.beat && view === 'bars' ? '数值对比' : '');
  if (slide.series) return <Comparison slide={slide} shot={shot} time={time} selected={selected} select={select} />;
  if (slide.map) return <BoardQuestionMap map={slide.map} />;
  if (!nodes.length) return <div className="cast-callout">
    <BoardDoodle subject={slide.phase === 'answer' ? 'export' : 'inspect'} />
    {slide.phase === 'answer' && <div>{slide.say}</div>}
  </div>;
  const amount = (id: string) => {
    const track = shot.tracks.find(t => t.target === id && t.gesture === 'add');
    return track ? reveal(shot, id, time) : 1;
  };
  return <div className="cast-art">
    {title && <div className="cast-title" data-chapter-level={slide.headingDepth}>
      {slide.phase === 'question' && <BoardDoodle subject="inspect" />}
      {title}
    </div>}
    {view === 'cause' || view === 'choice' || view === 'contrast'
      ? <CastExplanation slide={slide} amount={amount} interactive={paper} />
      : view === 'projection' ? <CastProjection text={nodes[0].label} interactive={paper} />
      : view === 'trend' ? <CastTrend slide={slide} amount={amount} />
      : view === 'steps' || view === 'checklist' || view === 'topics' ? <CastSections slide={slide} amount={amount} presenting={!paper} />
      : slide.change ? <Altitude slide={slide} amount={amount} />
      : timeline ? <Timetable slide={slide} amount={amount} />
      : slide.composition ? <Collection slide={slide} amount={amount} />
      : <div className="cast-diagram" ref={root} data-view={view} data-size={nodes.length} data-checks={checks || undefined}>
      {!checks && lines.length > 0 && <svg className="cast-connections" aria-hidden="true">
        {lines.map(line => {
          const track = shot.tracks.find(t => t.target === line.id && t.gesture === 'send');
          const dot = track && exposure(track, time);
          return <Connector key={line.id} line={line} amount={amount(line.id)}
            send={dot?.active ? dot.amount : undefined} branch={view === 'cluster'} />;
        })}
      </svg>}
      {view === 'compare' && <svg className="cast-balance" viewBox="0 0 500 50" preserveAspectRatio="none" aria-hidden="true">
        <path d="M250 8L229 41 273 41Z" fill="var(--wb-peach)" />
        <path d="M28 6 Q250 8 471 6M31 10Q89 12 134 10M342 10Q392 9 465 10" />
        <path stroke="var(--wb-orange)" d="M243 34l5 -8M251 34l5 -7" />
      </svg>}
      {nodes.map(node => <Node key={node.id} node={node} amount={amount(node.id)} shot={shot} time={time} bars={view === 'bars'} checks={checks} />)}
    </div>}
  </div>;
}
