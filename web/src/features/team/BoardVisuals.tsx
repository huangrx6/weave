import { useMemo } from 'react';
import { useBoardStreaming, useBoardPrompt } from 'weave-board';
import { GitCommitHorizontal } from 'lucide-react';
import { BoardFlow } from './BoardFlow';
import { z } from 'zod/v4';
import { Markdown } from '../../shared/markdown/Markdown';
import { type FlowEdgeInput, type FlowNodeInput, type FlowTone } from './board-flow';
import './styles/board-visuals.css';

const toneEnum = z.enum(['neutral', 'success', 'warning', 'error', 'info']);
const flowToneEnum = z.enum(['neutral', 'accent', 'success', 'warning', 'error']);

const KpiItem = z.object({ props: z.object({
    label: z.string(),
    value: z.union([z.string(), z.number()]),
    unit: z.string().nullish(),
    delta: z.string().nullish(),
    tone: toneEnum.nullish(),
  }) });

const KpiStripProps = z.object({
    items: z.array(KpiItem),
    title: z.string().nullish(),
  });

export function KpiStrip({ props }: { props: z.infer<typeof KpiStripProps> }) {
  const items = (Array.isArray(props.items) ? props.items : [])
    .flatMap(entry => {
      const item = entry?.props;
      if (!item || typeof item.label !== 'string' || !item.label.trim()) return [];
      if (item.value === undefined || item.value === null || !String(item.value).trim()) return [];
      return [item];
    });
  if (!items.length) return null;
  return (
    <section className="answer-kpi" aria-label={props.title || '关键指标'}>
      {props.title && <h4 className="answer-kpi-title">{props.title}</h4>}
      <div className="answer-kpi-grid">
        {items.map((item, idx) => (
          <article key={idx} className="answer-kpi-tile" data-tone={item.tone || 'neutral'}>
            <div className="answer-kpi-head">
              <span className="answer-kpi-label">{item.label}</span>
              {item.delta && <span className="answer-kpi-delta">{item.delta}</span>}
            </div>
            <div className="answer-kpi-value-row">
              <strong className="answer-kpi-value">{String(item.value)}</strong>
              {item.unit && <span className="answer-kpi-unit">{item.unit}</span>}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

const TimelineItem = z.object({ props: z.object({
    title: z.string(),
    detail: z.string().nullish(),
    badge: z.string().nullish(),
    tone: toneEnum.nullish(),
  }) });

const TimelineProps = z.object({
    title: z.string(),
    items: z.array(TimelineItem),
  });

export function Timeline({ props }: { props: z.infer<typeof TimelineProps> }) {
  const items = (Array.isArray(props.items) ? props.items : [])
    .flatMap(entry => {
      const item = entry?.props;
      if (!item || typeof item.title !== 'string' || !item.title.trim()) return [];
      return [item];
    });
  if (!items.length) return null;
  return (
    <section className="answer-timeline" aria-label={props.title || '时间线'}>
      {props.title && (
        <header className="answer-timeline-head">
          <GitCommitHorizontal size={16} aria-hidden="true" />
          <h4>{props.title}</h4>
        </header>
      )}
      <ol className="answer-timeline-list">
        {items.map((item, idx) => (
          <li key={idx} className="answer-timeline-item" data-tone={item.tone || 'neutral'}>
            <span className="answer-timeline-dot" aria-hidden="true" />
            <div className="answer-timeline-body">
              <div className="answer-timeline-row">
                <strong>{item.title}</strong>
                {item.badge && <span className="answer-timeline-badge">{item.badge}</span>}
              </div>
              {typeof item.detail === 'string' && item.detail.trim() && (
                <div className="answer-timeline-detail">
                  <Markdown>{item.detail}</Markdown>
                </div>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

const FlowNode = z.object({ props: z.object({
    id: z.string(),
    label: z.string(),
    role: z.string().nullish(),
    group: z.string().nullish(),
    tone: flowToneEnum.nullish(),
  }) });

const FlowEdge = z.object({ props: z.object({
    from: z.string(),
    to: z.string(),
    label: z.string().nullish(),
  }) });

const ArchitectureFlowProps = z.object({
    title: z.string(),
    nodes: z.array(FlowNode),
    edges: z.array(FlowEdge).nullish(),
    direction: z.enum(['LR', 'TB']).nullish(),
  });

export function ArchitectureFlow({ props }: { props: z.infer<typeof ArchitectureFlowProps> }) {
  const streaming = useBoardStreaming();
  const ask = useBoardPrompt();
  const nodes = useMemo<FlowNodeInput[]>(() => (
    (Array.isArray(props.nodes) ? props.nodes : [])
      .map(entry => entry?.props)
      .filter((n): n is FlowNodeInput => Boolean(n && typeof n.id === 'string' && n.id.trim() && typeof n.label === 'string' && n.label.trim()))
      .map(n => ({
        id: n.id,
        label: n.label,
        role: typeof n.role === 'string' ? n.role : undefined,
        group: typeof n.group === 'string' ? n.group : undefined,
        tone: (n.tone as FlowTone | undefined) || 'neutral',
      }))
  ), [props.nodes]);

  const edges = useMemo<FlowEdgeInput[]>(() => (
    (Array.isArray(props.edges) ? props.edges : [])
      .map(entry => entry?.props)
      .filter((e): e is FlowEdgeInput => Boolean(e && typeof e.from === 'string' && typeof e.to === 'string'))
      .map(e => ({ from: e.from, to: e.to, label: typeof e.label === 'string' ? e.label : undefined }))
  ), [props.edges]);

  return <BoardFlow title={props.title} nodes={nodes} edges={edges} direction={props.direction || undefined}
    streaming={streaming} ask={ask} />;
}
