import { useId, useLayoutEffect, useRef, useState } from 'react';
import { watchReadingTarget } from './board-reading-anchor';
import { widthEm } from 'weave-cast';
import { comparisonScale, comparisonSizes, type Comparison } from './board-answer-comparison';
import { BoardDoodle } from './BoardDoodle';
import { BoardScene } from './BoardScene';
import { sceneOf } from './board-scene';
import { SymbolMark } from './BoardSymbol';
import { iconFor } from './board-icons';
import './styles/board-answer-comparison.css';

function Footprint({ width, height }: { width: number; height: number }) {
  const id = useId();
  return <svg className="comparison-footprint" viewBox="0 0 120 112" aria-hidden="true">
    <defs>
      <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse">
        <path d="M-1 5L5-1M4 6L6 4" stroke="currentColor" strokeWidth="1.2" opacity=".45" />
      </pattern>
    </defs>
    <path d="M3 104Q60 105 117 104M12 109V101M36 108V103M60 109V101M84 108V103M108 109V101"
      stroke="var(--board-rule)" fill="none" />
    <g transform={'translate(' + (60 - width / 2) + ' ' + (104 - height) + ')'}>
      <rect width={width} height={height} fill={'url(#' + id + ')'} stroke="currentColor" strokeWidth="1.8" />
      <path d={'M0 0q' + width / 2 + ' 1.6 ' + width + ' 0M0 0q2 ' + height / 2 + ' 0 ' + height}
        fill="none" stroke="currentColor" strokeWidth="1" />
    </g>
  </svg>;
}

function Measure({ low, high, max }: { low: number; high: number; max: number }) {
  const left = low / max * 100;
  const right = high / max * 100;
  return <span className="comparison-measure" aria-hidden="true" data-low={low} data-high={high}>
    <svg viewBox="0 0 100 24" preserveAspectRatio="none">
      <path d="M0 12Q50 11 100 12M0 6V18M25 8V16M50 6V18M75 8V16M100 6V18" />
      {low !== high && <g>
        <path d={`M${left} 12 L${right} 12`} />
        <path d={`M${left} 4v16M${right} 4v16`} />
      </g>}
    </svg>
    {low === high && <i style={{ left: left + '%' }} />}
  </span>;
}

