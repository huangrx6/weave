import { useState } from 'react';
import { Revision } from './BoardInk';
import { InkMark, InkOutline } from './BoardMarks';
import { Paper } from './BoardNotebook';

export type SketchCheck = {
  id: string; kind: 'sum' | 'range' | 'trial' | 'path' | 'cos' | 'spread' | 'gap' | 'enumerate';
  label: string; result: string; before?: string; detail: string; dimension?: number; values?: number[]; vectors?: number[][];
};

function CheckDrawing({ check, scale }: { check: SketchCheck; scale: number }) {
  if (check.vectors) {
    const unit = 15 / Math.max(1, ...check.vectors.flat().map(Math.abs));
    return <svg aria-hidden="true" viewBox="0 0 60 34">
      <path d="M7 17H53M30 2V32" stroke="var(--board-rule)" />
      {check.vectors.map(([x, y], i) => {
        const angle = Math.atan2(-y, x) * 180 / Math.PI;
        const length = Math.hypot(x, y) * unit;
        return <g key={i} transform={'translate(30 17) rotate(' + angle + ')'} color={i ? 'var(--wb-orange)' : 'var(--wb-navy)'}>
          <path className="ink-contour" pathLength="1" d={'M0 0H' + length + 'l-3 -2m3 2l-3 2'} />
        </g>;
      })}
    </svg>;
  }
  const values = check.values;
  if (!values) return <svg aria-hidden="true" viewBox="0 0 60 34">
    <path d="M3 26Q13 2 28 17T56 7L49 10M56 7L55 14" className="ink-contour" pathLength="1" />
  </svg>;
  if (check.kind === 'trial') return <svg aria-hidden="true" viewBox="0 0 60 34">
    <path d="M3 25Q31 26 57 25" stroke="var(--board-rule)" fill="none" />
    {values.map((v, i) => {
      const start = 4 + (values[i - 1] || 0) * 51 / scale;
      const end = 4 + v * 51 / scale;
      const y = 21 - 4 * i;
      return <path key={i} className="ink-contour" pathLength="1" color={i === values.length - 1 ? 'var(--wb-orange)' : 'var(--wb-navy)'}
        d={'M' + start + ' ' + y + 'L' + end + ' ' + y + 'v-4'} />;
    })}
  </svg>;
  const distribution = check.kind === 'enumerate';
  const spacing = Math.min(13, 52 / values.length);
  return <svg aria-hidden="true" viewBox="0 0 60 34">
    <path stroke="var(--board-rule)" d="M4 30Q24 29 56 30" fill="none" />
    {values.map((v, i) => {
      const x = 30 + (i - (values.length - 1) / 2) * spacing;
      const h = v * 23 / scale;
      return <path key={i} style={{ strokeWidth: Math.min(5, spacing * .65) }} d={'M' + x + ' 27l.4 -' + h} className="ink-contour" pathLength="1"
        color={(distribution ? i === 0 : v === Math.max(...values)) ? 'var(--wb-orange)' : 'var(--wb-navy)'} />;
    })}
  </svg>;
}


// Rotate the coordinate system so the first unit vector points to the right.
// Reflect together if needed so the smaller angle always fits above the axis.
function UnitAngle({ vectors: [a, b] }: { vectors: number[][] }) {
  const dot = a[0] * b[0] + a[1] * b[1];
  const angle = Math.atan2(Math.abs(a[0] * b[1] - a[1] * b[0]), dot);
  const c = Math.cos(angle), s = Math.sin(angle);
  return <svg viewBox="0 0 280 160" aria-hidden="true">
    <path d="M18 120Q132 119 263 120 M140 134V7 M42 120A98 98 0 0 1 238 120" fill="none" stroke="var(--board-rule)"/>
    <path d={`M140 120h41 A41 41 0 0 0 ` + (140 + c * 41) + ' ' + (120 - s * 41) + 'Z'} fill="var(--wb-marker)" />
    <path d={'M' + (140 + c * 98) + ' ' + (120 - s * 98) + 'V120'} stroke="var(--wb-orange)" strokeDasharray="4 4" />
    <path d="M140 120H238l-10 -5m10 5l-10 5" className="ink-contour" pathLength="1"/>
    <g transform={'translate(140 120) rotate(' + (-angle * 180 / Math.PI) + ')'} color="var(--wb-orange)">
      <path d="M0 0Q53 -1 98 0l-9 -5m9 5l-9 5" className="ink-contour" pathLength="1" />
    </g>
    <circle cx={140 + c * 98} cy="120" r="4" fill="var(--wb-orange)" />
    <text x={140 + 112*c} y={116 - 108*s} fill="var(--wb-orange)">b</text>
    <text x="255" y="130">a</text>
    <text x="42" y="143">−1</text><text x="140" y="143">0</text><text x="238" y="143">1</text>
    <text x={140 + 60 * Math.cos(angle / 2)} y={112 - 60 * Math.sin(angle / 2)}>{Math.round(angle * 180 / Math.PI)}°</text>
  </svg>;
}

