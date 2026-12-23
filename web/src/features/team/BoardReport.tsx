import type { LinkPassage } from './useBoardPassageLinks';
import {
  CheckCircle2, ChevronDown, CircleAlert, CircleDashed,
  Loader2,
} from 'lucide-react';
import {
  STATUS_LABELS,
  pointStatusLabel,
  todoStatusLabel,
  type BoardMetricPill,
  type BoardStatus,
  type BoardTodoItem,
  type LiveSketch,
  type SketchPoint,
  type UnifiedEvidenceTable,
} from './board-sketch-model';
import { InkMark, SketchBadge } from './BoardMarks';
import { RevisedBadge, Revision } from './BoardInk';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { BoardDoodle } from './BoardDoodle';
import { SymbolMark } from './BoardSymbol';
import { iconFor } from './board-icons';
import './styles/board-report.css';

export { isReportSketch } from './board-sketch-model';

const statusIcons: Record<BoardStatus, typeof CheckCircle2> = {
  passed: CheckCircle2,
  pending: CircleDashed,
  failed: CircleAlert,
  running: Loader2,
};

export function BoardStatusBadge({ status, label, note }: {
  status: BoardStatus; label?: string; note?: string;
}) {
  const Icon = statusIcons[status];
  const text = label || STATUS_LABELS[status];
  return (
    <>
      <span className="board-status-pill" data-status={status}>
        <Icon size={13} aria-hidden="true" className={status === 'running' ? 'is-spin' : undefined} />
        <span>{text}</span>
      </span>
      {note && <span className="board-status-note">{note}</span>}
    </>
  );
}

export function ConclusionMetricsStrip({ metrics }: { metrics: readonly BoardMetricPill[] }) {
  if (!metrics.length) return null;
  return (
    <div className="board-metrics-strip" role="list" aria-label="结构统计">
      {metrics.map(item => {
        const Icon = statusIcons[item.status];
        return (
          <span key={item.key} role="listitem" className="board-metric-pill" data-status={item.status}>
            <b>{item.value}</b>
            <Icon size={12} aria-hidden="true" className={item.status === 'running' ? 'is-spin' : undefined} />
            <span>{item.label}</span>
          </span>
        );
      })}
    </div>
  );
}

export function ClaimCardsZone({
  claims,
  layout,
  report,
  precision,
  linkPassage,
  onLocatePassage,
}: {
  claims: ReadonlyArray<SketchPoint & { resolvedStatus?: BoardStatus }>;
  layout?: LiveSketch['layout'];
  report: boolean;
  precision: boolean;
  linkPassage: LinkPassage;
  onLocatePassage: (id: number) => void;
}) {
  const handDrawn = useCanvasStyle() === 'sketch';
  const sketch = handDrawn && !precision;
  if (!claims.length) return null;

  return (
    <section className="board-zone board-zone-claims" data-zone="claims" aria-label="核心主张">
      <div className={report ? 'report-points' : 'sketch-story'} data-layout={layout || (report ? 'report' : 'outline')}>
        {claims.map((point, index) => {
          const statusLabel = pointStatusLabel(point);
          const icon = report && handDrawn ? iconFor(point.heading) : undefined;
          return (
            <details
              key={point.id}
              className={report ? 'report-point' : 'sketch-point'}
              data-kind={point.kind}
              data-status={point.resolvedStatus}
              {...linkPassage(point.source, 'claim:' + point.id)}
            >
              <summary title={point.before ? `原值：${point.before}（点击查看原文依据）` : '点击就地展开原文依据'}>
                {report ? (
                  <>
                    <span className="report-index" aria-hidden="true">
                      {icon && icon !== 'light' ? <SymbolMark icon={icon} precision={false} />
                        : String(index + 1).padStart(2, '0')}
                    </span>
                    <strong>{point.heading}{point.before && <RevisedBadge before={point.before} />}</strong>
                    {point.text !== point.heading && <span className="report-point-text">{point.text}</span>}
                    <span className="board-point-actions">
                      {point.resolvedStatus && <BoardStatusBadge status={point.resolvedStatus} label={statusLabel} />}
                      <ChevronDown size={14} aria-hidden="true" />
                    </span>
                  </>
                ) : (
                  <>
                    {handDrawn && point.doodle && <BoardDoodle subject={point.doodle} />}
                    <strong>
                      {sketch ? layout === 'steps' && <SketchBadge number={index + 1} /> : <i>{index + 1}</i>}
                      {point.heading}
                      {point.before && <RevisedBadge before={point.before} />}
                      {point.status && <BoardStatusBadge status={point.status} label={statusLabel} />}
                    </strong>
                    <span className="sketch-point-body">{point.text}</span>
                    <ChevronDown className="sketch-ref" size={14} aria-label="展开原文依据" />
                  </>
                )}
              </summary>
              <blockquote className="sketch-cite">
                {report && handDrawn && point.doodle && <BoardDoodle subject={point.doodle} />}
                <InkMark kind="bracket">{point.quote}</InkMark>
                {point.source != null && (
                  <button
                    type="button"
                    className="board-cite-jump"
                    onClick={e => { e.stopPropagation(); onLocatePassage(point.source!); }}
                  >
                    定位原文第 {point.source} 段
                  </button>
                )}
              </blockquote>
            </details>
          );
        })}
      </div>
    </section>
  );
}

