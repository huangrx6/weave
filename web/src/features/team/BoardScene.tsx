import type { Branch, StoryFrame } from './board-answer-drawing';
import { SymbolMark } from './BoardSymbol';
import { sceneOf, type Scene } from './board-scene';
import './styles/board-scene.css';

const blue = 'var(--board-table-blue)';
const warm = 'var(--wb-peach)';
const paper = 'var(--shuttle-paper)';
const ink = 'var(--shuttle-ink)';
const orange = 'var(--shuttle-thread)';

function Drop({ x, y, scale }: { x: number; y: number; scale: number }) {
  return <g transform={`translate(${x} ${y}) scale(${scale})`} strokeWidth={1.8 / scale}>
    <path fill={blue} d="M0 -15C-2 -8 -12 0 -10 6C-7 19 12 15 10 3Q9 -2 0 -15Z" />
    <path stroke={ink} d="M-6 3l4 -6M-4 8l8 -9M1 10l6 -6" opacity=".55" />
  </g>;
}

function Snow() {
  return <g stroke={ink}>{[0,60,120].map(a => <path key={a} transform={`rotate(${a})`}
    d="M-14 0Q0 1 14 0M-11 -4L-7 0L-11 4M11 -4L7 0L11 4" />)}</g>;
}

function Drawing({ subject }: Pick<Scene, 'subject'>) {
  switch (subject) {
    case 'mirror': return <>
      <ellipse cy="-4" rx="23" ry="26" fill={warm} />
      <ellipse cy="-4" rx="19" ry="22" fill={blue} />
      <path stroke={ink} d="M-12 -3L0 -16M-8 3L6 -12M2 7L11 -3" />
      <path d="M-27 -6V2C-25 35 25 35 27 2V-6M0 26V30M-13 31H14" />
    </>;
    case 'cup':
    case 'can':
    case 'bottle':
    case 'pane':
      return <>
        <path fill={blue} d={subject === 'cup' ? 'M-24 -20L-19 22Q0 27 19 22L24 -20Z'
          : subject === 'can' ? 'M-15 -23L-19 -18L-18 19L-15 24H15L19 19L18 -19L15 -23Z'
          : subject === 'bottle' ? 'M-8 -27L-8 -17Q-8 -12 -16 -6L-16 23Q0 28 16 23L16 -6Q7 -12 8 -17L8 -27Z'
          : 'M-26 -24L25 -25L26 24L-25 25Z'} />
        {subject === 'pane' && <path d="M-21 -19H20V19H-20ZM-2 -18L-1 19M-20 0H20" />}
        {subject === 'can' && <path fill={warm} d="M-18 -25H18V-21H-18ZM-15 19Q0 21 15 19M-17 -6Q-5 2 18 -12V2Q0 13 -18 8Z" />}
        {subject === 'cup' && <ellipse cy="-20" rx="24" ry="4" fill={paper} />}
        {subject === 'bottle' && <path fill={warm} d="M-10 -29H10V-23H-10ZM-16 1L16 -1V14L-16 16Z" />}
        <path stroke={ink} opacity=".65" d="M5 15l6 -7M9 16l4 -4M-12 -1l6 -7" />
      </>;
    case 'ice': return <g transform="rotate(-8)">
      <path fill={blue} d="M-24 -13L4 -23L24 -12L23 16L-4 26L-24 14ZM-24 -13L-3 -2L24 -12M-3 -2L-4 26" />
      <path stroke={ink} d="M2 13l11 -13M7 15l11 -13M-20 4l4 -4M-19 10l7 -8M-6 -14l6 -2" />
    </g>;
    case 'land': return <>
      <path fill={warm} d="M-35 16L-6 -18L6 -4L17 -14L36 16Q-2 18 -35 16Z" />
      <path d="M-17 -5L-10 -2L-5 -7L0 -3L4 -6M-24 21L18 21M-22 11L-13 2M-16 12L-10 7"/>
    </>;
    case 'water': return <g stroke={ink}>{[-12,0,12].map(y => <path key={y} transform={`translate(0 ${y})`}
      d="M-30 1Q-22 8 -15 -1Q-8 8 0 -2Q7 7 15 -1Q24 7 30 1" />)}</g>;
    case 'sun': return <>
      <circle r="17" fill="var(--wb-marker)" />
      <g stroke={orange}>{Array.from({ length: 10 }, (_, i) =>
        <path key={i} transform={`rotate(${36*i})`} d={i%2 ? 'M22 0l5 1' : 'M22 0l8 -1'} />)}
        <path d="M-12 0l8 -10M-11 6l5 -6M-6 9l3 -3" /></g>
    </>;
    case 'moon': return <>
      <circle r="23" fill="var(--wb-marker)" /><path d="M-10 -17Q-5 -10 -15 -8M12 -4Q3 0 10 5Q16 6 15 1M-8 9Q-15 12 -7 16" opacity=".6"/>
    </>;
    case 'cloud': return <path fill={blue} d="M-26 13C-41 10 -32 -10 -21 -6C-24 -21 2 -29 9 -12Q23 -18 24 0C37 -1 40 15 22 15Z"/>;
    case 'heat': return <>
      <path fill={paper} d="M-8 5V-20Q-8 -32 6 -25L7 5C25 28 -22 37 -8 5Z"/>
      <path stroke={orange} strokeWidth="5" d="M0 -8V15"/><circle r="6" cy="14" fill={warm}/>
      <path d="M12 -20h9M12 -13h5M12 -6h9" />
    </>;
    case 'air': return <path stroke={ink} d="M-31 -8H6C21 -8 13 -26 4 -18M-24 1H24Q36 1 30 -9Q26 -14 22 -8M-30 10H9C24 11 16 28 7 20" />;
    case 'sound': return <path fill={warm} d="M-24 -7H-14L-2 -20L-3 20L-14 9H-24ZM6 -8Q14 0 6 9M13 -14Q28 0 13 15M20 -20Q40 0 20 21"/>;
    case 'ray': return <path stroke={orange} d="M-25 -1L25 -1M-19 -9L21 -23M-19 7L23 22M-6 -17L-6 -22M-7 16L-8 22"/>;
    case 'drop': return <Drop x={0} y={0} scale={1.78} />;
    case 'vapour': return <Accent effect="mist" />;
  }
}