// Exact spherical marginal divided by its peak. Keep one horizontal scale
// across the chosen dimensions, including narrowly concentrated examples.
function Spread({ checks, current }: { checks: SketchCheck[]; current: SketchCheck }) {
  const extent = Math.min(1, 3 / Math.sqrt(Math.min(...checks.map(c => c.dimension!))));
  return <svg viewBox="0 0 280 160" aria-hidden="true">
    <path d="M20 120H260 M140 130V8" stroke="var(--board-rule)" />
    {checks.map(check => {
      const path = Array.from({ length: 241 }, (_, i) => {
        const x = (i - 120) * extent / 120;
        return (i ? 'L' : 'M') + (i + 20) + ' ' + (120 - 100 * (1 - x * x) ** ((check.dimension! - 3) / 2)).toFixed(2);
      }).join('');
      return check === current
        ? <path key={check.id} d={path} className="ink-contour" pathLength="1" color="var(--wb-orange)" />
        : <path key={check.id} d={path} stroke="currentColor" fill="none" opacity=".3" strokeDasharray="3 2" />;
    })}
    <text x="20" y="142">−{Number(extent.toFixed(3))}</text>
    <text x="140" y="142">0</text><text x="260" y="142">{Number(extent.toFixed(3))}</text>
    <text x="44" y="22">相对峰高</text>
  </svg>;
}

function Experiment({ checks }: { checks: SketchCheck[] }) {
  const [choice, select] = useState('');
  const current = checks.find(c => c.id === choice) || checks[checks.length - 1];
  const spread = current.kind === 'spread';
  const examples = spread ? [...checks].sort((a, b) => a.dimension! - b.dimension!) : checks;
  return <section className="sketch-experiment" aria-label="画板试算">
    <Paper taped />
    {spread ? <Spread current={current} checks={checks}/> : <UnitAngle key={current.id} vectors={current.vectors!}/>}
    <div>
      <strong><InkMark kind="underline">{spread ? '独立均匀随机方向 · 余弦分布' : '把向量缩到单位长度，看投影'}</InkMark></strong>
      <div className="sketch-choices">
        {examples.map(c => <button type="button" key={c.id} data-check={c.kind} aria-pressed={c === current}
          onClick={() => select(c.id)}>{c === current && <InkOutline shape="button" />}{c.label}</button>)}
      </div>
      <div className="sketch-result" key={current.id}>
        {spread ? 'σ = 1 / √' + current.dimension : 'cos θ = ' + current.detail.split('\n').at(-1)}
        <b>{' '}<InkMark kind="box">{spread ? current.result.slice(1).trim() : current.result}</InkMark></b>
      </div>
      <details><summary>{spread ? '标准差怎么来的？' : '查看试算依据'}</summary>{current.detail}</details>
    </div>
  </section>;
}

export function BoardChecks({ checks }: { checks: SketchCheck[] }) {
  if (checks.length && (checks.every(c => c.kind === 'cos' && c.vectors) ||
      checks.every(c => c.kind === 'spread' && c.dimension))) return <Experiment checks={checks} />;
  return <section className="sketch-checks" aria-label="画板试算">
    <div><strong><InkMark kind="underline">试算记录</InkMark></strong>
      <span>本地复算 · 点开看依据</span>
    </div>
    {checks.map(check => {
      const scale = Math.max(1, ...checks.filter(c => c.kind === check.kind).flatMap(c => c.values || []));
      return <details key={check.id} className="sketch-check" data-check={check.kind}>
        <summary>
          <CheckDrawing check={check} scale={scale} />
          <span>{check.label}</span>
          <strong><Revision before={check.before} value={check.result} /></strong>
          <svg viewBox="0 0 14 14" aria-hidden="true"><path d="M4 6L7 9L10 6" /></svg>
        </summary>
        <div><InkMark kind="bracket">{check.detail}</InkMark></div>
      </details>;
    })}
  </section>;
}
