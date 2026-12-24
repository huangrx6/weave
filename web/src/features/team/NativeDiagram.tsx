import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { InkPoint, InkRow } from 'weave-cast';
import { stroke } from 'weave-ink';
import { componentsOf, curvedRoute, networkOf, planMap } from './board-ink-layout';
import { alternativeEntrances, type Drawing } from './board-ink-source';
import { BoardDoodle } from './BoardDoodle';
import './styles/native-diagram.css';

type Interaction = { selected?: number; choose: (point: InkPoint) => void };

// Each stop keeps its own line box. Only the wires need fresh coordinates
// when a label wraps or the reader changes the available width.
type Track = { centers: number[]; x: number };

function Trail({ sheet, choose, selected }: Interaction & { sheet: Drawing }) {
  const rail = useRef<HTMLElement>(null);
  const marker = useId();
  const [track, setTrack] = useState<Track>({ centers: [], x: 0 });
  useLayoutEffect(() => {
    const host = rail.current!;
    const stops = [...host.querySelectorAll<HTMLElement>('[data-row]')];
    const measure = () => {
      const anchor = host.querySelector<HTMLElement>('.ink-pin');
      if (!anchor?.offsetWidth) return;
      // offset* is in paper coordinates, independent of canvas zoom.
      const x = anchor.offsetLeft + anchor.offsetWidth / 2;
      const centers = stops.map(row => row.offsetTop + row.offsetHeight / 2);
      setTrack(old => old.x === x && old.centers.length === centers.length &&
        old.centers.every((v, i) => v === centers[i]) ? old : { centers, x });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    for (const stop of stops) observer.observe(stop);
    measure();
    return () => observer.disconnect();
  }, [sheet.rows.length]);
  const related = new Set<number>();
  if (selected != null) for (const row of sheet.rows) {
    if (row.point?.id === selected || row.inputs?.some(l => l.from.id === selected)) {
      related.add(row.index);
      if (row.point) related.add(row.point.id);
      for (const l of row.inputs ?? []) related.add(l.from.id);
    }
  }
  return <figure ref={rail} className="answer-ink" aria-label="回答中的关系">
    <svg className="ink-tracks" aria-hidden="true">
      <defs>
        <marker id={marker} markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto-start-reverse" markerUnits="userSpaceOnUse">
          <path d="M2 2 L10 6 L2 10" fill="none" stroke="context-stroke" strokeWidth="2" strokeLinejoin="round" />
        </marker>
      </defs>
      {sheet.rows.map(row => row.inputs?.map((link, i) => {
        const a = track.centers[link.from.id], b = track.centers[row.index];
        if (a == null || b == null) return null;
        const x = track.x;
        const direct = row.index === link.from.id + 1;
        const reach = Math.min(x - 6, 38 + (x - 44) * link.lane / (link.lane + 2));
        // Keep incoming arrows clear of outgoing branches at the same pin.
        const joinOffset = row.inputs!.length < 2 ? -6 : -9 + i / (row.inputs!.length - 1) * 11;
        const path = direct
          ? 'M' + x + ' ' + (a+13) + ' Q' + (x+1) + ' ' + (a+b)/2 + ' ' + x + ' ' + (b-15)
          : 'M' + (x-11) + ' ' + (a+6) + ' C' + (x-reach) + ' ' + (a+6) + ' ' + (x-reach) + ' ' + (a+14) + ' ' + (x-reach) + ' ' + (a+32) +
            ' V' + (b-32) + ' Q' + (x-reach) + ' ' + (b+joinOffset) + ' ' + (x-14) + ' ' + (b+joinOffset);
        const d = stroke(path, row.index * 7 + i, .55);
        return <g key={link.from.id}>
          {!direct && <path className="ink-clearance" d={d} />}
          <path className="ink-wire" data-from={link.from.id} data-to={link.to.id}
          data-stop={row.index} data-return={link.returns || undefined} data-direct={direct || undefined}
          data-related={selected != null && (row.point?.id === selected || row.inputs?.some(l => l.from.id === selected)) || undefined}
          markerEnd={'url(#' + marker + ')'} markerStart={link.both ? 'url(#' + marker + ')' : undefined}
          d={d} />
        </g>;
      }))}
    </svg>
    {sheet.rows.map(row => sheet.sections?.has(row.index) ?
      <div key={row.index} data-row={row.index} className="ink-group" hidden={!sheet.sections.get(row.index)}>
        {sheet.sections.get(row.index)}
      </div> : <StationLine key={row.index} row={row} related={related.has(row.index)}
      selected={selected} choose={choose} />)}
  </figure>;
}

const StationLine = memo(function StationLine({ row, related, selected, choose }: Interaction & { row: InkRow; related: boolean }) {
  const { point, inputs, index } = row;
  if (!point) return <div className="ink-unparsed" data-row={index}>{row.text}</div>;
  const joint = !!inputs && inputs.length > 1;
  const revisit = point.id !== index;
  const returns = inputs?.some(l => l.returns);
  const { condition, note, both } = inputs?.[0] ?? {};
  const code = point.code !== point.name ? point.code : undefined;
  const sources = inputs?.map(({ from }) => !from.code || from.code === from.name ? from.name : from.code + ' · ' + from.name).join(' + ');
  const label = [sources, sources && (both ? '↔' : '→'), code, point.name, condition, note].filter(Boolean).join(' ');
  return <div className="ink-stop" data-row={index} data-point={point.id} data-root={!inputs || undefined}
    data-related={related || undefined} data-joint={joint || undefined} data-repeat={returns || undefined}
    data-both={both || undefined} data-alias={revisit || undefined}>
    {index === 0 && <BoardDoodle subject="write" />}
    <div className="ink-pin" aria-hidden="true">
      <svg viewBox="0 0 30 30">
        <path className="ink-ring" d={stroke('M15 3 C31 3 31 27 15 27 C-1 27 -1 3 15 3Z', point.id, .75)} />
        {joint ? <path d="M9 15H21M15 9V21" /> : both ? <path d="M12 9L8 13H21M18 21L22 17H9" />
          : returns ? <path d="M13 9L9 13L13 17M10 13H17Q22 13 21 17Q21 21 16 21" />
          : revisit ? <path d="M9 11Q14 11 15 15Q14 19 9 19M15 15H21" />
          : <circle r="4" cx="15" cy="15" /> }
      </svg>
    </div>
    <button type="button" className="ink-name" data-point={point.id} data-code={point.code}
      aria-label={label} aria-pressed={selected === point.id} onClick={() => choose(point)}>
      {code && <b>{code}</b>}<span data-excerpt>{point.name}</span>
    </button>
    {(note || condition || joint || revisit) && <div className="ink-bridge">
      <svg aria-hidden="true" viewBox="0 0 24 12">
        <path d={stroke('M1 7 Q6 4 12 6 T23 5', index, .7)} />
      </svg>
      {joint && <small>{sources}</small>}
      {revisit && !joint && <small>{sources} {returns ? '↩' : '→'}</small>}
      {condition && <span data-condition="" data-excerpt>{condition}</span>}
      {condition && note && ' · '}
      {note && <span data-note="" data-excerpt>{note}</span>}
    </div>}
  </div>;
});

type Plan = ReturnType<typeof planMap>;

// A map can be requested part way through a turn. Pin that edition
// while reading. Appending never silently rearranges the inspected map.
function NetworkMap({ sheet, selected, choose }: Interaction & { sheet: Drawing }) {
  const box = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(720);
  const [fit, setFit] = useState(false);
  useLayoutEffect(() => {
    const host = box.current!;
    const measure = () => { if (host.clientWidth) setSpace(host.clientWidth); };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  const networks = useMemo(() => componentsOf(networkOf(sheet)), [sheet]);
  const titles = networks.map(network => [...new Set(network.nodes.map(n => n.point && sheet.groups?.get(n.point.id))
    .filter(Boolean))].join(' · '));
  const plans = useMemo(() => {
    try { return networks.map(n => planMap(n, Math.max(240, space - 12))); }
    catch { return []; }
  }, [networks, space]);
  return <div ref={box} className="ink-map" data-fit={fit || undefined}>
    {plans.some(p => p.width > space || p.height > 480) &&
      <button className="ink-zoom" type="button" aria-pressed={fit} onClick={() => setFit(!fit)}>
        {fit ? '原始大小' : '适应画面'}</button>}
    {!plans.length && <span>布局未完成，请切换到沿线阅读</span>}
    {plans.map((plan, i) => <MapPanel key={i} title={titles[i]} plan={plan} choose={choose} selected={selected} />)}
  </div>;
}

function MapPanel({ plan, title, selected, choose }: Interaction & { plan: Plan; title: string }) {
  const marker = useId();
  const { nodes, edges, width, height, top, left } = plan;
  const adjacent = new Set([String(selected)]);
  const active = new Set(edges.filter(e => adjacent.has(e.from) || adjacent.has(e.to)).map(e => e.row));
  edges.forEach(e => { if (active.has(e.row)) { adjacent.add(e.from); adjacent.add(e.to); } });
  return <div className="ink-panel nowheel">
    {title && <div className="ink-group">{title}</div>}
    <svg viewBox={[left, top, width, height].join(' ')} width={width} height={height} style={{ '--plan-width': width + 'px' } as CSSProperties} role="group"  aria-label="关系图">
      <defs>
        <marker id={marker} markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto-start-reverse" markerUnits="userSpaceOnUse">
          <path d="M2 2 Q7 3 10 6 Q6 9 2 10 L4 6 Z" fill="context-stroke"/>
        </marker>
      </defs>
      {edges.map(e => {
        const d = stroke(curvedRoute(e.points), e.row, .4);
        return <g key={e.id}>
          <path className="ink-clearance" d={d} />
          <path className="ink-route" data-edge={e.id} data-row={e.row}
        data-return={e.returns || undefined} data-from={e.from} data-to={e.to} data-linked={active.has(e.row) || undefined}
        markerEnd={'url(#' + marker + ')'} markerStart={e.both ? 'url(#' + marker + ')' : undefined}
        d={d} />
        </g>;
      })}
      {edges.map(e => e.note && <g className="ink-tag" data-return={e.returns || undefined} data-linked={active.has(e.row) || undefined} key={e.id} transform={'translate(' + e.x + ' ' + e.y + ')'}>
        <rect x={-e.width/2} y={-e.height/2} width={e.width} height={e.height} rx="9" />
        {e.lines.map((line, i) => <text key={i} y={(i - (e.lines.length - 1)/2) * 19}>{line}</text>)}
      </g>)}
      {nodes.map(n => {
        const { id, point, width: w, height: h, role, lines, badge } = n;
        const shift = 'translate(' + n.x + ' ' + n.y + ')';
        if (!point) return <g key={id} data-junction="" transform={shift} aria-label="同时满足">
          <circle r="15"/><path d="M-6 0H6M0 -6V6" /></g>;
        const x = w / 2, y = h / 2, r = Math.min(y, role === 'root' || role === 'leaf' ? 22 : 12);
        const frame = stroke('M0 ' + -y + ' H' + (x-r) + ' Q' + x + ' ' + -y + ' ' + x + ' ' + (r-y) +
          ' V' + (y-r) + ' Q' + x + ' ' + y + ' ' + (x-r) + ' ' + y + ' H' + (r-x) +
          ' Q' + -x + ' ' + y + ' ' + -x + ' ' + (y-r) + ' V' + (r-y) +
          ' Q' + -x + ' ' + -y + ' ' + (r-x) + ' ' + -y + ' Z', point.id + 3, .7);
        return <g transform={shift} key={id} data-shape={role} data-point={id} role="button" tabIndex={0}
          data-linked={adjacent.has(id) || undefined} aria-pressed={point.id === selected}
          aria-label={badge ? point.code + ' ' + point.name : point.name}
          onClick={() => choose(point)} onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(point); }
          }}>
          <path className="ink-shadow" d={frame} transform="translate(1 3)" />
          <path className="ink-station" d={frame}/>
          {badge > 0 && <g className="ink-code" transform={'translate(' + (badge/2 + 8 - x) + ' 0)'}>
            <rect x={-badge/2} y="-11" width={badge} height="22" rx="11" /><text>{point.code}</text>
          </g>}
          {lines.map((line, i) => <text key={i} x={badge/2} y={(i - (lines.length - 1)/2) * 22}>{line}</text>)}
          {role === 'branch' && <path className="ink-spark" transform={'translate(' + (x-4) + ' ' + (5-y) + ')'}
            d="M-6 -6L-5 -14 M1 -4L7 -10 M5 3L13 1"/>}
        </g>;
      })}
    </svg>
  </div>;
}

