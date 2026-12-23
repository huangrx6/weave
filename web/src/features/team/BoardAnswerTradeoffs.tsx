import { BoardMapProof, type MapSelection } from './BoardMapProof';
import type { Passage, Tradeoffs } from './board-answer-tradeoffs';
import { BoardDoodle } from './BoardDoodle';
import { SymbolMark } from './BoardSymbol';
import { iconFor } from './board-icons';
import './styles/board-answer-tradeoffs.css';

export function BoardAnswerTradeoffs({ chart, source, opened, select }: { chart: Tradeoffs; source: string } & MapSelection) {
  const { sides, fields, verdict } = chart;
  const all = sides.flatMap(s => [s.name, ...fields.map(f => s.fields.get(f)!)]);
  if (verdict) all.push(verdict);
  const active = all.find(p => p.start === opened);
  const action = (p: Passage) => ({
    type: 'button' as const, 'data-start': p.start, 'data-end': p.end, 'data-group-start': p.groupStart,
    'aria-expanded': p === active, onClick: () => select(p === active ? undefined : p.start),
  });
  const symbols = sides.map(s => iconFor(s.name.text, ''));
  return <section className="answer-map answer-tradeoffs nodrag nopan" data-kind="tradeoffs"
    aria-label="各方案逐项对照" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {verdict && <button {...action(verdict)} className="map-thesis">
      <BoardDoodle subject="idea" />
      <span data-map-text="">{verdict.text}</span>
    </button>}
    <div className="trade-spread" style={{ '--sides': sides.length, '--tracks': fields.length + (verdict ? 2 : 1) } as React.CSSProperties}>
      {sides.map(({ name, fields: items }, i) => {
        const icon = symbols[i];
        const x = (sides.length / 2 - i) * 100;
        return <div className="trade-side" key={name.start}>
          {verdict && <svg className="trade-curve" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
            <path d={`M${x} 2 C${x} 16 50 6 50 27`} />
          </svg>}
          <button {...action(name)} className="trade-name">
            {icon && icon !== 'verify' && symbols.indexOf(icon) === i
              ? <SymbolMark icon={icon} precision={false} />
              : <BoardDoodle subject={['inspect', 'read', 'write', 'export'][i]} />}
            <span className="map-label" data-map-text="">{name.text}</span>
          </button>
          {fields.map((field, j) => {
            const item = items.get(field)!;
            return <button {...action(item)} key={field} className="trade-fact">
              <svg viewBox="0 0 36 22" preserveAspectRatio="none" aria-hidden="true">
                <path d={j % 2 ? 'M10 0Q8 10 10 17T30 17' : 'M10 0Q11 15 10 17T30 17'} />
              </svg>
              {j < fields.length - 1 && <svg viewBox="0 0 36 48" preserveAspectRatio="none" aria-hidden="true">
                <path d="M10 0Q8 25 10 48" />
              </svg>}
              <span className="trade-caption">
                <span data-map-text="">{field}</span>{item.more && <small>节选</small>}
              </span>
              <span data-map-text="">{item.text}</span>
            </button>;
          })}
        </div>;
      })}
    </div>
    {active ? <BoardMapProof start={active.start} quote={source.slice(active.groupStart ?? active.start, active.end)} /> : <small className="map-guide">点要点查看原文</small>}
  </section>;
}
