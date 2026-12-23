import { SymbolMark } from './BoardSymbol';
import { iconFor } from './board-icons';
import type { RelationRow } from './board-relation-rows';

function Subject({ name, selected }: { name: string; selected?: string }) {
  const icon = iconFor(name, '');
  return <span className="relation-subject" data-shape="entity" data-selected={name === selected || undefined}>
    {icon && <SymbolMark icon={icon} precision={false} />}
    <span data-excerpt="">{name}</span>
  </span>;
}

// Each open fan means "many", without asserting a minimum number.
// Do not use arrowheads here. An association has no traversal direction.
function Ends({ count, right }: { count: string; right?: boolean }) {
  const many = !['一', '1'].includes(count);
  return <g transform={right ? 'translate(150 0) scale(-1 1)' : undefined}>
    <path d="M7 28 Q36 26 76 28" />
    {many && <path d="M7 8 C35 8 23 29 58 27 M7 48 C39 48 20 28 58 27" />}
    {(many ? [8, 28, 48] : [28]).map(y => <circle key={y} cx="7" cy={y} r="4" />)}
  </g>;
}

export function BoardRelationRows({ rows, selected }: { rows: RelationRow[]; selected?: string }) {
  return <div className="relation-rows">
    {rows.map((row, i) => {
      if ('fields' in row) return <div className="relation-row" role="group" aria-label="未连线的原表内容" tabIndex={-1} data-unlinked="" key={i}>
        <small>按原表保留</small>
        <dl>{row.fields.map(({ title, value }) => <div key={title}>
          <dt>{title}</dt><dd>{value}</dd>
        </div>)}</dl>
      </div>;
      const { from, to, counts, label, note, ordinal, separateCounts } = row;
      return <div className="relation-row" key={i}>
        <div className="relation-picture">
          {row.marker ? <small>{row.marker}</small> : ordinal != null && <small>{ordinal}.</small>}
          <Subject name={from} selected={selected} />
          <span className="relation-string">
            <svg viewBox="0 0 150 56" aria-hidden="true" data-edge="" strokeDasharray={row.indirect ? '5 4' : undefined}>
              <Ends count={counts[0]} />
              <Ends right count={counts[1]} />
            </svg>
            {separateCounts
              ? <b><span data-excerpt="">{counts[0]}</span>:<span data-excerpt="">{counts[1]}</span></b>
              : <b data-excerpt="">{label}</b>}
          </span>
          <Subject name={to} selected={selected} />
        </div>
        {note && <div className="relation-note">{note}</div>}
      </div>;
    })}
  </div>;
}
