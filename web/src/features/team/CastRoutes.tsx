import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { exposure, reveal, type Shot } from 'weave-cast';
import { linkId } from './board-cast-routes';
import { layoutArchitectureFlow } from './board-flow';
import type { Slide } from './board-cast';
import { SymbolMark } from './BoardSymbol';
import { BoardDoodle } from './BoardDoodle';
import { Mark } from './CastDrawing';

type Diagram = NonNullable<Slide['graph']>;

function useMapLayout(graph: Diagram) {
  const root = useRef<HTMLDivElement>(null);
  const [available, resize] = useState(720);
  useLayoutEffect(() => {
    const el = root.current!;
    const measure = () => { if (el.clientWidth) resize(el.clientWidth); };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);
  const layout = useMemo(() => {
    // Reserve the footprint of later chapters now, so a fork never moves the first path.
    const edges = graph.edges.map(e => e.status === 'pending' ? { ...e, label: (e.label || '待确认') + '？' } : e);
    const labelHeights = new Map(edges.map((e, i) => [i, e.label && e.label.length > 5 ? 40 : 22]));
    const nodeHeights = new Map(graph.nodes.map(n => [n.id, n.label.length > 5 ? 124 : 98]));
    return layoutArchitectureFlow(graph.nodes, edges, undefined, { available, nodeHeights, labelHeights, compact: true });
  }, [available, graph]);
  return { root, layout };
}

export function CastRoutes({ graph, paper, shot, time, slide, caption, selected: target, select, passages, onSource, ask }: {
  graph: Diagram; paper?: boolean; shot: Shot; time: number; slide: Slide; caption: string;
  ask?: (prompt: string) => void;
  selected?: string; select: (id?: string) => void; passages?: readonly { id: number; text: string }[];
  onSource?: (id: number) => void;
}) {
  const { root, layout } = useMapLayout(graph);
  const arrow = useId();
  // Several unverified inputs can end at the same node. Pin the exact link
  // when the label is pressed, never infer one from the destination alone.
  const gap = graph.edges.find(e => e.status === 'pending' && linkId(e.from, e.to) === target);
  const selected = gap?.to || target;
  const picked = graph.nodes.find(n => n.id === selected);
  const excerpt = picked && passages?.find(p => p.id === picked.source)?.text;
  const from = gap && graph.nodes.find(n => n.id === gap.from);
  const uncertain = slide.view === 'uncertain';
  return <div className="cast-routes nodrag nopan" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
    onKeyDown={e => {
      if (e.key === 'Escape' && picked) {
        e.stopPropagation();
        select();
      } else if (e.key !== 'Escape') e.stopPropagation();
    }}>
    <div className="cast-route-viewport nowheel" ref={root}>
      <div className="cast-route-sheet" style={{ width: layout.width, height: layout.height }} data-direction={layout.direction}>
        <svg className="cast-connections" aria-hidden="true">
          <defs><marker id={arrow} markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto" markerUnits="userSpaceOnUse">
            <path d="M2 1 Q7 5 10 6 L2 10" stroke="var(--wb-blue)" strokeWidth="2" fill="none" strokeLinecap="round" />
          </marker></defs>
          {layout.edges.map(e => {
            const id = linkId(e.from, e.to);
            const amount = reveal(shot, id, time);
            if (!amount) return null;
            const pending = e.status === 'pending';
            const track = shot.tracks.find(t => t.gesture === 'send' && t.target === id);
            const dot = track && exposure(track, time);
            const muted = selected ? selected !== e.from && selected !== e.to : !paper && !track && !pending;
            return <g key={id} data-link={id} data-pending={pending || undefined} opacity={muted ? 0.52 : 1}>
              {pending ? <path d={e.path} strokeDasharray="6 6" stroke="var(--wb-orange)" opacity={amount} /> : <>
                <path d={e.path} pathLength="1" strokeDasharray="1" strokeDashoffset={1 - amount}
                  markerEnd={amount > .95 ? 'url(#' + arrow + ')' : undefined} />
                {dot?.active && <circle r="5" fill="var(--wb-apricot)" stroke="var(--wb-paper)"
                  style={{ offsetPath: 'path("' + e.path + '")', offsetDistance: dot.amount * 100 + '%' }} />}
              </>}
            </g>;
          })}
        </svg>
        {layout.edges.map(e => {
          const amount = reveal(shot, linkId(e.from, e.to), time);
          if (!e.label || !amount) return null;
          const style = { left: e.labelX, top: e.labelY, maxWidth: e.labelWidth, opacity: amount };
          return e.status === 'pending' ?
            <button className="cast-route-label" key={e.id} data-uncertain style={style} type="button"
              aria-label={'查看待确认的' + (e.label.slice(0, -1) || '连接')} aria-pressed={target === linkId(e.from, e.to)}
              onClick={() => select(target === linkId(e.from, e.to) ? undefined : linkId(e.from, e.to))}>
              {e.label}
            </button> : <span className="cast-route-label" key={e.id} style={style}>{e.label}</span>;
        })}
        {layout.nodes.map((node, i) => {
          const amount = reveal(shot, node.id, time);
          if (!amount) return null;
          const mark = shot.tracks.find(t => t.target === node.id && t.gesture !== 'add');
          const progress = mark ? exposure(mark, time).amount : 0;
          const related = selected ? node.id === selected || layout.edges.some(e =>
            ((e.from === selected && e.to === node.id) || (e.to === selected && e.from === node.id))
            && reveal(shot, linkId(e.from, e.to), time) > 0) : paper || slide.nodes.some(n => n.id === node.id);
          return <button type="button" key={node.id} className="cast-node cast-station"
            data-cast-node={node.id} data-ink={i % 3} data-muted={!related || undefined} title={'查看' + node.label + '依据'}
            style={{ left: node.x, top: node.y, width: node.width, height: node.height,
              opacity: Math.min(amount * 3, 1), transform: mark?.gesture === 'pulse' ? 'scale(' + (1 + Math.sin(progress * Math.PI) * .1) + ')' : undefined }}
            aria-label={'查看' + node.label + '依据'} aria-pressed={selected === node.id}
            onClick={() => select(selected === node.id ? undefined : node.id)}>
            <span className="cast-picture" style={{ '--cast-stroke': 1 - amount } as CSSProperties}>
              <SymbolMark precision={false} icon={graph.nodes[i].icon} />
            </span>
            <span className="cast-name">{node.label}
              {mark && <Mark kind={mark.gesture} progress={progress} />}
            </span>
          </button>;
        })}
      </div>
    </div>
    {(picked || caption) && <div className="cast-route-note" data-uncertain={uncertain && !picked || undefined}>
      <BoardDoodle subject={picked ? 'read' : uncertain ? 'inspect' : 'write'} />
      {picked ? <div role="status" className="cast-excerpt">
        <b>{picked.label}</b>
        {picked.source && excerpt && onSource && <button type="button" onClick={() => onSource(picked.source!)}>§{picked.source} 查看原文</button>}
        {ask && <button type="button" onClick={() => ask(from
          ? '请结合已有证据解释「' + from.label + '」到「' + picked.label + '」之间' + (gap?.label ? '的「' + gap.label + '」' : '') + '为什么仍待确认，还缺什么证据？'
          : '请结合原文进一步解释「' + picked.label + '」在这条路径中的作用，以及相关依据。')}>追问这一步</button>}
        <div>{excerpt || picked.detail || '暂无对应原文'}</div>
      </div> : <div>{caption}</div>}
    </div>}
  </div>;
}
