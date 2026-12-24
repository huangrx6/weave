import dagre, { type Point } from '@dagrejs/dagre';
import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { widthEm } from 'weave-cast';
import { curvedRoute } from './board-ink-layout';
import { inkConnector } from './BoardInk';
import { BoardRelationRows } from './BoardRelationRows';
import { GraphReader } from './BoardGraphReader';
import { graphRegions, type GraphSelection } from './board-graph-reading';
import type { CharacterDrawing } from './board-character-drawing';
import type { AnswerGraph } from './board-answer-graph';
import './styles/board-answer-graph.css';

function wrap(text: string, limit: number) {
  const lines: string[] = [];
  for (const row of text.split('\n')) {
    let line = '';
    for (const char of row) {
      if (widthEm(line + char) > limit) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
    lines.push(line);
  }
  return lines;
}

function layout(data: AnswerGraph) {
  const graph = new dagre.graphlib.Graph({ multigraph: true });
  const er = data.kind === 'er';
  graph.setGraph({ rankdir: data.direction, nodesep: 30, ranksep: data.references ? 44 : er ? 82 : 34, edgesep: 30, marginx: 12, marginy: 12 });
  const ids = new Map<string, string>();
  const nodes = data.nodes.map((node, i) => {
    const id = 'n' + i;
    ids.set(node.id, id);
    const decision = node.shape === 'decision';
    const title = wrap(node.label, er ? 15 : 11);
    const fields = node.fields.flatMap(f => wrap(f, 17));
    const width = Math.max(er ? 148 : 98, ...title.map(s => widthEm(s) * 16 + 36),
      ...fields.map(s => widthEm(s) * 15 + 30)) + (decision ? 46 : 0);
    const header = 22 * title.length + 19 + (decision ? 26 : 0);
    const height = header + (fields.length ? fields.length * 20 + 14 : 0);
    graph.setNode(id, { width, height });
    return { ...node, id, width, height, title, fields, header };
  });
  const links = data.links.map((link, i) => {
    const lines = data.rows ? (link.dashed ? ['间接'] : []) : link.label ? wrap(link.label, 10) : [];
    const width = Math.max(0, ...lines.map(l => widthEm(l) * 15 + 14));
    const height = lines.length * 19;
    const key = { v: ids.get(link.from)!, w: ids.get(link.to)!, name: 'e' + i };
    graph.setEdge(key, { width, height, labelpos: 'c' });
    return { ...link, key, lines, width, height };
  });
  dagre.layout(graph);
  const placed = nodes.map(n => ({ ...n, ...graph.node(n.id) as Point }));
  const byId = new Map(placed.map(n => [n.id, n]));
  // Dagre intersects a rectangle. Project each endpoint onto the actual
  // decision diamond along the same ray, including incoming and loop edges.
  function port(id: string, point: Point) {
    const n = byId.get(id)!;
    if (n.shape !== 'decision') return point;
    const dx = point.x - n.x, dy = point.y - n.y;
    const norm = 2 * (Math.abs(dx) / n.width + Math.abs(dy) / n.height);
    return norm ? { x: n.x + dx / norm, y: n.y + dy / norm } : point;
  }
  const routed = links.map(l => {
    const { points, x, y } = graph.edge(l.key) as { points: Point[]; x: number; y: number };
    return { ...l, x, y, points: [port(l.key.v, points[0]), ...points.slice(1, -1), port(l.key.w, points.at(-1)!)] };
  });
  const names = new Map(data.nodes.map(n => [n.id, n.label]));
  const description = links.map(l => [names.get(l.from), l.counts?.[0], ...l.lines, data.references ? '引用' : l.counts?.[1], names.get(l.to)].filter(Boolean).join(' ')).join('，');
  // An unlabeled bypass may run outside Dagre's node and label bounds.
  // Include the entire route without moving the selectable regions.
  let left = 0, top = 0, right = Number(graph.graph().width), bottom = Number(graph.graph().height);
  for (const link of routed) {
    for (const { x, y } of link.points) {
      const pad = link.counts ? 16 : 8;
      left = Math.min(left, x - pad);
      top = Math.min(top, y - pad);
      right = Math.max(right, x + pad);
      bottom = Math.max(bottom, y + pad);
    }
  }
  return { kind: data.kind, left, top, width: right - left, height: bottom - top, nodes: placed, links: routed, description };
}

function endpoint(a: Point, b: Point, count: string) {
  const scale = Math.min(.63, 21 / Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)));
  return <text className="graph-count" x={a.x + (b.x - a.x) * scale} y={a.y + (b.y - a.y) * scale}>{count}</text>;
}