export function BoardAnswerComparison({ comparison, live, onInspect }: { comparison: Comparison; live: boolean; onInspect: () => void }) {
  const { grid, across, keyColumn, context, lead, start } = comparison;
  const [header, ...body] = grid;
  const [corner, ...columns] = header.slice(keyColumn);
  const rows = body.map(row => row[keyColumn]);
  const pairs = columns.length === 1;
  const [dimensions, alternatives] = across ? [rows, columns] : [columns, rows];
  const stacked = pairs || alternatives.length > 5 || alternatives.some(s => widthEm(s) > 28);
  const [pinned, pin] = useState<string>();
  const [subject, select] = useState<string>();
  const active = pinned ? dimensions.indexOf(pinned) : -1;
  const byAxis = dimensions.map((label, i) => {
    const values = across ? grid[i + 1].slice(keyColumn + 1) : body.map(row => row[keyColumn + i + 1]);
    return { values, scale: comparisonScale(label, values), sizes: stacked ? undefined : comparisonSizes(label, values) };
  });
  const firstMeasured = byAxis.findIndex(entry => entry.scale || entry.sizes);
  // A new text-only row can arrive in under a frame. Leave the first
  // comparable scale in view as the source grows underneath it.
  const axis = active >= 0 ? active : firstMeasured >= 0 ? firstMeasured : live && across ? dimensions.length - 1 : 0;
  const index = subject ? alternatives.indexOf(subject) : -1;
  const selected = index >= 0 ? index : undefined;
  const evidence = useRef<HTMLDivElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const [joint, setJoint] = useState(.5);
  const { values, scale, sizes } = byAxis[axis];
  const measured = !!scale;
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = panel.current!;
    const host = el.closest<HTMLElement>('.turn-content-scroll');
    if (!live || !host) return;
    // A tall live chart scrolls with the page. Do not pin it over the
    // next paragraph or truncate the qualifications of individual values.
    const measure = () => el.toggleAttribute('data-tall', el.offsetHeight > host.clientHeight * .55);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(host);
    measure();
    return () => { observer.disconnect(); el.removeAttribute('data-tall'); };
  }, [live]);
  useLayoutEffect(() => {
    if (stacked || measured) return;
    const bar = choices.current!;
    const chosen = bar.querySelector<HTMLElement>('[aria-pressed=true]')!;
    // Anchor the fork to the chosen dimension. For several lines of
    // controls, centre it below the group so paths never cross a label.
    const measure = () => {
      const box = bar.getBoundingClientRect();
      const tab = chosen.getBoundingClientRect();
      setJoint(box.width && box.height <= tab.height + 1 ? (tab.left + tab.width / 2 - box.left) / box.width : .5);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    for (const child of bar.children) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, [axis, dimensions.length, stacked, measured]);
  const icons = alternatives.map((label, i) => {
    const icon = pairs && widthEm(values[i]) < widthEm(label) ? iconFor(values[i], iconFor(label, '')) : iconFor(label, '');
    return icon === 'verify' ? 'search' : icon;
  });
  useLayoutEffect(() => {
    const el = evidence.current;
    const cell = el?.querySelector<HTMLElement>('td[data-exact]');
    if (!el || !cell) return;
    const host = el.closest<HTMLElement>('.turn-content-scroll');
    const align = () => {
      const head = el.querySelector('thead th')!;
      el.scrollLeft = cell.offsetLeft - head.clientWidth - Math.max(0, el.clientWidth - head.clientWidth - cell.offsetWidth) / 2;
      el.scrollTop = cell.offsetTop - head.clientHeight - Math.max(0, el.clientHeight - head.clientHeight - cell.offsetHeight) / 2;
      // The table and the card have separate scrollports. Align the
      // selected value in both without moving the surrounding canvas.
      if (!host) return;
      const box = host.getBoundingClientRect();
      const rect = cell.getBoundingClientRect();
      if (!box.height || !rect.height) return;
      const scale = host.offsetHeight / box.height;
      const top = (rect.top - box.top) * scale;
      const bottom = top + Math.min(rect.height * scale, el.clientHeight - head.clientHeight);
      if (top < head.clientHeight) host.scrollTop += top - head.clientHeight - 8;
      else if (bottom > host.clientHeight) host.scrollTop += bottom - host.clientHeight + 8;
    };
    align();
    if (host) return watchReadingTarget(host, cell, align);
  }, [axis, selected]);
  return <section className="answer-map answer-comparison nodrag nopan" data-kind="comparison" data-start={start}
    ref={panel} onClickCapture={e => { if ((e.target as Element).closest('button')) onInspect(); }}
    data-compact={live && !stacked && !scale && !sizes || undefined}
    data-across={across} data-stacked={stacked || undefined} data-max={scale?.maximum} data-unit={scale?.unit}
    aria-label={pairs ? '原表配对' : '逐项对照'} onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {lead && <div className="comparison-lead"><BoardDoodle subject="idea" /><span>{lead}</span></div>}
    {context && <div className="comparison-context">{context}</div>}
    {pairs ? <div className="comparison-head"><span>{corner}</span><span>{columns[0]}</span></div>
    : <div ref={choices} className="comparison-axes" role="group" aria-label="切换对照项">
      {dimensions.map((dimension, i) => <button key={dimension} type="button" aria-pressed={i === axis}
        data-measured={!!(byAxis[i].scale || byAxis[i].sizes) || undefined} onClick={() => pin(dimension)}>{dimension}
        {i === axis && <svg viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true">
          <path d="M2 6Q36 1 98 6M26 9Q63 6 81 8" />
        </svg>}
      </button>)}
    </div>}
    {scale && <div className="comparison-scale" aria-hidden="true">
      <span>0</span><svg viewBox="0 0 100 18" preserveAspectRatio="none">
        <path d="M0 11Q43 8 100 10M0 6V16M25 8V13M50 4V15M75 8V13M100 4V16" />
      </svg><span>{/^[¥￥$€£]$/u.test(scale.unit) ? scale.unit + scale.maximum : scale.maximum + ' ' + scale.unit}</span>
    </div>}
    <div className="comparison-spread" aria-live="polite" aria-atomic="true">
      {alternatives.map((name, i) => {
        const origin = (alternatives.length * joint - i) * 100;
        const scene = sceneOf(name, true);
        const icon = icons[i] && icons.indexOf(icons[i]) === icons.lastIndexOf(icons[i]) ? icons[i] : undefined;
        const sign = !sizes && !scale && !stacked && !scene && !icon;
        const r = (across ? axis : i) + 1;
        const c = keyColumn + (across ? i : axis) + 1;
        // Keep relative references meaningful when their neighbour is off screen.
        const left = values[i] === '同左' && c > keyColumn + 1;
        const above = values[i] === '同上' && r > 1;
        const neighbour = left ? [header[c - 1], grid[r][c - 1]]
          : above ? [grid[r - 1][keyColumn], grid[r - 1][c]] : undefined;
        return <button type="button" key={name} aria-expanded={selected === i}
          onClick={() => { pin(dimensions[axis]); select(selected === i ? undefined : name); }}>
          {scale ? <>
            <span className="map-label">{name}</span>
            <Measure {...scale.spans[i]} max={scale.maximum} />
          </> : <>
            {stacked && <span className="map-label">{name}</span>}
            <svg className="comparison-thread" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
              <path d={stacked ? `M4 21 Q42 ${i % 2 ? 13 : 30} 96 19` : `M${origin} 2 C${origin} 18 50 9 50 36`} />
              {stacked && <><circle cx="4" cy="21" r="3" /><circle cx="96" cy="19" r="3" /></>}
            </svg>
            {sizes ? <Footprint {...sizes[i]} /> : sign ? <span className="comparison-sign map-label">
              <svg viewBox="0 0 120 54" preserveAspectRatio="none" aria-hidden="true">
                <path d="M4 5Q56 3 116 5L117 48Q57 51 3 48Z" />
                <path d="M48 6L73 3M23 49L82 49" />
              </svg>
              {name}
            </span> : <span className="comparison-subject">
              <svg viewBox="0 0 116 83" aria-hidden="true">
                <path d={i % 2 ? 'M10 44C7 13 58 3 91 17C120 34 103 74 59 73Q13 75 10 44' :
                  'M7 48C-1 10 72 1 97 19Q122 40 90 66C57 81 10 71 7 48'} />
                <path d="M22 72Q57 76 97 71M37 77L72 78" />
              </svg>
              {scene ? <BoardScene scene={scene} symbol /> : icon ? <SymbolMark icon={icon} precision={false} /> :
                <b aria-hidden="true">{String(i + 1).padStart(2, '0')}</b>}
            </span>}
            {!stacked && !sign && <span className="map-label">{name}</span>}
          </>}
          <span key={axis} className="comparison-value"><span>{values[i] || '原表留空'}</span>
            {neighbour && <small>{neighbour[0]} · {neighbour[1] || '原表留空'}</small>}
          </span>
        </button>;
      })}
    </div>
    {selected === undefined ? <small className="map-guide">{!pairs && '切换对照项 · '}点图核对原表</small>
      : <div ref={evidence} className="comparison-source" tabIndex={0} role="region" aria-label="原表对照">
        <table>
          <thead><tr><th>{header[0]}</th>{header.slice(1).map((label, j) =>
            <th scope="col" key={j} data-selected={j === keyColumn + (across ? selected : axis) || undefined}>{label}</th>)}</tr></thead>
          <tbody>{body.map(([label, ...cells], i) => {
            const row = i === (across ? axis : selected);
            return <tr key={i}><th scope="row" data-selected={row || undefined}>{label}</th>
              {cells.map((text, j) => <td key={j} data-exact={row && j === keyColumn + (across ? selected : axis) || undefined}>{text}</td>)}</tr>;
          })}</tbody>
        </table>
      </div>}
  </section>;
}
