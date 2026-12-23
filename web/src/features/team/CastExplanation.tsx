import { Fragment, useState } from 'react';
import { pencilLine } from 'weave-ink';
import { BoardDoodle } from './BoardDoodle';
import { Subject } from './CastSubjects';
import type { CastNode, Slide } from './board-cast';
import './styles/board-explanation.css';

// These paths have a fixed material and a moving tip. Sampling backward
// uses exactly the fibres already laid down on the page.
function stroke(curve: (t: number) => [number, number], seed: number, width: number) {
  return pencilLine(Array.from({ length: 41 }, (_, i) => {
    const [x, y] = curve(i / 40);
    return { x, y };
  }), seed, width);
}
const arrow = stroke(t => [4 + t * 104, 24 - 11 * Math.sin(t * Math.PI) - t * 3], 13, 3.5);
const fork = stroke(t => [3 + t * 104, 13 + 14 * t + 6 * Math.sin(2 * t * Math.PI)], 73, 3.4);
const shelf = stroke(t => [98 + 304 * t, 16 + 1.2 * Math.sin(t * Math.PI)], 83, 3);

function Thread({ progress, split = false }: { progress: number; split?: boolean }) {
  return <svg className="explain-thread" viewBox="0 0 120 40" fill="currentColor" aria-hidden="true">
    <path d={(split ? fork : arrow)(progress) || undefined} />
    <path opacity={Math.max(0, progress * 6 - 5)} d={split ? 'M99 14L112 28 94 31 105 25Z' : 'M99 9L113 22 94 25 105 20Z'} />
  </svg>;
}

function Fulcrum({ progress }: { progress: number }) {
  return <svg className="explain-fulcrum" aria-hidden="true" viewBox="0 0 500 42" preserveAspectRatio="none" fill="none" stroke="currentColor"
    strokeLinecap="round" strokeLinejoin="round" strokeWidth="2">
    <path d={shelf(progress) || undefined} stroke="none" fill="currentColor" />
    <g opacity={progress}>
      {[100, 400].map(x => <g key={x} transform={'translate(' + x + ' 0)'}>
        <path d="M-47 2Q0 4 47 2L38 8Q0 10 -38 8Z" fill={x === 100 ? 'var(--board-wash)' : 'var(--wb-peach)'} />
        <path d="M0 9V16" />
      </g>)}
    </g>
    <g opacity={progress} transform="translate(205 4) scale(.6)">
      <path d="M73 21L49 55L101 54L76 20Z" fill="var(--wb-peach)" />
      <path d="M61 50l7-9m-1 10l5-7m2 6l3-4M35 56Q66 58 114 55M47 60L82 61" stroke="var(--shuttle-thread)" />
      <circle cx="75" cy="20" r="5" fill="var(--wb-paper)" />
      <path d="M57 14l-5-4M74 8V3M92 12l5-5" />
    </g>
  </svg>;
}

function Symbol({ node, i, choice }: { node: CastNode; i: number; choice: boolean }) {
  return <span className="explain-object">
    <svg className="explain-floor" aria-hidden="true" viewBox="0 0 130 32" fill="currentColor">
      <path opacity=".13" d="M8 16Q21 4 84 6C160 6 120 26 58 24Q12 25 8 16Z" />
      <path d="M5 19Q54 16 123 18M30 24L71 22" stroke="currentColor" opacity=".5" strokeWidth="1.5" />
    </svg>
    <Subject node={node} choice={choice} index={i} />
  </span>;
}

// Highlight in the original spoken order. A cause can appear after its
// effect. Repeated ambiguous labels stay unmarked rather than guessing.
function Evidence({ text, node }: { text: string; node: CastNode }) {
  const start = text.indexOf(node.label);
  const detail = node.detail || node.label;
  const tail = text.indexOf(detail, start);
  if (start < 0 || tail < 0 || text.indexOf(node.label, start + 1) >= 0) return text;
  const end = tail + detail.length;
  return <>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</>;
}

export function CastExplanation({ slide, amount, interactive }: {
  slide: Slide; amount: (id: string) => number; interactive: boolean;
}) {
  const [pick, setPick] = useState<number>();
  const { nodes, view } = slide;
  const current = pick === undefined ? undefined : nodes[pick];
  const single = view === 'cause';
  const choice = view === 'choice';
  const left = amount(nodes[0].id), right = amount(nodes[1].id);
  return <div className="cast-explain nodrag nopan" data-kind={view} data-picked={current && pick}
    onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
    onKeyDown={e => {
      if (!interactive) return;
      if (e.key === 'Escape' && current) {
        e.stopPropagation();
        setPick(undefined);
      }
      const delta = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
      if (!delta) return;
      const targets = Array.from(e.currentTarget.querySelectorAll('button'));
      const next = targets.indexOf(e.target as HTMLButtonElement) + delta;
      e.preventDefault();
      e.stopPropagation();
      if (targets[next]) { targets[next].focus({ preventScroll: true }); setPick(next); }
    }}>
    <div className="explain-stage">
      {nodes.map((node, i) => {
        const progress = amount(node.id);
        const link = i && Math.min(progress, amount(nodes[i - 1].id));
        const content = <>
          <Symbol node={node} i={i} choice={choice} />
          <span className="explain-caption">
            <strong>{choice && node.label !== '否则' && <em>如果</em>}{node.label}</strong>
            {node.detail && <span>{node.detail}</span>}
          </span>
        </>;
        return <Fragment key={node.id}>
          {i > 0 && (single ? <div className="explain-cause" aria-hidden="true" style={{ opacity: link }}>
            <span>导致</span><Thread progress={link} />
          </div> : choice ? <div className="explain-fork" aria-hidden="true">
            <Thread progress={left} split />
            <BoardDoodle subject="inspect" />
            <Thread progress={right} split />
          </div> : <div className="explain-space"><Fulcrum progress={link} /></div>)}
          {interactive
            ? <button type="button" className="explain-branch" aria-pressed={current ? i === pick : false}
                title="对应到原句" onClick={() => setPick(i === pick ? undefined : i)}>{content}</button>
            : <div className="explain-branch" style={{ opacity: Math.min(progress * 3, 1) }}>{content}</div>}
        </Fragment>;
      })}
    </div>
    {current && <p className="explain-evidence" aria-live="polite"><Evidence text={slide.say} node={current} /></p>}
  </div>;
}
