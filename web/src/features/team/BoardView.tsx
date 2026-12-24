import { roundSummary, roundTitle, statusNames } from './round-index';
import { RoundFacts } from './RoundDirectory';
import {
  ArrowDown, ArrowRight, Check, ChevronDown, ChevronRight, CircleDot, Columns2, GitFork, ListTree,
  LocateFixed, Maximize2, Minimize2, Minus, Network, Plus, Square, UnfoldVertical,
} from 'lucide-react';
import { useId, type ReactNode } from 'react';
import type { TeamThreadEvent } from '../../types/team';
import { pendingDecisionLabel, type projectRounds, type RoundContext } from './thread-rounds';
import { RoundContent } from './RoundContent';
import type { RoundCanvas } from './useRoundCanvas';
import './styles/conversation-board.css';

type Props = {
  board: boolean;
  cwd: string;
  transcript: ReturnType<typeof projectRounds>;
  visibleEvents: TeamThreadEvent[];
  renderEvent: (event: TeamThreadEvent) => ReactNode;
  onBranch: (id: string) => void;
  onRead: (id: string) => void;
  onStop: (id: string) => void;
  busy: boolean;
  branchId?: string;
  context: RoundContext;
  onToggle: (id: string) => void;
  canvas: RoundCanvas;
};

export function RoundToolbar({ canvas, count, pending, onPending, onDirectory, path }: {
  path: ReactNode; canvas: RoundCanvas; count: number; pending: number; onPending: () => void; onDirectory: () => void;
}) {
  const { compact, direction, scale, current, focus, zoomAt, toggleOverview, rotate } = canvas;
  const rotateLabel = direction === 'down' ? '改为横向布局' : '改为纵向布局';
  const reading = Boolean(canvas.reader);
  const overview = compact ? '展开节点' : '总览路径';
  return <div className="round-toolbar" role="group" aria-label="画板控制">
    <button type="button" onClick={toggleOverview} aria-label={overview} title={overview} aria-pressed={compact}>
      {compact ? <UnfoldVertical /> : <Network />}<span>{overview}</span><small>{count}</small>
    </button>
    <button type="button" aria-pressed={reading} title={reading ? '返回节点' : '分栏阅读'}
      aria-label={reading ? '返回节点' : '分栏阅读'} onClick={() => reading ? canvas.showCard(canvas.reader) : canvas.openReader(current)}>
      <Columns2 /><span>{reading ? '返回节点' : '分栏阅读'}</span>
    </button>
    {reading && <button type="button" className="round-open-directory" onClick={onDirectory} aria-label="打开轮次目录">
      <ListTree /><span>轮次目录</span>
    </button>}
    {pending > 0 && <button type="button" className="round-pending" onClick={onPending}>
      <CircleDot/>{pending} 处待处理
    </button>}
    {!reading && canvas.layout.links.some(link => link.reference) && <span className="round-reference-key">跨支路引用</span>}
    {path}
    {!reading && <div className="round-camera">
      <button type="button" title={rotateLabel} aria-label={rotateLabel} onClick={rotate}>
        {direction === 'down' ? <ArrowDown /> : <ArrowRight />}
      </button>
      <button type="button" title="定位当前轮次" aria-label="定位当前轮次" onClick={() => focus(current)}><LocateFixed /></button>
      <button type="button" title="缩小" aria-label="缩小" disabled={scale <= 0.15} onClick={() => zoomAt(scale - 0.1)}><Minus /></button>
      <button type="button" className="round-scale" aria-label="还原缩放" title="还原缩放" onClick={() => zoomAt(1)}>{Math.round(scale * 100)}%</button>
      <button type="button" title="放大" aria-label="放大" disabled={scale >= 1.6} onClick={() => zoomAt(scale + 0.1)}><Plus /></button>
    </div>}
  </div>;
}