function Accent({ effect }: Pick<Scene, 'effect'>) {
  switch (effect) {
    case 'wet': return <><Drop x={-9} y={6} scale={.63}/><Drop x={7} y={-5} scale={.85}/></>;
    case 'cold': return <Snow />;
    case 'hot':
    case 'mist': return <g stroke={effect === 'hot' ? orange : ink}>{[-11,0,11].map(x =>
      <path key={x} transform={`translate(${x} ${x ? 2 : -3})`} d="M0 14C-12 4 11 -3 0 -14"/>)}</g>;
    case 'turn': return <path stroke={orange} d="M-13 -7C-6 -22 22 -9 14 6C7 20 -17 17 -15 0M-21 6L-15 -2L-10 6"/>;
    case 'out':
    case 'in': return <g stroke={orange}>{[-1,1].map(s => <path key={s} transform={`scale(${s} 1)`}
      d={effect === 'out' ? 'M4 0H22M14 -7L22 0L15 6' : 'M22 0H4M12 -7L4 0L12 7'}/>)}</g>;
    case 'up':
    case 'down': return <path stroke={orange} transform={effect === 'down' ? 'rotate(180)' : undefined}
      d="M0 16Q2 0 0 -16M-8 -6L0 -16L9 -7M-6 13L-6 6M6 9V3"/>;
  }
}

// Questions name subjects, but don't establish that an action happened.
export function SubjectSymbol({ label, icon }: { label: string; icon: string }) {
  const scene = sceneOf(label, true);
  return scene ? <BoardScene scene={scene} symbol /> : <SymbolMark icon={icon} precision={false} />;
}

export function BoardScene({ scene, symbol }: { scene: Scene; symbol?: boolean }) {
  const { subject, effect } = scene;
  return <svg className={symbol ? 'board-scene sketch-symbol' : 'board-scene'} viewBox="0 0 128 88" aria-hidden="true" fill="none"
    stroke="var(--wb-navy)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
    data-object={subject} data-effect={effect} data-words={JSON.stringify(scene.words)}>
    <path stroke={ink} opacity=".5" d="M22 76Q62 73 105 76M40 80L77 80" />
    {subject && <g transform={effect ? 'translate(46 43)' : 'translate(64 43) scale(1.1)'}><Drawing subject={subject}/></g>}
    {effect && <g transform={subject ? 'translate(99 32)' : 'translate(64 42) scale(1.68)'}><Accent effect={effect}/></g>}
  </svg>;
}

export function Excerpt({ item: { text, marks } }: { item: Branch['leaves'][number] }) {
  let at = 0;
  const runs = marks?.map(({ from, to, type }) => {
    const plain = text.slice(at, from);
    at = to;
    const Tag = type === 'inlineCode' ? 'code' : type === 'emphasis' ? 'em' : 'b';
    return [plain, <Tag key={from}>{text.slice(from, to)}</Tag>];
  });
  return <span data-excerpt="">{runs}{text.slice(at)}</span>;
}

export function Scenes({ rows }: { rows: StoryFrame[] }) {
  return <div className="answer-scenes" data-relation="scenes" data-count={rows.length} data-prose={rows[0]?.ordinal == null || undefined}>
    {rows.map((row, i) => <figure key={i}>
      {(row.scene || row.ordinal != null) && <div className="scene-picture">
        {row.scene && <BoardScene scene={row.scene} />}
        {row.ordinal != null && <b>{row.ordinal}</b>}
      </div>}
      <figcaption><Excerpt item={row} /></figcaption>
    </figure>)}
  </div>;
}
