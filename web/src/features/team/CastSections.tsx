import { Markdown } from '../../shared/markdown/Markdown';
import { BoardDoodle } from './BoardDoodle';
import { SymbolMark } from './BoardSymbol';
import type { CastNode, Slide } from './board-cast';
import './styles/board-sections.css';

type Props = { slide: Slide; amount: (id: string) => number; presenting?: boolean };

function Caption({ node }: { node: CastNode }) {
  return <div className="cast-entry-text">
    <strong>{node.label}</strong>
    {node.attributes && <dl>{node.attributes.map(field => <div key={field.name}>
      <dt>{field.name}</dt><dd>{field.text}</dd>
    </div>)}</dl>}
    {node.detail && <Markdown>{node.detail}</Markdown>}
  </div>;
}

// Each landmark owns its half of the skyline. Endpoints meet on both sides,
// even when a streamed snapshot inserts a new column or changes the scale.
function Landscape({ index, last, progress }: { index: number; last: boolean; progress: number }) {
  return <svg className="cast-land" viewBox="0 0 200 118" preserveAspectRatio="none" aria-hidden="true">
    <g transform={index % 2 ? 'translate(200 0) scale(-1 1)' : undefined}>
      <path d="M0 68C29 65 42 38 73 49S119 81 142 71Q178 51 200 68V92H0Z" stroke="none" fill="currentColor" fillOpacity=".065" />
      <path d="M0 68C29 65 42 38 73 49S119 81 142 71Q178 51 200 68M9 69Q27 64 41 56" opacity=".35" />
      <path d="M0 84Q17 87 54 77C98 69 131 92 159 82Q177 77 200 84L200 92H0Z" stroke="none" fill="currentColor" fillOpacity=".1" />
      {index % 3 === 1 ? <path d="M21 83l-5 -7m6 8l2 -12m4 11l5 -6M48 84l5 -1" opacity=".7" /> : <path d="M14 83L14 63M6 72L14 44L21 71L18 70L23 78L4 77L9 70Z M30 83L30 74M25 78L30 58L37 77Z"
        strokeLinejoin="round" fill="var(--wb-paper)" opacity=".7" />}
      {index % 3 !== 1 && <path d="M9 74L14 64L12 69L16 63M29 74L30 71M41 86l4 -1M169 89l7 -1M181 87l3 1" opacity=".5" />}
      {index % 3 === 0 ? <path d="M27 27Q32 19 39 24C41 11 58 12 60 23Q68 20 71 26L27 27M19 30L47 30" opacity=".47" />
        : <path d="M36 20Q41 18 44 23Q46 17 53 17M24 29Q29 27 31 31Q34 27 38 27" opacity=".7" />}
    </g>
    <path className="cast-land-thread" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - progress}
      d={(index ? 'M0 99Q54 108 100 99' : 'M100 99') + (last ? '' : index % 2 ? ' C133 90 158 113 200 99' :
        ' C137 88 152 114 167 102C177 91 153 88 160 100Q164 106 200 99')} />
  </svg>;
}

function Steps({ slide: { nodes }, amount }: Props) {
  const vertical = nodes.length > 4 || nodes.some(n => (n.detail?.length ?? 0) > 60);
  return <ol className="cast-walk" data-stacked={vertical || undefined} start={nodes[0].ordinal}>
    {nodes.map((node, i) => {
      const progress = amount(node.id);
      return <li key={node.id} style={{ opacity: Math.min(1, progress * 3) }}>
        <div className="cast-landmark">
          <Landscape index={i} last={i === nodes.length - 1} progress={progress} />
          <span className="cast-picture" style={{ transform: 'translateY(' + (1 - progress) * 8 + 'px)' }}>
            {node.icon ? <SymbolMark icon={node.icon} precision={false} />
              : <BoardDoodle subject={['inspect', 'write', 'read', 'idea'][i % 4]} />}
          </span>
          <span className="cast-milestone" aria-hidden="true">{node.ordinal}</span>
        </div>
        <Caption node={node} />
      </li>;
    })}
  </ol>;
}

