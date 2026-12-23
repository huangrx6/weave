import { useLayoutEffect, useRef } from 'react';
import { BoardDoodle } from './BoardDoodle';
import type { AnswerGraph } from './board-answer-graph';
import type { CharacterDrawing } from './board-character-drawing';
import type { GraphRegion } from './board-graph-reading';

const quantity = new Map([
  ['0..1', '零个或一个'], ['1', '一个'], ['0..*', '零个或多个'], ['1..*', '至少一个'],
  ['一', '一个'], ['多', '多个'], ['N', '多个'], ['M', '多个'],
]);

// Use the drawing's own strokes in the magnifier. No duplicate source
// rendering, extra captions or guessed links between neighbouring lines.
function Lens({ region, art }: { region: GraphRegion; art: string }) {
  const { x, y, width, height } = region;
  const w = Math.max(104, width + 30);
  const h = Math.max(88, height + 42);
  return <svg className="graph-lens" aria-hidden="true" style={{ aspectRatio: w / h }}
    viewBox={[x + (width-w)/2, y + (height-h)/2, w, h].join(' ')}
    fill="none" textAnchor="middle" dominantBaseline="central" strokeLinejoin="round" strokeLinecap="round">
    <use href={'#' + art} />
    <path d={`M${x} ${y + height + 2}h${width}`} stroke="var(--shuttle-thread)" strokeWidth="1.5" />
  </svg>;
}

export function GraphReader({ data, regions, index, art, select }: {
  data: AnswerGraph | CharacterDrawing; regions: GraphRegion[]; index: number; art: string;
  select: (index: number) => void;
}) {
  const region = regions[index];
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (body.current) body.current.scrollTop = 0; }, [region.key]);
  const type = data.kind === 'character' ? '局部放大' : data.kind === 'er' ? '实体' : '节点';
  const refs = data.kind === 'er' ? data.references : undefined;
  const fields = data.kind === 'er' ? data.nodes[index].fields : [];
  const related = data.kind === 'character' ? [] : data.links.filter(edge => edge.from === region.key || edge.to === region.key);
  return <aside className="graph-reader nowheel" aria-label="图中细节">
    <div className="graph-seek">
      <BoardDoodle subject="inspect" />
      <span>{type} · {index + 1} / {regions.length}</span>
      <button type="button" aria-label="上一处" disabled={!index} onClick={() => select(index - 1)}>‹</button>
      <button type="button" aria-label="下一处" disabled={index + 1 === regions.length} onClick={() => select(index + 1)}>›</button>
    </div>
    <div ref={body} className="graph-notes" tabIndex={0}>
      <div className="graph-name" aria-live="polite"><span>{region.label}</span></div>
      {data.kind === 'character' && <Lens region={region} art={art} />}
      {fields.length > 0 && <div>
        {refs && <small>主键</small>}
        {fields.map((field, i) => <code key={i}>{field}</code>)}
      </div>}
      {related.map((edge, i) => {
        const incoming = edge.to === region.key;
        const other = regions.findIndex(r => r.key === (incoming ? edge.from : edge.to));
        if (other < 0) return null;
        const self = edge.from === edge.to;
        const label = edge.counts ? (data.kind === 'er' && data.rows && edge.dashed ? '间接关联' : '关联') : refs ? self ? '自引用' : incoming ? '被引用' : '引用'
          : self ? '回到本节点' : incoming ? '来自' : '前往';
        const count = edge.counts?.[incoming ? 0 : 1];
        return <button type="button" key={i} className="graph-neighbor" data-neighbor={other} disabled={self}
          onClick={() => select(other)}>
          <small>{label}{edge.label && ' · ' + edge.label}</small>
          {count && <span className="graph-ratio" data-count={count}>对应{quantity.get(count) ?? count}</span>}
          <span><b aria-hidden="true">{edge.counts ? '↔' : self ? '↩' : incoming ? '←' : '→'}</b>{regions[other].label}</span>
        </button>;
      })}
      {refs?.details[index].map(({ title, value }, i) => <div key={i}>
        <small>{title}</small><code>{value}</code>
      </div>)}
    </div>
  </aside>;
}
