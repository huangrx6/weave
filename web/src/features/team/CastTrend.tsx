import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { grain, pressureStroke } from 'weave-ink';
import { widthEm } from 'weave-cast';
import type { Slide } from './board-cast';
import './styles/board-cast-trend.css';

// Read in board coordinates. The camera can zoom without changing the pressure
// or moving a sample relative to its time label.
function layout(nodes: Slide['nodes'], width: number) {
  const height = Math.round(Math.max(100, Math.min(170, width * .23)));
  const step = width / nodes.length;
  const points = nodes.map((n, i) => ({
    x: (i + .5) * step, y: height * (1 - (n.ratio ?? 0)),
  }));
  const strokes = points.map((p, i) => i ? pressureStroke([points[i - 1], p], i + 5, 3.2) : undefined);
  const texture = grain({ x: 0, y: 0, w: width, h: height }, 74, 9);
  // Keep the bookends, then prioritise extrema that fit. Fill the widest
  // remaining gaps first. Every sample stays reachable even on a narrow axis.
  const labelWidth = Math.max(...nodes.map(n => Math.max(widthEm(n.label), widthEm(n.value || '')) * 14 + 8));
  // The outermost labels only have half a step on the edge of the axis.
  const wanted = Math.max(74, labelWidth + 8, labelWidth * 2 - step);
  const ticks = [0, nodes.length - 1];
  const ys = points.map(p => p.y);
  const distance = (i: number) => Math.min(...ticks.map(k => Math.abs(i - k))) * step;
  for (const y of [Math.min(...ys), Math.max(...ys)]) {
    const i = ys.indexOf(y);
    if (distance(i) >= wanted) ticks.push(i);
  }
  while (ticks.length < nodes.length) {
    const gaps = nodes.map((_, i) => distance(i));
    const best = Math.max(...gaps);
    if (best < wanted) break;
    ticks.push(gaps.indexOf(best));
  }
  ticks.sort((a, b) => a - b);
  return { points, strokes, height, texture, ticks };
}