function Checklist({ slide: { nodes }, amount }: Props) {
  const shown = nodes.filter(node => amount(node.id) > 0);
  const count = shown.filter(node => node.checked).length;
  return <div className="cast-inventory">
    <div className="cast-tally">
      <div>
        <svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
          {nodes.map((node, i) => {
            const arc = 360 / nodes.length;
            return <circle key={node.id} cx="60" cy="60" r="54" pathLength="360" transform={'rotate(' + (i * arc - 87) + ' 60 60)'}
              stroke={node.checked ? 'var(--shuttle-ink)' : 'var(--board-table-rule)'}
              strokeWidth="5" strokeLinecap="round" strokeDasharray={arc - 6 + ' 360'} opacity={amount(node.id)} />;
          })}
        </svg>
        <BoardDoodle subject={shown.length === nodes.length && count === nodes.length ? 'cheer' : 'write'} />
      </div>
      <span>已勾选 <strong>{count} / {shown.length}</strong></span>
    </div>
    <ul>{nodes.map(node => <li key={node.id} data-checked={node.checked} style={{ opacity: amount(node.id) }}>
      <svg viewBox="0 0 32 32" role="img" aria-label={node.checked ? '已勾选' : '未勾选'}>
        <path d="M25 11L26 27Q17 26 5 28L4 5L24 4M24 4L25 11" />
        {node.checked && <path d="M9 15L15 22Q20 12 29 4" strokeWidth="3" pathLength="1" strokeDasharray="1"
          strokeDashoffset={1 - amount(node.id)} />}
      </svg>
      <Caption node={node} />
    </li>)}</ul>
  </div>;
}

function Topics({ slide: { nodes, paired }, amount }: Props) {
  if (nodes[0]?.attributes) return <ul className="cast-subjects">
    {nodes.map((node, i) => <li key={node.id} style={{ opacity: amount(node.id) }}>
      <div className="cast-subject-sketch">
        <Landscape index={i} last={i === nodes.length - 1} progress={amount(node.id)} />
        {node.icon ? <SymbolMark icon={node.icon} precision={false} /> :
          <BoardDoodle subject={['inspect', 'write', 'read', 'idea'][i]} />}
      </div>
      <Caption node={node} />
    </li>)}
  </ul>;
  if (paired) return <ul className="cast-pairs">{nodes.map(node => <li key={node.id} style={{ opacity: amount(node.id) }}>
    <span className="cast-picture">{node.icon ? <SymbolMark icon={node.icon} precision={false} /> : <BoardDoodle subject="write" />}</span>
    <strong>{node.label}</strong>
    <svg viewBox="0 0 88 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 15Q35 4 81 13M68 4L82 13L67 21" />
    </svg>
    <span>{node.detail}</span>
  </li>)}</ul>;
  const spread = nodes.length === 2 && nodes.every(n => n.detail);
  return <ul className="cast-topics" data-spread={spread || undefined}>
    {nodes.map((node, i) => <li key={node.id} style={{ opacity: amount(node.id) }}>
      <span className="cast-picture">
        {node.icon ? <SymbolMark icon={node.icon} precision={false} /> :
          <svg aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d={i % 2 ? 'M6 25Q24 26 24 5Q24 24 43 25Q24 25 24 43Q24 26 6 25Z'
              : 'M10 25Q23 26 23 13Q23 25 36 25Q23 26 23 38Q23 26 10 25ZM33 10h8M37 6v8'} />
          </svg>}
      </span>
      <Caption node={node} />
    </li>)}
  </ul>;
}

// On paper the full list is always readable. In playback keep the current
// item next to the controls instead of reserving space for invisible rows.
function ListFocus({ slide, amount }: Props) {
  const { nodes } = slide;
  let index = 0;
  for (let i = 1; i < nodes.length; i++) if (amount(nodes[i].id) > 0) index = i;
  const current = nodes[index];
  return <div className="cast-list-focus">
    <div className="cast-landmark" aria-hidden="true">
      <Landscape index={index} last={false} progress={1} />
      <span className="cast-picture" key={current.id}>{current.icon
        ? <SymbolMark icon={current.icon} precision={false} />
        : <BoardDoodle subject={index % 2 ? 'read' : 'inspect'} />}</span>
      <span className="cast-place">{index + 1} / {nodes.length}</span>
    </div>
    <div>{current.ordinal != null && <span>第 {current.ordinal} 项</span>}
      <Caption node={current} /></div>
  </div>;
}

export function CastSections(props: Props) {
  if (props.presenting && !props.slide.paired && props.slide.view !== 'checklist') return <ListFocus {...props} />;
  if (props.slide.view === 'steps') return <Steps {...props} />;
  if (props.slide.view === 'checklist') return <Checklist {...props} />;
  return <Topics {...props} />;
}
