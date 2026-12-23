import { Markdown } from '../../shared/markdown/Markdown';
import { BoardDoodle } from './BoardDoodle';
import { StepLine, StepTableCell, useStepRoutes } from './CastStepLine';
import { stepNoteColumn } from './board-step-table';
import { SymbolMark } from './BoardSymbol';
import { BoardScene, Scenes, SubjectSymbol } from './BoardScene';
import { sceneOf } from './board-scene';
import type { CastField, CastNode, Slide } from './board-cast';
import './styles/board-sections.css';

type Props = { slide: Slide; amount: (id: string) => number; presenting?: boolean };

function ResponseText({ field }: { field: CastField }) {
  if (!field.runs) return field.text;
  return <span className="cast-response">{field.runs.map(({ text, bold, italic, code }, i) => {
    const value = code ? <code>{text}</code> : text;
    const styled = italic ? <em>{value}</em> : value;
    return bold ? <strong key={i}>{styled}</strong> : <span key={i}>{styled}</span>;
  })}</span>;
}

function Fields({ fields }: { fields: CastField[] }) {
  return <dl>{fields.map(field => <div key={field.name}>
    <dt>{field.name}</dt><dd><ResponseText field={field} /></dd>
  </div>)}</dl>;
}

function Caption({ node, numbered = false, start }: { node: CastNode; numbered?: boolean; start?: number }) {
  const line = (source: string) => start != null && node.ordinal != null
    ? <StepLine source={source} start={start} current={node.ordinal} /> : <Markdown>{source}</Markdown>;
  return <div className="cast-entry-text">
    <strong>{numbered && node.ordinal != null && <span>{node.ordinal}. </span>}{node.action ? <ResponseText field={node.action} /> : node.label}</strong>
    {node.attributes && <Fields fields={node.attributes} />}
    {node.detail && line(node.detail)}
    {node.notes && <ul className="cast-step-notes">
      {node.notes.map((text, i) => <li key={i}>{line(text)}</li>)}
    </ul>}
    {node.continuation && <div className="cast-continuation" data-row-start={node.continuation.start}>
      <Markdown>{node.continuation.markdown}</Markdown>
    </div>}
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

function Steps({ slide: { nodes, namedSteps, beat, say }, amount }: Props) {
  // A labelled sequence starts on the vertical track. Later descriptions
  // can grow without turning an already visible skyline into a column.
  const vertical = namedSteps || !!nodes[0]?.detail || !!nodes[0]?.notes || !!nodes[0]?.continuation;
  const walk = useStepRoutes(beat?.quote ?? say);
  return <ol ref={walk} className="cast-walk" data-step-source={beat?.start} data-from-table={nodes[0].action ? true : undefined} data-stacked={vertical || undefined} start={nodes[0].ordinal}>
    {nodes.map((node, i) => {
      const progress = amount(node.id);
      const scene = sceneOf(node.label);
      return <li key={node.id} data-step={node.ordinal} style={{ opacity: Math.min(1, progress * 3) }}>
        <div className="cast-landmark">
          {vertical && <svg className="cast-loop" aria-hidden="true"><path /></svg>}
          <Landscape index={i} last={i === nodes.length - 1} progress={progress} />
          <span className="cast-picture" style={{ transform: 'translateY(' + (1 - progress) * 8 + 'px)' }}>
            {scene ? <BoardScene scene={scene} /> : node.icon ? <SymbolMark icon={node.icon} precision={false} />
              : <SymbolMark icon="marker" precision={false} />}
          </span>
          <span className="cast-milestone" aria-hidden="true">{node.ordinal}</span>
        </div>
        <Caption node={node} start={vertical ? nodes[0].ordinal : undefined} />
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

// Each case is one path. Keep a condition and every qualifier on screen
// together, including cells that don't contain a resolvable step number.
export function StepTable({ slide, steps }: { slide: Slide; steps?: Slide }) {
  return <div className="cast-art cast-cases" data-case-source={slide.beat?.start}
    data-procedure={steps?.beat?.start}>
    <table aria-label="按情况查看处理步骤">
      <thead><tr>{slide.stepColumns?.map(name => <th scope="col" key={name}>{name}</th>)}</tr></thead>
      <tbody>{slide.nodes.map((row, i) => <tr key={row.id}>
        {row.attributes?.map((field, j) => {
          const Tag = j === 0 ? 'th' : 'td';
          const action = j > 0 && !stepNoteColumn.test(field.name);
          return <Tag key={field.name} data-note={j > 0 && !action || undefined} scope={j ? undefined : 'row'}>
            {j === 0 ? <span className="case-sign"><SymbolMark icon={row.icon} precision={false} /></span>
              : action && <svg className="case-arrow" viewBox="0 0 36 22" aria-hidden="true">
                <path d={i % 2 ? 'M2 9Q16 15 32 10M24 4L33 10L25 17' : 'M2 12Q16 6 32 11M25 4L33 11L24 17'}/>
              </svg>}
            <div>
              <span className="case-name" aria-hidden="true">{field.name}</span>
              <StepTableCell field={field} steps={action ? steps : undefined} />
            </div>
          </Tag>;
        })}
      </tr>)}</tbody>
    </table>
  </div>;
}

function Topics({ slide: { nodes, paired, mapping, reasons, beat }, amount }: Props) {
  if (reasons) return <ul className="cast-topics cast-reasons" data-reason-start={beat?.start}>
    {nodes.map((node, i) => <li key={node.id} style={{ opacity: amount(node.id) }}>
      <svg className="reason-branch" aria-hidden="true" viewBox="0 0 40 36">
        <path d={i % 2 ? 'M4 1Q4 21 32 23' : 'M4 1C6 15 10 23 32 23'} />
        <circle cx="33" cy="23" r="3" />
      </svg>
      <span className="cast-picture"><SubjectSymbol label={node.label} icon={node.icon} /></span>
      <Caption node={node} numbered />
    </li>)}
  </ul>;
  if (!paired && nodes[0]?.attributes) return <ul className="cast-subjects">
    {nodes.map((node, i) => <li key={node.id} style={{ opacity: amount(node.id) }}>
      <div className="cast-subject-sketch">
        <Landscape index={i} last={i === nodes.length - 1} progress={amount(node.id)} />
        {node.icon ? <SubjectSymbol label={node.label} icon={node.icon} /> :
          <BoardDoodle subject={['inspect', 'write', 'read', 'idea'][i]} />}
      </div>
      <Caption node={node} />
    </li>)}
  </ul>;
  if (paired) return <ul className="cast-pairs" data-mapping={mapping ? true : undefined}>
    {nodes.map((node, i) => <li key={node.id} style={{ opacity: amount(node.id) }}>
      <span className="cast-picture">{node.icon ? <SubjectSymbol label={node.label} icon={node.icon} />
        : <BoardDoodle subject={['inspect', 'write', 'read', 'idea'][i % 4]} />}</span>
      <strong>{node.label}</strong>
      <svg viewBox="0 0 88 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={i % 2 ? 'M3 8Q37 20 81 11M66 4L82 11L69 21' : 'M3 15Q35 4 81 13M68 4L82 13L67 21'} />
      </svg>
      {!node.attributes ? <span>{node.detail}</span> : node.attributes.length === 1
        ? <ResponseText field={node.attributes[0]} /> : <Fields fields={node.attributes} />}
    </li>)}
  </ul>;
  return <ul className="cast-topics">
    {nodes.map((node, i) => <li key={node.id} style={{ opacity: amount(node.id) }}>
      <span className="cast-picture">
        {node.icon ? <SubjectSymbol label={node.label} icon={node.icon} /> :
          <svg aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d={i % 2 ? 'M6 25Q24 26 24 5Q24 24 43 25Q24 25 24 43Q24 26 6 25Z'
              : 'M10 25Q23 26 23 13Q23 25 36 25Q23 26 23 38Q23 26 10 25ZM33 10h8M37 6v8'} />
          </svg>}
      </span>
      <Caption node={node} numbered />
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
  const scene = slide.frames?.[index]?.scene;
  return <div className="cast-list-focus">
    <div className="cast-landmark" aria-hidden="true">
      <Landscape index={index} last={false} progress={1} />
      <span className="cast-picture" key={current.id}>{scene ? <BoardScene scene={scene}/> : current.icon
        ? <SymbolMark icon={current.icon} precision={false} />
        : <BoardDoodle subject={index % 2 ? 'read' : 'inspect'} />}</span>
      <span className="cast-place">{index + 1} / {nodes.length}</span>
    </div>
    <div>{current.ordinal != null && <span>第 {current.ordinal} 项</span>}
      <Caption node={slide.stepColumns ? { ...current, attributes: current.attributes?.slice(1) } : current} /></div>
  </div>;
}

export function CastSections(props: Props) {
  if (props.presenting && (!props.slide.paired || props.slide.mapping) && props.slide.view !== 'checklist') return <ListFocus {...props} />;
  if (props.slide.frames) return <Scenes rows={props.slide.frames} />;
  if (props.slide.view === 'steps') return <Steps {...props} />;
  if (props.slide.view === 'checklist') return <Checklist {...props} />;
  return <Topics {...props} />;
}
