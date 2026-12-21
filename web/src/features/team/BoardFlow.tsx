import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownUp, ArrowLeftRight, MessageCirclePlus, Network, RotateCcw, StepForward } from 'lucide-react';
import { inkConnector, RevisedBadge } from './BoardInk';
import { InkOutline } from './BoardMarks';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { layoutArchitectureFlow, type FlowDirection, type FlowEdgeInput, type FlowNodeInput, type FlowMetrics } from './board-flow';
import { MAX_FLOW_DIAGRAM_NODES } from './board-sketch-model';
import './styles/board-visuals.css';

export type BoardFlowData = { title: string; nodes: FlowNodeInput[]; edges: FlowEdgeInput[]; direction?: FlowDirection };

export function BoardFlow({
  title,
  nodes,
  edges,
  direction,
  ask,
  streaming,
  precision,
  activePassageId,
  onHoverPassage,
}: BoardFlowData & {
  ask?: (prompt: string) => void;
  streaming?: boolean;
  /** When true (finalized board), render crisp precision vector strokes; when false (draft), hand-drawn rough strokes. */
  precision?: boolean;
  activePassageId?: number | null;
  onHoverPassage?: (id: number | null) => void;
}) {
  const canvasStyle = useCanvasStyle();
  // Line style distinguishes draft (hand-drawn) from final (precise) when precision prop is provided.
  const sketch = precision === undefined ? canvasStyle === 'sketch' : (!precision && canvasStyle === 'sketch');
  const markerId = useId().replace(/:/g, '');
  const arrow = sketch ? 'M1 1 Q5 2.5 9 5 Q4 7 2 9' : 'M 1 1.5 L 9 5 L 1 8.5 z';
  const [overrideDir, setOverrideDir] = useState<FlowDirection>();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [playIndex, setPlayIndex] = useState<number | null>(null);

  const canvas = useRef<HTMLDivElement>(null);
  const measured = useRef('');
  const [metrics, setMetrics] = useState<FlowMetrics>({ available: 960, nodeHeights: new Map(), labelHeights: new Map() });
  const degradedToList = nodes.length > MAX_FLOW_DIAGRAM_NODES;
  const layout = useMemo(() => layoutArchitectureFlow(nodes, edges, overrideDir || direction, {
    ...metrics, forceDirection: !!overrideDir,
  }), [nodes, edges, overrideDir, direction, metrics]);

  // Topological playback order (sorted by layer then order).
  const orderedNodes = useMemo(
    () => [...layout.nodes].sort((a, b) => (a.layer - b.layer) || (a.order - b.order)),
    [layout.nodes],
  );

  // Measure wrapping HTML before the viewport zoom transform inside requestAnimationFrame.
  useLayoutEffect(() => {
    const root = canvas.current;
    if (!root || degradedToList) return;
    let rafId = 0;
    const buttons = root.querySelectorAll<HTMLElement>('[data-flow-node]');
    const labels = root.querySelectorAll<HTMLElement>('[data-flow-label]');
    const runMeasure = () => {
      rafId = 0;
      if (!root.clientWidth) return;
      const nodeHeights = new Map<string, number>();
      const labelHeights = new Map<number, number>();
      const height = (el: HTMLElement) => Math.ceil(Number.parseFloat(getComputedStyle(el).height)) || 0;
      buttons.forEach(el => nodeHeights.set(el.dataset.flowNode!, height(el)));
      labels.forEach(el => labelHeights.set(Number(el.dataset.flowLabel), height(el)));
      const available = root.clientWidth;
      const signature = JSON.stringify([available, [...nodeHeights], [...labelHeights]]);
      if (signature === measured.current) return;
      measured.current = signature;
      setMetrics({ available, nodeHeights, labelHeights });
    };
    const scheduleMeasure = () => {
      if (!rafId) rafId = window.requestAnimationFrame(runMeasure);
    };
    const observer = new ResizeObserver(scheduleMeasure);
    observer.observe(root);
    buttons.forEach(el => observer.observe(el));
    labels.forEach(el => observer.observe(el));
    runMeasure();
    return () => {
      observer.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [nodes, edges, degradedToList]);

  const lines = useMemo(() => sketch && !degradedToList
    ? layout.edges.map((edge, index) => inkConnector(edge.path, 103 + index))
    : undefined, [layout, sketch, degradedToList]);
  if (!layout.nodes.length) return null;

  const activeNodeId = playIndex != null ? orderedNodes[playIndex]?.id ?? null : selectedId;
  const selectedNode = activeNodeId ? layout.nodes.find(n => n.id === activeNodeId) : undefined;
  const connectedNodeIds = new Set<string>();
  const connectedEdgeIds = new Set<string>();
  if (selectedNode) {
    connectedNodeIds.add(selectedNode.id);
    for (const edge of layout.edges) {
      if (edge.from === selectedNode.id || edge.to === selectedNode.id) {
        connectedEdgeIds.add(edge.id);
        connectedNodeIds.add(edge.from);
        connectedNodeIds.add(edge.to);
      }
    }
  }

  const upstream = selectedNode
    ? layout.edges.filter(e => e.to === selectedNode.id).map(e => layout.nodes.find(n => n.id === e.from)?.label).filter(Boolean)
    : [];
  const downstream = selectedNode
    ? layout.edges.filter(e => e.from === selectedNode.id).map(e => layout.nodes.find(n => n.id === e.to)?.label).filter(Boolean)
    : [];

  const hasPendingEdges = layout.edges.some(e => e.status === 'pending');
  const nextDir: FlowDirection = layout.direction === 'LR' ? 'TB' : 'LR';

  const stepNext = () => {
    setPlayIndex(prev => {
      if (prev == null) return 0;
      const next = prev + 1;
      return next < orderedNodes.length ? next : 0;
    });
    setSelectedId(null);
  };

  return (
    <section
      className="answer-flow"
      data-ink-main={layout.width <= 490 || undefined}
      data-precision={precision ? 'true' : precision === false ? 'false' : undefined}
      aria-label={title || '依赖关系图'}
    >
      <header className="answer-flow-head">
        <h4><Network size={16} aria-hidden="true" />{title || '依赖关系'}</h4>
        <div className="answer-flow-tools">
          <span className="answer-flow-meta">
            {layout.nodes.length} 节点{layout.edges.length ? ` · ${layout.edges.length} 依赖` : ''}
            {degradedToList ? ' · 超 6 节点已转为列表' : ''}
          </span>
          {orderedNodes.length >= 2 && (
            <>
              <button
                type="button"
                className="answer-flow-dir-btn"
                onClick={stepNext}
                title="按上游到下游单步高亮依赖节点"
              >
                <StepForward size={13} aria-hidden="true" />
                <span>{playIndex == null ? '单步播放' : `第 ${playIndex + 1}/${orderedNodes.length} 步`}</span>
              </button>
              {playIndex != null && (
                <button
                  type="button"
                  className="answer-flow-dir-btn"
                  onClick={() => setPlayIndex(null)}
                  title="退出单步播放"
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>重置</span>
                </button>
              )}
            </>
          )}
          {!degradedToList && (
            <button
              type="button"
              className="answer-flow-dir-btn"
              onClick={() => setOverrideDir(nextDir)}
              title={nextDir === 'TB' ? '切换为纵向分层' : '切换为横向流向'}
            >
              {nextDir === 'TB' ? <ArrowDownUp size={13} aria-hidden="true" /> : <ArrowLeftRight size={13} aria-hidden="true" />}
              <span>{layout.direction === 'LR' ? '横向' : '纵向'}</span>
            </button>
          )}
        </div>
      </header>

      {degradedToList ? (
        <ol className="answer-flow-list" aria-label="依赖节点列表">
          {orderedNodes.map((node, index) => {
            const deps = layout.edges
              .filter(e => e.to === node.id)
              .map(e => {
                const src = layout.nodes.find(n => n.id === e.from)?.label || e.from;
                return `${src}${e.status === 'pending' ? '（待确认）' : ''}`;
              });
            const selected = selectedNode?.id === node.id;
            const linked = activePassageId != null && node.source === activePassageId;
            return (
              <li
                key={node.id}
                className="answer-flow-list-item"
                data-selected={selected || undefined}
                data-linked={linked || undefined}
                onMouseEnter={() => onHoverPassage?.(node.source ?? null)}
                onMouseLeave={() => onHoverPassage?.(null)}
              >
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => { setPlayIndex(null); setSelectedId(selected ? null : node.id); }}
                >
                  <span className="answer-flow-list-index">{index + 1}</span>
                  <strong>{node.label}</strong>
                  {node.before && <RevisedBadge before={node.before} />}
                  {node.role && <span className="answer-flow-list-role">{node.role}</span>}
                  {deps.length > 0 && <span className="answer-flow-list-deps">依赖：{deps.join('、')}</span>}
                </button>
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="answer-flow-canvas" ref={canvas} data-dir={layout.direction}>
          <div className="answer-flow-stage" style={{ width: layout.width, height: layout.height }}>
            <svg className="answer-flow-svg" width={layout.width} height={layout.height} aria-hidden="true">
              <defs>
                <marker
                  id={`arrow-${markerId}`}
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6.5"
                  markerHeight="6.5"
                  orient="auto-start-reverse"
                >
                  <path d={arrow} className="answer-flow-arrow" />
                </marker>
                <marker
                  id={`arrow-hi-${markerId}`}
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6.5"
                  markerHeight="6.5"
                  orient="auto-start-reverse"
                >
                  <path d={arrow} className="answer-flow-arrow is-active" />
                </marker>
              </defs>

              {layout.edges.map((edge, index) => {
                const active = connectedEdgeIds.has(edge.id);
                const pendingEdge = edge.status === 'pending';
                return (
                  <g
                    key={edge.id}
                    className="answer-flow-edge"
                    data-active={active || undefined}
                    data-edge-status={pendingEdge ? 'pending' : 'confirmed'}
                    data-dim={!!selectedNode && !active || undefined}
                  >
                    <path
                      d={lines?.[index] ?? edge.path}
                      className={sketch ? 'ink-contour' : undefined}
                      pathLength="1"
                      fill="none"
                      strokeDasharray={pendingEdge ? '6 4' : undefined}
                      markerEnd={`url(#${active ? `arrow-hi-${markerId}` : `arrow-${markerId}`})`}
                    />
                  </g>
                );
              })}
            </svg>
            {layout.edges.map((edge, index) => edge.label && (
              <span
                key={edge.id}
                className="answer-flow-edge-label"
                data-flow-label={index}
                data-active={connectedEdgeIds.has(edge.id) || undefined}
                style={{ left: edge.labelX, top: edge.labelY, width: edge.labelWidth }}
              >
                <span>{edge.label}</span>
              </span>
            ))}
            {layout.nodes.map((node, index) => {
              const selected = selectedNode?.id === node.id;
              const linked = activePassageId != null && node.source === activePassageId;
              return (
                <button
                  key={node.id}
                  type="button"
                  className="answer-flow-node"
                  data-flow-node={node.id}
                  style={{ left: node.x, top: node.y, width: node.width }}
                  data-tone={node.tone}
                  data-selected={selected || undefined}
                  data-linked={linked || undefined}
                  data-dim={!!selectedNode && !connectedNodeIds.has(node.id) || undefined}
                  aria-pressed={selected}
                  onMouseEnter={() => onHoverPassage?.(node.source ?? null)}
                  onMouseLeave={() => onHoverPassage?.(null)}
                  onClick={() => { setPlayIndex(null); setSelectedId(selected ? null : node.id); }}
                >
                  {sketch && <InkOutline seed={17 + index} />}
                  {node.group && <span className="answer-flow-group">{node.group}</span>}
                  <strong className="answer-flow-node-title">
                    {node.label}
                    {node.before && <RevisedBadge before={node.before} />}
                  </strong>
                  {node.role && <span className="answer-flow-node-role">{node.role}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {hasPendingEdges && (
        <div className="answer-flow-legend" aria-label="连线图例">
          <span className="answer-flow-legend-item"><i className="is-solid" aria-hidden="true" />已确认依赖</span>
          <span className="answer-flow-legend-item"><i className="is-dashed" aria-hidden="true" />待确认依赖</span>
        </div>
      )}

      {selectedNode && (
        <footer className="answer-flow-detail">
          <div className="answer-flow-detail-copy">
            <strong>{selectedNode.label}</strong>
            {selectedNode.group && <span className="answer-flow-tag">{selectedNode.group}</span>}
            {selectedNode.source != null && <span className="answer-flow-tag">§{selectedNode.source}</span>}
            {selectedNode.role && <p>{selectedNode.role}</p>}
            {selectedNode.quote && <details open={playIndex != null}><summary>查看原文依据</summary>{selectedNode.quote}</details>}
            {(upstream.length > 0 || downstream.length > 0) && (
              <div className="answer-flow-links">
                {upstream.length > 0 && <span>上游：{upstream.join('、')}</span>}
                {downstream.length > 0 && <span>下游：{downstream.join('、')}</span>}
              </div>
            )}
          </div>
          {ask && (
            <button
              type="button"
              className="answer-flow-ask"
              disabled={streaming}
              onClick={() => ask(`请详细展开「${selectedNode.label}」模块的实现逻辑与上下游交互细节。`)}
            >
              <MessageCirclePlus size={13} aria-hidden="true" />
              <span>追问此节点</span>
            </button>
          )}
        </footer>
      )}
    </section>
  );
}