export function NativeDiagram({ sheet, source }: { sheet: Drawing; source: string }) {
  const host = useRef<HTMLDivElement>(null);
  const follow = useRef(false);
  const [selection, select] = useState<InkPoint>();
  const [edition, setEdition] = useState<{ prefix: string; sheet: Drawing }>();
  const pinned = edition && source.startsWith(edition.prefix) ? edition : undefined;
  const shown = pinned?.sheet ?? sheet;
  const selected = shown.points.find(p => selection && p.id === selection.id &&
    p.name === selection.name && p.code === selection.code)?.id;
  const choose = useMemo(() => (p: InkPoint) => select(old => old?.id === p.id && old.name === p.name && old.code === p.code ? undefined : p), []);
  const available = sheet.rows.every(r => r.point || sheet.sections?.has(r.index));
  const alternatives = alternativeEntrances(shown);
  const newer = pinned && pinned.sheet.rows.length !== sheet.rows.length;
  // Only an explicit mode switch follows the selected point. Stream
  // updates and manual scrolling must never reclaim the reader's focus.
  useLayoutEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    const node = host.current?.querySelector<HTMLElement | SVGGElement>('[aria-pressed=true][data-point]');
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [pinned]);
  return <div ref={host} className="native-diagram nodrag nopan" data-focused={selected != null || undefined}
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <div className="native-controls">
      <span>{shown.points.length} 个节点 · {shown.links.length} 条连线</span>
      {newer && !available && <span>沿线查看新内容</span>}
      {newer && available && <button type="button" onClick={() => setEdition({ prefix: source, sheet })}>更新图解</button>}
      {(available || pinned) && <button type="button" aria-expanded={!!pinned}
        onClick={() => {
          follow.current = selected != null;
          setEdition(pinned ? undefined : { prefix: source, sheet });
        }}>
        <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
          <path d={pinned ? 'M3 5H17M3 10H17M3 15H17' : 'M7 10H10V5H13M10 10V15H13M2 8H7V12H2ZM13 3H18V7H13ZM13 13H18V17H13Z'}/>
        </svg>{pinned ? '沿线阅读' : '关系图'}
      </button>}
    </div>
    {pinned ? <NetworkMap sheet={shown} selected={selected} choose={choose} /> :
      <Trail sheet={sheet} selected={selected} choose={choose} />}
    {!!alternatives.length && <div className="ink-notice" role="note">
      「{alternatives.join('、')}」有同时满足多个条件的路径，也有单独到达的路径。请核对两者是否都成立。
    </div>}
    {!!shown.conflicts.length && <div className="ink-notice" role="note">
      代号 {shown.conflicts.join('、')} 对应多个名称，图中分别保留。请对照原段确认。
    </div>}
  </div>;
}