export function CastTrend({ slide, amount }: { slide: Slide; amount: (id: string) => number }) {
  const { nodes } = slide;
  const root = useRef<HTMLElement>(null);
  const clip = useId();
  const [width, setWidth] = useState(540);
  const [hover, hoverAt] = useState<string>();
  const [picked, pick] = useState<string>();
  useLayoutEffect(() => {
    const el = root.current!;
    const measure = () => { if (el.clientWidth) setWidth(el.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const { points, strokes, height, texture, ticks } = useMemo(() => layout(nodes, width), [nodes, width]);
  const progress = nodes.map(n => amount(n.id));
  const visible = nodes.map((_, i) => i).filter(i => progress[i] > 0);
  const complete = progress.every(p => p >= 1);
  const peak = Math.min(...visible.map(i => points[i].y));
  const low = Math.max(...visible.map(i => points[i].y));
  const active = visible.find(i => nodes[i].id === (hover ?? picked))
    ?? (complete && peak !== low ? points.findIndex(p => p.y === peak) : visible.at(-1));
  const focus = active === undefined ? undefined : points[active];
  const level = (y: number) => !complete || low === peak ? '' : y === peak ? '最高' : y === low ? '最低' : '';

  // The area follows the advancing pen. Rewinding recomputes it from the
  // current shot without retaining a future point or joining a missing span.
  const area = points.map((p, i) => {
    const a = points[i - 1];
    if (!a || !progress[i - 1] || !progress[i]) return '';
    const x = a.x + (p.x - a.x) * progress[i];
    const y = a.y + (p.y - a.y) * progress[i];
    return 'M' + a.x + ' ' + height + 'V' + a.y + 'L' + x + ' ' + y + 'V' + height + 'Z';
  }).join('');

  return <figure ref={root} className="cast-trend nodrag nopan" aria-label={slide.title || '时间趋势'}
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
    onPointerLeave={() => hoverAt(undefined)}>
    <figcaption>
      <svg viewBox="0 0 54 36" aria-hidden="true" style={{ opacity: focus ? 1 : 0 }}>
        <g transform="rotate(-18 22 17)" strokeLinejoin="round" strokeLinecap="round" strokeWidth="1.6">
          <path d="M12 8H32V26H12Z" fill="var(--wb-peach)" stroke="currentColor" />
          <path d="M8 6Q19 4 35 6L34 10H9ZM8 25L35 24L34 29L9 30Z" fill="var(--shuttle-paper)" stroke="currentColor" />
          <path d="M14 13L30 12L14 17L30 16L14 21L30 19Q37 21 38 30T50 32" fill="none" stroke="var(--shuttle-thread)" />
        </g>
      </svg>
      <span className="cast-trend-readout">
        {nodes.map((n, i) => <span key={n.id} aria-hidden={i !== active}>
          <span>{n.label}</span><strong>{n.value}</strong>
          {level(points[i].y) && <em>{level(points[i].y)}</em>}
        </span>)}
      </span>
    </figcaption>
    <div className="cast-trend-plot" style={{ height: height + 28 }}>
      <svg aria-hidden="true" viewBox={'0 -16 ' + width + ' ' + (height + 28)} preserveAspectRatio="none">
        <defs><clipPath id={clip}><path d={area || undefined} /></clipPath></defs>
        <path d={'M3 0H' + (width - 3) + ' M3 ' + height / 2 + 'H' + (width - 3)}
          stroke="currentColor" strokeDasharray="3 6" opacity=".18" />
        <path d={'M2 ' + height + 'q' + width * .48 + ' 1 ' + (width - 4) + ' 0'} stroke="currentColor" opacity=".45" />
        <path d={area || undefined} fill="currentColor" opacity=".08" />
        <path d={texture} clipPath={'url(#' + clip + ')'} fill="none" stroke="currentColor" opacity=".24" />
        {focus && <path d={'M' + focus.x + ' -10V' + height} fill="none" stroke="var(--shuttle-thread)"
          strokeDasharray="4 4" strokeWidth="1.5" opacity=".78" />}
        {strokes.map((stroke, i) => stroke && progress[i - 1] > 0 && progress[i] > 0 &&
          <path key={i} data-ink-stroke="" d={stroke(progress[i])} fill="currentColor" />)}
        {visible.map(i => <g key={nodes[i].id} transform={'translate(' + points[i].x + ' ' + points[i].y + ')'}
          opacity={progress[i]} stroke={active === i ? 'var(--shuttle-thread)' : 'currentColor'}
          strokeLinejoin="round" strokeLinecap="round" strokeWidth="2">
          <path d="M1 -5C-6 -6 -7 5 0 5C6 5 7 -4 0 -5Z"
            fill={active === i ? 'var(--shuttle-thread)' : 'var(--shuttle-paper)'} />
          {i === active && <path fill="none" d="M-4 -8C-13 -6 -10 10 0 9C14 8 11 -12 -2 -9" strokeWidth="1.45" />}
        </g>)}
      </svg>
      {nodes.map((n, i) => <button key={n.id} type="button" data-cast-node={n.id}
        disabled={!progress[i]} aria-label={[n.label, n.value, level(points[i].y)].join(' ').trim()}
        aria-pressed={picked === n.id} style={{ left: 100 * i / nodes.length + '%', width: 100 / nodes.length + '%' }}
        onPointerEnter={() => hoverAt(n.id)} onFocus={() => { hoverAt(undefined); pick(n.id); }} onClick={() => pick(n.id)}
        onKeyDown={e => {
          if (e.key === 'Escape' && !picked) return;
          e.stopPropagation();
          if (e.key === 'Escape') { hoverAt(undefined); pick(undefined); return; }
          const index = visible.indexOf(i);
          const next = e.key === 'ArrowRight' ? visible[index + 1] : e.key === 'ArrowLeft' ? visible[index - 1]
            : e.key === 'Home' ? visible[0] : e.key === 'End' ? visible.at(-1) : undefined;
          if (next === undefined) return;
          e.preventDefault();
          hoverAt(undefined);
          root.current?.querySelectorAll('button')[next]?.focus({ preventScroll: true });
        }} />)}
    </div>
    <div className="cast-trend-ticks" aria-hidden="true">
      {ticks.map((i, k) => {
        // The nearest two labels divide their available space at the midpoint,
        // so an uneven sequence such as 0, 2, 3, 5 cannot overlap.
        const left = k === 0 ? 0 : (ticks[k - 1] + i + 1) * 50 / nodes.length;
        const right = k === ticks.length - 1 ? 100 : (ticks[k + 1] + i + 1) * 50 / nodes.length;
        return <span key={nodes[i].id} data-active={i === active || undefined} style={{
          left: left + '%', width: right - left + '%', opacity: progress[i],
        }}>{nodes[i].label}<strong>{nodes[i].value}</strong></span>;
      })}
    </div>
  </figure>;
}