function CharacterPlan({ data }: { data: CharacterDrawing }) {
  return <>
    {data.frames.map(({ x, row, right, bottom }, i) => {
      const width = (right-x)*10, height = (bottom-row)*24;
      return <g key={i} transform={'translate(' + (15 + x*10) + ' ' + (16 + row*24) + ')'}>
        <rect width={width} height={height} fill="var(--surface-raised)" />
        <path d={inkConnector('M3 4H' + (width - 3), i + 12)} stroke="var(--wb-marker)" strokeWidth="5" />
      </g>;
    })}
    <path d={data.strokes.join('')} stroke="var(--wb-navy)" strokeWidth="1.7" />
    {data.tips.map(({ x, y, angle }, i) =>
      <g data-edge="" key={i} transform={'translate(' + x + ' ' + y + ') rotate(' + angle + ')'}>
        <path d={angle % 180 ? 'M-12 0Q-3 -1 8 0L2 -5M8 0L2 5' : 'M-5 0H4L-1 -4M4 0L-1 4'}
          stroke="var(--shuttle-ink)" strokeWidth="2.1" />
      </g>)}
    {data.captions.map(({ x, row, text, span }, i) =>
      <text key={i} data-shape="caption" fill="var(--wb-navy)" x={10 + (x + span/2)*10} y={16 + row*24} xmlSpace="preserve"
        textLength={widthEm(text)*16 > span*10 ? span*10 : undefined} lengthAdjust="spacingAndGlyphs">{text}</text>)}
  </>;
}

