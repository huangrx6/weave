import { useState } from 'react';
import type { WavePath } from './board-wave';
import './styles/board-wave.css';

const blue = 'var(--board-table-blue)';
const ink = 'var(--shuttle-ink)';
const warm = 'var(--wb-peach)';
const coral = 'var(--shuttle-thread)';

// In local coordinates the first contact is always (0, 0). A horizontal
// surface rotates together with both rays to keep them joined.
function Boundary({ kind }: Pick<WavePath['surface'], 'kind'>) {
  switch (kind) {
    case 'cliff': return <>
      <path fill={warm} d="M-3 -48L26 -54L46 -25L39 -17L50 3L48 49L-13 50L2 24L0 0L5 -22Z" />
      <path d="M3 23L14 13L11 3M6 -22L16 -17L20 -26M35 -39L29 -26L33 -17M20 45L35 22L31 12M-26 51L58 50" />
      <path stroke={coral} d="M10 33l10 -14M9 39l8 -10M9 -7l4 -5M32 45l11 -17M38 44l5 -7" />
    </>;
    case 'wall': return <>
      <path fill={warm} d="M1 -49L38 -48L39 48L0 49ZM0 -31H38M0 -11H38M0 9H38M0 30H38M15 -49V-31M26 -31V-11M13 -11V9M26 9V30M14 30V48" />
      <path opacity=".45" d="M5 25l9 -11M10 26l8 -10M20 -15l3 -4M19 45l6 -9" />
    </>;
    case 'curtain': return <>
      <path fill={warm} d="M0 -46L39 -47L42 46Q31 38 22 47Q12 52 -1 45Z" />
      <path d="M-6 -48L48 -49M10 -46L8 47M20 -48L22 36M31 -46L30 44" />
      <path stroke={coral} d="M3 -36L4 -13M15 -13L14 34M35 7L36 37" />
    </>;
    case 'soft': return <>
      <path fill={warm} d="M0 -45Q20 -54 42 -46L43 48Q30 43 1 47Z" />
      {Array.from({ length: 6 }, (_, i) => <path key={i} opacity=".62" transform={`translate(${i%2*3} ${i*15 - 39})`}
        d="M6 0q0 -4 4 -2t-1 5q-3 0 -3 -3M17 4l2 1M27 -1q4 -4 6 1t-5 4q-4 -1 -1 -5" />)}
    </>;
    case 'bottom': return <><path fill={warm} d="M4 -97Q-9 -49 0 0T1 97L16 96L17 -98Z" />
      <path d="M6 -66l4 -8M7 38l4 -6M10 47l4 -7M4 -19l5 -7" /></>;
    case 'water': return <g stroke={ink}>{[-90,-45,0,45].map(y =>
      <path key={y} transform={`translate(0 ${y})`} d="M0 0Q10 11 0 22Q9 33 0 45M9 5Q16 13 10 19" />)}</g>;
    default: return <>
      <path fill={blue} d="M0 -44L17 -48L18 45L0 48Z" />
      {kind === 'mirror' && <path strokeWidth="4" d="M17 -47L18 45" />}
      <path stroke={ink} d="M4 -20l7 -9M4 -11l9 -12M5 28l9 -12" />
    </>;
  }
}

function WaveDrawing({ wave, action, surface }: WavePath) {
  const horizontal = surface.kind === 'bottom' || surface.kind === 'water';
  const passes = action.kind === 'pass';
  const returns = action.kind === 'reflect';
  const x = horizontal ? 140 : passes ? 126 : 205;
  const y = horizontal ? (returns ? 99 : 85) : 62;
  const incident = horizontal ? (returns ? 'M-83 80Q-41 39 0 0' : 'M-73 70Q-38 35 0 0') : passes ? 'M-103 0Q-57 1 0 0' : 'M-169 -42Q-87 -23 0 0';
  // Local x is the surface normal. A reflected ray always stays on
  // the incident side, even after the group rotates onto a lake surface.
  const exit = horizontal ? 'M0 0Q-41 -39 -83 -80' : 'M0 0Q-88 24 -169 42';
  const rotation = horizontal ? -44 : passes ? 0 : 14;
  return <svg viewBox="0 0 280 124" aria-hidden="true" fill="none" stroke="var(--wb-navy)" strokeWidth="1.85"
    strokeLinecap="round" strokeLinejoin="round">
    <g transform={`translate(${x} ${y}) rotate(${horizontal ? 90 : 0})`}>
      <Boundary kind={surface.kind} />
      <g stroke={ink} transform={`rotate(${rotation})`}>
        {wave.kind === 'light' ? <path d="M-79 -8H-65M-88 8H-56M-95 -9L-99 -14M-94 10L-99 14" /> :
          [-86,-73,-60].map((at, i) => <path key={at} transform={`translate(${at} 0) scale(${1+i*.18})`}
            d={wave.kind === 'radio' ? 'M-4 11Q0 0 4 11M-4 -11Q0 0 4 -11' : 'M-3 10Q4 0 -3 -10'} />)}
        <path d="M-24 -5L-15 0L-24 6" />
      </g>
      <path className="wave-in" stroke={ink} strokeWidth="2.6" pathLength="1" d={incident} />
      {returns && <g stroke={coral}>
        <path className="wave-out" strokeWidth="2.6" pathLength="1" d={exit} />
        <path transform={`rotate(${horizontal ? 44 : -14})`} d="M-59 -6L-69 0L-59 6" />
      </g>}
      {passes && <path className="wave-out" stroke={coral} pathLength="1" strokeWidth="2.6"
        d={horizontal ? 'M0 0L31 -25M20 -24L31 -25L28 -14' : 'M0 0Q62 -1 122 0M111 -6L122 0L111 6'} />}
      {!passes && !returns && <path className="wave-out" pathLength="1" stroke={coral} strokeWidth="2.8"
        d="M0 0q3 -26 6 0t6 0q3 -15 6 0t5 0q2 -7 4 0t4 0l4 0" />}
      {action.kind === 'heat' && <g stroke={coral} strokeWidth="2.4" transform="translate(28 -23)">
        {[-10,0,10].map(at => <path key={at} transform={`translate(${at} 0)`}
          d="M0 9C-10 -2 9 -6 0 -15" />)}
      </g>}
      <circle r="4" fill="var(--wb-marker)" />
    </g>
  </svg>;
}

export function BoardWave({ paths }: { paths: WavePath[] }) {
  const [selected, select] = useState<string>();
  return <section className="board-wave nodrag nopan" aria-label="传播路径示意"
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {paths.map(path => {
      const { wave, surface, action, quote, start } = path;
      const key = start + quote;
      const expanded = selected === key;
      return <figure key={key} data-path={action.kind} data-start={start}>
        <button type="button" aria-expanded={expanded} onClick={() => select(expanded ? undefined : key)}>
          <span className="wave-subject"><span>{wave.label}</span>
            <svg viewBox="0 0 68 14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M2 9Q34 2 63 8L55 2M63 8L54 13" /></svg>
            <span>{surface.label}</span>
          </span>
          <WaveDrawing {...path} />
          <span className="wave-action"><b>{action.label}</b>
            <small>{expanded ? '收起原句' : '查看原句'}</small></span>
        </button>
        {expanded && <figcaption>{quote}</figcaption>}
      </figure>;
    })}
  </section>;
}
