import {
  CheckCircle2, ChevronDown, CircleAlert, CircleDashed,
  Loader2,
} from 'lucide-react';
import {
  STATUS_LABELS,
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
import './styles/board-report.css';

// Older boards have no report layout. Use the topic and issue identifiers,
// never infer a verdict from a keyword, tool status or an earlier drawing.
export function isReportSketch(scene: LiveSketch, prompt: string) {
  if (scene.layout === 'report') return true;
  if (scene.checks?.length || scene.opening) return false;
  const topic = [scene.title, prompt.slice(0, 180)].join(' ');
  if (/(?:复审|代码审查)(?:的)?(?:流程|原理|架构)|code review (?:workflow|process)/i.test(topic)) return false;
  const issueId = /(?:^|[^a-z0-9])P[0-3][-－]\d+/i;
  return /复审|验收结果|代码审查|修复(?:结果|进展|进度|报告)|回归测试结果|\b(?:code review|test report|review findings)\b/i.test(topic)
    || issueId.test(topic) || scene.nodes.some(n => issueId.test(n.text))
    || !!scene.rows?.some(r => issueId.test(r.cells[0]));
}

const statusIcons: Record<BoardStatus, typeof CheckCircle2> = {
  passed: CheckCircle2,
  pending: CircleDashed,
  failed: CircleAlert,
  running: Loader2,
};

const priority: Record<BoardStatus, number> = { failed: 0, pending: 1, running: 2, passed: 3 };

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
            <Icon size={12} aria-hidden="true" className={item.status === 'running' ? 'is-spin' : undefined} />
            <span>{item.label}</span>
            <b>{item.value}</b>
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
  activePassageId,
  onHoverPassage,
  onLocatePassage,
}: {
  claims: ReadonlyArray<SketchPoint & { resolvedStatus?: BoardStatus }>;
  layout?: LiveSketch['layout'];
  report: boolean;
  precision: boolean;
  activePassageId: number | null;
  onHoverPassage: (id: number | null) => void;
  onLocatePassage: (id: number) => void;
}) {
  const sketch = useCanvasStyle() === 'sketch' && !precision;
  const rank = (item: typeof claims[number]) => item.resolvedStatus ? priority[item.resolvedStatus] : priority.passed;
  const ordered = report ? [...claims].sort((a, b) => rank(a) - rank(b)) : claims;
  if (!claims.length) return null;

  return (
    <section className="board-zone board-zone-claims" data-zone="claims" aria-label="核心主张">
      <div className={report ? 'report-points' : 'sketch-story'} data-layout={layout || (report ? 'report' : 'outline')}>
        {ordered.map((point, index) => {
          const linked = activePassageId != null && point.source === activePassageId;
          const statusLabel = point.kind === 'change' && point.resolvedStatus === 'passed' ? '已改动'
            : point.kind === 'finding' && !point.status ? '问题'
            : undefined;
          return (
            <details
              key={point.id}
              className={report ? 'report-point' : 'sketch-point'}
              data-kind={point.kind}
              data-status={point.resolvedStatus}
              data-linked={linked || undefined}
              onMouseEnter={() => onHoverPassage(point.source ?? null)}
              onMouseLeave={() => onHoverPassage(null)}
            >
              <summary title={point.before ? `原值：${point.before}（点击查看原文依据）` : '点击就地展开原文依据'}>
                {report ? (
                  <>
                    <strong>{point.heading}{point.before && <RevisedBadge before={point.before} />}</strong>
                    <span className="board-point-actions">
                      {point.resolvedStatus && <BoardStatusBadge status={point.resolvedStatus} label={statusLabel} />}
                      <ChevronDown size={14} aria-hidden="true" />
                    </span>
                    {point.text !== point.heading && <span className="report-point-text">{point.text}</span>}
                  </>
                ) : (
                  <>
                    <strong>
                      {sketch ? layout === 'steps' && <SketchBadge number={index + 1} /> : <i>{index + 1}</i>}
                      {point.heading}
                      {point.before && <RevisedBadge before={point.before} />}
                      {point.status && <BoardStatusBadge status={point.status} />}
                    </strong>
                    <span className="sketch-point-body">{point.text}</span>
                    <ChevronDown className="sketch-ref" size={14} aria-label="展开原文依据" />
                  </>
                )}
              </summary>
              <blockquote className="sketch-cite">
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
  activePassageId,
  onHoverPassage,
}: {
  table: UnifiedEvidenceTable;
  activePassageId: number | null;
  onHoverPassage: (id: number | null) => void;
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
            {table.rows.map(row => {
              const linked = activePassageId != null && row.source === activePassageId;
              return (
                <tr
                  key={row.id}
                  data-linked={linked || undefined}
                  onMouseEnter={() => onHoverPassage(row.source ?? null)}
                  onMouseLeave={() => onHoverPassage(null)}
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
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function TodoZone({
  todos,
  retracted,
  activePassageId,
  onHoverPassage,
  onLocatePassage,
}: {
  todos: readonly BoardTodoItem[];
  retracted: readonly string[];
  activePassageId: number | null;
  onHoverPassage: (id: number | null) => void;
  onLocatePassage: (id: number) => void;
}) {
  if (!todos.length && !retracted.length) return null;
  return (
    <section className="board-zone board-zone-todos" data-zone="todos" aria-label="待办与待确认">
      <div className="board-zone-head">
        <strong>{todos.some(t => t.kind === 'next') ? '待办与待确认' : '待解问题'}</strong>
      </div>
      {todos.length > 0 && (
        <div className="board-todo-list">
          {todos.map(item => {
            const linked = activePassageId != null && item.source === activePassageId;
            if (item.quote) {
              return (
                <details
                  key={item.id}
                  className="board-todo-item"
                  data-kind={item.kind}
                  data-linked={linked || undefined}
                  onMouseEnter={() => onHoverPassage(item.source ?? null)}
                  onMouseLeave={() => onHoverPassage(null)}
                >
                  <summary>
                    <strong>{item.heading || item.text}{item.before && <RevisedBadge before={item.before} />}</strong>
                    <span className="board-point-actions">
                      <BoardStatusBadge status="pending" label="待确认" />
                      <ChevronDown size={14} aria-hidden="true" />
                    </span>
                    {item.heading && item.heading !== item.text && <span className="report-point-text">{item.text}</span>}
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
                <BoardStatusBadge status="pending" label={item.kind === 'probe' ? '待验证' : '待解'} />
                <span>{item.text}</span>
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
  const title = live ? scene.fromAnswer ? '本轮进展' : '提问摘要'
    : completed && scene.finalized && scene.conclusion ? '本轮结论' : (scene.title || '本轮回答');
  return <InkMark kind="underline">{title}</InkMark>;
}