export const BoardAnswerGraph = memo(function BoardAnswerGraph({ data, at, source, saved }: {
  data: AnswerGraph | CharacterDrawing; at: number; source: string; saved?: Map<number, GraphSelection>;
}) {
  const arrow = useId();
  // The same source can move from the live tail into a chapter. A
  // different answer at that offset must not inherit an old zoom choice.
  const art = useId();
  const [choice, setChoice] = useState(() => saved?.get(at));
  const reading = choice && source.startsWith(choice.prefix) ? choice : undefined;
  const fit = !!reading && !reading.expanded;
  const update = (next?: GraphSelection) => {
    if (next) saved?.set(at, next);
    else saved?.delete(at);
    setChoice(next);
  };
  const zoomTarget = useRef<ReturnType<typeof graphRegions>[number] | 'unlinked' | undefined>(undefined);
  const figure = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = figure.current;
    const host = el?.closest<HTMLElement>('.turn-content-scroll');
    if (!el || !host || (!fit && !zoomTarget.current)) return;
    const frame = host.getBoundingClientRect();
    if (!frame.height) return;
    const scale = host.offsetHeight / frame.height;
    const guide = host.querySelector('.board-guide');
    const top = guide && getComputedStyle(guide).position === 'sticky' ? guide.getBoundingClientRect().bottom : frame.top;
    const pen = host.querySelector('.board-writing');
    const bottom = pen && getComputedStyle(pen).position === 'sticky' ? Math.min(frame.bottom, pen.getBoundingClientRect().top) : frame.bottom;
    if (!fit && zoomTarget.current) {
      const region = zoomTarget.current;
      zoomTarget.current = undefined;
      if (region === 'unlinked') {
        const row = el.querySelector<HTMLElement>('[data-unlinked]');
        if (!row) return;
        row.focus({ preventScroll: true });
        const box = row.getBoundingClientRect();
        host.scrollTop += (box.top - top - Math.max(0, (bottom - top - box.height) / 2)) * scale;
        return;
      }
      const selected = el.querySelector<HTMLElement>('.relation-subject[data-selected]');
      if (selected) {
        const box = selected.getBoundingClientRect();
        host.scrollTop += (box.top + box.height / 2 - (top + bottom) / 2) * scale;
        return;
      }
      const sheet = el.querySelector<HTMLElement>('.graph-sheet');
      const matrix = sheet?.querySelector('svg')?.getScreenCTM();
      if (!matrix || !sheet) return;
      const point = new DOMPoint(region.x + region.width / 2, region.y + region.height / 2).matrixTransform(matrix);
      const bounds = sheet.getBoundingClientRect();
      sheet.scrollLeft += (point.x - (bounds.left + bounds.right) / 2) * scale;
      host.scrollTop += (point.y - (top + bottom) / 2) * scale;
      return;
    }
    const bar = el.querySelector('figcaption')?.getBoundingClientRect().height ?? 0;
    const space = Math.max(120, (bottom - top - bar) * scale - 24);
    el.style.setProperty('--diagram-height', space + 'px');
    const rect = el.getBoundingClientRect();
    host.scrollTop += (rect.top - top - Math.max(0, (bottom - top - rect.height) / 2)) * scale;
  }, [fit]);
  const er = data.kind === 'er';
  const [available, setAvailable] = useState(720);
  useLayoutEffect(() => {
    const el = figure.current;
    if (!er || !el) return;
    const measure = () => { if (el.clientWidth) setAvailable(el.clientWidth); };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [er]);
  // ER statements give endpoint counts, not a reading direction. Preserve
  // author-specified directions in flowcharts and the original entity order.
  const layouts = useMemo(() => {
    try {
      if (data.kind === 'character') return [data];
      const first = layout(data);
      return data.kind === 'er' ? [first, layout({ ...data, direction: data.direction === 'LR' ? 'TB' : 'LR' })] : [first];
    } catch { return []; }
  }, [data]);
  const model = useMemo(() => {
    const cost = (m: typeof layouts[number]) => m.height + 3 * Math.max(0, m.width - available);
    return layouts.reduce<typeof layouts[number] | undefined>((best, m) => !best || cost(m) < cost(best) ? m : best, undefined);
  }, [available, layouts]);
  const regions = useMemo(() => !fit || !model ? [] :
    graphRegions(data, model.kind === 'character' ? [] : model.nodes), [fit, data, model]);
  const index = Math.max(0, regions.findIndex(item => item.key === reading?.key));
  const current = regions[index];
  function select(i: number) {
    if (regions[i]) update({ ...reading, prefix: source, key: regions[i].key });
  }
  if (!model) return <span>排版失败，请展开原段查看</span>;
  const { width, height, description } = model;
  const toggle = () => {
    zoomTarget.current = fit && reading?.key ? current : undefined;
    // Later lines may change the aspect ratio. Keep controls in place
    // until the reader explicitly opens the overview again.
    update(fit && !zoomTarget.current ? undefined : {
      prefix: source, key: reading?.key, expanded: fit, wide: width > height * 1.55,
    });
  };
  const rows = data.kind === 'er' ? data.rows : undefined;
  const heading = data.kind === 'er' ? data.heading : undefined;
  // An independently numbered caption is already a complete figure.
  // Tables and lists may still grow, so their headers stay in place.
  const compact = !fit && rows?.length === 1 && 'marker' in rows[0] && !!rows[0].marker;
  const unlinked = rows?.filter(row => 'fields' in row).length ?? 0;
  const refs = data.kind === 'er' && data.references;
  const name = rows ? '实体间的数量关系' : refs ? '实体关系图 · 主键在框内，外键沿箭头引用' : er ? '实体关系图' : model.kind === 'character' ? '原文图示' : '流程图';
  const style = {
    '--diagram-width': width + 'px',
    '--diagram-origin': model.kind === 'character' ? model.origin + 'px' : undefined,
  } as CSSProperties;
  return <figure ref={figure} className="answer-graph nodrag nopan" data-graph={data.kind} data-associations={rows ? true : undefined} data-references={refs ? true : undefined} data-fit={fit || undefined}
    data-compact={compact || undefined} aria-label={compact ? name : undefined}
    style={style} onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <figcaption>
      {heading ? <span role="heading" aria-level={heading.depth} data-chapter-level={heading.depth}>{heading.text}</span>
        : !compact && <span>{name}{model.kind !== 'character' && <> · {model.nodes.length} {er ? '个实体' : '个节点'}</>}</span>}
      {fit && unlinked > 0 && <button type="button" className="graph-unlinked" onClick={() => {
        zoomTarget.current = 'unlinked';
        update(undefined);
      }}>查看 {unlinked} 行未连线的原文</button>}
      <button className="graph-toggle" type="button" aria-pressed={fit} onClick={toggle}>{fit ? rows ? '逐条阅读' : '放大阅读' : '查看全图'}</button>
    </figcaption>
    {refs && refs.incomplete && <small>部分外键无法确定指向，请核对原表。</small>}
    {rows && !fit ? <BoardRelationRows rows={rows} selected={reading?.key} /> :
    <div className="graph-spread" data-reading={current ? true : undefined}
      data-wide={reading?.wide || undefined}>
      <div className="graph-sheet nowheel" tabIndex={0} role="region" aria-label={current ? name + '，用方向键逐项查看' : name}
        onKeyDown={event => {
          if (!current || event.ctrlKey || event.metaKey || event.altKey) return;
          const target = { ArrowLeft: index - 1, ArrowUp: index - 1, ArrowRight: index + 1, ArrowDown: index + 1,
            Home: 0, End: regions.length - 1 }[event.key];
          if (target === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          select(target);
        }}>
        <svg viewBox={model.kind === 'character' ? `0 0 ${width} ${height}` : `${model.left} ${model.top} ${width} ${height}`} role="img" aria-label={name + '，' + description} fill="none"
          strokeLinecap="round" strokeLinejoin="round" textAnchor="middle" dominantBaseline="central">
          <g id={art}>
            {model.kind === 'character' ? <CharacterPlan data={model} /> : <>
              <defs>
                <marker id={arrow} markerWidth="9" markerHeight="9" refX="8" refY="4" orient="auto" markerUnits="userSpaceOnUse">
                  <path d="M1 1L8 4L1 8" stroke="var(--shuttle-ink)" strokeWidth="1.8"/>
                </marker>
              </defs>
              {model.links.map(({ points, dashed, key }, i) => <path key={i} data-edge="" stroke="var(--shuttle-ink)"
                data-from={key.v} data-to={key.w} strokeWidth="1.65"
                data-connected={current && (model.nodes[index].id === key.v || model.nodes[index].id === key.w) || undefined}
                strokeDasharray={dashed ? '5 5' : undefined} markerEnd={er && !refs ? undefined : 'url(#' + arrow + ')'}
                d={inkConnector(curvedRoute(points), i + 7)} />)}
              {model.links.map(({ x, y, points: p, lines, counts }, i) => <g key={i}>
                {lines.map((line, j) => <text className="graph-link" key={j} x={x} y={y + (j - (lines.length - 1) / 2) * 19}>{line}</text>)}
                {counts && <>
                  {endpoint(p[0], p[1], counts[0])}
                  {endpoint(p.at(-1)!, p.at(-2)!, counts[1])}
                </>}
              </g>)}
              {model.nodes.map(({ id, x, y, width: w, height: h, shape, header, title, fields }, i) => {
                const d = shape === 'decision' ? 'M0 ' + h/2 + 'L' + w/2 + ' 0L' + w + ' ' + h/2 + 'L' + w/2 + ' ' + h + 'Z'
                  : 'M0 0H' + w + 'V' + h + 'H0Z';
                return <g key={id} data-shape={shape} transform={'translate(' + (x-w/2) + ' ' + (y-h/2) + ')'}>
                  <g stroke="var(--notebook-edge)" strokeWidth="1.6">
                    {er ? <>
                      <rect width={w} height={h} y="3" rx="11" stroke="none" fill="var(--shuttle-dot)" />
                      <rect width={w} height={h} rx="11" fill="var(--wb-paper)" />
                      <rect x="1" y="1" width={w-2} height={header-2} rx="10" fill={fields.length ? 'var(--board-table-blue)' : 'var(--wb-peach)'} stroke="none" />
                      {!!fields.length && <path d={inkConnector('M10 ' + header + 'H' + (w-10), i+1)} stroke="var(--shuttle-ink)" />}
                    </> : shape === 'end' ? <rect width={w} height={h} rx={h/2} fill="var(--wb-peach)" /> :
                      <path d={inkConnector(d, i + 23)} fill={shape === 'decision' ? 'var(--wb-marker)' : 'var(--surface-raised)'} />}
                    {shape === 'store' && <path d={'M0 5Q' + w/2 + ' 17 ' + w + ' 5'}/>}
                  </g>
                  {title.map((line, j) => <text key={j} data-excerpt="" x={w/2} y={header/2 + (j - (title.length - 1)/2) * 22}>{line}</text>)}
                  {fields.map((field, j) => <text className="graph-field" key={j} x="12" textAnchor="start" y={header + 17 + j * 20}>{field}</text>)}
                </g>;
              })}
            </>}
          </g>
          {regions.map(({ x, y, width, height, key }, i) =>
            <rect key={key} data-region={i} data-chosen={index === i || undefined} className="graph-hit"
              x={x} y={y} width={width} height={height} onClick={() => select(i)} />)}
        </svg>
      </div>
      {current && <GraphReader data={data} art={art} index={index} regions={regions} select={select} />}
    </div>}
  </figure>;
});