export function EvidenceTableZone({
  table,
  linkPassage,
}: {
  table: UnifiedEvidenceTable;
  linkPassage: LinkPassage;
}) {
  return (
    <section className="board-zone board-zone-evidence" data-zone="evidence" aria-label={table.ariaLabel}>
      <div className="sketch-data board-table-grid" data-ordered={table.ordered || undefined}
        data-stack={table.columns.length === 3 && table.rows.every(row => row.cells[1]?.badge && !row.cells[1].badge.note) || undefined}>
        <table aria-label={table.ariaLabel}>
          <thead>
            <tr>
              {table.columns.map((name, index) => <th key={index} scope="col">{name}</th>)}
            </tr>
          </thead>
          <tbody>
            {table.rows.map(row => (
              <tr
                key={row.id}
                {...linkPassage(row.source, 'evidence:' + row.id)}
              >
                {row.cells.map((cell, index) => (
                  <td key={index} data-label={table.columns[index]}>
                    {cell.badge ? (
                      <BoardStatusBadge status={cell.badge.status} label={cell.badge.label} note={cell.badge.note} />
                    ) : (
                      <Revision before={cell.before} value={cell.raw} />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function TodoMark() {
  return (
    <svg className="board-todo-mark" width="24" height="16" viewBox="0 0 24 16"
      aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6">
      <path d="M2 3C6 15 12 3 7 4C3 5 5 14 21 8M16 5L21 8L18 13" />
    </svg>
  );
}

export function TodoZone({
  todos,
  retracted,
  linkPassage,
  onLocatePassage,
}: {
  todos: readonly BoardTodoItem[];
  retracted: readonly string[];
  linkPassage: LinkPassage;
  onLocatePassage: (id: number) => void;
}) {
  const handDrawn = useCanvasStyle() === 'sketch';
  if (!todos.length && !retracted.length) return null;
  return (
    <section className="board-zone board-zone-todos" data-zone="todos" aria-label="待办与待确认">
      <div className="board-zone-head">
        <strong>{todos.some(t => t.kind === 'next') ? '待办与待确认' : '待解问题'}</strong>
      </div>
      {todos.length > 0 && (
        <div className="board-todo-list">
          {todos.map(item => {
            const statusLabel = todoStatusLabel(item.kind, item.quote);
            if (item.quote) {
              return (
                <details
                  key={item.id}
                  className="board-todo-item"
                  data-kind={item.kind}
                  {...linkPassage(item.source, 'todo:' + item.id)}
                >
                  <summary>
                    <TodoMark />
                    <strong>{item.heading || item.text}{item.before && <RevisedBadge before={item.before} />}</strong>
                    {item.heading && item.heading !== item.text && <span className="report-point-text">{item.text}</span>}
                    <span className="board-point-actions">
                      {handDrawn && item.doodle && <BoardDoodle subject={item.doodle} />}
                      <BoardStatusBadge status="pending" label={statusLabel} />
                      <ChevronDown size={14} aria-hidden="true" />
                    </span>
                  </summary>
                  <blockquote className="sketch-cite">
                    <InkMark kind="bracket">{item.quote}</InkMark>
                    {item.source != null && (
                      <button
                        type="button"
                        className="board-cite-jump"
                        onClick={e => { e.stopPropagation(); onLocatePassage(item.source!); }}
                      >
                        定位原文第 {item.source} 段
                      </button>
                    )}
                  </blockquote>
                </details>
              );
            }
            return (
              <div key={item.id} className="board-todo-static" data-kind={item.kind}>
                <TodoMark />
                <span>{item.text}</span>
                <BoardStatusBadge status="pending" label={statusLabel} />
              </div>
            );
          })}
        </div>
      )}
      {retracted.length > 0 && (
        <div className="board-retracted-list" aria-label="已否定项">
          {retracted.map((text, index) => (
            <div key={index} className="board-retracted-item">
              <span className="board-retracted-tag">已否定</span>
              <Revision before={text} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function ReportTitle({ scene, live, completed }: { scene: LiveSketch; live: boolean; completed: boolean }) {
  const title = scene.title || (scene.finishing ? '正在整理图解'
    : live ? scene.fromAnswer ? '本轮进展' : '提问摘要'
    : completed && scene.finalized && scene.conclusion ? '本轮结论' : '本轮回答');
  return <>{title}</>;
}