export function BoardView({ board, cwd, transcript, visibleEvents, renderEvent, onRead, onBranch, onStop, busy, branchId, context, onToggle, canvas }: Props) {
  const reading = board && !!canvas.reader;
  const marker = useId().replace(/[^a-z0-9]/gi, '');
  const visible = new Set(visibleEvents.map(event => event.id));
  const { rounds, leading } = transcript;
  const { stage, layout, scale, current, compact, folded, toggleFold } = canvas;
  // Some parallel branches interleave. Only the board groups their events.
  if (!board) {
    const order = [...leading, ...rounds.flatMap(round => round.events)].filter(event => visible.has(event.id));
    if (order.some((event, i) => event !== visibleEvents[i])) return visibleEvents.map(renderEvent);
  }
  const inContext = new Set(rounds.filter(round => round.turnId && context.included.has(round.turnId)).map(round => round.id));
  return (
    <>
      {leading.filter(event => visible.has(event.id)).map(renderEvent)}
      <div className={board ? 'round-plane' : 'round-flow'}>
        <div ref={stage} className={board ? 'round-tree' : 'round-flow'}
          style={board && !reading ? { width: layout.width, height: layout.height, zoom: scale } : undefined}>
          {board && !reading && <svg className="round-links" width={layout.width} height={layout.height} aria-hidden="true">
            <defs>
              <marker id={marker} orient="auto" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" refX="9" refY="5">
                <path d="M1 1 9 5 1 9" fill="none" stroke="context-stroke" strokeWidth="1.5" />
              </marker>
            </defs>
            {layout.links.map(edge => <path key={edge.from + '/' + edge.to} d={edge.path} data-reference={edge.reference} data-parent={edge.from} data-child={edge.to}
              data-active={inContext.has(edge.from) && inContext.has(edge.to)} markerEnd={'url(#' + marker + ')'} />)}
          </svg>}
          {rounds.map((round, index) => {
            const items = round.events.filter(event => visible.has(event.id));
            if (!items.length) return null;
            const answer = round.turnId;
            const selected = current === round.id;
            const included = inContext.has(round.id);
            const running = round.status === 'running';
            const pending = items.find(pendingDecisionLabel);
            const collapsed = board && !reading && !pending && (compact || folded.has(round.id));
            const position = layout.positions.get(round.id);
            const expanded = reading && canvas.reader === round.id;
            const height = collapsed ? undefined : canvas.cardHeight;
            const sizeLabel = expanded ? '恢复默认大小' : '放大卡片';
            const title = '第 ' + (index + 1) + ' 轮';
            const summary = collapsed ? roundSummary(round, cwd) : undefined;
            const subject = summary?.title ?? (board ? roundTitle(round.prompt) : '');
            const toggle = (included ? '从上下文移除' : '加入上下文') + ' · ' + title;
            const label = pending ? pendingDecisionLabel(pending) : statusNames[round.status];
            const tone = pending ? 'waiting' : round.status;
            return (
              <article key={round.id} className={board ? 'conversation-round' : 'chat-round'} aria-label={board ? title : undefined}
                data-round-id={round.id} data-current={selected} data-included={included} data-folded={collapsed}
                hidden={reading && !expanded} style={board && !reading && position ? { width: position.width, height, left: position.x, top: position.y } : undefined}>
                {board && <header className="conversation-round-header">
                  {reading ? <strong>{title}</strong> : <button type="button" className="round-fold" disabled={!!pending} aria-expanded={!collapsed}
                    title={pending ? '请先处理本轮请求' : collapsed ? '展开本轮' : '收起本轮'}
                    onClick={() => toggleFold(round.id)}>
                    {collapsed ? <ChevronRight /> : <ChevronDown />}{title}
                  </button>}
                  <span className="round-state" data-status={tone}>{label}</span>
                  {!collapsed && <span className="round-subject" title={subject}>{subject}</span>}
                  <div className="round-node-tools">
                    {answer && !pending && (running || round.canContinue) && branchId !== round.id && (
                      <button type="button" disabled={busy} onClick={() => onBranch(answer)}
                        title={running ? '向本轮补充消息' : '沿这条路径继续对话'}>
                        <GitFork />{running ? '补充本轮' : '从这里继续'}
                      </button>
                    )}
                    {answer && running && <button type="button" disabled={busy} onClick={() => onStop(answer)}
                      title="停止本轮" aria-label="停止本轮"><Square /></button>}
                    {!collapsed && <button type="button"
                      aria-pressed={expanded} aria-label={sizeLabel} title={sizeLabel} onClick={() => expanded ? canvas.showCard(round.id) : canvas.openReader(round.id)}>
                      {expanded ? <Minimize2 /> : <Maximize2 />}
                    </button>}
                    {answer && <button type="button" aria-pressed={included} disabled={busy} onClick={() => onToggle(answer)}
                      title={toggle} aria-label={toggle} className="round-include">{included ? <Check /> : <Plus />}</button>}
                  </div>
                </header>}
                {summary && <button type="button" className="round-summary" onClick={() => toggleFold(round.id)}
                  title={'展开' + title}>
                  <span>{subject}</span>
                  <small>{summary.preview}</small>
                  <span className="directory-meta"><RoundFacts entry={summary} /></span>
                </button>}
                <RoundContent active={board} collapsed={collapsed || (reading && !expanded)} title={title} running={running}
                  onRead={() => onRead(answer || round.id)}>{items.map(renderEvent)}</RoundContent>
              </article>
            );
          })}
        </div>
      </div>
    </>
  );
}
